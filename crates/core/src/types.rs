use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const MANIFEST_FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Architecture {
    X86_64,
    Aarch64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProfileKind {
    SdCard,
    Installer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImageEncoding {
    Raw,
    Zstd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BuilderKind {
    Nix,
    Synthetic,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub architecture: Architecture,
    pub kind: ProfileKind,
    pub encoding: ImageEncoding,
    pub target_attribute: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectSnapshot {
    #[serde(skip)]
    pub root: PathBuf,
    pub name: String,
    pub revision: String,
    pub lock_sha256: String,
    pub dirty: bool,
    pub has_flake: bool,
    pub has_lock: bool,
    pub profiles: Vec<Profile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuiltImage {
    #[serde(skip)]
    pub path: PathBuf,
    pub profile: Profile,
    pub source_revision: String,
    pub lock_sha256: String,
    pub builder: BuilderKind,
    pub nix_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageManifest {
    pub format_version: u32,
    pub profile_id: String,
    pub profile_name: String,
    pub profile_kind: ProfileKind,
    pub architecture: Architecture,
    pub encoding: ImageEncoding,
    pub target_attribute: String,
    pub source_revision: String,
    pub lock_sha256: String,
    pub builder: BuilderKind,
    pub nix_version: Option<String>,
    pub size_bytes: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiagnosticReport {
    pub phase: String,
    pub code: String,
    pub action: String,
    pub architecture: Option<Architecture>,
    pub target_attribute: Option<String>,
}
