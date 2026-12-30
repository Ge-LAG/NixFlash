use crate::activity::{SharedActivity, Tracker};
use crate::project::{freeze_project, verify_unchanged, TOOL_PATH};
use crate::{
    validate_consent, BuilderKind, BuiltImage, Consent, CoreError, ImageEncoding, Profile,
    ProfileKind, ProjectSnapshot,
};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct BuildRequest {
    pub snapshot: ProjectSnapshot,
    pub profile: Profile,
    pub consent: Consent,
    pub workspace: PathBuf,
}

impl BuildRequest {
    /// Optional convention for SD profiles. A dotted name would select
    /// nested attributes instead of the agreed configuration.
    pub fn system_attribute(&self) -> Result<String, CoreError> {
        self.validate()?;
        if self.profile.kind != ProfileKind::SdCard {
            return Err(CoreError::InvalidProject(
                "profil SD requis pour le mode incrémental".into(),
            ));
        }
        let id = &self.profile.id;
        if id.is_empty()
            || id.len() > 64
            || id.starts_with('-')
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(CoreError::InvalidProject(
                "profil sans point ni tiret initial requis pour le mode incrémental".into(),
            ));
        }
        Ok(format!(
            "nixosConfigurations.{id}.config.system.build.toplevel"
        ))
    }

    fn validate(&self) -> Result<(), CoreError> {
        validate_consent(&self.snapshot, &self.consent)?;
        if !self.snapshot.profiles.contains(&self.profile) {
            return Err(CoreError::ConsentRequired);
        }
        Ok(())
    }
}

pub trait ImageBuilder: Send + Sync {
    fn build(&self, request: &BuildRequest, cancel: &AtomicBool) -> Result<BuiltImage, CoreError>;
}

#[derive(Debug, Clone)]
pub struct NixBuilder {
    pub(crate) stages: Option<crate::monitor::Stages>,
    program: PathBuf,
    activity: Option<SharedActivity>,
    system_root: Option<PathBuf>,
}

impl Default for NixBuilder {
    fn default() -> Self {
        Self {
            program: PathBuf::from("nix"),
            activity: None,
            stages: None,
            system_root: None,
        }
    }
}

impl NixBuilder {
    pub fn with_program(program: PathBuf) -> Self {
        Self {
            program,
            activity: None,
            stages: None,
            system_root: None,
        }
    }

    fn stage(&self, phase: &'static str) {
        if let Some(stages) = &self.stages {
            stages.push(phase);
        }
    }

    pub(crate) fn incremental(&self) -> bool {
        self.system_root.is_some()
    }

    /// Use a separate activity snapshot for each concurrent build.
    pub fn with_activity(mut self, activity: SharedActivity) -> Self {
        self.activity = Some(activity);
        self
    }

    fn command(&self, home: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command
            .env_clear()
            .env("PATH", TOOL_PATH)
            .env("HOME", home)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("NIX_CONFIG", "accept-flake-config = false");
        if Path::new("/etc/ssl/certs/ca-certificates.crt").is_file() {
            command.env("SSL_CERT_FILE", "/etc/ssl/certs/ca-certificates.crt");
        }
        command
    }

    fn version(&self, home: &Path, cancel: &AtomicBool) -> Result<String, CoreError> {
        let (status, stdout, _) =
            run_cancellable(self.command(home).arg("--version"), cancel, None)?;
        let version = String::from_utf8_lossy(&stdout);
        let version = version.trim();
        if !status.success()
            || !version.starts_with("nix ")
            || version.len() > 128
            || version.contains(char::is_control)
        {
            return Err(CoreError::BuilderUnavailable(
                "nix --version a échoué".into(),
            ));
        }
        Ok(version.to_owned())
    }
}

#[derive(Debug, Deserialize)]
struct NixResult {
    outputs: BTreeMap<String, serde_json::Value>,
}

