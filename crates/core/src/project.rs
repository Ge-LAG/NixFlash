use crate::{CoreError, Profile, ProjectSnapshot};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Consent {
    pub source_revision: String,
    pub lock_sha256: String,
    pub accepted: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectConfig {
    schema_version: u32,
    profiles: Vec<Profile>,
}

fn regular_file(path: &Path) -> Result<bool, CoreError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                return Err(CoreError::InvalidProject("fichier régulier requis".into()));
            }
            Ok(true)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn git(root: &Path, args: &[&str]) -> Result<String, CoreError> {
    let output = Command::new("git")
        .arg("-C")
        .arg(root)
        .arg("-c")
        .arg("core.fsmonitor=false")
        .args(args)
        .env_clear()
        .env("PATH", "/usr/local/bin:/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()?;
    if !output.status.success() {
        return Err(CoreError::InvalidProject("révision Git illisible".into()));
    }
    String::from_utf8(output.stdout)
        .map_err(|_| CoreError::InvalidProject("sortie Git non UTF-8".into()))
}

fn valid_revision(revision: &str) -> bool {
    matches!(revision.len(), 40 | 64) && revision.chars().all(|c| c.is_ascii_hexdigit())
}

fn read_profiles(root: &Path) -> Result<Vec<Profile>, CoreError> {
    let path = root.join("nixflash.toml");
    if !regular_file(&path)? {
        return Ok(Vec::new());
    }
    let config: ProjectConfig = toml::from_str(&fs::read_to_string(path)?)?;
    if config.schema_version != 1 {
        return Err(CoreError::InvalidProject(
            "version de configuration inconnue".into(),
        ));
    }
    let mut ids = HashSet::new();
    for profile in &config.profiles {
        if profile.id.is_empty()
            || profile.id.len() > 64
            || !profile
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
            || !ids.insert(profile.id.clone())
        {
            return Err(CoreError::InvalidProject(
                "identifiant de profil invalide ou dupliqué".into(),
            ));
        }
        let attribute = &profile.target_attribute;
        if !(attribute.starts_with("packages.") || attribute.starts_with("nixosConfigurations."))
            || !attribute
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        {
            return Err(CoreError::InvalidProject(
                "attribut de construction non pris en charge".into(),
            ));
        }
    }
    Ok(config.profiles)
}

pub fn inspect_project(root: &Path) -> Result<ProjectSnapshot, CoreError> {
    let metadata = fs::symlink_metadata(root)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(CoreError::InvalidProject("dossier régulier requis".into()));
    }
    let has_flake = regular_file(&root.join("flake.nix"))?;
    let has_lock = regular_file(&root.join("flake.lock"))?;
    let revision = git(root, &["rev-parse", "HEAD"]).unwrap_or_default();
    let revision = revision.trim().to_string();
    let dirty = git(root, &["status", "--porcelain"])
        .map(|out| !out.trim().is_empty())
        .unwrap_or(true);
    let lock_sha256 = if has_lock {
        hex::encode(Sha256::digest(fs::read(root.join("flake.lock"))?))
    } else {
        String::new()
    };
    let profiles = if has_flake && has_lock {
        read_profiles(root)?
    } else {
        Vec::new()
    };
    let name = root
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| CoreError::InvalidProject("nom de projet illisible".into()))?
        .to_string();
    Ok(ProjectSnapshot {
        root: root.to_path_buf(),
        name,
        revision,
        lock_sha256,
        dirty,
        has_flake,
        has_lock,
        profiles,
    })
}

pub fn require_ready(snapshot: &ProjectSnapshot) -> Result<(), CoreError> {
    if !snapshot.has_flake || !snapshot.has_lock {
        return Err(CoreError::InvalidProject(
            "flake.nix et flake.lock sont requis".into(),
        ));
    }
    if snapshot.dirty || !valid_revision(&snapshot.revision) {
        return Err(CoreError::InvalidProject(
            "révision Git propre requise".into(),
        ));
    }
    if snapshot.lock_sha256.len() != 64 || snapshot.profiles.is_empty() {
        return Err(CoreError::InvalidProject(
            "verrou et profils déclarés requis".into(),
        ));
    }
    Ok(())
}

pub fn validate_consent(snapshot: &ProjectSnapshot, consent: &Consent) -> Result<(), CoreError> {
    require_ready(snapshot)?;
    if !consent.accepted
        || consent.source_revision != snapshot.revision
        || consent.lock_sha256 != snapshot.lock_sha256
    {
        return Err(CoreError::ConsentRequired);
    }
    Ok(())
}

