//! Fetch only a same-name branch from origin. Network Git runs in an empty
//! repository with user authentication, never with the source's local options.
use crate::project::{git, git_command, valid_revision, verify_unchanged, TOOL_PATH};
use crate::{inspect_project, validate_consent, Consent, CoreError, ProjectSnapshot};
use serde::Serialize;
use std::path::Path;
use std::process::{Command, Stdio};

pub mod github;

#[derive(Serialize)]
pub struct Preview {
    pub target: String,
    pub branch: String,
    pub changes: String,
}

fn refused() -> CoreError {
    CoreError::InvalidProject("Git update refused".into())
}

pub fn source(path: &Path) -> Result<(ProjectSnapshot, String), CoreError> {
    if !path.is_absolute() || !path.symlink_metadata()?.is_dir() {
        return Err(refused());
    }
    let path = path.canonicalize()?;
    let root = path
        .ancestors()
        .find(|dir| dir.join(".git").exists())
        .unwrap_or(&path);
    let project = inspect_project(root)?;
    let branch = git(root, &["symbolic-ref", "-q", "--short", "HEAD"])
        .unwrap_or_default()
        .trim()
        .to_owned();
    Ok((project, branch))
}

fn checked(path: &Path, consent: &Consent) -> Result<(ProjectSnapshot, String), CoreError> {
    let (project, branch) = source(path)?;
    validate_consent(&project, consent)?;
    let root = &project.root;
    if branch.is_empty()
        || branch.starts_with('-')
        || !root.join(".git").symlink_metadata()?.is_dir()
        || git_command(root)
            .args([
                "config",
                "--name-only",
                "--get-regexp",
                r"^(filter\.|url\.|include|core\.worktree|core\.sshcommand|merge\..*\.driver)",
            ])
            .stdout(Stdio::null())
            .status()?
            .code()
            != Some(1)
        || git(root, &["ls-files", "-v", "-z"])?
            .split_terminator('\0')
            .any(|s| !s.starts_with("H "))
    {
        return Err(refused());
    }
    Ok((project, branch))
}

fn run(command: &mut Command) -> Result<(), CoreError> {
    if command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success()
    {
        Ok(())
    } else {
        Err(refused())
    }
}

fn target_ok(root: &Path, revision: &str, target: &str) -> Result<(), CoreError> {
    if !valid_revision(target) {
        return Err(refused());
    }
    run(git_command(root).args(["merge-base", "--is-ancestor", revision, target]))?;
    crate::project::validate_update(root, target)
}

fn safe_remote(url: &str) -> bool {
    if url.contains(['?', '#', '\\']) || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    if let Some(remote) = url.strip_prefix("https://") {
        return remote.split_once('/').is_some_and(|(host, path)| {
            !host.is_empty() && !host.contains(['@', '%']) && !path.is_empty()
        });
    }
    if let Some(remote) = url.strip_prefix("ssh://") {
        return remote.split_once('/').is_some_and(|(host, path)| {
            let host = host.strip_prefix("git@").unwrap_or(host);
            !host.is_empty() && !host.contains(['@', '%']) && !path.is_empty()
        });
    }
    url.strip_prefix("git@")
        .and_then(|s| s.split_once(':'))
        .is_some_and(|(host, path)| {
            !host.is_empty() && !host.contains(['@', '/', '%']) && !path.is_empty()
        })
}

pub fn preview(path: &Path, consent: &Consent) -> Result<Preview, CoreError> {
    let origin = github::origin(&source(path)?.0.root);
    preview_from(path, consent, origin.as_deref())
}

pub fn preview_from(
    path: &Path,
    consent: &Consent,
    reviewed: Option<&str>,
) -> Result<Preview, CoreError> {
    let (project, branch) = checked(path, consent)?;
    let root = &project.root;
    let args = ["config", "--local", "--get-all", "remote.origin.url"];
    let remote = git(root, &args)?;
    let url = remote.trim_end_matches('\n');
    if !safe_remote(url) || github::canonical(url).as_deref() != reviewed {
        return Err(refused());
    }
    let scratch = tempfile::tempdir()?;
    let temp = scratch.path();
    run(git_command(temp).args(["init", "--bare", "--template="]))?;
    let mut fetch = github::network(url, temp).unwrap_or_else(|| {
        let mut fetch = Command::new("git");
        fetch
            .current_dir(temp)
            .env_clear()
            .env("PATH", TOOL_PATH)
            .env("GIT_ALLOW_PROTOCOL", "ssh:https")
            .env("GIT_TERMINAL_PROMPT", "0");
        for key in [
            "HOME",
            "SSH_AUTH_SOCK",
            "DBUS_SESSION_BUS_ADDRESS",
            "XDG_RUNTIME_DIR",
        ] {
            if let Some(value) = std::env::var_os(key) {
                fetch.env(key, value);
            }
        }
        fetch
    });
    run(fetch.args([
        "-c",
        "core.hooksPath=/dev/null",
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        url,
        &format!("refs/heads/{branch}:refs/heads/incoming"),
    ]))?;
    let target = git(temp, &["rev-parse", "refs/heads/incoming"])?
        .trim()
        .to_owned();
    if !valid_revision(&target) {
        return Err(refused());
    }
    verify_unchanged(&project)?;
    // Transfer objects only. Preview does not change HEAD, the index,
    // FETCH_HEAD, the work tree or any branch or tag.
    run(git_command(root)
        .env("GIT_ALLOW_PROTOCOL", "file")
        .args([
            "fetch",
            "--no-tags",
            "--no-recurse-submodules",
            "--no-write-fetch-head",
            "--no-auto-maintenance",
            "--refmap=",
            "--",
        ])
        .arg(temp)
        .arg(&target))?;
    target_ok(root, &project.revision, &target)?;
    let changes = git(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--stat",
            &project.revision,
            &target,
            "--",
        ],
    )?;
    Ok(Preview {
        target,
        branch,
        changes,
    })
}

