//! Per-operation state shared by the terminal and native application. The
//! monitor never writes telemetry into a manifest, report or project file.
use crate::{
    activity::{Activity, SharedActivity},
    export::{export_image, verify_cancellable, ExportedImage},
    host::HostSampler,
    power::{self, EcoHold},
    validate_consent, BuildRequest, CoreError, ImageBuilder, NixBuilder,
};
pub use crate::{host::HostMetrics, power::Outcome};
use serde::Serialize;
use std::path::Path;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Preparing,
    Building,
    Exporting,
    Verifying,
}

#[derive(Debug, Clone, Serialize)]
pub struct BuildStatus {
    pub phase: Phase,
    pub elapsed_secs: u64,
    pub activity: Activity,
    pub host: HostMetrics,
    pub profile: Option<&'static str>,
    pub eco_requested: bool,
    pub eco_active: bool,
}

#[derive(Debug, Default)]
struct Sensors {
    sampler: HostSampler,
    last: Option<Instant>,
    host: HostMetrics,
    profile: Option<&'static str>,
}

// Capture fast transitions even when export and verification both finish
// between two samples. The worker persists them at the next observation.
#[derive(Debug, Default)]
struct StageLog {
    current: Option<&'static str>,
    pending: Vec<&'static str>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Stages(Arc<Mutex<StageLog>>);

impl Stages {
    pub(crate) fn push(&self, phase: &'static str) {
        let mut log = self.0.lock().unwrap_or_else(|e| e.into_inner());
        log.current = Some(phase);
        log.pending.push(phase);
    }

    pub(crate) fn observe(&self, downloading: bool) -> Vec<&'static str> {
        let mut log = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let current = log.current.unwrap_or("preparing");
        let mut phases = std::mem::take(&mut log.pending);
        // Downloading can temporarily replace a build in the activity display.
        // On the next quiet sample, return to the same precise build stage.
        if downloading && matches!(current, "building" | "imaging") {
            phases.push("downloading");
        } else if phases.is_empty() {
            phases.push(current);
        }
        phases
    }
}

#[derive(Debug)]
pub struct BuildMonitor {
    pub(crate) stages: Stages,
    start: Instant,
    phase: Mutex<Phase>,
    activity: SharedActivity,
    sensors: Mutex<Sensors>,
    eco: bool,
}

impl BuildMonitor {
    pub fn new(eco: bool) -> Self {
        Self {
            stages: Stages::default(),
            start: Instant::now(),
            phase: Mutex::new(Phase::Preparing),
            activity: SharedActivity::default(),
            sensors: Mutex::new(Sensors::default()),
            eco,
        }
    }

    pub fn elapsed_secs(&self) -> u64 {
        self.start.elapsed().as_secs()
    }

