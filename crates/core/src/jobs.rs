//! A private local journal. The lock belongs to the worker, never the reader.
//! No daemon, stale PID signalling, shell, saved consent or resumption token.
use crate::{
    monitor::{BuildMonitor, Phase},
    report_for_error, validate_consent, BuildRequest, CoreError, ExportedImage, ImageManifest,
    NixBuilder,
};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{atomic::AtomicBool, atomic::Ordering, mpsc};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LIMIT: u64 = 512 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub path: PathBuf,
    pub profile: String,
    pub revision: String,
    pub lock_sha256: String,
    pub started: u64,
    pub state: String,
    pub incremental: bool,
    pub status: Option<Value>,
    pub events: Vec<Value>,
    pub error: Option<String>,
    pub location: Option<Value>,
    pub manifest: Option<ImageManifest>,
    pub archive: Option<PathBuf>,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid private job state")
}

fn check_id(id: &str) -> io::Result<()> {
    if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err(invalid())
    }
}

fn uid() -> io::Result<u32> {
    Ok(fs::metadata("/proc/self")?.uid())
}

fn directory(path: &Path, private: bool) -> io::Result<()> {
    match fs::DirBuilder::new().mode(0o700).create(path) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let meta = path.symlink_metadata()?;
    let forbidden = if private { 0o077 } else { 0o022 };
    if !meta.is_dir() || meta.uid() != uid()? || meta.mode() & forbidden != 0 {
        return Err(invalid());
    }
    Ok(())
}

fn open(path: &Path, create: bool) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(create)
        .create(create)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .mode(0o600)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.uid() != uid()? || meta.mode() & 0o077 != 0 || meta.nlink() != 1 {
        return Err(invalid());
    }
    Ok(file)
}

#[derive(Clone, Debug)]
pub struct Registry(PathBuf);

impl Registry {
    pub fn local() -> io::Result<Self> {
        let home = PathBuf::from(std::env::var_os("HOME").ok_or_else(invalid)?);
        if !home.is_absolute() {
            return Err(invalid());
        }
        Self::at(&home.canonicalize()?)
    }

    fn at(home: &Path) -> io::Result<Self> {
        let mut path = home.to_owned();
        for part in [".local", "share", "nixflash", "jobs-v1"] {
            path.push(part);
            directory(&path, part == "jobs-v1")?;
        }
        Ok(Self(path))
    }

    fn lock(&self) -> io::Result<File> {
        let lock = open(&self.0.join("active.lock"), true)?;
        // A concurrent fork can briefly retain a descriptor until exec even
        // after its original owner has closed it. Never take over a busy lease.
        for _ in 0..4 {
            match FileExt::try_lock_exclusive(&lock) {
                Ok(()) => return Ok(lock),
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(e) => return Err(e),
            }
        }
        FileExt::try_lock_exclusive(&lock)?;
        Ok(lock)
    }

