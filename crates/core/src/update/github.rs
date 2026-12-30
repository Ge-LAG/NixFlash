//! Import a reviewed GitHub repository into a new local project. No Nix,
//! worktree hooks, submodules, credential prompts or existing clone changes.
use super::{git, git_command, refused, run, valid_revision, CoreError};
use crate::project::{inspect_project, require_ready, validate_update};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

struct Repo<'a> {
    slug: &'a str,
    name: &'a str,
    ssh: bool,
}

impl<'a> Repo<'a> {
    fn parse(input: &'a str) -> Option<Self> {
        let (slug, ssh) = if let Some(value) = input.strip_prefix("https://github.com/") {
            (value, false)
        } else {
            let value = input
                .strip_prefix("git@github.com:")
                .or_else(|| input.strip_prefix("ssh://git@github.com/"))?;
            (value, true)
        };
        let slug = slug.strip_suffix('/').unwrap_or(slug);
        let slug = slug.strip_suffix(".git").unwrap_or(slug);
        let (owner, name) = slug.split_once('/')?;
        if owner.is_empty()
            || owner.len() > 39
            || owner.starts_with('-')
            || owner.ends_with('-')
            || !owner
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || name.is_empty()
            || name.len() > 100
            || matches!(name, "." | "..")
            || name.eq_ignore_ascii_case(".git")
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return None;
        }
        Some(Self { slug, name, ssh })
    }

    fn url(&self) -> String {
        if self.ssh {
            format!("git@github.com:{}.git", self.slug)
        } else {
            format!("https://github.com/{}.git", self.slug)
        }
    }

    fn network(&self, dir: &Path) -> Command {
        let mut cmd = git_command(dir);
        cmd.env("GIT_ALLOW_PROTOCOL", if self.ssh { "ssh" } else { "https" })
            .args(["-c", "http.followRedirects=false"])
            .args(["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=90"])
            .args(["-c", "fetch.fsckObjects=true"]);
        if self.ssh {
            if let Some(socket) = std::env::var_os("SSH_AUTH_SOCK") {
                cmd.env("SSH_AUTH_SOCK", socket);
            }
            cmd.env(
                "GIT_SSH_COMMAND",
                "ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes \
                 -o UpdateHostKeys=no -o ConnectTimeout=20 -o ServerAliveInterval=20",
            );
        }
        cmd
    }
}

/// Show only a canonical, credential-free GitHub address in the UI.
pub fn origin(root: &Path) -> Option<String> {
    let args = ["config", "--local", "--get-all", "remote.origin.url"];
    let url = git(root, &args).ok()?;
    canonical(url.trim_end_matches('\n'))
}

pub(super) fn canonical(url: &str) -> Option<String> {
    Repo::parse(url).map(|r| r.url())
}

pub(super) fn network(url: &str, dir: &Path) -> Option<Command> {
    Repo::parse(url).map(|r| r.network(dir))
}

fn branch_ok(branch: &str) -> bool {
    branch.len() <= 255
        && !branch.starts_with('-')
        && branch != "HEAD"
        && !branch.ends_with('.')
        && !branch.contains("..")
        && !branch.starts_with("refs/")
        && branch.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && !part.ends_with(".lock")
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}

fn destination(parent: &Path, name: &str) -> Result<PathBuf, CoreError> {
    if !parent.is_absolute() || parent.canonicalize()? != parent || !parent.is_dir() {
        return Err(refused());
    }
    let path = parent.join(name);
    match path.symlink_metadata() {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(path),
        Err(err) => Err(err.into()),
        Ok(_) => Err(CoreError::DestinationExists),
    }
}

// A concurrent import may have created even an empty directory during clone.
// Publish atomically on the same filesystem and never replace that directory.
#[cfg(target_os = "linux")]
fn publish(from: &Path, dest: &Path) -> Result<(), CoreError> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let path = |p: &Path| CString::new(p.as_os_str().as_bytes()).map_err(|_| refused());
    let old = path(from)?;
    let new = path(dest)?;
    // SAFETY: both absolute, NUL-terminated paths stay alive across the syscall.
    let rc = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            old.as_ptr(),
            libc::AT_FDCWD,
            new.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if rc == 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if error.kind() == io::ErrorKind::AlreadyExists {
        return Err(CoreError::DestinationExists);
    }
    Err(error.into())
}

#[cfg(not(target_os = "linux"))]
fn publish(_: &Path, _: &Path) -> Result<(), CoreError> {
    Err(refused())
}

fn checkout(
    stage: tempfile::TempDir,
    dest: PathBuf,
    url: &str,
    requested: &str,
) -> Result<PathBuf, CoreError> {
    let root = stage.path();
    let head = git(root, &["symbolic-ref", "-q", "HEAD"])?;
    let branch = head
        .trim_end()
        .strip_prefix("refs/heads/")
        .ok_or_else(refused)?;
    if !branch_ok(branch)
        || (!requested.is_empty() && requested != branch)
        || origin(root).as_deref() != Some(url)
    {
        return Err(refused());
    }
    let revision = git(root, &["rev-parse", "--verify", "HEAD^{commit}"])?;
    let revision = revision.trim();
    let upstream = format!("refs/remotes/origin/{branch}");
    let tracking = git(root, &["rev-parse", "--verify", &upstream])?;
    if !valid_revision(revision) || tracking.trim() != revision {
        return Err(refused());
    }
    validate_update(root, revision)?;
    run(git_command(root).args(["read-tree", "--reset", "-u", "HEAD"]))?;
    let snapshot = inspect_project(root)?;
    require_ready(&snapshot)?;
    if snapshot.revision != revision {
        return Err(refused());
    }
    publish(root, &dest)?;
    let _ = stage.keep();
    Ok(dest)
}

