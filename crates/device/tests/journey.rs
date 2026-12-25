use nixflash_device::{
    confirm_plan, confirmation_phrase, create_plan, flash_virtual, inspect_virtual, validate_plan,
    DeviceError, Inventory, InventoryProvider, SyntheticInventory, VirtualDisk,
};
use std::fs;
use std::sync::atomic::AtomicBool;

#[test]
fn virtual_journey_and_target_replacement() {
    let temp = tempfile::tempdir().unwrap();
    let image = temp.path().join("image.img");
    fs::write(&image, vec![7u8; 4096]).unwrap();
    let sha = {
        use sha2::{Digest, Sha256};
        hex::encode(Sha256::digest(fs::read(&image).unwrap()))
    };
    let disk_path = temp.path().join("disk.virtual");
    let disk = VirtualDisk::create(&disk_path, 8192).unwrap();
    let inventory = Inventory {
        generation: 3,
        devices: vec![disk.clone()],
    };
    let provider = SyntheticInventory::new(inventory.clone());
    let scanned = provider.scan(&[]).unwrap();
    let mut plan = create_plan(&scanned, &disk.identity.id, &image, &sha).unwrap();
    let phrase = confirmation_phrase(&plan);
    let token = confirm_plan(&mut plan, &phrase).unwrap();
    validate_plan(&plan, &scanned, &image, &token).unwrap();
    let report = flash_virtual(&plan, &token, &scanned, &image, &AtomicBool::new(false)).unwrap();
    assert!(report.synchronized && report.read_back);
    assert_eq!(
        inspect_virtual(&disk_path).unwrap().identity.size_bytes,
        8192
    );

    let mut changed = scanned.clone();
    changed.generation += 1;
    assert!(matches!(
        validate_plan(&plan, &changed, &image, &token),
        Err(DeviceError::IdentityChanged)
    ));
    fs::write(&image, vec![8u8; 4096]).unwrap();
    assert!(matches!(
        validate_plan(&plan, &scanned, &image, &token),
        Err(DeviceError::ImageChanged)
    ));
}