    fn save(&self, job: &Job) -> io::Result<()> {
        check_id(&job.id)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.0)?;
        let data = serde_json::to_vec(job)?;
        if data.len() as u64 > LIMIT {
            return Err(invalid());
        }
        temp.write_all(&data)?;
        temp.as_file().sync_data()?;
        temp.persist(self.0.join(format!("{}.json", job.id)))?;
        File::open(&self.0)?.sync_all()
    }

    fn read(&self, id: &str) -> io::Result<Job> {
        check_id(id)?;
        let file = open(&self.0.join(format!("{id}.json")), false)?;
        if file.metadata()?.len() > LIMIT {
            return Err(invalid());
        }
        let job: Job = serde_json::from_reader(file.take(LIMIT))?;
        if job.id != id
            || !job.path.is_absolute()
            || !crate::project::valid_revision(&job.revision)
            || job.lock_sha256.len() != 64
            || !job.lock_sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || job.events.len() > 256
            || job.events.iter().any(|entry| {
                entry["phase"].as_str().is_none() || entry["elapsed"].as_u64().is_none()
            })
            || !matches!(
                job.state.as_str(),
                "running" | "succeeded" | "failed" | "cancelled" | "interrupted"
            )
            || job.manifest.as_ref().is_some_and(|m| {
                m.source_revision != job.revision
                    || m.lock_sha256 != job.lock_sha256
                    || m.profile_id != job.profile
            })
        {
            return Err(invalid());
        }
        Ok(job)
    }

    fn scan(&self, recover: bool) -> io::Result<Vec<Job>> {
        let mut jobs = Vec::new();
        for entry in self.0.read_dir()? {
            let path = entry?.path();
            if path.extension().and_then(|v| v.to_str()) != Some("json") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            // One corrupt or foreign entry must not hide an active operation.
            let Ok(mut job) = self.read(id) else {
                continue;
            };
            if recover && job.state == "running" {
                job.state = "interrupted".to_owned();
                job.event("interrupted");
                self.save(&job)?;
                let flag = self.0.join(format!("{id}.cancel"));
                if open(&flag, false).is_ok() {
                    let _ = fs::remove_file(flag);
                }
            }
            jobs.push(job);
        }
        jobs.sort_by_key(|j| std::cmp::Reverse((j.state == "running", j.started)));
        Ok(jobs)
    }

    pub fn history(&self) -> io::Result<Vec<Job>> {
        let current = self.scan(false)?;
        if !current.iter().any(|job| job.state == "running") {
            return Ok(current);
        }
        match self.lock() {
            Ok(lease) => {
                let jobs = self.scan(true);
                FileExt::unlock(&lease)?;
                jobs
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => Ok(current),
            Err(e) => Err(e),
        }
    }

    pub fn exclusive(&self) -> io::Result<File> {
        let lease = self.lock()?;
        self.scan(true)?;
        Ok(lease)
    }

    pub fn cancel(&self, id: &str) -> io::Result<()> {
        check_id(id)?;
        if !self.read(id)?.cancellable() {
            return Err(invalid());
        }
        let path = self.0.join(format!("{id}.cancel"));
        open(&path, true)?;
        if !self.read(id)?.cancellable() {
            let _ = fs::remove_file(path);
            return Err(invalid());
        }
        Ok(())
    }

    pub fn begin(&self, request: &BuildRequest, builder: &NixBuilder) -> Result<Worker, CoreError> {
        let incremental = builder.incremental();
        validate_consent(&request.snapshot, &request.consent)?;
        if !request.snapshot.profiles.contains(&request.profile) {
            return Err(CoreError::ConsentRequired);
        }
        let lease = self.exclusive()?;
        let mut nonce = [0; 16];
        File::open("/dev/urandom")?.read_exact(&mut nonce)?;
        let mut job = Job {
            id: hex::encode(nonce),
            path: request.snapshot.root.clone(),
            profile: request.profile.id.clone(),
            revision: request.snapshot.revision.clone(),
            lock_sha256: request.snapshot.lock_sha256.clone(),
            started: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            incremental,
            state: "running".into(),
            events: Vec::new(),
            error: None,
            status: None,
            location: None,
            manifest: None,
            archive: None,
        };
        job.event("preparing");
        self.save(&job)?;
        Ok(Worker {
            registry: self.clone(),
            _lease: lease,
            job,
        })
    }
}

impl Job {
    fn cancellable(&self) -> bool {
        self.state == "running" && self.manifest.is_none()
    }

    fn event(&mut self, phase: &str) {
        if self.events.last().is_some_and(|e| e["phase"] == phase) {
            return;
        }
        let elapsed = self
            .status
            .as_ref()
            .and_then(|s| s["elapsed_secs"].as_u64())
            .unwrap_or(0);
        if self.events.len() >= 256 {
            self.events.remove(1);
        }
        self.events
            .push(json!({"elapsed": elapsed, "phase": phase}));
    }

    fn sample(&mut self, monitor: &BuildMonitor, destination: &Path, network: &mut Network) {
        let sample = monitor.snapshot();
        let mut status = json!(sample);
        status["host"]["disk_free_bytes"] = json!(fs2::available_space(destination).ok());
        if let Some((rx, tx)) = network.rates() {
            status["host"]["network_rx_bps"] = json!(rx);
            status["host"]["network_tx_bps"] = json!(tx);
        }
        self.status = Some(status);
        let stages = monitor.stages.take();
        if !stages.is_empty() {
            for stage in stages {
                self.event(stage);
            }
            return;
        }
        self.event(match sample.phase {
            Phase::Preparing => "preparing",
            Phase::Building if sample.activity.downloading > 0 && sample.activity.building == 0 => {
                "downloading"
            }
            Phase::Building => "building",
            Phase::Exporting => "exporting",
            Phase::Verifying => "verifying",
        });
    }
}

