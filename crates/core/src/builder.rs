use crate::project::{freeze_project, verify_unchanged};
use crate::{
    validate_consent, BuilderKind, BuiltImage, Consent, CoreError, ImageEncoding, Profile,
    ProjectSnapshot,
};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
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

pub trait ImageBuilder: Send + Sync {
    fn build(&self, request: &BuildRequest, cancel: &AtomicBool) -> Result<BuiltImage, CoreError>;
}

#[derive(Debug, Clone)]
pub struct NixBuilder {
    program: PathBuf,
}

impl Default for NixBuilder {
    fn default() -> Self {
        Self {
            program: PathBuf::from("nix"),
        }
    }
}

impl NixBuilder {
    pub fn with_program(program: PathBuf) -> Self {
        Self { program }
    }

    fn command(&self, home: &Path) -> Command {
        let mut command = Command::new(&self.program);
        command
            .env_clear()
            .env("PATH", "/nix/var/nix/profiles/default/bin:/run/current-system/sw/bin:/usr/local/bin:/usr/bin:/bin")
            .env("HOME", home)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("NIX_CONFIG", "accept-flake-config = false");
        if Path::new("/etc/ssl/certs/ca-certificates.crt").is_file() {
            command.env("SSL_CERT_FILE", "/etc/ssl/certs/ca-certificates.crt");
        }
        command
    }

    fn version(&self, home: &Path) -> Result<String, CoreError> {
        let output = self
            .command(home)
            .arg("--version")
            .output()
            .map_err(|error| {
                if error.kind() == std::io::ErrorKind::NotFound {
                    CoreError::BuilderUnavailable("nix est absent du PATH restreint".into())
                } else {
                    CoreError::Io(error)
                }
            })?;
        if !output.status.success() {
            return Err(CoreError::BuilderUnavailable(
                "nix --version a échoué".into(),
            ));
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }
}

#[derive(Debug, Deserialize)]
struct NixResult {
    outputs: BTreeMap<String, serde_json::Value>,
}

fn run_cancellable(
    command: &mut Command,
    cancel: &AtomicBool,
) -> Result<(std::process::ExitStatus, Vec<u8>, Vec<u8>), CoreError> {
    let mut child = command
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
    let mut stderr = child.stderr.take().expect("stderr piped");
    let out_thread = thread::spawn(move || {
        let mut data = Vec::new();
        stdout.read_to_end(&mut data).map(|_| data)
    });
    let err_thread = thread::spawn(move || {
        let mut data = Vec::new();
        stderr.read_to_end(&mut data).map(|_| data)
    });
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = out_thread.join();
            let _ = err_thread.join();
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
    Ok((status, stdout, stderr))
}

impl ImageBuilder for NixBuilder {
    fn build(&self, request: &BuildRequest, cancel: &AtomicBool) -> Result<BuiltImage, CoreError> {
        validate_consent(&request.snapshot, &request.consent)?;
        if cancel.load(Ordering::Relaxed) {
            return Err(CoreError::Cancelled);
        }
        let workspace = fs::symlink_metadata(&request.workspace)?;
        if !workspace.is_dir() || workspace.file_type().is_symlink() {
            return Err(CoreError::InvalidProject(
                "espace de travail privé requis".into(),
            ));
        }
        let source = request.workspace.join("source");
        let home = request.workspace.join("home");
        let out = request.workspace.join("out");
        fs::create_dir(&home)?;
        fs::create_dir(&out)?;
        freeze_project(&request.snapshot, &request.consent, &source)?;
        let nix_version = self.version(&home)?;
        let output_path = out.join("image");
        let mut command = self.command(&home);
        command
            .current_dir(&source)
            .arg("--extra-experimental-features")
            .arg("nix-command")
            .arg("--extra-experimental-features")
            .arg("flakes")
            .arg("build")
            .arg("--json")
            .arg("--no-update-lock-file")
            .arg("--option")
            .arg("accept-flake-config")
            .arg("false")
            .arg("--out-link")
            .arg(&output_path)
            .arg(format!(".#{}", request.profile.target_attribute));
        let (status, stdout, stderr) = run_cancellable(&mut command, cancel)?;
        if !status.success() {
            let detail = String::from_utf8_lossy(&stderr)
                .chars()
                .take(8000)
                .collect::<String>();
            return Err(CoreError::Nix(format!(
                "code {}: {}",
                status.code().unwrap_or(-1),
                detail
            )));
        }
        verify_unchanged(&request.snapshot)?;
        let results: Vec<NixResult> = serde_json::from_slice(&stdout)?;
        let paths: Vec<PathBuf> = results
            .iter()
            .flat_map(|result| result.outputs.values())
            .filter_map(|value| value.as_str().map(PathBuf::from))
            .collect();
        if paths.len() != 1 {
            return Err(CoreError::AmbiguousOutput);
        }
        let original = &paths[0];
        let metadata = fs::symlink_metadata(original)?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(CoreError::AmbiguousOutput);
        }
        let name = original
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default();
        let extension_matches = match request.profile.encoding {
            ImageEncoding::Raw => name.ends_with(".img") && !name.ends_with(".img.zst"),
            ImageEncoding::Zstd => name.ends_with(".img.zst"),
        };
        if !extension_matches {
            return Err(CoreError::AmbiguousOutput);
        }
        Ok(BuiltImage {
            path: original.canonicalize()?,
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
        validate_consent(&request.snapshot, &request.consent)?;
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
