use crate::{
    BuilderKind, BuiltImage, CoreError, ImageEncoding, ImageManifest, ProfileKind,
    MANIFEST_FORMAT_VERSION,
};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tempfile::NamedTempFile;

#[derive(Debug, Clone)]
pub struct ExportedImage {
    pub image_path: PathBuf,
    pub manifest_path: PathBuf,
    pub manifest: ImageManifest,
}

pub(crate) fn regular_file(path: &Path) -> Result<fs::File, CoreError> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(CoreError::InvalidStream("fichier régulier requis".into()));
    }
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let opened = file.metadata()?;
    if !opened.is_file() || opened.dev() != metadata.dev() || opened.ino() != metadata.ino() {
        return Err(CoreError::InvalidStream("file changed".into()));
    }
    Ok(file)
}

pub fn hash_raw_file(path: &Path) -> Result<(u64, String), CoreError> {
    hash_cancellable(path, &AtomicBool::new(false))
}

fn hash_cancellable(path: &Path, cancel: &AtomicBool) -> Result<(u64, String), CoreError> {
    hash_opened(regular_file(path)?, cancel)
}

fn hash_opened(mut file: fs::File, cancel: &AtomicBool) -> Result<(u64, String), CoreError> {
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 131072];
    let mut size = 0u64;
    loop {
        if cancel.load(Ordering::Acquire) {
            return Err(CoreError::Cancelled);
        }
        let count = match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        };
        hasher.update(&buffer[..count]);
        size += count as u64;
    }
    Ok((size, hex::encode(hasher.finalize())))
}

fn persist(file: NamedTempFile, path: &Path) -> Result<fs::File, CoreError> {
    file.persist_noclobber(path).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            CoreError::DestinationExists
        } else {
            CoreError::Io(error.error)
        }
    })
}

pub fn export_image(
    built: &BuiltImage,
    destination: &Path,
    cancel: &AtomicBool,
) -> Result<ExportedImage, CoreError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(CoreError::Cancelled);
    }
    let destination_metadata = fs::symlink_metadata(destination)?;
    if destination_metadata.file_type().is_symlink() || !destination_metadata.is_dir() {
        return Err(CoreError::InvalidProject(
            "destination régulière requise".into(),
        ));
    }
    // Synthetic installer fixtures must remain explicitly non-bootable .img
    // files. Only a declared, real Nix PC profile can publish an ISO.
    let installer =
        built.builder == BuilderKind::Nix && built.profile.kind == ProfileKind::Installer;
    if installer && !built.profile.is_pc_installer() {
        return Err(CoreError::InvalidManifest);
    }
    let source = regular_file(&built.path)?;
    let mut input: Box<dyn Read> = match built.profile.encoding {
        ImageEncoding::Raw => Box::new(source),
        ImageEncoding::Zstd => Box::new(zstd::stream::read::Decoder::new(source)?),
    };
    let mut temporary = NamedTempFile::new_in(destination)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 131072];
    let mut size = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        let count = match input.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(CoreError::InvalidStream(error.to_string())),
        };
        temporary.write_all(&buffer[..count])?;
        hasher.update(&buffer[..count]);
        size += count as u64;
    }
    if size == 0 {
        return Err(CoreError::InvalidStream("image vide".into()));
    }
    temporary.as_file().sync_all()?;
    let sha256 = hex::encode(hasher.finalize());
    let extension = if installer {
        crate::iso::check(temporary.as_file())?;
        "iso"
    } else {
        "img"
    };
    let stem = format!("{}-{}.{extension}", built.profile.id, &sha256[..12]);
    let image_path = destination.join(stem);
    let manifest_path = destination.join(format!("{}-{}.json", built.profile.id, &sha256[..12]));
    let manifest = ImageManifest {
        format_version: MANIFEST_FORMAT_VERSION,
        profile_id: built.profile.id.clone(),
        profile_name: built.profile.name.clone(),
        profile_kind: built.profile.kind,
        architecture: built.profile.architecture,
        encoding: built.profile.encoding,
        target_attribute: built.profile.target_attribute.clone(),
        source_revision: built.source_revision.clone(),
        lock_sha256: built.lock_sha256.clone(),
        builder: built.builder,
        nix_version: built.nix_version.clone(),
        size_bytes: size,
        sha256: sha256.clone(),
    };
    let mut manifest_temp = NamedTempFile::new_in(destination)?;
    serde_json::to_writer_pretty(&mut manifest_temp, &manifest)?;
    manifest_temp.write_all(b"\n")?;
    manifest_temp.as_file().sync_all()?;
    persist(temporary, &image_path)?;
    if let Err(error) = persist(manifest_temp, &manifest_path) {
        let _ = fs::remove_file(&image_path);
        return Err(error);
    }
    Ok(ExportedImage {
        image_path,
        manifest_path,
        manifest,
    })
}

pub fn verify_export(image_path: &Path, manifest_path: &Path) -> Result<ImageManifest, CoreError> {
    verify_cancellable(image_path, manifest_path, &AtomicBool::new(false))
}