#[derive(Default)]
struct Network(Option<(Instant, u64, u64)>);

impl Network {
    fn rates(&mut self) -> Option<(u64, u64)> {
        let text = fs::read_to_string("/proc/net/dev").ok()?;
        let mut rx = 0u64;
        let mut tx = 0u64;
        for line in text.lines().skip(2) {
            let (name, data) = line.split_once(':')?;
            if name.trim() != "lo" {
                let mut fields = data.split_whitespace();
                rx = rx.checked_add(fields.next()?.parse().ok()?)?;
                tx = tx.checked_add(fields.nth(7)?.parse().ok()?)?;
            }
        }
        let now = Instant::now();
        let (last, a, b) = self.0.replace((now, rx, tx))?;
        let seconds = now.duration_since(last).as_secs_f64();
        if seconds < 0.1 {
            return None;
        }
        Some((
            (rx.checked_sub(a)? as f64 / seconds) as u64,
            (tx.checked_sub(b)? as f64 / seconds) as u64,
        ))
    }
}

pub struct Worker {
    registry: Registry,
    _lease: File,
    job: Job,
}

impl Worker {
    pub fn current(&self) -> &Job {
        &self.job
    }

    pub fn run(
        mut self,
        monitor: &BuildMonitor,
        builder: NixBuilder,
        request: &BuildRequest,
        destination: &Path,
        archive: bool,
    ) -> Result<ExportedImage, CoreError> {
        let destination = match destination.symlink_metadata().and_then(|meta| {
            if meta.is_dir() {
                destination.canonicalize()
            } else {
                Err(invalid())
            }
        }) {
            Ok(dir) if !dir.starts_with(&request.snapshot.root) => dir,
            _ => {
                self.job.state = "failed".into();
                self.job.error = Some("invalid_project".into());
                self.registry.save(&self.job)?;
                return Err(CoreError::InvalidProject("invalid output directory".into()));
            }
        };
        let destination = destination.as_path();
        if builder.incremental() != self.job.incremental
            || self.job.path != request.snapshot.root
            || self.job.revision != request.snapshot.revision
            || self.job.lock_sha256 != request.snapshot.lock_sha256
            || self.job.profile != request.profile.id
            || (archive && !self.job.incremental)
        {
            self.job.state = "failed".into();
            self.job.error = Some("consent_required".into());
            self.registry.save(&self.job)?;
            return Err(CoreError::ConsentRequired);
        }
        let flag = self.registry.0.join(format!("{}.cancel", self.job.id));
        let cancel = AtomicBool::new(false);
        let mut network = Network::default();
        let result = std::thread::scope(|scope| {
            let (stop, receiver) = mpsc::channel::<()>();
            let worker = &mut self;
            let cancellation = &cancel;
            let path = &flag;
            let net = &mut network;
            let poll = scope.spawn(move || -> io::Result<()> {
                loop {
                    if open(path, false).is_ok() {
                        cancellation.store(true, Ordering::Release);
                    }
                    worker.job.sample(monitor, destination, net);
                    if let Err(e) = worker.registry.save(&worker.job) {
                        cancellation.store(true, Ordering::Release);
                        return Err(e);
                    }
                    if !matches!(
                        receiver.recv_timeout(Duration::from_secs(1)),
                        Err(mpsc::RecvTimeoutError::Timeout)
                    ) {
                        return Ok(());
                    }
                }
            });
            let result = monitor.run(builder, request, destination, &cancel);
            let _ = stop.send(());
            poll.join().map_err(|_| invalid())??;
            result
        });
        self.job.sample(monitor, destination, &mut network);
        match &result {
            Ok(image) => {
                let root = destination.join(format!("gc-{}/system", self.job.profile));
                let mut location = json!({
                    "image_path": image.image_path,
                    "manifest_path": image.manifest_path
                });
                if self.job.incremental && root.is_symlink() {
                    location["system_root"] = json!(root);
                }
                self.job.location = Some(location);
                self.job.manifest = Some(image.manifest.clone());
                if archive {
                    self.job.event("archiving");
                    self.registry.save(&self.job)?;
                    self.job.archive = archive_build(request, &self._lease);
                    if self.job.archive.is_none() {
                        self.job.error = Some("archive_failed".into());
                    }
                }
                self.job.state = "succeeded".into();
            }
            Err(error) => {
                self.job.error = Some(match error {
                    CoreError::Io(e) if e.raw_os_error() == Some(28) => "no_space".into(),
                    _ => report_for_error(error).code,
                });
                self.job.state = if matches!(error, CoreError::Cancelled) {
                    "cancelled".into()
                } else {
                    "failed".into()
                };
            }
        }
        self.registry.save(&self.job)?;
        let _ = fs::remove_file(flag);
        result
    }
}

