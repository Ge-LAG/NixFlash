//! Bridge to the same cache worker as the CLI. Never run a script from the
//! selected project. Only a fixed executable and the embedded worker are used.
use crate::{Engine, EngineError, EngineResult};
use nixflash_core::{validate_consent, Consent};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CacheRequest {
    path: String,
    revision: String,
    lock_sha256: String,
    accepted: bool,
    action: String,
    profile: String,
    id: String,
    file: String,
    confirm: String,
    #[serde(default)]
    target: String,
}

fn python() -> Option<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|dir| dir.starts_with("/nix/store"))
        .map(|dir| dir.join("python3"))
        .filter(|exe| {
            exe.canonicalize()
                .is_ok_and(|p| p.starts_with("/nix/store") && p.is_file())
        })
        .chain([
            PathBuf::from("/run/current-system/sw/bin/python3"),
            PathBuf::from("/usr/bin/python3"),
        ])
        .find(|exe| exe.is_file())
}

impl Engine {
    pub fn manage_cache(&self, request: CacheRequest) -> EngineResult<String> {
        let _lease = if request.action == "progress" {
            None
        } else {
            Some(self.reserve_build()?)
        };
        let project = self.inspect_project(Path::new(&request.path))?;
        let consent = Consent {
            accepted: request.accepted,
            source_revision: request.revision,
            lock_sha256: request.lock_sha256,
        };
        validate_consent(&project, &consent)?;
        match request.action.as_str() {
            "list" | "release" | "pin" | "archive" | "verify" | "restore" | "restore_admin" => {}
            "compare" | "progress" if !request.target.is_empty() => {}
            "check_key" | "restore_key" if !request.file.is_empty() => {}
            "inspect_manifest" if !request.file.is_empty() => {}
            "probe" | "protect" => {
                let declared = project.profiles.iter().any(|p| p.id == request.profile);
                if request.file.is_empty() && !declared {
                    return Err(EngineError::Input);
                }
            }
            _ => return Err(EngineError::Input),
        }
        let worker = python().ok_or(EngineError::Input)?;
        let result = Command::new(worker)
            .current_dir("/")
            .env_clear()
            .env("HOME", std::env::var_os("HOME").ok_or(EngineError::Input)?)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("LC_ALL", "C.UTF-8")
            .args(["-IB", "-c", include_str!("../../scripts/cache.py")])
            .arg("--desktop")
            .arg(request.action)
            .arg("--project")
            .arg(project.root)
            .arg(format!("--revision={}", project.revision))
            .arg(format!("--lock={}", project.lock_sha256))
            .arg(format!("--profile={}", request.profile))
            .arg(format!("--id={}", request.id))
            .arg(format!("--file={}", request.file))
            .arg(format!("--confirm={}", request.confirm))
            .arg(format!("--target={}", request.target))
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()?;
        if result.stdout.is_empty() || result.stdout.len() > 8 * 1024 * 1024 {
            return Err(EngineError::Input);
        }
        // The worker returns a JSON application error on refused operations.
        String::from_utf8(result.stdout).map_err(|_| EngineError::Input)
    }
}