fn single_output(json: &[u8]) -> Result<PathBuf, CoreError> {
    let results: Vec<NixResult> =
        serde_json::from_slice(json).map_err(|_| CoreError::Nix("réponse JSON invalide".into()))?;
    let [result] = results.as_slice() else {
        return Err(CoreError::AmbiguousOutput);
    };
    if result.outputs.len() != 1 {
        return Err(CoreError::AmbiguousOutput);
    }
    let output = result
        .outputs
        .values()
        .next()
        .and_then(serde_json::Value::as_str)
        .map(Path::new)
        .ok_or(CoreError::AmbiguousOutput)?;
    if !output.is_absolute() || output.canonicalize()? != output {
        return Err(CoreError::AmbiguousOutput);
    }
    Ok(output.to_owned())
}

fn resolve_image(
    json: &[u8],
    kind: ProfileKind,
    encoding: ImageEncoding,
) -> Result<PathBuf, CoreError> {
    let output = single_output(json)?;
    let metadata = fs::symlink_metadata(&output)?;
    let image = if metadata.is_file() {
        output
    } else if metadata.is_dir() {
        // Inspect only the declared NixOS output subdirectory. Never recurse
        // into nix-support/ or follow a link to a different store object.
        let directory = output.join(match kind {
            ProfileKind::SdCard => "sd-image",
            ProfileKind::Installer => "iso",
        });
        if !fs::symlink_metadata(&directory).is_ok_and(|m| m.is_dir()) {
            return Err(CoreError::AmbiguousOutput);
        }
        let mut candidate = None;
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            if !entry.file_type()?.is_file() {
                return Err(CoreError::AmbiguousOutput);
            }
            let name = entry.file_name();
            let name = name.to_str().ok_or(CoreError::AmbiguousOutput)?;
            let uncompressed = name.strip_suffix(".zst").unwrap_or(name);
            if (uncompressed.ends_with(".img") || uncompressed.ends_with(".iso"))
                && candidate.replace(entry.path()).is_some()
            {
                return Err(CoreError::AmbiguousOutput);
            }
        }
        candidate.ok_or(CoreError::AmbiguousOutput)?
    } else {
        return Err(CoreError::AmbiguousOutput);
    };
    let suffix = match (kind, encoding) {
        (ProfileKind::SdCard, ImageEncoding::Raw) => ".img",
        (ProfileKind::SdCard, ImageEncoding::Zstd) => ".img.zst",
        (ProfileKind::Installer, ImageEncoding::Raw) => ".iso",
        (ProfileKind::Installer, ImageEncoding::Zstd) => return Err(CoreError::AmbiguousOutput),
    };
    if !image
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.ends_with(suffix))
    {
        return Err(CoreError::AmbiguousOutput);
    }
    if kind == ProfileKind::Installer {
        crate::iso::check(&crate::export::regular_file(&image)?)?;
    }
    Ok(image)
}

