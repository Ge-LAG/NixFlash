use crate::{Device, DeviceError, Eligibility, Inventory, ProtectionReason, WritePlan};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::Path;

pub fn evaluate_device(device: &Device, image_size: u64) -> Eligibility {
    let mut reasons = Vec::new();
    for (condition, reason) in [
        (device.system, ProtectionReason::SystemDisk),
        (device.source, ProtectionReason::SourceDisk),
        (device.internal, ProtectionReason::Internal),
        (device.mounted, ProtectionReason::Mounted),
        (device.active, ProtectionReason::Active),
        (device.read_only, ProtectionReason::ReadOnly),
        (device.ambiguous, ProtectionReason::AmbiguousIdentity),
        (device.raid, ProtectionReason::RaidMember),
        (device.encrypted, ProtectionReason::EncryptedMember),
        (
            device.identity.size_bytes < image_size,
            ProtectionReason::TooSmall,
        ),
        (
            device.kind != crate::DeviceKind::VirtualFile,
            ProtectionReason::Unsupported,
        ),
    ] {
        if condition {
            reasons.push(reason);
        }
    }
    Eligibility {
        device_id: device.identity.id.clone(),
        eligible: reasons.is_empty(),
        reasons,
    }
}

fn hash_image(path: &Path) -> Result<(u64, String), DeviceError> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(DeviceError::InvalidTarget);
    }
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 131072];
    let mut size = 0u64;
    loop {
        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                hasher.update(&buffer[..count]);
                size += count as u64;
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        }
    }
    Ok((size, hex::encode(hasher.finalize())))
}

fn digest(parts: &[&[u8]]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part.len().to_le_bytes());
        hasher.update(part);
    }
    hex::encode(hasher.finalize())
}

fn plan_digest(plan: &WritePlan) -> String {
    digest(&[
        plan.plan_id.as_bytes(),
        plan.image_sha256.as_bytes(),
        &plan.image_size_bytes.to_le_bytes(),
        plan.device.id.as_bytes(),
        &plan.device.device_node.to_le_bytes(),
        &plan.device.inode.to_le_bytes(),
        &plan.device.generation.to_le_bytes(),
        &plan.inventory_generation.to_le_bytes(),
    ])
}

pub fn create_plan(
    inventory: &Inventory,
    device_id: &str,
    image_path: &Path,
    expected_sha256: &str,
) -> Result<WritePlan, DeviceError> {
    let (size, actual_sha256) = hash_image(image_path)?;
    if actual_sha256 != expected_sha256 {
        return Err(DeviceError::ImageChanged);
    }
    let device = inventory
        .devices
        .iter()
        .find(|device| device.identity.id == device_id)
        .ok_or(DeviceError::InvalidTarget)?;
    let eligibility = evaluate_device(device, size);
    if !eligibility.eligible {
        return Err(DeviceError::Protected(eligibility.reasons));
    }
    let mut plan = WritePlan {
        plan_id: String::new(),
        image_sha256: actual_sha256,
        image_size_bytes: size,
        device: device.identity.clone(),
        inventory_generation: inventory.generation,
        confirmation_token: None,
    };
    plan.plan_id = plan_digest(&plan)[..32].to_string();
    Ok(plan)
}

pub fn confirmation_phrase(plan: &WritePlan) -> String {
    format!("EFFACER {}", plan.plan_id)
}

pub fn confirm_plan(plan: &mut WritePlan, phrase: &str) -> Result<String, DeviceError> {
    if phrase != confirmation_phrase(plan) {
        return Err(DeviceError::ConfirmationExpired);
    }
    let token = digest(&[plan_digest(plan).as_bytes(), phrase.as_bytes()]);
    plan.confirmation_token = Some(token.clone());
    Ok(token)
}

pub fn invalidate_plan(plan: &mut WritePlan) {
    plan.confirmation_token = None;
}

pub fn validate_plan(
    plan: &WritePlan,
    inventory: &Inventory,
    image_path: &Path,
    token: &str,
) -> Result<(), DeviceError> {
    let expected = plan
        .confirmation_token
        .as_deref()
        .ok_or(DeviceError::ConfirmationExpired)?;
    if expected != token
        || token
            != digest(&[
                plan_digest(plan).as_bytes(),
                confirmation_phrase(plan).as_bytes(),
            ])
    {
        return Err(DeviceError::ConfirmationExpired);
    }
    if plan.inventory_generation != inventory.generation {
        return Err(DeviceError::IdentityChanged);
    }
    let device = inventory
        .devices
        .iter()
        .find(|device| device.identity.id == plan.device.id)
        .ok_or(DeviceError::IdentityChanged)?;
    if device.identity != plan.device {
        return Err(DeviceError::IdentityChanged);
    }
    let (size, sha256) = hash_image(image_path)?;
    if size != plan.image_size_bytes || sha256 != plan.image_sha256 {
        return Err(DeviceError::ImageChanged);
    }
    let eligibility = evaluate_device(device, size);
    if !eligibility.eligible {
        return Err(DeviceError::Protected(eligibility.reasons));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::{DeviceIdentity, DeviceKind};
    use std::path::PathBuf;

    pub(crate) fn hash_for_test(path: &Path) -> (u64, String) {
        hash_image(path).unwrap()
    }

    pub(crate) fn device(id: &str, size: u64) -> Device {
        Device {
            identity: DeviceIdentity {
                id: id.into(),
                path: PathBuf::from(format!("/virtual/{}", id)),
                model: "Virtual".into(),
                serial: Some(id.into()),
                size_bytes: size,
                device_node: 1,
                inode: if id == "a" { 10 } else { 11 },
                generation: 1,
            },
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
        }
    }

    #[test]
    fn identical_capacity_devices_remain_distinct() {
        let inventory = Inventory {
            generation: 1,
            devices: vec![device("a", 4096), device("b", 4096)],
        };
        assert_ne!(
            inventory.devices[0].identity.inode,
            inventory.devices[1].identity.inode
        );
        assert!(evaluate_device(&inventory.devices[0], 4096).eligible);
    }

    #[test]
    fn every_protection_is_explained() {
        let mut target = device("a", 10);
        target.mounted = true;
        target.raid = true;
        let eligibility = evaluate_device(&target, 11);
        assert!(!eligibility.eligible);
        assert!(eligibility.reasons.contains(&ProtectionReason::Mounted));
        assert!(eligibility.reasons.contains(&ProtectionReason::RaidMember));
        assert!(eligibility.reasons.contains(&ProtectionReason::TooSmall));
    }
}