pub fn free_space(path: &Path) -> Option<u64> {
    fs2::available_space(path).ok()
}

pub fn system_tool(name: &str) -> Option<PathBuf> {
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return None;
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|dir| dir.starts_with("/nix/store"))
        .chain(std::env::split_paths(std::ffi::OsStr::new(
            crate::project::TOOL_PATH,
        )))
        .map(|dir| dir.join(name))
        .filter_map(|bin| bin.canonicalize().ok())
        .find(|p| {
            (p.starts_with("/nix/store") || p.starts_with("/usr/bin"))
                && p.metadata()
                    .is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0)
        })
}

fn archive_build(request: &BuildRequest, lease: &File) -> Option<PathBuf> {
    use std::process::{Command, Stdio};
    let project = &request.snapshot;
    let result = Command::new(system_tool("python3")?)
        .current_dir("/")
        .env_clear()
        .env("HOME", std::env::var_os("HOME")?)
        .env("PATH", std::env::var_os("PATH")?)
        .env("LC_ALL", "C.UTF-8")
        .args(["-IB", "-c", include_str!("../../../scripts/cache.py")])
        .args(["--desktop", "archive_build", "--project"])
        .arg(&project.root)
        .arg(format!("--revision={}", project.revision))
        .arg(format!("--lock={}", project.lock_sha256))
        .arg(format!("--profile={}", request.profile.id))
        .stdin(Stdio::from(lease.try_clone().ok()?))
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !result.status.success() {
        return None;
    }
    let response: Value = serde_json::from_slice(&result.stdout).ok()?;
    let path = PathBuf::from(response["archive"].as_str()?);
    path.is_file().then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{inspect_project, project::tests::fixture, Consent};
    use std::os::unix::fs::symlink;

    #[test]
    fn exclusive_worker_survives_reader_and_reconciles_on_worker_loss() {
        let (temp, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        let mut request = BuildRequest {
            profile: snapshot.profiles[0].clone(),
            consent: Consent {
                accepted: true,
                source_revision: snapshot.revision.clone(),
                lock_sha256: snapshot.lock_sha256.clone(),
            },
            snapshot,
            workspace: temp.path().to_owned(),
        };
        let registry = Registry::at(temp.path()).unwrap();
        let builder = NixBuilder::default();
        let first = registry.begin(&request, &builder).unwrap();
        let id = first.current().id.clone();
        let reader = Registry::at(temp.path()).unwrap();
        assert_eq!(reader.history().unwrap()[0].state, "running");
        assert!(reader.begin(&request, &builder).is_err());
        assert!(reader.cancel("../active.lock").is_err());
        reader.cancel(&id).unwrap();
        assert!(registry.0.join(format!("{id}.cancel")).exists());
        drop(first);
        assert_eq!(reader.history().unwrap()[0].state, "interrupted");
        assert!(!registry.0.join(format!("{id}.cancel")).exists());
        let next = registry.begin(&request, &builder).unwrap();
        assert_ne!(next.current().id, id);
        assert!(reader.cancel(&id).is_err());
        drop(next);
        request.consent.accepted = false;
        assert!(registry.begin(&request, &builder).is_err());
        assert_eq!(registry.history().unwrap().len(), 2);
    }

    #[test]
    fn refuse_links_and_foreign_state_without_touching_target() {
        let home = tempfile::tempdir().unwrap();
        let state = Registry::at(home.path()).unwrap();
        let witness = home.path().join("witness");
        fs::write(&witness, "unchanged").unwrap();
        symlink(&witness, state.0.join("active.lock")).unwrap();
        assert!(state.exclusive().is_err());
        assert_eq!(fs::read_to_string(&witness).unwrap(), "unchanged");
        let other = tempfile::tempdir().unwrap();
        symlink(home.path(), other.path().join(".local")).unwrap();
        assert!(Registry::at(other.path()).is_err());
    }
}