// Keep only the tail of stderr. Always drain both pipes, including after
// overflow, to avoid blocking a builder that emits a long dependency log.
fn diagnostic_tail(mut reader: impl Read, activity: Option<SharedActivity>) -> io::Result<Vec<u8>> {
    const LIMIT: usize = 32 * 1024;
    let mut tracker = activity.map(Tracker::new);
    let mut tail = Vec::with_capacity(LIMIT);
    let mut buffer = [0; 8192];
    loop {
        let len = match reader.read(&mut buffer) {
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if len == 0 {
            return Ok(tail);
        }
        if let Some(tracker) = &mut tracker {
            tracker.feed(&buffer[..len]);
        }
        tail.drain(..(tail.len() + len).saturating_sub(LIMIT));
        tail.extend_from_slice(&buffer[..len]);
    }
}

fn build_failure(code: Option<i32>, stderr: &[u8]) -> CoreError {
    // stderr can include arbitrary project data, file contents and tokens.
    let stderr = String::from_utf8_lossy(stderr);
    let detail = if stderr.contains("aarch64-linux") && stderr.contains("is required") {
        "vérifier le constructeur ARM64 ou l’émulation"
    } else if stderr.contains("No space left on device") {
        "espace disque insuffisant"
    } else if stderr.contains("lock file") || stderr.contains("flake.lock") {
        "vérifier le verrou de la flake"
    } else if stderr.contains("does not provide attribute") {
        "vérifier l’attribut du profil"
    } else if stderr.contains("unable to download") {
        "vérifier la connexion et les caches Nix"
    } else {
        "vérifier la configuration et le constructeur Nix"
    };
    CoreError::Nix(format!("code {} — {detail}", code.unwrap_or(-1)))
}

fn run_cancellable(
    command: &mut Command,
    cancel: &AtomicBool,
    activity: Option<SharedActivity>,
) -> Result<(std::process::ExitStatus, Vec<u8>, Vec<u8>), CoreError> {
    if cancel.load(Ordering::Relaxed) {
        return Err(CoreError::Cancelled);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                CoreError::BuilderUnavailable("exécutable introuvable".into())
            } else {
                CoreError::Io(error)
            }
        })?;
    let mut stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");
    const MAX_JSON: u64 = 1024 * 1024;
    let out_thread = thread::spawn(move || {
        let mut data = Vec::new();
        stdout.by_ref().take(MAX_JSON + 1).read_to_end(&mut data)?;
        io::copy(&mut stdout, &mut io::sink())?;
        Ok::<_, io::Error>(data)
    });
    let err_thread = thread::spawn(move || diagnostic_tail(stderr, activity));
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(CoreError::Cancelled);
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        thread::sleep(Duration::from_millis(40));
    };
    let stdout = out_thread
        .join()
        .map_err(|_| CoreError::Nix("lecture stdout impossible".into()))??;
    let stderr = err_thread
        .join()
        .map_err(|_| CoreError::Nix("lecture stderr impossible".into()))??;
    if stdout.len() as u64 > MAX_JSON {
        return Err(CoreError::Nix("sortie Nix trop volumineuse".into()));
    }
    Ok((status, stdout, stderr))
}

/// Advisory counters only. A missing or truncated header is never a zero.
#[derive(Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct BuildPlan {
    pub derivations_to_build: Option<u64>,
    pub paths_to_fetch: Option<u64>,
    /// Rounded transfer estimate supplied by Nix. Never the unpacked volume.
    pub download_bytes: Option<u64>,
    pub local_outputs_of_two: Option<usize>,
}

fn transfer_bytes(header: &str) -> Option<u64> {
    let count = header
        .split_once(" fetched (")?
        .1
        .split_once(" download")?
        .0;
    let (n, unit) = count.split_once(' ')?;
    let factor = match unit {
        "B" | "bytes" => 1,
        "KiB" => 1024,
        "MiB" => 1024 * 1024,
        "GiB" => 1024 * 1024 * 1024,
        _ => return None,
    };
    let bytes = n.parse::<f64>().ok()? * f64::from(factor);
    (0.0..u64::MAX as f64)
        .contains(&bytes)
        .then(|| bytes.round() as u64)
}

