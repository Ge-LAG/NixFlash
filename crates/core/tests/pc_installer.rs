//! Synthetic, non-bootable structures only. No block devices or mounts.
#![cfg(target_os = "linux")]

use nixflash_core::{
    export_image, inspect_project, monitor::BuildMonitor, verify_export, Architecture,
    BuildRequest, BuilderKind, BuiltImage, Consent, CoreError, ImageBuilder, ImageEncoding,
    NixBuilder, Profile, ProfileKind,
};
use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

const PC: &str = r#"id = "test-studio"
name = "Studio"
description = "NOT BOOTABLE"
architecture = "x86_64"
kind = "installer"
encoding = "raw"
target_attribute = "packages.x86_64-linux.recovery.live-image"
"#;
const EFI: usize = 20 * 2048;
const CATALOG: usize = 19 * 2048;

fn hybrid() -> Vec<u8> {
    let mut iso = vec![0u8; 32 * 2048];
    iso[510..512].copy_from_slice(&[0x55, 0xaa]);
    iso[450] = 0xef;
    iso[454] = 80;
    iso[458] = 48;
    let primary = &mut iso[16 * 2048..];
    primary[..7].copy_from_slice(b"\x01CD001\x01");
    primary[80] = 32;
    primary[129] = 8;
    let boot = &mut iso[17 * 2048..];
    boot[..30].copy_from_slice(b"\0CD001\x01EL TORITO SPECIFICATION");
    boot[71] = 19;
    let catalog = &mut iso[CATALOG..];
    catalog[0] = 1;
    catalog[28..32].copy_from_slice(&[0xaa, 0x55, 0x55, 0xaa]);
    catalog[32] = 0x88;
    catalog[64..68].copy_from_slice(&[0x91, 0xef, 1, 0]);
    catalog[96] = 0x88;
    catalog[102] = 48;
    catalog[104] = 20;
    let fat = &mut iso[EFI..];
    fat[510..512].copy_from_slice(&[0x55, 0xaa]);
    fat[12] = 2;
    fat[13] = 1;
    fat[14] = 1;
    fat[16] = 1;
    fat[17] = 16;
    fat[22] = 1;
    for (sector, name, attr, cluster) in [
        (2usize, b"EFI        ", 0x10, 2),
        (3, b"BOOT       ", 0x10, 3),
        (4, b"BOOTX64 EFI", 0x20, 4),
    ] {
        let dir = &mut fat[sector * 512..];
        dir[..11].copy_from_slice(name);
        dir[11] = attr;
        dir[26] = cluster;
    }
    let pe = &mut fat[5 * 512..];
    pe[..2].copy_from_slice(b"MZ");
    pe[60] = 128;
    pe[128..134].copy_from_slice(b"PE\0\0\x64\x86");
    iso
}

fn fixture(path: PathBuf) -> BuiltImage {
    let profile: Profile = toml::from_str(PC).unwrap();
    assert!(profile.is_pc_installer());
    BuiltImage {
        path,
        profile,
        source_revision: "b".repeat(40),
        lock_sha256: "a".repeat(64),
        builder: BuilderKind::Nix,
        nix_version: None,
    }
}

fn roundtrip(path: PathBuf) {
    let out = tempfile::tempdir().unwrap();
    let result = export_image(&fixture(path), out.path(), &AtomicBool::new(false)).unwrap();
    assert_eq!(result.image_path.extension().unwrap(), "iso");
    assert!(result.manifest.is_pc_installer());
    assert_eq!(
        verify_export(&result.image_path, &result.manifest_path).unwrap(),
        result.manifest
    );
}

#[test]
#[ignore = "provide NIXFLASH_TEST_UEFI_ISO built by the NixOS hybrid image module"]
fn real_uefi_iso() {
    // Metadata is synthetic and the private temporary export is discarded.
    // Requires temporary space for one copy of the input.
    let path = PathBuf::from(std::env::var_os("NIXFLASH_TEST_UEFI_ISO").unwrap());
    assert!(path.symlink_metadata().unwrap().is_file());
    roundtrip(path);
}

#[test]
fn installer_targets_are_declared_by_the_project() {
    let mut profile: Profile = toml::from_str(PC).unwrap();
    assert!(profile.is_pc_installer());
    profile.target_attribute = "packages.x86_64-linux.installer".into();
    assert!(profile.is_pc_installer());
    for invalid in [
        "packages.x86_64-linux",
        "packages.x86_64-linux.",
        "packages.x86_64-linux..iso",
        "packages.aarch64-linux.iso",
        "packages.x86_64-linux.other#iso",
        "packages.x86_64-linux.iso --impure",
    ] {
        profile.target_attribute = invalid.into();
        assert!(!profile.is_pc_installer());
    }
    profile.target_attribute = format!("packages.x86_64-linux.{}", "x".repeat(256));
    assert!(!profile.is_pc_installer());
}