    // Only the polling thread touches sensors. An unavailable service cannot
    // stall Nix, pipe drainage, cancellation or UI event processing.
    pub fn snapshot(&self) -> BuildStatus {
        let mut sensors = self.sensors.lock().unwrap_or_else(|e| e.into_inner());
        if sensors
            .last
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(1))
        {
            sensors.host = sensors.sampler.sample();
            sensors.profile = power::profile();
            sensors.last = Some(Instant::now());
        }
        let phase = *self.phase.lock().unwrap_or_else(|e| e.into_inner());
        let mut activity = self
            .activity
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if phase != Phase::Building {
            activity.component = None;
            activity.building = 0;
            activity.downloading = 0;
        }
        BuildStatus {
            elapsed_secs: self.elapsed_secs(),
            phase,
            activity,
            host: sensors.host.clone(),
            profile: sensors.profile,
            eco_requested: self.eco,
            eco_active: sensors.profile == Some("power-saver"),
        }
    }

    fn set_phase(&self, phase: Phase) {
        *self.phase.lock().unwrap_or_else(|e| e.into_inner()) = phase;
    }

    /// Use a fresh monitor per job. Release any temporary hold before returning,
    /// including when Nix, the export or the independent read-back fails.
    pub fn run(
        &self,
        mut builder: NixBuilder,
        request: &BuildRequest,
        destination: &Path,
        cancel: &AtomicBool,
    ) -> Result<ExportedImage, CoreError> {
        validate_consent(&request.snapshot, &request.consent)?;
        if !request.snapshot.profiles.contains(&request.profile) {
            return Err(CoreError::ConsentRequired);
        }
        if cancel.load(Ordering::Acquire) {
            return Err(CoreError::Cancelled);
        }
        let _hold = if self.eco {
            Some(EcoHold::acquire().ok_or(CoreError::EcoUnavailable)?)
        } else {
            None
        };
        builder.stages = Some(self.stages.clone());
        self.set_phase(Phase::Building);
        let built = builder
            .with_activity(Arc::clone(&self.activity))
            .build(request, cancel)?;
        self.set_phase(Phase::Exporting);
        self.stages.push("exporting");
        let exported = export_image(&built, destination, cancel)?;
        self.set_phase(Phase::Verifying);
        self.stages.push("verifying");
        let verified = verify_cancellable(&exported.image_path, &exported.manifest_path, cancel)?;
        if verified != exported.manifest {
            return Err(CoreError::InvalidManifest);
        }
        if cancel.load(Ordering::Acquire) {
            return Err(CoreError::Cancelled);
        }
        Ok(exported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{inspect_project, project::tests::fixture, Consent};

    #[test]
    fn rejects_without_consent_before_eco_or_nix_and_checks_cancellation() {
        let (_project, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        let temp = tempfile::tempdir().unwrap();
        let mut request = BuildRequest {
            profile: snapshot.profiles[0].clone(),
            consent: Consent {
                accepted: false,
                source_revision: snapshot.revision.clone(),
                lock_sha256: snapshot.lock_sha256.clone(),
            },
            snapshot,
            workspace: temp.path().to_path_buf(),
        };
        let job = BuildMonitor::new(true);
        let run = |req: &BuildRequest, cancelled| {
            job.run(
                NixBuilder::default(),
                req,
                temp.path(),
                &AtomicBool::new(cancelled),
            )
        };
        assert!(matches!(
            run(&request, false),
            Err(CoreError::ConsentRequired)
        ));
        request.consent.accepted = true;
        assert!(matches!(run(&request, true), Err(CoreError::Cancelled)));
        assert_eq!(temp.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn samples_resume_the_exact_stage_after_a_download() {
        let stages = Stages::default();
        assert_eq!(stages.observe(false), ["preparing"]);
        stages.push("evaluating");
        stages.push("imaging");
        assert_eq!(stages.observe(false), ["evaluating", "imaging"]);
        assert_eq!(stages.observe(false), ["imaging"]);
        assert_eq!(stages.observe(true), ["downloading"]);
        assert_eq!(stages.observe(false), ["imaging"]);
        stages.push("exporting");
        stages.push("verifying");
        assert_eq!(stages.observe(true), ["exporting", "verifying"]);
        assert_eq!(stages.observe(false), ["verifying"]);
    }

    #[test]
    fn no_stale_component_or_invented_eco_after_build() {
        let job = BuildMonitor::new(true);
        job.sensors.lock().unwrap().last = Some(Instant::now());
        job.activity.lock().unwrap().component = Some("example".to_string());
        job.set_phase(Phase::Building);
        assert!(job.snapshot().activity.component.is_some());
        job.set_phase(Phase::Verifying);
        let status = job.snapshot();
        assert!(status.eco_requested && !status.eco_active);
        assert!(status.activity.component.is_none());
        let encoded = serde_json::to_value(&status).unwrap();
        assert_eq!(encoded["phase"], "verifying");
        assert!(encoded["host"]["temperature_c"].is_null());
        assert!(!encoded.to_string().contains("example"));
    }
}