impl BuildPlan {
    fn parse(stdout: &[u8], stderr: &[u8]) -> Result<Self, CoreError> {
        let mut plan = Self::default();
        for line in String::from_utf8_lossy(stderr).lines() {
            if line == "this derivation will be built:" {
                plan.derivations_to_build = Some(1);
            } else if line.starts_with("this path will be fetched (") {
                plan.paths_to_fetch = Some(1);
                plan.download_bytes = transfer_bytes(line);
            } else if let Some((number, detail)) =
                line.strip_prefix("these ").and_then(|s| s.split_once(' '))
            {
                if detail == "derivations will be built:" {
                    plan.derivations_to_build = number.parse().ok();
                } else if detail.starts_with("paths will be fetched (") {
                    plan.paths_to_fetch = number.parse().ok();
                    plan.download_bytes = transfer_bytes(line);
                }
            }
        }
        // Older versions can omit JSON in dry-run mode. Paths are only a
        // local presence check, never proof that the daemon validated them.
        if !stdout.is_empty() {
            let results: Vec<NixResult> = serde_json::from_slice(stdout)
                .map_err(|_| CoreError::Nix("plan JSON invalide".into()))?;
            if results.len() == 2 {
                let paths: Option<Vec<_>> = results
                    .iter()
                    .map(|r| {
                        if r.outputs.len() != 1 {
                            return None;
                        }
                        let path = Path::new(r.outputs.get("out")?.as_str()?);
                        let local = path.parent() == Some(Path::new("/nix/store"));
                        (local && path.file_name().is_some()).then_some(path)
                    })
                    .collect();
                plan.local_outputs_of_two =
                    paths.map(|paths| paths.iter().filter(|p| p.exists()).count());
            }
        }
        Ok(plan)
    }
}

impl NixBuilder {
    /// Pin only the NixOS system closure, in this job's private export.
    /// The caller owns the directory and discards it if verification fails.
    pub fn with_system_root(mut self, export: PathBuf) -> Self {
        self.system_root = Some(export);
        self
    }

    fn prepare(
        &self,
        request: &BuildRequest,
        cancel: &AtomicBool,
    ) -> Result<(PathBuf, String), CoreError> {
        request.validate()?;
        if request.profile.kind == ProfileKind::Installer
            && (!request.profile.is_pc_installer() || self.incremental())
        {
            return Err(CoreError::InvalidProject(
                "profil ISO x86_64 brut requis, sans racine système SD".into(),
            ));
        }
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        let workspace = fs::symlink_metadata(&request.workspace)?;
        if !workspace.is_dir() || workspace.file_type().is_symlink() {
            return Err(CoreError::InvalidProject(
                "espace de travail privé requis".into(),
            ));
        }
        let workspace = request.workspace.canonicalize()?;
        let home = workspace.join("home");
        fs::create_dir(&home)?;
        freeze_project(
            &request.snapshot,
            &request.consent,
            &workspace.join("source"),
        )?;
        let version = self.version(&home, cancel)?;
        Ok((workspace, version))
    }

    fn build_command(&self, workspace: &Path, track: bool) -> Command {
        let mut command = self.command(&workspace.join("home"));
        if track && self.activity.is_some() {
            command.args(["--log-format", "internal-json"]);
        }
        command.current_dir(workspace.join("source")).args([
            "--extra-experimental-features",
            "nix-command",
            "--extra-experimental-features",
            "flakes",
            "build",
            "--json",
            "--no-update-lock-file",
            "--no-write-lock-file",
            "--option",
            "accept-flake-config",
            "false",
        ]);
        command
    }

    fn realise(
        &self,
        workspace: &Path,
        target: &str,
        link: &Path,
        cancel: &AtomicBool,
    ) -> Result<Vec<u8>, CoreError> {
        let mut command = self.build_command(workspace, true);
        command
            .arg("--out-link")
            .arg(link)
            .arg(format!("path:.#{target}"));
        let (status, stdout, stderr) =
            run_cancellable(&mut command, cancel, self.activity.clone())?;
        if !status.success() {
            return Err(build_failure(status.code(), &stderr));
        }
        Ok(stdout)
    }

    /// The dry run uses the same committed tree, lock and targets as the build.
    /// A plan requires a fresh workspace. Never export raw evaluation logs.
    pub fn plan(
        &self,
        request: &BuildRequest,
        cancel: &AtomicBool,
    ) -> Result<BuildPlan, CoreError> {
        // An installation ISO is self-contained. Its project may not even
        // have a nixosConfigurations entry until the target is installed.
        let system = match request.profile.kind {
            ProfileKind::SdCard => Some(request.system_attribute()?),
            ProfileKind::Installer => None,
        };
        self.plan_targets(request, cancel, system)
    }

