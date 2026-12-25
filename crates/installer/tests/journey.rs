use nixflash_core::{Architecture, BuilderKind, ImageEncoding, ImageManifest, ProfileKind};
use nixflash_device::{
    confirm_plan, confirmation_phrase, create_plan, CopyHook, Device, DeviceError, Inventory,
    VirtualDisk, WritePlan, HEADER_SIZE,
};
use nixflash_installer::{
    confirm_install, create_offline_bundle, install_confirmation_phrase, install_virtual,
    install_virtual_with_hook, InstallError, InstallRequest, REQUIRED_COMPONENTS,
};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

struct Fixture {
    _temp: tempfile::TempDir,
    image: PathBuf,
    inventory: Inventory,
    target: Device,
    boot: Device,
    witness: Device,
    plan: WritePlan,
    request: InstallRequest,
}

fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn setup() -> Fixture {
    let temp = tempfile::tempdir().unwrap();
    let image = temp.path().join("installer.img");
    fs::write(&image, vec![42u8; 8192]).unwrap();
    let image_bytes = fs::read(&image).unwrap();
    let manifest = ImageManifest {
        format_version: 1,
        profile_id: "pc-uefi-installer".into(),
        profile_name: "PC UEFI".into(),
        profile_kind: ProfileKind::Installer,
        architecture: Architecture::X86_64,
        encoding: ImageEncoding::Raw,
        target_attribute: "packages.x86_64-linux.installer".into(),
        source_revision: "0123456789abcdef0123456789abcdef01234567".into(),
        lock_sha256: "b".repeat(64),
        builder: BuilderKind::Synthetic,
        nix_version: None,
        size_bytes: image_bytes.len() as u64,
        sha256: digest(&image_bytes),
    };
    let boot = VirtualDisk::create(&temp.path().join("boot.virtual"), 16384).unwrap();
    let target = VirtualDisk::create(&temp.path().join("target.virtual"), 16384).unwrap();
    let witness = VirtualDisk::create(&temp.path().join("witness.virtual"), 16384).unwrap();
    let inventory = Inventory {
        generation: 5,
        devices: vec![boot.clone(), target.clone(), witness.clone()],
    };
    let mut plan = create_plan(&inventory, &target.identity.id, &image, &manifest.sha256).unwrap();
    let flash_phrase = confirmation_phrase(&plan);
    confirm_plan(&mut plan, &flash_phrase).unwrap();
    let available: Vec<String> = REQUIRED_COMPONENTS
        .iter()
        .map(|component| (*component).to_string())
        .collect();
    let bundle = create_offline_bundle(&manifest, &available);
    assert!(bundle.complete);
    let mut request = InstallRequest {
        bundle,
        target: target.identity.clone(),
        boot_device_id: boot.identity.id.clone(),
        witness_device_ids: vec![witness.identity.id.clone()],
        machine_id: "vm-a".into(),
        confirmation_token: None,
    };
    let install_phrase = install_confirmation_phrase(&request, &plan);
    confirm_install(&mut request, &plan, "vm-a", &install_phrase).unwrap();
    Fixture {
        _temp: temp,
        image,
        inventory,
        target,
        boot,
        witness,
        plan,
        request,
    }
}

fn hashes(fixture: &Fixture) -> BTreeMap<String, String> {
    [&fixture.boot, &fixture.target, &fixture.witness]
        .iter()
        .map(|device| {
            (
                device.identity.id.clone(),
                digest(&fs::read(&device.identity.path).unwrap()),
            )
        })
        .collect()
}

fn protected_hashes(fixture: &Fixture) -> BTreeMap<String, String> {
    [&fixture.boot, &fixture.witness]
        .iter()
        .map(|device| {
            (
                device.identity.id.clone(),
                digest(&fs::read(&device.identity.path).unwrap()),
            )
        })
        .collect()
}

#[test]
fn offline_install_reads_back_and_preserves_boot_and_witness() {
    let fixture = setup();
    let before = protected_hashes(&fixture);
    let report = install_virtual(
        &fixture.request,
        &fixture.inventory,
        &fixture.image,
        &fixture.plan,
        "vm-a",
        &AtomicBool::new(false),
    )
    .unwrap();
    assert!(report.simulation);
    assert!(report.read_back);
    assert!(!report.reboot_observed);
    assert_eq!(report.bytes_written, 8192);
    assert_eq!(protected_hashes(&fixture), before);
    let mut target = File::open(&fixture.target.identity.path).unwrap();
    target.seek(SeekFrom::Start(HEADER_SIZE)).unwrap();
    let mut installed = vec![0u8; 8192];
    target.read_exact(&mut installed).unwrap();
    assert_eq!(installed, fs::read(&fixture.image).unwrap());
}

#[test]
fn machine_change_preserves_every_disk() {
    let fixture = setup();
    let before = hashes(&fixture);
    assert!(matches!(
        install_virtual(
            &fixture.request,
            &fixture.inventory,
            &fixture.image,
            &fixture.plan,
            "vm-b",
            &AtomicBool::new(false)
        ),
        Err(InstallError::MachineChanged)
    ));
    assert_eq!(hashes(&fixture), before);
}