pub(crate) fn verify_cancellable(
    image_path: &Path,
    manifest_path: &Path,
    cancel: &AtomicBool,
) -> Result<ImageManifest, CoreError> {
    let manifest_file = regular_file(manifest_path)?;
    const MAX_MANIFEST: u64 = 1024 * 1024;
    if manifest_file.metadata()?.len() > MAX_MANIFEST {
        return Err(CoreError::InvalidManifest);
    }
    let manifest: ImageManifest = serde_json::from_reader(manifest_file.take(MAX_MANIFEST))?;
    if manifest.format_version != MANIFEST_FORMAT_VERSION {
        return Err(CoreError::InvalidManifest);
    }
    let file = regular_file(image_path)?;
    if image_path.extension().is_some_and(|ext| ext == "iso") {
        if !manifest.is_pc_installer() || image_path.with_extension("json") != manifest_path {
            return Err(CoreError::InvalidManifest);
        }
        // Verify and hash the same descriptor, independent of the export pass.
        crate::iso::check(&file)?;
    }
    let (size, sha256) = hash_opened(file, cancel)?;
    if size != manifest.size_bytes || sha256 != manifest.sha256 {
        return Err(CoreError::InvalidManifest);
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builder::{BuildRequest, ImageBuilder, SyntheticBuilder};
    use crate::project::tests::fixture;
    use crate::{inspect_project, Consent};
    use std::sync::atomic::AtomicBool;

    fn built(encoding: ImageEncoding) -> (tempfile::TempDir, tempfile::TempDir, BuiltImage) {
        let (project_temp, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        let profile = snapshot.profiles[0].clone();
        let consent = Consent {
            source_revision: snapshot.revision.clone(),
            lock_sha256: snapshot.lock_sha256.clone(),
            accepted: true,
        };
        let workspace = tempfile::tempdir().unwrap();
        let request = BuildRequest {
            snapshot,
            profile,
            consent,
            workspace: workspace.path().to_path_buf(),
        };
        let mut built = SyntheticBuilder { size_bytes: 16384 }
            .build(&request, &AtomicBool::new(false))
            .unwrap();
        if encoding == ImageEncoding::Zstd {
            // Exercise the same raw stream in two encodings without changing
            // the repository or forging a profile in the build request.
            let data = fs::read(&built.path).unwrap();
            built.path.set_extension("img.zst");
            built.profile.encoding = encoding;
            fs::write(&built.path, zstd::stream::encode_all(&data[..], 3).unwrap()).unwrap();
        }
        (project_temp, workspace, built)
    }

    #[test]
    fn readback_can_be_cancelled_before_success() {
        let out = tempfile::tempdir().unwrap();
        let file = out.path().join("input");
        fs::write(&file, "fixture").unwrap();
        assert!(matches!(
            hash_cancellable(&file, &AtomicBool::new(true)),
            Err(CoreError::Cancelled)
        ));
    }

    #[test]
    fn raw_and_zstd_exports_have_identical_raw_digest() {
        let (_p1, _w1, raw) = built(ImageEncoding::Raw);
        let (_p2, _w2, zipped) = built(ImageEncoding::Zstd);
        let out1 = tempfile::tempdir().unwrap();
        let out2 = tempfile::tempdir().unwrap();
        let first = export_image(&raw, out1.path(), &AtomicBool::new(false)).unwrap();
        let second = export_image(&zipped, out2.path(), &AtomicBool::new(false)).unwrap();
        assert_eq!(first.manifest.sha256, second.manifest.sha256);
        assert_eq!(first.manifest.size_bytes, 16384);
        assert_eq!(first.manifest.builder, BuilderKind::Synthetic);
        verify_export(&first.image_path, &first.manifest_path).unwrap();
        verify_export(&second.image_path, &second.manifest_path).unwrap();
    }

    #[test]
    fn existing_export_is_never_overwritten() {
        let (_p, _w, built) = built(ImageEncoding::Raw);
        let out = tempfile::tempdir().unwrap();
        let first = export_image(&built, out.path(), &AtomicBool::new(false)).unwrap();
        let original = fs::read(&first.image_path).unwrap();
        assert!(matches!(
            export_image(&built, out.path(), &AtomicBool::new(false)),
            Err(CoreError::DestinationExists)
        ));
        assert_eq!(fs::read(&first.image_path).unwrap(), original);
    }

    #[test]
    fn truncated_zstd_is_rejected() {
        let (_p, _w, built) = built(ImageEncoding::Zstd);
        let bytes = fs::read(&built.path).unwrap();
        fs::write(&built.path, &bytes[..bytes.len() - 5]).unwrap();
        let out = tempfile::tempdir().unwrap();
        assert!(export_image(&built, out.path(), &AtomicBool::new(false)).is_err());
        assert_eq!(fs::read_dir(out.path()).unwrap().count(), 0);
    }

    #[test]
    fn cancellation_leaves_no_ready_file() {
        let (_p, _w, built) = built(ImageEncoding::Raw);
        let out = tempfile::tempdir().unwrap();
        assert!(matches!(
            export_image(&built, out.path(), &AtomicBool::new(true)),
            Err(CoreError::Cancelled)
        ));
        assert_eq!(fs::read_dir(out.path()).unwrap().count(), 0);
    }
}
