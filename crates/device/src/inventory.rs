use crate::{Device, DeviceError, DeviceIdentity, DeviceKind, Inventory};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub trait InventoryProvider: Send + Sync {
    fn scan(&self, source_paths: &[PathBuf]) -> Result<Inventory, DeviceError>;
}

#[derive(Debug, Clone)]
pub struct SyntheticInventory {
    inner: Arc<Mutex<Inventory>>,
}

impl SyntheticInventory {
    pub fn new(inventory: Inventory) -> Self {
        Self {
            inner: Arc::new(Mutex::new(inventory)),
        }
    }

    pub fn replace(&self, inventory: Inventory) {
        let mut current = self.inner.lock().expect("inventory mutex");
        current.generation = current.generation.wrapping_add(1);
        current.devices = inventory.devices;
    }
}

impl InventoryProvider for SyntheticInventory {
    fn scan(&self, _source_paths: &[PathBuf]) -> Result<Inventory, DeviceError> {
        Ok(self.inner.lock().expect("inventory mutex").clone())
    }
}

#[cfg(unix)]
fn path_device(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let bytes = path.as_os_str().as_bytes();
    if bytes.contains(&0) {
        return None;
    }
    let cstring = std::ffi::CString::new(bytes).ok()?;
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    let result = unsafe { libc::stat(cstring.as_ptr(), &mut stat) };
    if result != 0 {
        return None;
    }
    Some((
        libc::major(stat.st_dev) as u64,
        libc::minor(stat.st_dev) as u64,
    ))
}

#[cfg(unix)]
fn read_trimmed(path: &Path) -> Option<String> {
    fs::read_to_string(path)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg(unix)]
pub fn scan_linux(source_paths: &[PathBuf]) -> Result<Inventory, DeviceError> {
    let mounts = fs::read_to_string("/proc/mounts").unwrap_or_default();
    let swaps = fs::read_to_string("/proc/swaps").unwrap_or_default();
    let mount_rows: Vec<Vec<&str>> = mounts
        .lines()
        .filter_map(|line| {
            let row: Vec<&str> = line.split_whitespace().collect();
            (row.len() >= 2).then_some(row)
        })
        .collect();
    let source_devices: Vec<(u64, u64)> = source_paths
        .iter()
        .filter_map(|path| path_device(path))
        .collect();
    let mut devices = Vec::new();
    for entry in fs::read_dir("/sys/block")? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        let base = entry.path();
        let dev = match read_trimmed(&base.join("dev")) {
            Some(value) => value,
            None => continue,
        };
        let mut parts = dev.split(':');
        let major = parts
            .next()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        let minor = parts
            .next()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        let sectors = read_trimmed(&base.join("size"))
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(0);
        let removable = read_trimmed(&base.join("removable")).as_deref() == Some("1");
        let read_only = read_trimmed(&base.join("ro")).as_deref() == Some("1");
        let device_path = PathBuf::from("/dev").join(&name);
        let metadata = fs::metadata(&device_path).ok();
        #[cfg(unix)]
        let (device_node, inode) = {
            use std::os::unix::fs::MetadataExt;
            metadata
                .as_ref()
                .map(|meta| (meta.rdev(), meta.ino()))
                .unwrap_or((0, 0))
        };
        #[cfg(not(unix))]
        let (device_node, inode) = (0, 0);
        let mounted = mount_rows.iter().any(|row| {
            row[0] == device_path.to_string_lossy()
                || row[0].starts_with(&format!("{}", device_path.display()))
        });
        let system = mount_rows.iter().any(|row| {
            row[1] == "/"
                && (row[0] == device_path.to_string_lossy()
                    || row[0].starts_with(&format!("{}", device_path.display())))
        });
        let source = source_devices.contains(&(major, minor));
        let active = swaps
            .lines()
            .any(|line| line.starts_with(&format!("{} ", device_path.display())))
            || ["holders", "slaves"].iter().any(|kind| {
                fs::read_dir(base.join(kind))
                    .map(|mut entries| entries.next().is_some())
                    .unwrap_or(false)
            });
        let raid = name.starts_with("md")
            || fs::read_dir(base.join("slaves"))
                .map(|mut entries| entries.next().is_some())
                .unwrap_or(false);
        let encrypted = name.starts_with("dm-") || name.contains("crypt");
        let serial = read_trimmed(&base.join("device/serial"));
        let model = read_trimmed(&base.join("device/model")).unwrap_or_else(|| name.clone());
        let kind = if name.starts_with("mmcblk") {
            DeviceKind::Sd
        } else if removable {
            DeviceKind::Usb
        } else {
            DeviceKind::Unknown
        };
        let generation = metadata
            .as_ref()
            .map(|meta| {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    (meta.mtime().max(0) as u64) ^ (meta.mtime_nsec().max(0) as u64)
                }
                #[cfg(not(unix))]
                {
                    0
                }
            })
            .unwrap_or(0);
        devices.push(Device {
            identity: DeviceIdentity {
                id: format!("linux-{}-{}-{}", major, minor, inode),
                path: device_path,
                model,
                serial: serial.clone(),
                size_bytes: sectors.saturating_mul(512),
                device_node,
                inode,
                generation,
            },
            kind,
            removable,
            internal: !removable,
            mounted,
            read_only,
            active,
            ambiguous: inode == 0 || (removable && serial.is_none()),
            raid,
            encrypted,
            system,
            source,
        });
    }
    devices.sort_by(|left, right| left.identity.id.cmp(&right.identity.id));
    let mut hasher = Sha256::new();
    for device in &devices {
        hasher.update(device.identity.id.as_bytes());
        hasher.update(device.identity.generation.to_le_bytes());
        hasher.update([
            device.mounted as u8,
            device.read_only as u8,
            device.active as u8,
        ]);
    }
    let digest = hasher.finalize();
    let generation = u64::from_le_bytes(digest[..8].try_into().expect("eight bytes"));
    Ok(Inventory {
        generation,
        devices,
    })
}

#[cfg(not(unix))]
pub fn scan_linux(_source_paths: &[PathBuf]) -> Result<Inventory, DeviceError> {
    Ok(Inventory {
        generation: 0,
        devices: Vec::new(),
    })
}
