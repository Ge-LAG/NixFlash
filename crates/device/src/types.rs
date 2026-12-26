use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceIdentity {
    pub id: String,
    #[serde(skip)]
    pub path: PathBuf,
    pub model: String,
    pub serial: Option<String>,
    pub size_bytes: u64,
    pub device_node: u64,
    pub inode: u64,
    pub generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceKind {
    VirtualFile,
    Usb,
    Sd,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Device {
    pub identity: DeviceIdentity,
    pub kind: DeviceKind,
    pub removable: bool,
    pub internal: bool,
    pub mounted: bool,
    pub read_only: bool,
    pub active: bool,
    pub ambiguous: bool,
    pub raid: bool,
    pub encrypted: bool,
    pub system: bool,
    pub source: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Inventory {
    pub generation: u64,
    pub devices: Vec<Device>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtectionReason {
    SystemDisk,
    SourceDisk,
    Internal,
    Mounted,
    Active,
    ReadOnly,
    AmbiguousIdentity,
    RaidMember,
    EncryptedMember,
    TooSmall,
    ImageChanged,
    ConfirmationExpired,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Eligibility {
    pub device_id: String,
    pub eligible: bool,
    pub reasons: Vec<ProtectionReason>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WritePlan {
    pub plan_id: String,
    pub image_sha256: String,
    pub image_size_bytes: u64,
    pub device: DeviceIdentity,
    pub inventory_generation: u64,
    pub confirmation_token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CopyReport {
    pub plan_id: String,
    pub bytes_written: u64,
    pub bytes_verified: u64,
    pub sha256: String,
    pub synchronized: bool,
    pub read_back: bool,
}
