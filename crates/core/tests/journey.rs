use nixflash_core::{
    export_image, inspect_project, verify_export, BuildRequest, Consent, ImageBuilder,
    SyntheticBuilder,
};
use std::fs;
use std::process::Command;
use std::sync::atomic::AtomicBool;

fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("projet avec espaces");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("flake.nix"), "invalid but never evaluated {").unwrap();
    fs::write(root.join("flake.lock"), "{}").unwrap();
    fs::write(
        root.join("nixflash.toml"),
        r#"schema_version = 1
[[profiles]]
id = "pc-installer"
name = "PC UEFI"
description = "Installation hors ligne synthétique"
architecture = "x86_64"
kind = "installer"
encoding = "zstd"
target_attribute = "packages.x86_64-linux.installer"
"#,
    )
    .unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["config", "user.email", "tests@example.invalid"],
        vec!["config", "user.name", "Tests"],
        vec!["add", "."],
        vec!["commit", "-q", "-m", "fixture"],
    ] {
        assert!(Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    (temp, root)
}

#[test]
fn export_journey_without_nix_or_devices() {
    let (_temp, root) = fixture();
    let snapshot = inspect_project(&root).unwrap();
    let consent = Consent {
        source_revision: snapshot.revision.clone(),
        lock_sha256: snapshot.lock_sha256.clone(),
        accepted: true,
    };
    let workspace = tempfile::tempdir().unwrap();
    let request = BuildRequest {
        snapshot: snapshot.clone(),
        profile: snapshot.profiles[0].clone(),
        consent,
        workspace: workspace.path().to_path_buf(),
    };
    let built = SyntheticBuilder { size_bytes: 32768 }
        .build(&request, &AtomicBool::new(false))
        .unwrap();
    let output = tempfile::tempdir().unwrap();
    let exported = export_image(&built, output.path(), &AtomicBool::new(false)).unwrap();
    let manifest = verify_export(&exported.image_path, &exported.manifest_path).unwrap();
    assert_eq!(manifest.profile_id, "pc-installer");
    assert_eq!(manifest.size_bytes, 32768);
    assert_eq!(manifest.builder, nixflash_core::BuilderKind::Synthetic);
    assert_eq!(
        inspect_project(&root).unwrap().lock_sha256,
        snapshot.lock_sha256
    );
}
