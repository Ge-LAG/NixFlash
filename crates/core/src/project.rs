use crate::{CoreError, Profile, ProjectSnapshot};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path};
use std::process::{Command, Stdio};

pub(crate) const TOOL_PATH: &str =
    "/run/current-system/sw/bin:/nix/var/nix/profiles/default/bin:/usr/local/bin:/usr/bin:/bin";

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

pub(crate) fn git_command(root: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .arg("--no-replace-objects")
        .arg("-C")
        .arg(root)
        .arg("-c")
        .arg("core.fsmonitor=false")
        .arg("-c")
        .arg("core.hooksPath=/dev/null")
        .env_clear()
        .env("PATH", TOOL_PATH)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    command
}

pub(crate) fn git(root: &Path, args: &[&str]) -> Result<String, CoreError> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let mut child = git_command(root)
        .args(args)
        .stdout(Stdio::piped())
        .spawn()?;
    let mut data = Vec::new();
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(LIMIT + 1)
        .read_to_end(&mut data);
    if read.is_err() || data.len() as u64 > LIMIT {
        let _ = child.kill();
        let _ = child.wait();
        return Err(CoreError::InvalidProject(
            "sortie Git illisible ou trop volumineuse".into(),
        ));
    }
    if !child.wait()?.success() {
        return Err(CoreError::InvalidProject("révision Git illisible".into()));
    }
    String::from_utf8(data).map_err(|_| CoreError::InvalidProject("sortie Git non UTF-8".into()))
}

fn clean_worktree(root: &Path) -> Result<bool, CoreError> {
    // Git status can execute repository-specific clean filters. Refuse them
    // before inspecting the working tree, even before consent to run Nix.
    let filters = git_command(root)
        .args([
            "config",
            "--name-only",
            "--get-regexp",
            r"^filter\..*\.(clean|process)$",
        ])
        .stdout(Stdio::null())
        .status()?;
    if filters.code() != Some(1) {
        return Ok(false);
    }
    Ok(git(
        root,
        &[
            "status",
            "--porcelain",
            "--untracked-files=normal",
            "--ignore-submodules=all",
        ],
    )?
    .is_empty())
}

pub(crate) fn valid_revision(revision: &str) -> bool {
    matches!(revision.len(), 40 | 64) && revision.chars().all(|c| c.is_ascii_hexdigit())
}

fn read_profiles(root: &Path) -> Result<Vec<Profile>, CoreError> {
    let path = root.join("nixflash.toml");
    if !regular_file(&path)? {
        return Ok(Vec::new());
    }
    parse_profiles(&fs::read_to_string(path)?)
}

pub(crate) fn valid_target(attribute: &str) -> bool {
    attribute.len() <= 256
        && (attribute.starts_with("packages.") || attribute.starts_with("nixosConfigurations."))
        && !attribute.split('.').any(str::is_empty)
        && attribute
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn parse_profiles(text: &str) -> Result<Vec<Profile>, CoreError> {
    let config: ProjectConfig = toml::from_str(text)
        .map_err(|_| CoreError::InvalidProject("nixflash.toml invalide".into()))?;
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
        if !valid_target(&profile.target_attribute) {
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
    let canonical_root = root.canonicalize()?;
    let root = canonical_root.as_path();
    let has_flake = regular_file(&root.join("flake.nix"))?;
    let has_lock = regular_file(&root.join("flake.lock"))?;
    let revision = if root.join(".git").exists() {
        git(root, &["rev-parse", "--verify", "HEAD^{commit}"])
            .unwrap_or_default()
            .trim()
            .to_string()
    } else {
        String::new()
    };
    let mut dirty = !valid_revision(&revision) || !clean_worktree(root).unwrap_or(false);
    let lock_sha256 = if has_lock {
        hex::encode(Sha256::digest(fs::read(root.join("flake.lock"))?))
    } else {
        String::new()
    };
    let mut profiles = if !dirty && has_flake && has_lock {
        read_profiles(root)?
    } else {
        Vec::new()
    };
    if !profiles.is_empty() {
        // A clean work tree may still hide an ignored or assume-unchanged
        // profile. Do not present such a profile as belonging to this commit.
        let declared = git(
            root,
            &["cat-file", "blob", &format!("{revision}:nixflash.toml")],
        )
        .and_then(|text| parse_profiles(&text));
        if !declared.is_ok_and(|committed| committed == profiles) {
            dirty = true;
            profiles.clear();
        }
    }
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
    fs::create_dir(destination)?;
    let source = snapshot.root.canonicalize()?;
    let target = destination.canonicalize()?;
    if source.starts_with(&target) || target.starts_with(&source) {
        return Err(CoreError::InvalidProject(
            "source et copie doivent être disjoints".into(),
        ));
    }
    // Read committed objects, never the work tree. Includes executable bits
    // but no ignored files, Git metadata, checkout filters or export rules.
    let tree = git(
        &source,
        &["ls-tree", "-rz", "--full-tree", &snapshot.revision],
    )?;
    for entry in tree.split_terminator('\0') {
        extract_blob(&source, &target, entry)?;
    }
    if !regular_file(&target.join("flake.nix"))?
        || !regular_file(&target.join("flake.lock"))?
        || hex::encode(Sha256::digest(fs::read(target.join("flake.lock"))?)) != snapshot.lock_sha256
        || read_profiles(&target)? != snapshot.profiles
    {
        return Err(CoreError::ConsentRequired);
    }
    verify_unchanged(snapshot)
}

fn invalid_blob() -> CoreError {
    let reason = "entrée Git refusée (lien, sous-module ou chemin invalide)";
    CoreError::InvalidProject(reason.into())
}

fn blob_parts(entry: &str) -> Result<(&str, &str, &Path), CoreError> {
    let (header, name) = entry.split_once('\t').ok_or_else(invalid_blob)?;
    let mut fields = header.split(' ');
    let mode = fields.next().ok_or_else(invalid_blob)?;
    if !matches!(mode, "100644" | "100755") || fields.next() != Some("blob") {
        return Err(invalid_blob());
    }
    let oid = fields
        .next()
        .filter(|oid| valid_revision(oid))
        .ok_or_else(invalid_blob)?;
    let path = Path::new(name);
    if name.is_empty()
        || name == ".gitmodules"
        || name.contains('\\')
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(part) if !part.eq_ignore_ascii_case(".git")))
    {
        return Err(invalid_blob());
    }
    Ok((mode, oid, path))
}