pub fn import(parent: &Path, input: &str, branch: &str) -> Result<PathBuf, CoreError> {
    let repo = Repo::parse(input).ok_or_else(refused)?;
    if !branch.is_empty() && !branch_ok(branch) {
        return Err(refused());
    }
    let dest = destination(parent, repo.name)?;
    let stage = tempfile::Builder::new()
        .prefix(".nixflash-import-")
        .tempdir_in(parent)?;
    let mut cmd = repo.network(stage.path());
    let url = repo.url();
    download(&mut cmd, &url, branch)?;
    checkout(stage, dest, &url, branch)
}

fn download(cmd: &mut Command, url: &str, branch: &str) -> Result<(), CoreError> {
    cmd.args([
        "clone",
        "--no-checkout",
        "--template=",
        "--single-branch",
        "--no-tags",
        "--no-local",
        "--no-recurse-submodules",
        "--origin=origin",
    ]);
    if !branch.is_empty() {
        cmd.args(["--branch", branch]);
    }
    run(cmd.args(["--", url, "."])).map_err(|_| CoreError::BuilderUnavailable("git".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::tests::fixture;
    use std::fs;

    const URL: &str = "https://github.com/example/workbench.git";

    #[test]
    fn only_repository_addresses_and_branch_names_are_valid() {
        let https = "https://github.com/example/workbench/";
        assert_eq!(canonical(https).unwrap(), URL);
        let ssh = "git@github.com:org/image.git";
        assert_eq!(canonical("ssh://git@github.com/org/image").unwrap(), ssh);
        assert!(branch_ok("feature/board-v2"));
        for url in [
            "https://github.com.attacker.invalid/a/b",
            "https://github.com/a/b/tree/main",
            "https://token@github.com/a/b",
            "https://github.com/a/b?secret",
            "https://github.com/a/..",
            "https://github.com/owner/.git.git",
            "https://github.com/a/b\nhttps://github.com/a/c",
            "git@github.com:org/../repo",
            "file:///tmp/source",
            "ext::something",
        ] {
            assert!(canonical(url).is_none());
        }
        for branch in [
            "-f",
            "HEAD",
            "refs/tags/v1",
            "a..b",
            "a//b",
            "a.lock",
            "x:y",
        ] {
            assert!(!branch_ok(branch));
        }
    }

    fn local_stage(parent: &Path, root: &Path, branch: &str) -> tempfile::TempDir {
        let stage = tempfile::tempdir_in(parent).unwrap();
        let mut cmd = Repo::parse(URL).unwrap().network(stage.path());
        assert_eq!(
            cmd.get_envs()
                .find(|(k, _)| *k == "GIT_ALLOW_PROTOCOL")
                .unwrap()
                .1
                .unwrap(),
            "https"
        );
        // Disposable offline origin. No transport except file can run here.
        let local = format!("url.{}.insteadOf={URL}", root.display());
        cmd.env("GIT_ALLOW_PROTOCOL", "file").args(["-c", &local]);
        download(&mut cmd, URL, branch).unwrap();
        stage
    }

    #[test]
    fn inspect_selected_branch_before_checkout_without_evaluating_nix() {
        let (temp, root) = fixture();
        let parent = temp.path();
        let dest = destination(parent, "workbench").unwrap();
        let default = git(&root, &["symbolic-ref", "--short", "HEAD"]).unwrap();
        git(&root, &["checkout", "-qb", "feature/station"]).unwrap();
        let profile = root.join("nixflash.toml");
        let text = fs::read_to_string(&profile).unwrap();
        fs::write(&profile, text.replace("pi5-hdmi", "station")).unwrap();
        git(&root, &["commit", "-qam", "custom profile"]).unwrap();
        git(&root, &["checkout", "-q", default.trim()]).unwrap();
        let stage = local_stage(parent, &root, "feature/station");
        assert!(!stage.path().join("flake.nix").exists());
        let installed = checkout(stage, dest, URL, "feature/station").unwrap();
        let project = inspect_project(&installed).unwrap();
        assert_eq!(project.name, "workbench");
        assert_eq!(project.profiles[0].id, "station");
        assert_eq!(origin(&installed).unwrap(), URL);
        assert!(matches!(
            import(parent, URL, ""),
            Err(CoreError::DestinationExists)
        ));
        let after = inspect_project(&installed).unwrap();
        assert_eq!(project.revision, after.revision);
        assert_eq!(project.profiles, after.profiles);
    }

    #[test]
    fn refuse_bad_project_and_concurrent_destination_without_replacing_it() {
        let (temp, root) = fixture();
        let parent = temp.path();
        let dest = destination(parent, "workbench").unwrap();
        let stage = local_stage(parent, &root, "");
        fs::create_dir(&dest).unwrap();
        assert!(matches!(
            checkout(stage, dest.clone(), URL, ""),
            Err(CoreError::DestinationExists)
        ));
        assert_eq!(fs::read_dir(&dest).unwrap().count(), 0);
        fs::remove_dir(&dest).unwrap();
        git(&root, &["rm", "nixflash.toml"]).unwrap();
        git(&root, &["commit", "-qm", "remove profiles"]).unwrap();
        let stage = local_stage(parent, &root, "");
        assert!(checkout(stage, dest.clone(), URL, "").is_err());
        assert!(!dest.exists());
        let secret = "https://secret@github.com/o/r";
        git(&root, &["remote", "add", "origin", secret]).unwrap();
        assert_eq!(origin(&root), None);
    }
}