#[test]
fn boot_device_cannot_be_the_target() {
    let fixture = setup();
    let before = hashes(&fixture);
    let mut plan = create_plan(
        &fixture.inventory,
        &fixture.boot.identity.id,
        &fixture.image,
        &fixture.request.bundle.manifest.sha256,
    )
    .unwrap();
    let flash_phrase = confirmation_phrase(&plan);
    confirm_plan(&mut plan, &flash_phrase).unwrap();
    let mut request = fixture.request.clone();
    request.target = fixture.boot.identity.clone();
    request.confirmation_token = None;
    let phrase = install_confirmation_phrase(&request, &plan);
    confirm_install(&mut request, &plan, "vm-a", &phrase).unwrap();
    assert!(matches!(
        install_virtual(
            &request,
            &fixture.inventory,
            &fixture.image,
            &plan,
            "vm-a",
            &AtomicBool::new(false)
        ),
        Err(InstallError::ProtectedTarget)
    ));
    assert_eq!(hashes(&fixture), before);
}

#[test]
fn witness_device_cannot_be_the_target() {
    let fixture = setup();
    let before = hashes(&fixture);
    let mut plan = create_plan(
        &fixture.inventory,
        &fixture.witness.identity.id,
        &fixture.image,
        &fixture.request.bundle.manifest.sha256,
    )
    .unwrap();
    let flash_phrase = confirmation_phrase(&plan);
    confirm_plan(&mut plan, &flash_phrase).unwrap();
    let mut request = fixture.request.clone();
    request.target = fixture.witness.identity.clone();
    request.confirmation_token = None;
    let phrase = install_confirmation_phrase(&request, &plan);
    confirm_install(&mut request, &plan, "vm-a", &phrase).unwrap();
    assert!(matches!(
        install_virtual(
            &request,
            &fixture.inventory,
            &fixture.image,
            &plan,
            "vm-a",
            &AtomicBool::new(false)
        ),
        Err(InstallError::ProtectedTarget)
    ));
    assert_eq!(hashes(&fixture), before);
}

#[test]
fn incomplete_bundle_is_refused_before_writing() {
    let fixture = setup();
    let before = hashes(&fixture);
    let mut request = fixture.request.clone();
    request.bundle = create_offline_bundle(&request.bundle.manifest, &["uefi-boot".to_string()]);
    request.confirmation_token = None;
    let phrase = install_confirmation_phrase(&request, &fixture.plan);
    confirm_install(&mut request, &fixture.plan, "vm-a", &phrase).unwrap();
    assert!(!request.bundle.complete);
    assert!(matches!(
        install_virtual(
            &request,
            &fixture.inventory,
            &fixture.image,
            &fixture.plan,
            "vm-a",
            &AtomicBool::new(false)
        ),
        Err(InstallError::BundleIncomplete)
    ));
    assert_eq!(hashes(&fixture), before);
}

#[test]
fn real_nix_bundle_cannot_self_declare_complete() {
    let fixture = setup();
    let mut manifest = fixture.request.bundle.manifest.clone();
    manifest.builder = BuilderKind::Nix;
    let available: Vec<String> = REQUIRED_COMPONENTS
        .iter()
        .map(|component| (*component).to_string())
        .collect();
    assert!(!create_offline_bundle(&manifest, &available).complete);
}

#[test]
fn disk_order_does_not_change_the_bound_target() {
    let fixture = setup();
    let mut inventory = fixture.inventory.clone();
    inventory.devices.reverse();
    let before = protected_hashes(&fixture);
    let report = install_virtual(
        &fixture.request,
        &inventory,
        &fixture.image,
        &fixture.plan,
        "vm-a",
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(report.target_device_id, fixture.target.identity.id);
    assert_eq!(protected_hashes(&fixture), before);
}

#[test]
fn inventory_change_invalidates_both_confirmations() {
    let fixture = setup();
    let before = hashes(&fixture);
    let mut inventory = fixture.inventory.clone();
    inventory.generation += 1;
    assert!(matches!(
        install_virtual(
            &fixture.request,
            &inventory,
            &fixture.image,
            &fixture.plan,
            "vm-a",
            &AtomicBool::new(false)
        ),
        Err(InstallError::Device(DeviceError::IdentityChanged))
    ));
    assert_eq!(hashes(&fixture), before);
}

struct CancelAfterWrite<'a>(&'a AtomicBool);

impl CopyHook for CancelAfterWrite<'_> {
    fn after_write(&mut self, _bytes: u64) -> Result<(), DeviceError> {
        self.0.store(true, Ordering::Relaxed);
        Ok(())
    }
}

#[test]
fn interruption_after_first_write_requires_recovery_and_preserves_witnesses() {
    let fixture = setup();
    let before = protected_hashes(&fixture);
    let cancel = AtomicBool::new(false);
    let mut hook = CancelAfterWrite(&cancel);
    assert!(matches!(
        install_virtual_with_hook(
            &fixture.request,
            &fixture.inventory,
            &fixture.image,
            &fixture.plan,
            "vm-a",
            &cancel,
            &mut hook
        ),
        Err(InstallError::Incomplete {
            recovery: "restart_from_original_image",
            ..
        })
    ));
    assert_eq!(protected_hashes(&fixture), before);
}