    /// Preview only the declared image. No matching nixosConfigurations
    /// output is needed unless the user opts in to system protection.
    pub fn plan_image(
        &self,
        request: &BuildRequest,
        cancel: &AtomicBool,
    ) -> Result<BuildPlan, CoreError> {
        self.plan_targets(request, cancel, None)
    }

    fn plan_targets(
        &self,
        request: &BuildRequest,
        cancel: &AtomicBool,
        system: Option<String>,
    ) -> Result<BuildPlan, CoreError> {
        let (workspace, _) = self.prepare(request, cancel)?;
        let mut command = self.build_command(&workspace, false);
        command.args(["--dry-run", "--no-link"]).args([
            "--option",
            "allow-import-from-derivation",
            "false",
        ]);
        if let Some(target) = system {
            command.arg(format!("path:.#{target}"));
        }
        command.arg(format!("path:.#{}", request.profile.target_attribute));
        let (status, stdout, stderr) = run_cancellable(&mut command, cancel, None)?;
        if !status.success() {
            return Err(build_failure(status.code(), &stderr));
        }
        verify_unchanged(&request.snapshot)?;
        BuildPlan::parse(&stdout, &stderr)
    }

    fn pin_system(
        &self,
        request: &BuildRequest,
        workspace: &Path,
        export: &Path,
        cancel: &AtomicBool,
    ) -> Result<(), CoreError> {
        let target = request.system_attribute()?;
        if !fs::symlink_metadata(export)?.is_dir()
            || export.canonicalize()?.starts_with(&request.snapshot.root)
        {
            return Err(CoreError::InvalidProject(
                "dossier d’export hors du projet requis".into(),
            ));
        }
        let directory = export
            .canonicalize()?
            .join(format!("gc-{}", request.profile.id));
        fs::create_dir(&directory)?;
        let link = directory.join("system");
        self.stage("building");
        let json = self.realise(workspace, &target, &link, cancel)?;
        self.stage("protecting");
        let path = single_output(&json)?;
        if !path.is_dir() || fs::read_link(link)? != path {
            return Err(CoreError::AmbiguousOutput);
        }
        verify_unchanged(&request.snapshot)
    }
}

impl ImageBuilder for NixBuilder {
    fn build(&self, request: &BuildRequest, cancel: &AtomicBool) -> Result<BuiltImage, CoreError> {
        let (workspace, nix_version) = self.prepare(request, cancel)?;
        self.stage("evaluating");
        let out = workspace.join("out");
        fs::create_dir(&out)?;
        if let Some(export) = &self.system_root {
            self.pin_system(request, &workspace, export, cancel)?;
        }
        self.stage("imaging");
        let stdout = self.realise(
            &workspace,
            &request.profile.target_attribute,
            &out.join("image"),
            cancel,
        )?;
        verify_unchanged(&request.snapshot)?;
        Ok(BuiltImage {
            path: resolve_image(&stdout, request.profile.kind, request.profile.encoding)?,
            profile: request.profile.clone(),
            source_revision: request.snapshot.revision.clone(),
            lock_sha256: request.snapshot.lock_sha256.clone(),
            builder: BuilderKind::Nix,
            nix_version: Some(nix_version),
        })
    }
}

#[derive(Debug, Clone)]
pub struct SyntheticBuilder {
    pub size_bytes: u64,
}

impl Default for SyntheticBuilder {
    fn default() -> Self {
        Self {
            size_bytes: 1024 * 1024,
        }
    }
}

