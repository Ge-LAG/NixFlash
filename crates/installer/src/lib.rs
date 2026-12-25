use nixflash_core::{Architecture, BuilderKind, ImageManifest, ProfileKind};
use nixflash_device::{
    flash_virtual_with_hook, inspect_virtual, validate_plan, CopyHook, Device, DeviceError,
    DeviceIdentity, DeviceKind, Inventory, NoHook, WritePlan,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use thiserror::Error;

pub const REQUIRED_COMPONENTS: [&str; 3] = ["uefi-boot", "nixos-system", "installer"];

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
    pub machine_id: String,
    pub confirmation_token: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstallReport {
    pub target_device_id: String,
    pub image_sha256: String,
    pub bytes_written: u64,
    pub read_back: bool,
    pub reboot_observed: bool,
    pub simulation: bool,
}

#[derive(Debug, Error)]
pub enum InstallError {
    #[error("bundle hors ligne incomplet")]
    BundleIncomplete,
    #[error("cible d’installation protégée ou non virtuelle")]
    ProtectedTarget,
    #[error("seconde confirmation absente ou périmée")]
    ConfirmationExpired,
    #[error("la machine cible a changé")]
    MachineChanged,
    #[error("la clé ou un disque témoin a changé")]
    WitnessChanged,
    #[error("installation incomplète — {recovery}")]
    Incomplete {
        recovery: &'static str,
        #[source]
        source: DeviceError,
    },
    #[error(transparent)]
    Device(#[from] DeviceError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub fn create_offline_bundle(
    manifest: &ImageManifest,
    available_components: &[String],
) -> OfflineBundle {
    let components: Vec<String> = REQUIRED_COMPONENTS
        .iter()
        .filter(|required| {
            available_components
                .iter()
                .any(|available| available == *required)
        })
        .map(|required| (*required).to_string())
        .collect();
    let complete = manifest.profile_kind == ProfileKind::Installer
        && manifest.builder == BuilderKind::Synthetic
        && manifest.architecture == Architecture::X86_64
        && manifest.size_bytes > 0
        && manifest.sha256.len() == 64
        && manifest.sha256.chars().all(|c| c.is_ascii_hexdigit())
        && components.len() == REQUIRED_COMPONENTS.len();
    OfflineBundle {
        manifest: manifest.clone(),
        components,
        complete,
    }
}

fn token_digest(request: &InstallRequest, plan: &WritePlan) -> String {
    let mut hasher = Sha256::new();
    for value in [
        request.machine_id.as_bytes(),
        request.target.id.as_bytes(),
        &request.target.device_node.to_le_bytes(),
        &request.target.inode.to_le_bytes(),
        &request.target.generation.to_le_bytes(),
        request.boot_device_id.as_bytes(),
        plan.plan_id.as_bytes(),
        plan.image_sha256.as_bytes(),
        &plan.image_size_bytes.to_le_bytes(),
    ] {
        hasher.update(value.len().to_le_bytes());
        hasher.update(value);
    }
    let mut witnesses = request.witness_device_ids.clone();
    witnesses.sort();
    for witness in witnesses {
        hasher.update(witness.len().to_le_bytes());
        hasher.update(witness.as_bytes());
    }
    hex::encode(hasher.finalize())
}

pub fn install_confirmation_phrase(request: &InstallRequest, plan: &WritePlan) -> String {
    format!("INSTALLER {} {}", request.target.id, plan.plan_id)
}

pub fn confirm_install(
    request: &mut InstallRequest,
    plan: &WritePlan,
    current_machine_id: &str,
    phrase: &str,
) -> Result<String, InstallError> {
    if request.machine_id != current_machine_id {
        return Err(InstallError::MachineChanged);
    }
    if request.target.id != plan.device.id
        || request.bundle.manifest.sha256 != plan.image_sha256
        || phrase != install_confirmation_phrase(request, plan)
    {
        return Err(InstallError::ConfirmationExpired);
    }
    let token = token_digest(request, plan);
    request.confirmation_token = Some(token.clone());
    Ok(token)
}

fn find_device<'a>(inventory: &'a Inventory, id: &str) -> Result<&'a Device, InstallError> {
    inventory
        .devices
        .iter()
        .find(|device| device.identity.id == id)
        .ok_or(InstallError::ProtectedTarget)
}

