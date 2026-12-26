use crate::plan::validate_plan;
use crate::{CopyReport, Device, DeviceError, DeviceIdentity, DeviceKind, Inventory, WritePlan};
use fs2::FileExt;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub const HEADER_SIZE: u64 = 4096;
const MAGIC: &[u8] = b"NIXFLASH-VIRTUAL-DISK
";

#[derive(Debug, Clone)]
pub struct VirtualDisk;

impl VirtualDisk {
    pub fn create(path: &Path, capacity: u64) -> Result<Device, DeviceError> {
        if capacity < HEADER_SIZE {
            return Err(DeviceError::Capacity);
        }
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(path)?;
        file.set_len(
            capacity
                .checked_add(HEADER_SIZE)
                .ok_or(DeviceError::Capacity)?,
        )?;
        file.write_all(MAGIC)?;
        file.sync_all()?;
        drop(file);
        inspect_virtual(path)
    }
}

#[cfg(unix)]
fn identity(path: &Path, metadata: &fs::Metadata, size_bytes: u64) -> DeviceIdentity {
    use std::os::unix::fs::MetadataExt;
    let inode = metadata.ino();
    let device_node = metadata.dev();
    let generation =
        (metadata.mtime().max(0) as u64) ^ (metadata.mtime_nsec().max(0) as u64) ^ size_bytes;
    DeviceIdentity {
        id: format!("virtual-{}-{}", device_node, inode),
        path: path.to_path_buf(),
        model: "Disque virtuel NixFlash".into(),
        serial: Some(format!("virtual-{}", inode)),
        size_bytes,
        device_node,
        inode,
        generation,
    }
}

#[cfg(not(unix))]
fn identity(path: &Path, _metadata: &fs::Metadata, size_bytes: u64) -> DeviceIdentity {
    DeviceIdentity {
        id: "virtual-unknown".into(),
        path: path.to_path_buf(),
        model: "Disque virtuel NixFlash".into(),
        serial: None,
        size_bytes,
        device_node: 0,
        inode: 0,
        generation: 0,
    }
}

fn device_from_file(path: &Path, file: &File) -> Result<Device, DeviceError> {
    let metadata = file.metadata()?;
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&metadata) != 1 {
        return Err(DeviceError::InvalidTarget);
    }
    if !metadata.is_file() || metadata.len() < HEADER_SIZE + MAGIC.len() as u64 {
        return Err(DeviceError::InvalidTarget);
    }
    let mut clone = file.try_clone()?;
    clone.seek(SeekFrom::Start(0))?;
    let mut magic = vec![0u8; MAGIC.len()];
    clone.read_exact(&mut magic)?;
    if magic != MAGIC {
        return Err(DeviceError::InvalidTarget);
    }
    let size_bytes = metadata.len() - HEADER_SIZE;
    Ok(Device {
        identity: identity(path, &metadata, size_bytes),
        kind: DeviceKind::VirtualFile,
        removable: true,
        internal: false,
        mounted: false,
        read_only: false,
        active: false,
        ambiguous: false,
        raid: false,
        encrypted: false,
        system: false,
        source: false,
    })
}

pub fn inspect_virtual(path: &Path) -> Result<Device, DeviceError> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(DeviceError::InvalidTarget);
    }
    let file = open_target(path, false)?;
    device_from_file(path, &file)
}

fn open_target(path: &Path, write: bool) -> Result<File, DeviceError> {
    let mut options = OpenOptions::new();
    options.read(true).write(write);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    Ok(options.open(path)?)
}

pub trait CopyHook {
    fn after_write(&mut self, _bytes: u64) -> Result<(), DeviceError> {
        Ok(())
    }
    fn before_sync(&mut self) -> Result<(), DeviceError> {
        Ok(())
    }
    fn after_sync(&mut self, _file: &File) -> Result<(), DeviceError> {
        Ok(())
    }
}

#[derive(Debug, Default)]
pub struct NoHook;
impl CopyHook for NoHook {}