impl ImageBuilder for SyntheticBuilder {
    fn build(&self, request: &BuildRequest, cancel: &AtomicBool) -> Result<BuiltImage, CoreError> {
        request.validate()?;
        if cancel.load(Ordering::Relaxed) || self.size_bytes < 4096 {
            return Err(if cancel.load(Ordering::Relaxed) {
                CoreError::Cancelled
            } else {
                CoreError::InvalidProject("image synthétique trop petite".into())
            });
        }
        let workspace = fs::symlink_metadata(&request.workspace)?;
        if !workspace.is_dir() || workspace.file_type().is_symlink() {
            return Err(CoreError::InvalidProject(
                "espace de travail privé requis".into(),
            ));
        }
        verify_unchanged(&request.snapshot)?;
        let header = format!(
            "NIXFLASH SYNTHETIC IMAGE — NOT BOOTABLE\nprofile={}\nrevision={}\nlock={}\n",
            request.profile.id, request.snapshot.revision, request.snapshot.lock_sha256
        );
        let mut data = vec![0u8; self.size_bytes as usize];
        data[..header.len()].copy_from_slice(header.as_bytes());
        for (index, byte) in data.iter_mut().enumerate().skip(header.len()) {
            *byte = ((index * 31 + request.profile.id.len()) % 251) as u8;
        }
        let extension = match request.profile.encoding {
            ImageEncoding::Raw => "img",
            ImageEncoding::Zstd => "img.zst",
        };
        let path = request.workspace.join(format!("synthetic.{}", extension));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        use std::io::Write;
        match request.profile.encoding {
            ImageEncoding::Raw => file.write_all(&data)?,
            ImageEncoding::Zstd => {
                let encoded = zstd::stream::encode_all(&data[..], 3)?;
                file.write_all(&encoded)?;
            }
        }
        file.sync_all()?;
        Ok(BuiltImage {
            path,
            profile: request.profile.clone(),
            source_revision: request.snapshot.revision.clone(),
            lock_sha256: request.snapshot.lock_sha256.clone(),
            builder: BuilderKind::Synthetic,
            nix_version: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inspect_project;
    use crate::project::tests::fixture;

    #[test]
    fn plan_keeps_transfer_separate_from_unpacked_bytes() {
        let header = b"these 4 paths will be fetched (2.50 MiB download, 6 MiB unpacked):";
        let plan = BuildPlan::parse(b"", header).unwrap();
        assert_eq!(plan.download_bytes, Some(2_621_440));
        assert_eq!(plan.paths_to_fetch, Some(4));
        assert_eq!(plan.derivations_to_build, None);
        assert_eq!(transfer_bytes(" fetched (NaN B download"), None);
        assert_eq!(transfer_bytes(" fetched (2 MB download"), None);
    }

    #[test]
    fn sd_image_requires_one_unambiguous_regular_file() {
        let output = tempfile::tempdir().unwrap();
        let root = output.path().canonicalize().unwrap();
        let json = serde_json::to_vec(&serde_json::json!([{"outputs": {"out": root}}])).unwrap();
        let directory = root.join("sd-image");
        fs::create_dir(&directory).unwrap();
        let sd = |json: &[u8], encoding| resolve_image(json, ProfileKind::SdCard, encoding);
        let rejected = || {
            assert!(matches!(
                sd(&json, ImageEncoding::Zstd),
                Err(CoreError::AmbiguousOutput)
            ))
        };
        rejected();
        let image = directory.join("one.img.zst");
        fs::write(&image, "test").unwrap();
        assert_eq!(sd(&json, ImageEncoding::Zstd).unwrap(), image);
        assert!(matches!(
            sd(&json, ImageEncoding::Raw),
            Err(CoreError::AmbiguousOutput)
        ));
        let extra = directory.join("two.img");
        fs::write(&extra, "test").unwrap();
        rejected();
        let ambiguous =
            serde_json::to_vec(&serde_json::json!([{"outputs": {"out": image, "other": null}}]))
                .unwrap();
        assert!(matches!(
            sd(&ambiguous, ImageEncoding::Zstd),
            Err(CoreError::AmbiguousOutput)
        ));
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            fs::remove_file(extra).unwrap();
            fs::rename(&image, root.join("outside")).unwrap();
            symlink("../outside", &image).unwrap();
            rejected();
            fs::rename(&directory, root.join("elsewhere")).unwrap();
            symlink("elsewhere", &directory).unwrap();
            rejected();
        }
    }

    #[test]
    fn long_logs_are_bounded_and_only_static_diagnostics_escape() {
        let mut log = vec![b'x'; 200_000];
        log.extend_from_slice(b"token=secret No space left on device");
        let tail = diagnostic_tail(&log[..], None).unwrap();
        assert_eq!(tail.len(), 32 * 1024);
        let message = build_failure(Some(1), &tail).to_string();
        assert!(message.contains("espace disque"));
        assert!(!message.contains("secret"));
    }

    #[test]
    fn activity_survives_diagnostic_tail_eviction() {
        let activity = SharedActivity::default();
        let mut log = br#"@nix {"action":"start","id":9,"type":104}
@nix {"action":"result","id":9,"type":105,"fields":[2,7,1,0]}
"#
        .to_vec();
        log.extend_from_slice(&vec![b'x'; 200_000]);
        log.extend_from_slice(b"\ntoken=secret No space left on device");
        let tail = diagnostic_tail(&log[..], Some(activity.clone())).unwrap();
        assert_eq!(tail.len(), 32 * 1024);
        let state = activity.lock().unwrap();
        assert_eq!((state.built, state.expected), (2, Some(7)));
        assert!(!serde_json::to_string(&*state).unwrap().contains("secret"));
        let message = build_failure(Some(1), &tail).to_string();
        assert!(message.contains("espace disque"));
        assert!(!message.contains("secret"));
    }

    #[cfg(unix)]
    #[test]
    fn tracked_build_requests_internal_json_only_for_build() {
        use std::os::unix::fs::PermissionsExt;
        let (temp, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let request = BuildRequest {
            profile: snapshot.profiles[0].clone(),
            consent: Consent {
                source_revision: snapshot.revision.clone(),
                lock_sha256: snapshot.lock_sha256.clone(),
                accepted: true,
            },
            snapshot,
            workspace: workspace.path().to_path_buf(),
        };
        let program = temp.path().join("fake-nix");
        fs::write(
            &program,
            r#"#!/bin/sh
if [ "$*" = "--version" ]; then
    echo 'nix (Nix) 2.35.6'
    exit 0
fi
[ "$1" = --log-format ] && [ "$2" = internal-json ] || exit 2
echo '@nix {"action":"start","id":9,"type":104}' >&2
echo '@nix {"action":"result","id":9,"type":105,"fields":[2,7,1,0]}' >&2
echo '@nix {"action":"msg","msg":"secret No space left on device"}' >&2
exit 1
"#,
        )
        .unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        let activity = SharedActivity::default();
        let message = NixBuilder::with_program(program)
            .with_activity(activity.clone())
            .build(&request, &AtomicBool::new(false))
            .unwrap_err()
            .to_string();
        assert!(message.contains("espace disque"));
        assert!(!message.contains("secret"));
        let state = activity.lock().unwrap();
        assert_eq!((state.built, state.expected), (2, Some(7)));
    }

    #[test]
    fn synthetic_build_is_deterministic_and_explicit() {
        let (_temp, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        let consent = Consent {
            source_revision: snapshot.revision.clone(),
            lock_sha256: snapshot.lock_sha256.clone(),
            accepted: true,
        };
        let workspace = tempfile::tempdir().unwrap();
        let request = BuildRequest {
            snapshot: snapshot.clone(),
            profile: snapshot.profiles[0].clone(),
            consent,
            workspace: workspace.path().to_path_buf(),
        };
        let built = SyntheticBuilder { size_bytes: 8192 }
            .build(&request, &AtomicBool::new(false))
            .unwrap();
        assert_eq!(built.builder, BuilderKind::Synthetic);
        let bytes = fs::read(built.path).unwrap();
        assert!(String::from_utf8_lossy(&bytes[..64]).contains("NOT BOOTABLE"));
        assert_eq!(bytes.len(), 8192);
    }
}
