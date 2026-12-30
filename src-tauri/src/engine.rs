use nixflash_core::monitor::{BuildMonitor, BuildStatus, Outcome};
use nixflash_core::{
    export_image, inspect_project, list_profiles, report_for_error, shareable_report,
    verify_export, Architecture, BuildRequest, BuilderKind, Consent, CoreError, DiagnosticReport,
    ImageBuilder, ImageManifest, NixBuilder, Profile, ProfileKind, ProjectSnapshot,
    SyntheticBuilder,
};
use nixflash_device::{
    confirm_plan, create_plan, evaluate_device, flash_virtual, inspect_virtual, Device,
    DeviceError, Eligibility, Inventory, VirtualDisk, WritePlan,
};
use nixflash_installer::{
    confirm_install, create_offline_bundle, install_virtual, InstallError, InstallReport,
    InstallRequest, OfflineBundle, REQUIRED_COMPONENTS,
};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum EngineError {
    #[error(transparent)]
    Core(#[from] CoreError),
    #[error(transparent)]
    Device(#[from] DeviceError),
    #[error(transparent)]
    Install(#[from] InstallError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("entrée invalide")]
    Input,
    #[error("Raspberry Pi Imager est indisponible")]
    ImagerUnavailable,
}

pub type EngineResult<T> = Result<T, EngineError>;

fn report(phase: &str, code: &str, action: &str) -> DiagnosticReport {
    shareable_report(phase, code, action, None, None).expect("diagnostic statique valide")
}

fn device_diagnostic(error: &DeviceError) -> DiagnosticReport {
    match error {
        DeviceError::IdentityChanged => report(
            "confirmation",
            "identity_changed",
            "reselect_target_and_confirm",
        ),
        DeviceError::ConfirmationExpired => report(
            "confirmation",
            "confirmation_expired",
            "reselect_target_and_confirm",
        ),
        DeviceError::Cancelled => report("write", "cancelled", "resume_with_new_operation"),
        DeviceError::Verification | DeviceError::ImageChanged => report(
            "verify",
            "verification_failed",
            "restart_from_original_image",
        ),
        DeviceError::Capacity => report(
            "plan",
            "target_too_small",
            "select_unprotected_virtual_target",
        ),
        _ => report(
            "plan",
            "protected_device",
            "select_unprotected_virtual_target",
        ),
    }
}

impl EngineError {
    pub fn diagnostic(&self) -> DiagnosticReport {
        match self {
            Self::ImagerUnavailable => report("export", "unsupported", "resume_with_new_operation"),
            Self::Core(error) => report_for_error(error),
            Self::Device(error) => device_diagnostic(error),
            Self::Install(error) => match error {
                InstallError::BundleIncomplete => report(
                    "install",
                    "bundle_incomplete",
                    "provide_complete_offline_bundle",
                ),
                InstallError::ConfirmationExpired => report(
                    "confirmation",
                    "confirmation_expired",
                    "reselect_target_and_confirm",
                ),
                InstallError::MachineChanged => report(
                    "confirmation",
                    "identity_changed",
                    "reselect_target_and_confirm",
                ),
                InstallError::Incomplete { .. } | InstallError::WitnessChanged => {
                    report("install", "install_failed", "restart_from_original_image")
                }
                InstallError::Device(error) => device_diagnostic(error),
                _ => report(
                    "install",
                    "protected_device",
                    "select_unprotected_virtual_target",
                ),
            },
            Self::Io(_) | Self::Input => {
                report("inspection", "invalid_project", "select_valid_project")
            }
        }
    }
}

#[derive(Debug, Clone)]
struct StoredImage {
    manifest: ImageManifest,
    image_path: PathBuf,
    manifest_path: PathBuf,
    system_root: Option<PathBuf>,
}

#[derive(Debug, Default)]
struct State {
    images: HashMap<String, StoredImage>,
    devices: Vec<Device>,
    plans: HashMap<String, WritePlan>,
    aliases: HashMap<String, String>,
    generation: u64,
}

#[derive(Debug, Serialize)]
pub struct DeviceInventory {
    pub generation: u64,
    pub devices: Vec<Device>,
    pub eligibility: Vec<Eligibility>,
    pub aliases: HashMap<String, String>,
}

#[derive(Debug, Serialize)]
pub struct ExportLocation {
    pub image_path: PathBuf,
    pub manifest_path: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub system_root: Option<PathBuf>,
}

#[derive(Debug, Clone, Copy)]
pub struct InstallCommand<'a> {
    pub manifest_sha256: &'a str,
    pub target_id: &'a str,
    pub boot_id: &'a str,
    pub plan_id: &'a str,
    pub flash_phrase: &'a str,
    pub install_phrase: &'a str,
    pub machine_id: &'a str,
}

#[derive(Debug)]
pub struct Engine {
    root: PathBuf,
    state: Mutex<State>,
    build_job: JobSlot,
    monitor: Mutex<Option<Arc<BuildMonitor>>>,
}

type JobSlot = Arc<Mutex<Option<Arc<AtomicBool>>>>;

// Reserve before enqueueing blocking work. A cancellation sent while the
// worker is waiting must reach this job only, never the next one.
pub(crate) struct BuildLease {
    slot: JobSlot,
    cancel: Arc<AtomicBool>,
}

impl Drop for BuildLease {
    fn drop(&mut self) {
        self.slot.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct BuildOptions {
    pub eco: bool,
    pub notify: bool,
    pub incremental: bool,
}

impl BuildOptions {
    pub(crate) fn check_profile(&self, profile: &Profile, synthetic: bool) -> EngineResult<()> {
        if self.incremental {
            let id = &profile.id;
            let sd = format!("nixosConfigurations.{id}.config.system.build.sdImage");
            let target = &profile.target_attribute;
            let package = "packages.aarch64-linux.";
            if synthetic
                || profile.kind != ProfileKind::SdCard
                || profile.architecture != Architecture::Aarch64
                || id.is_empty()
                || id.len() > 64
                || id.starts_with('-')
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                || !(target.starts_with(package) || target == &sd)
            {
                return Err(EngineError::Input);
            }
        }
        Ok(())
    }
}

struct ActiveMonitor<'a>(&'a Mutex<Option<Arc<BuildMonitor>>>);

impl Drop for ActiveMonitor<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

impl Engine {
    pub fn new(root: PathBuf) -> EngineResult<Self> {
        fs::create_dir_all(&root)?;
        let metadata = fs::symlink_metadata(&root)?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err(EngineError::Input);
        }
        Ok(Self {
            root: root.canonicalize()?,
            state: Mutex::new(State::default()),
            build_job: JobSlot::default(),
            monitor: Mutex::new(None),
        })
    }

    pub fn inspect_project(&self, path: &Path) -> EngineResult<ProjectSnapshot> {
        Ok(inspect_project(path)?)
    }

    pub fn list_profiles(
        &self,
        path: &Path,
        revision: &str,
        lock_sha256: &str,
        accepted: bool,
    ) -> EngineResult<Vec<Profile>> {
        let consent = Consent {
            source_revision: revision.into(),
            lock_sha256: lock_sha256.into(),
            accepted,
        };
        Ok(list_profiles(path, &consent)?)
    }

    pub(crate) fn reserve_build(&self) -> EngineResult<BuildLease> {
        let mut slot = self.build_job.lock().map_err(|_| EngineError::Input)?;
        if slot.is_some() {
            return Err(EngineError::Input);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *slot = Some(Arc::clone(&cancel));
        Ok(BuildLease {
            slot: Arc::clone(&self.build_job),
            cancel,
        })
    }

    pub fn cancel_build(&self) -> bool {
        let active = self.build_job.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(cancel) = active.as_ref() {
            cancel.store(true, Ordering::Release);
            return true;
        }
        false
    }

    pub fn build_status(&self) -> Option<BuildStatus> {
        let current = self.monitor.lock().ok()?.clone()?;
        let snapshot = current.snapshot();
        // A slow sensor read must never surface a previous task's result.
        let active = self.monitor.lock().ok()?;
        Arc::ptr_eq(active.as_ref()?, &current).then_some(snapshot)
    }

    pub fn build_export(
        &self,
        project: &Path,
        profile_id: &str,
        revision: &str,
        lock_sha256: &str,
        accepted: bool,
        synthetic: bool,
    ) -> EngineResult<ImageManifest> {
        self.build_reserved(
            self.reserve_build()?,
            project,
            profile_id,
            Consent {
                source_revision: revision.into(),
                lock_sha256: lock_sha256.into(),
                accepted,
            },
            synthetic,
            BuildOptions::default(),
        )
    }

    pub(crate) fn build_reserved(
        &self,
        job: BuildLease,
        project: &Path,
        profile_id: &str,
        consent: Consent,
        synthetic: bool,
        options: BuildOptions,
    ) -> EngineResult<ImageManifest> {
        // One cancellable job per window. Do not hold the image registry lock
        // while Nix runs, decompresses or hashes a multi-gigabyte image.
        let cancel = job.cancel.as_ref();
        if cancel.load(Ordering::Acquire) {
            return Err(CoreError::Cancelled.into());
        }
        let snapshot = inspect_project(project)?;
        nixflash_core::validate_consent(&snapshot, &consent)?;
        let profile = snapshot
            .profiles
            .iter()
            .find(|profile| profile.id == profile_id)
            .ok_or(EngineError::Input)?
            .clone();
        options.check_profile(&profile, synthetic)?;
        let mut private = tempfile::Builder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            private.permissions(fs::Permissions::from_mode(0o700));
        }
        let workspace = private.tempdir_in(&self.root)?;
        let output = private.prefix("export-").tempdir_in(&self.root)?;
        let request = BuildRequest {
            snapshot,
            profile,
            consent,
            workspace: workspace.path().to_path_buf(),
        };
        let exported = if synthetic {
            let built = SyntheticBuilder::default().build(&request, cancel)?;
            let exported = export_image(&built, output.path(), cancel)?;
            if verify_export(&exported.image_path, &exported.manifest_path)? != exported.manifest {
                return Err(CoreError::InvalidManifest.into());
            }
            exported
        } else {
            let monitor = Arc::new(BuildMonitor::new(options.eco));
            *self.monitor.lock().map_err(|_| EngineError::Input)? = Some(Arc::clone(&monitor));
            let _active = ActiveMonitor(&self.monitor);
            let mut builder = NixBuilder::default();
            if options.incremental {
                builder = builder.with_system_root(output.path().to_owned());
            }
            let result = monitor.run(builder, &request, output.path(), cancel);
            if options.notify {
                match &result {
                    Err(CoreError::Cancelled) => {
                        Outcome::Cancelled.notify();
                    }
                    Err(_) => {
                        Outcome::Failed.notify();
                    }
                    Ok(_) => {}
                }
            }
            result?
        };
        if cancel.load(Ordering::Acquire) {
            if !synthetic && options.notify {
                Outcome::Cancelled.notify();
            }
            return Err(CoreError::Cancelled.into());
        }
        let manifest = exported.manifest;
        let directory = output.keep();
        let stored = StoredImage {
            manifest: manifest.clone(),
            image_path: exported.image_path,
            manifest_path: exported.manifest_path,
            system_root: options
                .incremental
                .then(|| directory.join(format!("gc-{profile_id}/system"))),
        };
        self.state
            .lock()
            .expect("engine mutex")
            .images
            .insert(manifest.sha256.clone(), stored);
        if !synthetic && options.notify {
            Outcome::Verified.notify();
        }
        Ok(manifest)
    }

    fn ensure_locked(&self, state: &mut State) -> EngineResult<()> {
        if !state.devices.is_empty() {
            return Ok(());
        }
        let directory = self.root.join("virtual-devices");
        fs::create_dir_all(&directory)?;
        for (name, active, source) in [
            ("virtual-a", false, false),
            ("virtual-b", false, false),
            ("boot-key", true, false),
            ("witness-disk", false, true),
        ] {
            let path = directory.join(format!("{}.virtual", name));
            if !path.exists() {
                VirtualDisk::create(&path, 16 * 1024 * 1024)?;
            }
            let mut device = inspect_virtual(&path)?;
            state
                .aliases
                .insert(name.into(), device.identity.id.clone());
            device.active = active;
            device.source = source;
            state.devices.push(device);
        }
        state.generation += 1;
        Ok(())
    }

    fn refresh_locked(&self, state: &mut State) -> EngineResult<()> {
        let previous = state.devices.clone();
        let mut refreshed = Vec::new();
        let mut changed = false;
        for old in &previous {
            let mut device = inspect_virtual(&old.identity.path)?;
            device.active = old.active;
            device.source = old.source;
            changed |= device.identity != old.identity;
            refreshed.push(device);
        }
        if changed {
            state.generation += 1;
        }
        state.devices = refreshed;
        Ok(())
    }

    fn inventory_locked(&self, state: &State) -> Inventory {
        Inventory {
            generation: state.generation,
            devices: state.devices.clone(),
        }
    }

    fn payload_locked(&self, state: &State) -> DeviceInventory {
        DeviceInventory {
            generation: state.generation,
            devices: state.devices.clone(),
            eligibility: state
                .devices
                .iter()
                .map(|device| evaluate_device(device, 0))
                .collect(),
            aliases: state.aliases.clone(),
        }
    }

    pub fn list_devices(&self) -> EngineResult<DeviceInventory> {
        let mut state = self.state.lock().expect("engine mutex");
        self.ensure_locked(&mut state)?;
        self.refresh_locked(&mut state)?;
        Ok(self.payload_locked(&state))
    }

    fn resolve_locked(state: &State, id: &str) -> String {
        state
            .aliases
            .get(id)
            .cloned()
            .unwrap_or_else(|| id.to_string())
    }

    pub fn create_write_plan(
        &self,
        device_id: &str,
        manifest_sha256: &str,
    ) -> EngineResult<WritePlan> {
        let mut state = self.state.lock().expect("engine mutex");
        self.ensure_locked(&mut state)?;
        self.refresh_locked(&mut state)?;
        let image = state
            .images
            .get(manifest_sha256)
            .cloned()
            .ok_or(EngineError::Input)?;
        let device_id = Self::resolve_locked(&state, device_id);
        let inventory = self.inventory_locked(&state);
        let plan = create_plan(
            &inventory,
            &device_id,
            &image.image_path,
            &image.manifest.sha256,
        )?;
        state.plans.insert(plan.plan_id.clone(), plan.clone());
        Ok(plan)
    }

    pub fn confirm_write_plan(&self, plan_id: &str, phrase: &str) -> EngineResult<WritePlan> {
        let mut state = self.state.lock().expect("engine mutex");
        let plan = state.plans.get_mut(plan_id).ok_or(EngineError::Input)?;
        confirm_plan(plan, phrase)?;
        Ok(plan.clone())
    }

    pub fn flash(&self, plan_id: &str, phrase: &str) -> EngineResult<nixflash_device::CopyReport> {
        let mut state = self.state.lock().expect("engine mutex");
        self.ensure_locked(&mut state)?;
        self.refresh_locked(&mut state)?;
        let mut plan = state
            .plans
            .get(plan_id)
            .cloned()
            .ok_or(EngineError::Input)?;
        let image = state
            .images
            .get(&plan.image_sha256)
            .cloned()
            .ok_or(EngineError::Input)?;
        let token = confirm_plan(&mut plan, phrase)?;
        let inventory = self.inventory_locked(&state);
        let report = flash_virtual(
            &plan,
            &token,
            &inventory,
            &image.image_path,
            &AtomicBool::new(false),
        )?;
        state.plans.insert(plan_id.into(), plan);
        Ok(report)
    }

    pub fn create_bundle(&self, manifest_sha256: &str) -> EngineResult<OfflineBundle> {
        let state = self.state.lock().expect("engine mutex");
        let image = state
            .images
            .get(manifest_sha256)
            .ok_or(EngineError::Input)?;
        let available: Vec<String> = REQUIRED_COMPONENTS
            .iter()
            .map(|component| (*component).to_string())
            .collect();
        Ok(create_offline_bundle(&image.manifest, &available))
    }

    pub fn install(&self, command: InstallCommand<'_>) -> EngineResult<InstallReport> {
        let InstallCommand {
            manifest_sha256,
            target_id,
            boot_id,
            plan_id,
            flash_phrase,
            install_phrase,
            machine_id,
        } = command;
        let mut state = self.state.lock().expect("engine mutex");
        self.ensure_locked(&mut state)?;
        self.refresh_locked(&mut state)?;
        let mut plan = state
            .plans
            .get(plan_id)
            .cloned()
            .ok_or(EngineError::Input)?;
        let target_id = Self::resolve_locked(&state, target_id);
        let boot_id = Self::resolve_locked(&state, boot_id);
        let witness_id = Self::resolve_locked(&state, "witness-disk");
        if plan.device.id != target_id || plan.image_sha256 != manifest_sha256 {
            return Err(EngineError::Input);
        }
        confirm_plan(&mut plan, flash_phrase)?;
        let image = state
            .images
            .get(manifest_sha256)
            .cloned()
            .ok_or(EngineError::Input)?;
        let available: Vec<String> = REQUIRED_COMPONENTS
            .iter()
            .map(|component| (*component).to_string())
            .collect();
        let bundle = create_offline_bundle(&image.manifest, &available);
        let mut request = InstallRequest {
            bundle,
            target: plan.device.clone(),
            boot_device_id: boot_id,
            witness_device_ids: vec![witness_id],
            machine_id: machine_id.into(),
            confirmation_token: None,
        };
        confirm_install(&mut request, &plan, machine_id, install_phrase)?;
        let inventory = self.inventory_locked(&state);
        Ok(install_virtual(
            &request,
            &inventory,
            &image.image_path,
            &plan,
            machine_id,
            &AtomicBool::new(false),
        )?)
    }

    pub fn export_location(&self, manifest_sha256: &str) -> EngineResult<ExportLocation> {
        let state = self.state.lock().expect("engine mutex");
        let image = state
            .images
            .get(manifest_sha256)
            .ok_or(EngineError::Input)?;
        Ok(ExportLocation {
            image_path: image.image_path.clone(),
            manifest_path: image.manifest_path.clone(),
            system_root: image.system_root.clone(),
        })
    }

    pub fn verify_stored(&self, manifest_sha256: &str) -> EngineResult<ImageManifest> {
        let image = self
            .state
            .lock()
            .expect("engine mutex")
            .images
            .get(manifest_sha256)
            .cloned()
            .ok_or(EngineError::Input)?;
        let checked = verify_export(&image.image_path, &image.manifest_path)?;
        if checked != image.manifest {
            return Err(CoreError::InvalidManifest.into());
        }
        Ok(checked)
    }

    pub fn imager_catalog(&self, manifest_sha256: &str) -> EngineResult<PathBuf> {
        let image = self
            .state
            .lock()
            .expect("engine mutex")
            .images
            .get(manifest_sha256)
            .cloned()
            .ok_or(EngineError::Input)?;
        if image.manifest.builder != BuilderKind::Nix
            || image.manifest.profile_kind != ProfileKind::SdCard
            || image.manifest.architecture != Architecture::Aarch64
            || image.image_path.canonicalize()? != image.image_path
            || image.manifest_path.canonicalize()? != image.manifest_path
        {
            return Err(CoreError::InvalidManifest.into());
        }
        Ok(nixflash_core::imager::prepare_catalog(
            &image.image_path,
            &image.manifest_path,
            &image.manifest,
        )?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incremental_requires_a_supported_system_target_not_a_board_name() {
        let options = BuildOptions {
            incremental: true,
            ..BuildOptions::default()
        };
        let mut pi = Profile {
            id: "pi5-hdmi".into(),
            name: "test".into(),
            description: String::new(),
            kind: ProfileKind::SdCard,
            architecture: Architecture::Aarch64,
            encoding: nixflash_core::ImageEncoding::Zstd,
            target_attribute: "packages.aarch64-linux.sd-hdmi".into(),
        };
        assert!(!BuildOptions::default().incremental);
        assert!(options.check_profile(&pi, false).is_ok());
        assert!(options.check_profile(&pi, true).is_err());
        pi.id = "pi5".into();
        pi.target_attribute = "nixosConfigurations.pi5.config.system.build.sdImage".into();
        assert!(options.check_profile(&pi, false).is_ok());
        pi.architecture = Architecture::X86_64;
        assert!(options.check_profile(&pi, false).is_err());
        pi.architecture = Architecture::Aarch64;
        pi.kind = ProfileKind::Installer;
        assert!(options.check_profile(&pi, false).is_err());
        pi.kind = ProfileKind::SdCard;
        pi.id = "pi5-other".into();
        assert!(options.check_profile(&pi, false).is_err());
        pi.target_attribute = "packages.aarch64-linux.sd".into();
        pi.id = "office_screen".into();
        assert!(options.check_profile(&pi, false).is_ok());
        pi.id = "nested.profile".into();
        assert!(options.check_profile(&pi, false).is_err());
    }

    #[test]
    fn cancellation_survives_queueing_but_not_the_end_of_a_job() {
        let tmp = tempfile::tempdir().unwrap();
        let engine = Engine::new(tmp.path().to_owned()).unwrap();
        assert!(!engine.cancel_build());
        let reserved = engine.reserve_build().unwrap();
        assert!(engine.reserve_build().is_err());
        assert!(engine.cancel_build());
        let result = engine.build_reserved(
            reserved,
            tmp.path(),
            "sample",
            Consent {
                source_revision: String::new(),
                lock_sha256: String::new(),
                accepted: false,
            },
            false,
            BuildOptions::default(),
        );
        assert!(matches!(
            result,
            Err(EngineError::Core(CoreError::Cancelled))
        ));
        let next = engine.reserve_build().unwrap();
        assert!(!next.cancel.load(Ordering::Acquire));
        assert!(engine.build_status().is_none());
    }
}