#[cfg(unix)]
fn same_open_file(path: &Path, file: &File, expected_len: u64) -> Result<(), DeviceError> {
    use std::os::unix::fs::MetadataExt;
    let path_metadata = fs::symlink_metadata(path)?;
    let file_metadata = file.metadata()?;
    if path_metadata.file_type().is_symlink()
        || !path_metadata.is_file()
        || path_metadata.dev() != file_metadata.dev()
        || file_metadata.nlink() != 1
        || path_metadata.ino() != file_metadata.ino()
        || path_metadata.len() != expected_len
        || file_metadata.len() != expected_len
    {
        return Err(DeviceError::IdentityChanged);
    }
    Ok(())
}

#[cfg(not(unix))]
fn same_open_file(_path: &Path, _file: &File, _expected_len: u64) -> Result<(), DeviceError> {
    Ok(())
}

fn flash_with_hook(
    plan: &WritePlan,
    token: &str,
    inventory: &Inventory,
    image_path: &Path,
    cancel: &AtomicBool,
    hook: &mut dyn CopyHook,
) -> Result<CopyReport, DeviceError> {
    validate_plan(plan, inventory, image_path, token)?;
    let path = plan.device.path.clone();
    let path_metadata = fs::symlink_metadata(&path)?;
    if path_metadata.file_type().is_symlink() || !path_metadata.is_file() {
        return Err(DeviceError::InvalidTarget);
    }
    let mut file = open_target(&path, true)?;
    file.try_lock_exclusive().map_err(|error| {
        if error.kind() == std::io::ErrorKind::WouldBlock {
            DeviceError::Locked
        } else {
            DeviceError::Io(error)
        }
    })?;
    let expected_len = plan
        .device
        .size_bytes
        .checked_add(HEADER_SIZE)
        .ok_or(DeviceError::Capacity)?;
    same_open_file(&path, &file, expected_len)?;
    let device = device_from_file(&path, &file)?;
    if device.identity != plan.device {
        return Err(DeviceError::IdentityChanged);
    }
    let mut image = File::open(image_path)?;
    file.seek(SeekFrom::Start(HEADER_SIZE))?;
    let mut buffer = [0u8; 131072];
    let mut written = 0u64;
    let mut write_hasher = Sha256::new();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(DeviceError::Cancelled);
        }
        let count = match image.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        };
        let mut offset = 0;
        while offset < count {
            if cancel.load(Ordering::Relaxed) {
                return Err(DeviceError::Cancelled);
            }
            match file.write(&buffer[offset..count]) {
                Ok(0) => return Err(DeviceError::Verification),
                Ok(size) => {
                    offset += size;
                    written += size as u64;
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error.into()),
            }
        }
        write_hasher.update(&buffer[..count]);
        hook.after_write(written)?;
        same_open_file(&path, &file, expected_len)?;
    }
    if written != plan.image_size_bytes
        || hex::encode(write_hasher.clone().finalize()) != plan.image_sha256
    {
        return Err(DeviceError::ImageChanged);
    }
    hook.before_sync()?;
    file.sync_all().map_err(|_| DeviceError::Verification)?;
    hook.after_sync(&file)?;
    file.seek(SeekFrom::Start(HEADER_SIZE))?;
    let mut remaining = plan.image_size_bytes;
    let mut verified = 0u64;
    let mut read_hasher = Sha256::new();
    while remaining > 0 {
        if cancel.load(Ordering::Relaxed) {
            return Err(DeviceError::Cancelled);
        }
        let requested = remaining.min(buffer.len() as u64) as usize;
        let count = match file.read(&mut buffer[..requested]) {
            Ok(0) => return Err(DeviceError::Verification),
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        };
        read_hasher.update(&buffer[..count]);
        verified += count as u64;
        remaining -= count as u64;
    }
    let read_sha256 = hex::encode(read_hasher.finalize());
    if verified != plan.image_size_bytes || read_sha256 != plan.image_sha256 {
        return Err(DeviceError::Verification);
    }
    Ok(CopyReport {
        plan_id: plan.plan_id.clone(),
        bytes_written: written,
        bytes_verified: verified,
        sha256: read_sha256,
        synchronized: true,
        read_back: true,
    })
}

pub fn flash_virtual(
    plan: &WritePlan,
    token: &str,
    inventory: &Inventory,
    image_path: &Path,
    cancel: &AtomicBool,
) -> Result<CopyReport, DeviceError> {
    flash_virtual_with_hook(plan, token, inventory, image_path, cancel, &mut NoHook)
}