fn validate_request(
    request: &InstallRequest,
    inventory: &Inventory,
    plan: &WritePlan,
    current_machine_id: &str,
    image_path: &Path,
) -> Result<String, InstallError> {
    if !request.bundle.complete {
        return Err(InstallError::BundleIncomplete);
    }
    if request.machine_id != current_machine_id {
        return Err(InstallError::MachineChanged);
    }
    if request.target.id == request.boot_device_id
        || request.witness_device_ids.contains(&request.target.id)
        || request.target.id != plan.device.id
        || request.bundle.manifest.sha256 != plan.image_sha256
        || request.bundle.manifest.size_bytes != plan.image_size_bytes
    {
        return Err(InstallError::ProtectedTarget);
    }
    let target = find_device(inventory, &request.target.id)?;
    let boot = find_device(inventory, &request.boot_device_id)?;
    if target.kind != DeviceKind::VirtualFile
        || boot.kind != DeviceKind::VirtualFile
        || target.identity != request.target
        || target.identity != plan.device
    {
        return Err(InstallError::ProtectedTarget);
    }
    for witness in &request.witness_device_ids {
        if find_device(inventory, witness)?.kind != DeviceKind::VirtualFile {
            return Err(InstallError::ProtectedTarget);
        }
    }
    let first_token = plan
        .confirmation_token
        .clone()
        .ok_or(InstallError::ConfirmationExpired)?;
    validate_plan(plan, inventory, image_path, &first_token)?;
    let expected = token_digest(request, plan);
    if request.confirmation_token.as_deref() != Some(expected.as_str()) {
        return Err(InstallError::ConfirmationExpired);
    }
    Ok(first_token)
}

fn hash_file(path: &Path) -> Result<String, InstallError> {
    inspect_virtual(path)?;
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 131072];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => hasher.update(&buffer[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(hex::encode(hasher.finalize()))
}

fn protected_hashes(
    request: &InstallRequest,
    inventory: &Inventory,
) -> Result<BTreeMap<String, String>, InstallError> {
    let mut ids = vec![request.boot_device_id.clone()];
    ids.extend(request.witness_device_ids.iter().cloned());
    ids.sort();
    ids.dedup();
    let mut hashes = BTreeMap::new();
    for id in ids {
        let device = find_device(inventory, &id)?;
        hashes.insert(id, hash_file(&device.identity.path)?);
    }
    Ok(hashes)
}

pub fn install_virtual(
    request: &InstallRequest,
    inventory: &Inventory,
    image_path: &Path,
    plan: &WritePlan,
    current_machine_id: &str,
    cancel: &AtomicBool,
) -> Result<InstallReport, InstallError> {
    install_virtual_with_hook(
        request,
        inventory,
        image_path,
        plan,
        current_machine_id,
        cancel,
        &mut NoHook,
    )
}

pub fn install_virtual_with_hook(
    request: &InstallRequest,
    inventory: &Inventory,
    image_path: &Path,
    plan: &WritePlan,
    current_machine_id: &str,
    cancel: &AtomicBool,
    hook: &mut dyn CopyHook,
) -> Result<InstallReport, InstallError> {
    let first_token = validate_request(request, inventory, plan, current_machine_id, image_path)?;
    let before = protected_hashes(request, inventory)?;
    let result = flash_virtual_with_hook(plan, &first_token, inventory, image_path, cancel, hook);
    let after = protected_hashes(request, inventory)?;
    if before != after {
        return Err(InstallError::WitnessChanged);
    }
    let copied = result.map_err(|source| InstallError::Incomplete {
        recovery: "restart_from_original_image",
        source,
    })?;
    Ok(InstallReport {
        target_device_id: request.target.id.clone(),
        image_sha256: copied.sha256,
        bytes_written: copied.bytes_written,
        read_back: copied.read_back,
        reboot_observed: false,
        simulation: true,
    })
}