#[test]
fn rejects_broken_layout_before_publication() {
    let tmp = tempfile::tempdir().unwrap();
    let out = tempfile::tempdir().unwrap();
    let mut built = fixture(tmp.path().join("installer.iso"));
    let cancel = AtomicBool::new(false);
    for offset in [
        450,
        454,
        510,
        16 * 2048 + 1,
        17 * 2048 + 71,
        CATALOG + 28,
        CATALOG + 65,
        CATALOG + 67,
        CATALOG + 96,
        CATALOG + 104,
        EFI + 13,
        EFI + 4 * 512,
        EFI + 5 * 512 + 132,
    ] {
        let mut bytes = hybrid();
        bytes[offset] ^= 0xff;
        fs::write(&built.path, bytes).unwrap();
        assert!(
            export_image(&built, out.path(), &cancel).is_err(),
            "{offset}"
        );
    }
    fs::write(&built.path, hybrid()).unwrap();
    built.profile.encoding = ImageEncoding::Zstd;
    assert!(export_image(&built, out.path(), &cancel).is_err());
    built.profile.encoding = ImageEncoding::Raw;
    built.profile.architecture = Architecture::Aarch64;
    assert!(export_image(&built, out.path(), &cancel).is_err());
    assert_eq!(fs::read_dir(out.path()).unwrap().count(), 0);
    roundtrip(built.path);
}

fn project(root: &Path) {
    fs::create_dir(root).unwrap();
    fs::write(root.join("flake.nix"), "not evaluated").unwrap();
    fs::write(root.join("flake.lock"), "{}").unwrap();
    let declaration = format!("schema_version = 1\n[[profiles]]\n{PC}");
    fs::write(root.join("nixflash.toml"), declaration).unwrap();
    let git = |args: &[&str]| {
        assert!(Command::new("git")
            .current_dir(root)
            .args(["-c", "user.name=Tests"])
            .args(["-c", "user.email=tests@example.invalid"])
            .args(args)
            .status()
            .unwrap()
            .success());
    };
    git(&["init", "-q"]);
    git(&["add", "."]);
    git(&["commit", "-qm", "test"]);
}

#[test]
fn plan_and_monitor_use_one_locked_installer_target() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("pc project");
    project(&root);
    let source = tmp.path().join("output");
    let iso = source.join("iso/installer.iso");
    fs::create_dir_all(iso.parent().unwrap()).unwrap();
    fs::write(&iso, hybrid()).unwrap();
    let fake = tmp.path().join("fake-nix");
    let script = r#"#!/bin/sh
if [ "$1" = --version ]; then echo "nix (Nix) 2.35"; exit 0; fi
case "$*" in *--no-update-lock-file*--no-write-lock-file*) ;; *) exit 2 ;; esac
case "$*" in *nixosConfigurations*) exit 3 ;; esac
case "$*" in *path:.#packages.x86_64-linux.recovery.live-image*) ;; *) exit 4 ;; esac
case "$*" in *--dry-run*) echo 'this derivation will be built:' >&2 ;; esac
printf '[{"outputs":{"out":"%s"}}]' '@OUTPUT@'
"#;
    let set_output = |path: &Path| {
        let bytes = script.replace("@OUTPUT@", path.to_str().unwrap());
        fs::write(&fake, bytes).unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    };
    set_output(&source);
    let builder = NixBuilder::with_program(fake.clone());
    let snapshot = inspect_project(&root).unwrap();
    let request = || BuildRequest {
        profile: snapshot.profiles[0].clone(),
        consent: Consent {
            source_revision: snapshot.revision.clone(),
            lock_sha256: snapshot.lock_sha256.clone(),
            accepted: true,
        },
        snapshot: snapshot.clone(),
        workspace: tempfile::tempdir_in(tmp.path()).unwrap().keep(),
    };
    let cancel = AtomicBool::new(false);
    let plan = builder.plan(&request(), &cancel).unwrap();
    assert_eq!(plan.derivations_to_build, Some(1));
    assert_eq!(plan.local_outputs_of_two, None);
    assert!(request().system_attribute().is_err());
    let out = tempfile::tempdir().unwrap();
    let result = BuildMonitor::new(false)
        .run(builder.clone(), &request(), out.path(), &cancel)
        .unwrap();
    assert_eq!(result.manifest.profile_kind, ProfileKind::Installer);
    assert_eq!(result.manifest.source_revision, snapshot.revision);
    assert_eq!(result.manifest.lock_sha256, snapshot.lock_sha256);
    assert_eq!(fs::read(&result.image_path).unwrap(), hybrid());
    let manifest = &result.manifest_path;
    let mut bytes = hybrid();
    bytes[8000] ^= 1;
    fs::write(&result.image_path, bytes).unwrap();
    assert!(verify_export(&result.image_path, manifest).is_err());

    let build = || builder.build(&request(), &cancel);
    set_output(&iso);
    assert_eq!(build().unwrap().path, iso);
    set_output(&source);
    let second = iso.with_file_name("ambiguous.iso.zst");
    fs::write(&second, "unexpected").unwrap();
    assert!(matches!(build(), Err(CoreError::AmbiguousOutput)));
    fs::remove_file(second).unwrap();
    fs::remove_file(&iso).unwrap();
    symlink(&result.image_path, &iso).unwrap();
    assert!(matches!(build(), Err(CoreError::AmbiguousOutput)));
    set_output(&iso);
    assert!(matches!(build(), Err(CoreError::AmbiguousOutput)));
}