/// Inspect the exact Git objects before touching the checkout. This does not
/// evaluate the incoming flake or carry consent over to a different commit.
pub(crate) fn validate_update(root: &Path, revision: &str) -> Result<(), CoreError> {
    let tree = git(root, &["ls-tree", "-rz", "--full-tree", revision])?;
    for entry in tree.split_terminator('\0') {
        blob_parts(entry)?;
    }
    let blob = |name: &str| {
        let object = format!("{revision}:{name}");
        git(root, &["cat-file", "blob", &object])
    };
    let profiles = parse_profiles(&blob("nixflash.toml")?)?;
    let lock = blob("flake.lock")?;
    if profiles.is_empty()
        || blob("flake.nix")?.trim().is_empty()
        || !serde_json::from_str::<serde_json::Value>(&lock).is_ok_and(|v| v.is_object())
    {
        return Err(CoreError::InvalidProject("cible Git incomplète".into()));
    }
    Ok(())
}

fn extract_blob(source: &Path, target: &Path, entry: &str) -> Result<(), CoreError> {
    let (mode, oid, path) = blob_parts(entry)?;
    let file = target.join(path);
    fs::create_dir_all(file.parent().ok_or_else(invalid_blob)?)?;
    let output = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&file)?;
    if !git_command(source)
        .args(["cat-file", "blob", oid])
        .stdout(output)
        .status()?
        .success()
    {
        return Err(CoreError::InvalidProject("objet Git illisible".into()));
    }
    #[cfg(unix)]
    if mode == "100755" {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(file, fs::Permissions::from_mode(0o755))?;
    }
    Ok(())
}

pub(crate) fn verify_unchanged(snapshot: &ProjectSnapshot) -> Result<(), CoreError> {
    let current = inspect_project(&snapshot.root)?;
    if current.revision != snapshot.revision
        || current.lock_sha256 != snapshot.lock_sha256
        || current.dirty != snapshot.dirty
        || current.has_flake != snapshot.has_flake
        || current.has_lock != snapshot.has_lock
        || current.profiles != snapshot.profiles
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
    fn never_advertise_local_changes_as_committed_profiles() {
        let (_temp, root) = fixture();
        let config = root.join("nixflash.toml");
        let text = fs::read_to_string(&config).unwrap();
        let git = |args: &[&str]| {
            assert!(Command::new("git")
                .current_dir(&root)
                .args(args)
                .status()
                .unwrap()
                .success());
        };
        git(&["update-index", "--assume-unchanged", "nixflash.toml"]);
        fs::write(&config, text.replace("pi5-hdmi", "other-board")).unwrap();
        let snapshot = inspect_project(&root).unwrap();
        assert!(snapshot.dirty);
        assert!(snapshot.profiles.is_empty());
        git(&["update-index", "--no-assume-unchanged", "nixflash.toml"]);
        git(&["commit", "-qam", "new profile"]);
        let snapshot = inspect_project(&root).unwrap();
        require_ready(&snapshot).unwrap();
        assert_eq!(snapshot.profiles.len(), 1);
        assert_eq!(snapshot.profiles[0].id, "other-board");
        git(&["rm", "-q", "nixflash.toml"]);
        git(&["commit", "-qm", "remove profile declaration"]);
        let snapshot = inspect_project(&root).unwrap();
        assert!(!snapshot.dirty);
        assert!(snapshot.profiles.is_empty());
        assert!(require_ready(&snapshot).is_err());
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