pub fn flash_virtual_with_hook(
    plan: &WritePlan,
    token: &str,
    inventory: &Inventory,
    image_path: &Path,
    cancel: &AtomicBool,
    hook: &mut dyn CopyHook,
) -> Result<CopyReport, DeviceError> {
    flash_with_hook(plan, token, inventory, image_path, cancel, hook)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{confirm_plan, confirmation_phrase, create_plan};
    use std::io::{Read, Seek};
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;

    struct Corrupt;
    impl CopyHook for Corrupt {
        fn after_sync(&mut self, file: &File) -> Result<(), DeviceError> {
            #[cfg(unix)]
            {
                use std::os::unix::fs::FileExt;
                file.write_at(&[255], HEADER_SIZE)?;
            }
            Ok(())
        }
    }

    struct CancelAfterWrite<'a>(&'a AtomicBool);
    impl CopyHook for CancelAfterWrite<'_> {
        fn after_write(&mut self, _bytes: u64) -> Result<(), DeviceError> {
            self.0.store(true, Ordering::Relaxed);
            Ok(())
        }
    }

    fn setup(
        size: u64,
        capacity: u64,
    ) -> (
        tempfile::TempDir,
        PathBuf,
        Device,
        Inventory,
        WritePlan,
        String,
    ) {
        let temp = tempfile::tempdir().unwrap();
        let image = temp.path().join("image.img");
        fs::write(&image, vec![42u8; size as usize]).unwrap();
        let (image_size, sha) = crate::plan::tests::hash_for_test(&image);
        let disk_path = temp.path().join("disk.nixflash");
        VirtualDisk::create(&disk_path, capacity).unwrap();
        let mut raw = OpenOptions::new().write(true).open(&disk_path).unwrap();
        raw.seek(SeekFrom::Start(HEADER_SIZE)).unwrap();
        raw.write_all(&vec![0xA5; capacity as usize]).unwrap();
        raw.sync_all().unwrap();
        drop(raw);
        let disk = inspect_virtual(&disk_path).unwrap();
        let inventory = Inventory {
            generation: 1,
            devices: vec![disk.clone()],
        };
        let plan = create_plan(&inventory, &disk.identity.id, &image, &sha).unwrap();
        assert_eq!(plan.image_size_bytes, image_size);
        let mut confirmed = plan.clone();
        let token = confirm_plan(&mut confirmed, &confirmation_phrase(&plan)).unwrap();
        (temp, image, disk, inventory, confirmed, token)
    }

    #[test]
    fn copy_readback_and_canary_succeed() {
        let (_temp, image, disk, inventory, plan, token) = setup(8192, 16384);
        let report =
            flash_virtual(&plan, &token, &inventory, &image, &AtomicBool::new(false)).unwrap();
        assert!(report.read_back);
        assert_eq!(report.bytes_verified, 8192);
        let mut file = File::open(&disk.identity.path).unwrap();
        file.seek(SeekFrom::Start(HEADER_SIZE + 8192)).unwrap();
        let mut canary = [0u8; 1];
        file.read_exact(&mut canary).unwrap();
        assert_eq!(canary, [0xA5]);
    }

    #[test]
    fn one_changed_byte_fails_readback() {
        let (_temp, image, _disk, inventory, plan, token) = setup(8192, 16384);
        assert!(matches!(
            flash_with_hook(
                &plan,
                &token,
                &inventory,
                &image,
                &AtomicBool::new(false),
                &mut Corrupt
            ),
            Err(DeviceError::Verification)
        ));
    }

    #[test]
    fn cancellation_after_first_write_is_not_success() {
        let (_temp, image, _disk, inventory, plan, token) = setup(8192, 16384);
        let cancel = AtomicBool::new(false);
        assert!(matches!(
            flash_with_hook(
                &plan,
                &token,
                &inventory,
                &image,
                &cancel,
                &mut CancelAfterWrite(&cancel)
            ),
            Err(DeviceError::Cancelled)
        ));
    }

    struct ReplaceTarget {
        target: PathBuf,
        backup: PathBuf,
        replacement: PathBuf,
    }

    impl CopyHook for ReplaceTarget {
        fn after_write(&mut self, _bytes: u64) -> Result<(), DeviceError> {
            fs::rename(&self.target, &self.backup)?;
            fs::copy(&self.replacement, &self.target)?;
            Ok(())
        }
    }

    struct TruncateTarget(PathBuf);

    impl CopyHook for TruncateTarget {
        fn after_write(&mut self, _bytes: u64) -> Result<(), DeviceError> {
            OpenOptions::new()
                .write(true)
                .open(&self.0)?
                .set_len(HEADER_SIZE)?;
            Ok(())
        }
    }

    #[test]
    fn replacement_during_copy_preserves_the_new_target() {
        let (temp, image, disk, inventory, plan, token) = setup(8192, 16384);
        let replacement = temp.path().join("replacement.virtual");
        VirtualDisk::create(&replacement, 16384).unwrap();
        let original = fs::read(&replacement).unwrap();
        let mut hook = ReplaceTarget {
            target: disk.identity.path.clone(),
            backup: temp.path().join("backup.virtual"),
            replacement: replacement.clone(),
        };
        assert!(matches!(
            flash_with_hook(
                &plan,
                &token,
                &inventory,
                &image,
                &AtomicBool::new(false),
                &mut hook
            ),
            Err(DeviceError::IdentityChanged)
        ));
        assert_eq!(fs::read(&replacement).unwrap(), original);
        assert_eq!(fs::read(&disk.identity.path).unwrap(), original);
    }

    #[test]
    fn truncation_during_copy_invalidates_identity() {
        let (_temp, image, disk, inventory, plan, token) = setup(8192, 16384);
        let mut hook = TruncateTarget(disk.identity.path.clone());
        assert!(matches!(
            flash_with_hook(
                &plan,
                &token,
                &inventory,
                &image,
                &AtomicBool::new(false),
                &mut hook
            ),
            Err(DeviceError::IdentityChanged)
        ));
    }

    #[test]
    fn concurrent_lock_blocks_then_release_allows_retry() {
        let (_temp, image, disk, inventory, plan, token) = setup(8192, 16384);
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&disk.identity.path)
            .unwrap();
        fs2::FileExt::try_lock_exclusive(&lock).unwrap();
        assert!(matches!(
            flash_virtual(&plan, &token, &inventory, &image, &AtomicBool::new(false)),
            Err(DeviceError::Locked)
        ));
        drop(lock);
        assert!(flash_virtual(&plan, &token, &inventory, &image, &AtomicBool::new(false)).is_ok());
    }

    #[test]
    fn too_small_virtual_disk_is_refused_before_writing() {
        let temp = tempfile::tempdir().unwrap();
        let image = temp.path().join("image.img");
        fs::write(&image, vec![1u8; 8192]).unwrap();
        let (_, sha) = crate::plan::tests::hash_for_test(&image);
        let path = temp.path().join("small.virtual");
        let disk = VirtualDisk::create(&path, HEADER_SIZE).unwrap();
        let inventory = Inventory {
            generation: 1,
            devices: vec![disk.clone()],
        };
        assert!(matches!(
            create_plan(&inventory, &disk.identity.id, &image, &sha),
            Err(DeviceError::Protected(reasons)) if reasons.contains(&crate::ProtectionReason::TooSmall)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn hard_link_to_virtual_disk_is_refused() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("target.virtual");
        VirtualDisk::create(&target, 8192).unwrap();
        fs::hard_link(&target, temp.path().join("duplicate")).unwrap();
        assert!(matches!(
            inspect_virtual(&target),
            Err(DeviceError::InvalidTarget)
        ));
    }

    #[cfg(unix)]
    #[test]
    fn symbolic_link_to_virtual_disk_is_refused() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("target.virtual");
        let link = temp.path().join("link.virtual");
        VirtualDisk::create(&target, 8192).unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        assert!(matches!(
            inspect_virtual(&link),
            Err(DeviceError::InvalidTarget)
        ));
    }

    #[test]
    fn arbitrary_regular_file_is_not_a_virtual_disk() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("important.txt");
        fs::write(&path, b"do not erase").unwrap();
        assert!(matches!(
            inspect_virtual(&path),
            Err(DeviceError::InvalidTarget)
        ));
    }
}