pub fn apply(path: &Path, consent: &Consent, branch: &str, target: &str) -> Result<(), CoreError> {
    let (project, current) = checked(path, consent)?;
    if current != branch {
        return Err(refused());
    }
    target_ok(&project.root, &project.revision, target)?;
    verify_unchanged(&project)?;
    // Two branches can share HEAD. Checking the revision alone misses a
    // checkout during validation of the incoming tree.
    let head = git(&project.root, &["symbolic-ref", "-q", "--short", "HEAD"])?;
    if head.trim() != branch {
        return Err(refused());
    }
    run(git_command(&project.root).args([
        "-c",
        "merge.autoStash=false",
        "merge",
        "--ff-only",
        "--no-overwrite-ignore",
        "--no-edit",
        target,
    ]))?;
    let (after, current) = source(path)?;
    if after.revision != target || current != branch {
        return Err(refused());
    }
    crate::project::require_ready(&after)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::fixture;

    #[test]
    fn fast_forward_is_pinned_and_invalidates_the_reviewed_revision() {
        let (_temp, root) = fixture();
        let (project, branch) = source(&root).unwrap();
        let consent = Consent {
            accepted: true,
            source_revision: project.revision.clone(),
            lock_sha256: project.lock_sha256,
        };
        git(&root, &["checkout", "-q", "-b", "fixture-new"]).unwrap();
        std::fs::write(root.join("flake.lock"), "{ }").unwrap();
        git(&root, &["commit", "-qam", "fixture"]).unwrap();
        let target = git(&root, &["rev-parse", "HEAD"]).unwrap();
        git(&root, &["checkout", "-q", &branch]).unwrap();
        apply(&root, &consent, &branch, target.trim()).unwrap();
        let (after, current) = source(&root).unwrap();
        assert_eq!(current, branch);
        assert_eq!(after.revision, target.trim());
        assert!(validate_consent(&after, &consent).is_err());
    }

    #[test]
    fn embedded_web_credentials_never_reach_the_fetch_command() {
        assert!(safe_remote("git@example.invalid:group/project.git"));
        assert!(safe_remote("https://example.invalid/group/project.git"));
        assert!(safe_remote("ssh://git@example.invalid/group/project.git"));
        assert!(!safe_remote("https://user:secret@example.invalid/repo"));
        assert!(!safe_remote("https://example.invalid/repo?token=secret"));
        assert!(!safe_remote("ssh://user:secret@example.invalid/repo"));
        assert!(!safe_remote("file:///example"));
    }

    #[test]
    fn invalid_targets_leave_the_branch_index_and_checkout_unchanged() {
        let (_temp, root) = fixture();
        let (project, branch) = source(&root).unwrap();
        let consent = Consent {
            accepted: true,
            source_revision: project.revision.clone(),
            lock_sha256: project.lock_sha256.clone(),
        };
        for (name, replacement) in [
            ("flake.nix", None),
            ("flake.lock", None),
            ("flake.lock", Some("malformed")),
            ("nixflash.toml", None),
            ("nixflash.toml", Some("invalid")),
            ("nixflash.toml", Some("schema_version = 1\nprofiles = []")),
        ] {
            git(&root, &["checkout", "-q", "--detach"]).unwrap();
            let path = root.join(name);
            if let Some(data) = replacement {
                std::fs::write(path, data).unwrap();
            } else {
                std::fs::remove_file(path).unwrap();
            }
            git(&root, &["commit", "-qam", "invalid target"]).unwrap();
            let target = git(&root, &["rev-parse", "HEAD"]).unwrap();
            git(&root, &["checkout", "-q", &branch]).unwrap();
            assert!(apply(&root, &consent, &branch, target.trim()).is_err());
            verify_unchanged(&project).unwrap();
            assert_eq!(source(&root).unwrap().1, branch);
        }
    }

    #[test]
    fn local_inspection_and_update_refusals_never_contact_a_remote() {
        let (_temp, root) = fixture();
        let sub = root.join("sous dossier é");
        std::fs::create_dir(&sub).unwrap();
        let (project, branch) = source(&sub).unwrap();
        assert_eq!(project.root, root.canonicalize().unwrap());
        let consent = Consent {
            accepted: true,
            source_revision: project.revision.clone(),
            lock_sha256: project.lock_sha256,
        };
        assert!(apply(&root, &consent, &branch, "--help").is_err());
        assert!(apply(&root, &consent, "wrong", &project.revision).is_err());
        std::fs::write(root.join("flake.lock"), "changed").unwrap();
        assert!(apply(&root, &consent, &branch, &project.revision).is_err());
        assert_eq!(
            std::fs::read_to_string(root.join("flake.lock")).unwrap(),
            "changed"
        );
    }
}
