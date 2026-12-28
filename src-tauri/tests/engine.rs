use nixflash_core::ImageManifest;
use nixflash_desktop_lib::{Engine, EngineError, InstallCommand};
use nixflash_device::{confirmation_phrase, DeviceError};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use std::process::Command;

fn project(root: &Path) {
    fs::create_dir(root).unwrap();
    fs::write(root.join("flake.nix"), "not evaluated {").unwrap();
    fs::write(root.join("flake.lock"), "{}").unwrap();
    fs::write(
        root.join("nixflash.toml"),
        r#"schema_version = 1
[[profiles]]
id = "pc-uefi-installer"
name = "PC UEFI"
description = "Synthetic installer"
architecture = "x86_64"
kind = "installer"
encoding = "raw"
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
            .arg(root)
            .args(args)
            .env("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z")
            .env("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z")
            .status()
            .unwrap()
            .success());
    }
}

fn hash(path: &Path) -> String {
    hex::encode(Sha256::digest(fs::read(path).unwrap()))
}

#[test]
fn desktop_requires_consent_before_nix_and_rejects_replaced_metadata() {
    let temp = tempfile::tempdir().unwrap();
    let project_path = temp.path().join("project with spaces");
    project(&project_path);
    let engine = Engine::new(temp.path().join("engine")).unwrap();
    assert!(engine.build_status().is_none());
    let snapshot = engine.inspect_project(&project_path).unwrap();
    let build = |accepted, synthetic| {
        engine.build_export(
            &project_path,
            "pc-uefi-installer",
            &snapshot.revision,
            &snapshot.lock_sha256,
            accepted,
            synthetic,
        )
    };
    assert_eq!(
        build(false, false).unwrap_err().diagnostic().code,
        "consent_required"
    );
    assert_eq!(fs::read_dir(temp.path().join("engine")).unwrap().count(), 0);
    assert!(engine.build_status().is_none());

    let manifest = build(true, true).unwrap();
    assert!(engine.build_status().is_none());
    let location = engine.export_location(&manifest.sha256).unwrap();
    let original = fs::read_to_string(&location.manifest_path).unwrap();
    let altered = original.replace("PC UEFI", "Other system");
    assert_ne!(original, altered);
    fs::write(&location.manifest_path, altered).unwrap();
    assert!(engine.verify_stored(&manifest.sha256).is_err());
    assert!(engine.imager_catalog(&manifest.sha256).is_err());
}

#[test]
fn desktop_engine_runs_export_flash_and_double_confirmed_install() {
    let temp = tempfile::tempdir().unwrap();
    let project_path = temp.path().join("project");
    project(&project_path);
    let engine = Engine::new(temp.path().join("engine")).unwrap();
    let snapshot = engine.inspect_project(&project_path).unwrap();
    let manifest: ImageManifest = engine
        .build_export(
            &project_path,
            "pc-uefi-installer",
            &snapshot.revision,
            &snapshot.lock_sha256,
            true,
            true,
        )
        .unwrap();
    assert_eq!(
        engine.verify_stored(&manifest.sha256).unwrap().sha256,
        manifest.sha256
    );
    let location = engine.export_location(&manifest.sha256).unwrap();
    assert!(location.image_path.is_file());
    assert!(location.manifest_path.is_file());
    assert!(engine.imager_catalog(&manifest.sha256).is_err());
    let devices = engine.list_devices().unwrap();
    assert_eq!(devices.devices.len(), 4);
    let virtual_a = devices.aliases.get("virtual-a").unwrap().clone();
    let boot_key = devices.aliases.get("boot-key").unwrap().clone();
    let witness_disk = devices.aliases.get("witness-disk").unwrap().clone();
    assert!(
        devices
            .eligibility
            .iter()
            .find(|item| item.device_id == virtual_a)
            .unwrap()
            .eligible
    );
    assert!(
        !devices
            .eligibility
            .iter()
            .find(|item| item.device_id == boot_key)
            .unwrap()
            .eligible
    );
    assert!(
        !devices
            .eligibility
            .iter()
            .find(|item| item.device_id == witness_disk)
            .unwrap()
            .eligible
    );
    let witness = temp
        .path()
        .join("engine/virtual-devices/witness-disk.virtual");
    let witness_before = hash(&witness);

    let copy_plan = engine
        .create_write_plan("virtual-a", &manifest.sha256)
        .unwrap();
    let copy_phrase = confirmation_phrase(&copy_plan);
    let copied = engine.flash(&copy_plan.plan_id, &copy_phrase).unwrap();
    assert!(copied.read_back && copied.synchronized);
    assert!(engine.create_bundle(&manifest.sha256).unwrap().complete);

    let install_plan = engine
        .create_write_plan("virtual-b", &manifest.sha256)
        .unwrap();
    let flash_phrase = confirmation_phrase(&install_plan);
    let install_phrase = format!(
        "INSTALLER {} {}",
        install_plan.device.id, install_plan.plan_id
    );
    let installed = engine
        .install(InstallCommand {
            manifest_sha256: &manifest.sha256,
            target_id: "virtual-b",
            boot_id: "boot-key",
            plan_id: &install_plan.plan_id,
            flash_phrase: &flash_phrase,
            install_phrase: &install_phrase,
            machine_id: "vm-test",
        })
        .unwrap();
    assert!(installed.simulation);
    assert!(installed.read_back);
    assert!(!installed.reboot_observed);
    assert_eq!(hash(&witness), witness_before);

    let refused_plan = engine
        .create_write_plan("virtual-a", &manifest.sha256)
        .unwrap();
    let result = engine.install(InstallCommand {
        manifest_sha256: &manifest.sha256,
        target_id: "virtual-a",
        boot_id: "boot-key",
        plan_id: &refused_plan.plan_id,
        flash_phrase: "wrong",
        install_phrase: &install_phrase,
        machine_id: "vm-test",
    });
    assert!(matches!(
        result,
        Err(EngineError::Device(DeviceError::ConfirmationExpired))
    ));
    assert_eq!(hash(&witness), witness_before);
}
