//! Hand off one verified local image. No device discovery or write permission.
use crate::{verify_export, Architecture, BuilderKind, CoreError, ImageManifest, ProfileKind};
use serde_json::json;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

fn local_url(path: &Path) -> Result<String, CoreError> {
    let path = path
        .to_str()
        .filter(|s| s.starts_with('/'))
        .ok_or(CoreError::InvalidManifest)?;
    let mut result = String::from("file://");
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_.~".contains(&b) {
            result.push(char::from(b));
        } else {
            result.push_str(&format!("%{b:02X}"));
        }
    }
    Ok(result)
}

// Only offer MBR images with a FAT boot partition and a Linux root.
// This is a layout check, not a proof of bootability.
fn check_layout(image: &Path, size: u64) -> Result<(), CoreError> {
    let mut buf = [0u8; 512];
    File::open(image)?.read_exact(&mut buf)?;
    let sector = |i: usize| u64::from(u32::from_le_bytes(buf[i..i + 4].try_into().unwrap()));
    let (boot, boot_len, root, root_len) = (sector(454), sector(458), sector(470), sector(474));
    if buf[510..] != [0x55, 0xaa]
        || !matches!(buf[450], 0x0b | 0x0c)
        || buf[466] != 0x83
        || boot == 0
        || boot_len == 0
        || root_len == 0
        || boot + boot_len > root
        || (root + root_len) * 512 > size
        || size % 512 != 0
    {
        return Err(CoreError::InvalidStream(
            "partitionnement SD non reconnu".into(),
        ));
    }
    Ok(())
}

/// Compare against a retained export or a separately trusted fingerprint.
/// A sidecar reloaded from disk alone never establishes provenance.
pub fn prepare_catalog(
    image: &Path,
    sidecar: &Path,
    expected: &ImageManifest,
) -> Result<PathBuf, CoreError> {
    if !crate::project::valid_revision(&expected.source_revision)
        || expected.profile_id.is_empty()
        || expected.profile_id.len() > 64
        || !expected
            .profile_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        || expected.builder != BuilderKind::Nix
        || expected.architecture != Architecture::Aarch64
        || expected.profile_kind != ProfileKind::SdCard
        || image.extension().and_then(|v| v.to_str()) != Some("img")
        || image.with_extension("json") != sidecar
        || &verify_export(image, sidecar)? != expected
    {
        return Err(CoreError::InvalidManifest);
    }
    let path = image.canonicalize()?;
    check_layout(&path, expected.size_bytes)?;
    // Tags match this single export in Imager. Architecture and partition
    // layout alone cannot establish compatibility with a specific board.
    let tag = format!("nixflash-{}", &expected.sha256[..16]);
    let data = json!({
        "imager": { "devices": [{
            "name": format!("NixOS · {}", expected.profile_id),
            "description": "NixFlash", "tags": [tag],
            "icon": "", "matching_type": "inclusive", "capabilities": []
        }] },
        "os_list": [{
            "name": format!("NixFlash · {} · {}", expected.profile_id, &expected.sha256[..12]),
            "description": format!("NixOS · Git {}", expected.source_revision),
            "devices": [tag], "icon": "", "url": local_url(&path)?,
            "extract_size": expected.size_bytes, "image_download_size": expected.size_bytes,
            "extract_sha256": expected.sha256
        }]
    });
    let parent = path.parent().ok_or(CoreError::InvalidManifest)?;
    let mut file = tempfile::Builder::new()
        .prefix("nixflash-")
        .suffix(".rpi-imager-manifest")
        .tempfile_in(parent)?;
    serde_json::to_writer(&mut file, &data)?;
    file.flush()?;
    file.as_file().sync_all()?;
    Ok(file.keep().map_err(|e| e.error)?.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{hash_raw_file, ImageEncoding};
    use std::fs;

    #[test]
    fn encodes_only_local_absolute_paths() {
        assert_eq!(
            local_url(Path::new("/a b/é#?.img")).unwrap(),
            "file:///a%20b/%C3%A9%23%3F.img"
        );
        assert!(local_url(Path::new("x.img")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn only_a_matching_export_can_be_offered() {
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("os.img");
        let sidecar = image.with_extension("json");
        let mut bytes = vec![0u8; 1536];
        for (i, b) in [
            (450, 12),
            (454, 1),
            (458, 1),
            (466, 131),
            (470, 2),
            (474, 1),
            (510, 85),
            (511, 170),
        ] {
            bytes[i] = b;
        }
        fs::write(&image, &bytes).unwrap();
        let (size_bytes, sha256) = hash_raw_file(&image).unwrap();
        let mut manifest = ImageManifest {
            format_version: 1,
            profile_id: "portable-arm".into(),
            profile_name: "test".into(),
            profile_kind: ProfileKind::SdCard,
            architecture: Architecture::Aarch64,
            encoding: ImageEncoding::Zstd,
            target_attribute: "packages.aarch64-linux.sd".into(),
            source_revision: "b".repeat(40),
            lock_sha256: "a".repeat(64),
            builder: BuilderKind::Nix,
            nix_version: Some("test".into()),
            size_bytes,
            sha256,
        };
        let save = |m: &ImageManifest| fs::write(&sidecar, serde_json::to_vec(m).unwrap()).unwrap();
        save(&manifest);
        let catalog = prepare_catalog(&image, &sidecar, &manifest).unwrap();
        let parsed: serde_json::Value =
            serde_json::from_slice(&fs::read(catalog).unwrap()).unwrap();
        let os = &parsed["os_list"][0];
        let device = &parsed["imager"]["devices"][0];
        assert_eq!(device["name"], "NixOS · portable-arm");
        assert_eq!(device["tags"], os["devices"]);
        assert_eq!(os["extract_sha256"], manifest.sha256);
        assert!(os["url"].as_str().unwrap().starts_with("file:///"));
        assert!(os.get("init_format").is_none());
        let original = manifest.clone();
        manifest.builder = BuilderKind::Synthetic;
        save(&manifest);
        assert!(prepare_catalog(&image, &sidecar, &manifest).is_err());
        assert!(prepare_catalog(&image, &sidecar, &original).is_err());
        save(&original);
        bytes[510] = 0;
        fs::write(&image, bytes).unwrap();
        assert!(prepare_catalog(&image, &sidecar, &original).is_err());
        assert!(check_layout(&image, size_bytes).is_err());
        manifest.builder = BuilderKind::Nix;
        manifest.sha256 = hash_raw_file(&image).unwrap().1;
        save(&manifest);
        assert!(prepare_catalog(&image, &sidecar, &original).is_err());
    }
}