pub fn list_profiles(root: &Path, consent: &Consent) -> Result<Vec<Profile>, CoreError> {
    let snapshot = inspect_project(root)?;
    validate_consent(&snapshot, consent)?;
    Ok(snapshot.profiles)
}

pub(crate) fn freeze_project(
    snapshot: &ProjectSnapshot,
    consent: &Consent,
    destination: &Path,
) -> Result<(), CoreError> {
    validate_consent(snapshot, consent)?;
    if snapshot.root.join(".gitmodules").exists() {
        return Err(CoreError::InvalidProject(
            "les sous-modules ne sont pas pris en charge".into(),
        ));
    }
    fs::create_dir(destination)?;
    let source = snapshot.root.canonicalize()?;
    let target = destination.canonicalize()?;
    if source.starts_with(&target) || target.starts_with(&source) {
        return Err(CoreError::InvalidProject(
            "source et copie doivent être disjoints".into(),
        ));
    }
    copy_directory(&source, &target, true)?;
    let current = inspect_project(&snapshot.root)?;
    if current.revision != snapshot.revision
        || current.lock_sha256 != snapshot.lock_sha256
        || current.dirty != snapshot.dirty
    {
        return Err(CoreError::ConsentRequired);
    }
    Ok(())
}

fn copy_directory(source: &Path, destination: &Path, root: bool) -> Result<(), CoreError> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let name = entry.file_name();
        if root && name == ".git" {
            continue;
        }
        let source_path = entry.path();
        let destination_path = destination.join(&name);
        let metadata = fs::symlink_metadata(&source_path)?;
        if metadata.file_type().is_symlink() {
            return Err(CoreError::InvalidProject(
                "lien symbolique refusé dans la source".into(),
            ));
        }
        if metadata.is_dir() {
            fs::create_dir(&destination_path)?;
            copy_directory(&source_path, &destination_path, false)?;
        } else if metadata.is_file() {
            fs::copy(&source_path, &destination_path)?;
        } else {
            return Err(CoreError::InvalidProject(
                "type de fichier non pris en charge".into(),
            ));
        }
    }
    Ok(())
}

pub(crate) fn verify_unchanged(snapshot: &ProjectSnapshot) -> Result<(), CoreError> {
    let current = inspect_project(&snapshot.root)?;
    if current.revision != snapshot.revision
        || current.lock_sha256 != snapshot.lock_sha256
        || current.dirty != snapshot.dirty
    {
        return Err(CoreError::InvalidProject(
            "la source a changé pendant la construction".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Command;

    pub(crate) fn fixture() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("projet avec espaces");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("flake.nix"), "this is not evaluated {").unwrap();
        fs::write(root.join("flake.lock"), "{}").unwrap();
        fs::write(
            root.join("nixflash.toml"),
            r#"schema_version = 1

[[profiles]]
id = "pi5-hdmi"
name = "Pi 5 HDMI"
description = "Image synthétique ARM64"
architecture = "aarch64"
kind = "sd_card"
encoding = "raw"
target_attribute = "packages.aarch64-linux.sd-hdmi"
"#,
        )
        .unwrap();
        for args in [
            vec!["init", "-q"],
            vec!["config", "user.email", "tests@example.invalid"],
            vec!["config", "user.name", "Tests NixFlash"],
            vec!["add", "."],
            vec!["commit", "-q", "-m", "fixture"],
        ] {
            let status = Command::new("git")
                .arg("-C")
                .arg(&root)
                .args(args)
                .env("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z")
                .env("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z")
                .status()
                .unwrap();
            assert!(status.success());
        }
        (temp, root)
    }

    #[test]
    fn inspection_does_not_evaluate_flake() {
        let (_temp, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        require_ready(&snapshot).unwrap();
        assert_eq!(snapshot.profiles.len(), 1);
        assert_eq!(
            snapshot.profiles[0].architecture,
            crate::Architecture::Aarch64
        );
    }

    #[test]
    fn consent_is_bound_to_revision_and_lock() {
        let (_temp, root) = fixture();
        let snapshot = inspect_project(&root).unwrap();
        let consent = Consent {
            source_revision: snapshot.revision.clone(),
            lock_sha256: "0".repeat(64),
            accepted: true,
        };
        assert!(matches!(
            list_profiles(&root, &consent),
            Err(CoreError::ConsentRequired)
        ));
    }

    #[test]
    fn incomplete_project_is_visible_without_evaluation() {
        let temp = tempfile::tempdir().unwrap();
        let snapshot = inspect_project(temp.path()).unwrap();
        assert!(!snapshot.has_flake);
        assert!(!snapshot.has_lock);
        assert!(snapshot.profiles.is_empty());
    }
}
