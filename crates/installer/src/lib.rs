use nixflash_core::ImageManifest;
use nixflash_device::DeviceIdentity;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OfflineBundle {
    pub manifest: ImageManifest,
    pub components: Vec<String>,
    pub complete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstallRequest {
    pub bundle: OfflineBundle,
    pub target: DeviceIdentity,
    pub boot_device_id: String,
    pub witness_device_ids: Vec<String>,
    pub confirmation_token: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallReport {
    pub target_device_id: String,
    pub image_sha256: String,
    pub bytes_written: u64,
    pub read_back: bool,
    pub reboot_observed: bool,
}
