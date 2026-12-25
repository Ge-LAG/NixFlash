use nixflash_core::{
    inspect_project, BuildRequest, BuilderKind, Consent, CoreError, ImageBuilder, NixBuilder,
    ProjectSnapshot,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

fn project(root: &Path) {
    fs::create_dir(root).unwrap();
    fs::write(root.join("flake.nix"), "not evaluated {").unwrap();
    fs::write(root.join("flake.lock"), "{}").unwrap();
    fs::write(
        root.join("nixflash.toml"),
        r#"schema_version = 1
[[profiles]]
id = "pi5-hdmi"
name = "Pi 5 HDMI"
description = "Test"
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
        vec!["config", "user.name", "Tests"],
        vec!["add", "."],
        vec!["commit", "-q", "-m", "fixture"],
    ] {
        assert!(Command::new("git")
            .arg("-C")
            .arg(root)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
}

fn request(root: &Path, workspace: &Path) -> BuildRequest {
    let snapshot: ProjectSnapshot = inspect_project(root).unwrap();
    let consent = Consent {
        source_revision: snapshot.revision.clone(),
        lock_sha256: snapshot.lock_sha256.clone(),
        accepted: true,
    };
    BuildRequest {
        snapshot: snapshot.clone(),
        profile: snapshot.profiles[0].clone(),
        consent,
        workspace: workspace.to_path_buf(),
    }
}

fn fake_nix(path: &Path, body: &str) {
    fs::write(path, format!("#!/bin/sh\n{}\n", body)).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = fs::metadata(path).unwrap().permissions();
        permissions.set_mode(0o700);
        fs::set_permissions(path, permissions).unwrap();
    }
}

struct EnvGuard(Vec<(&'static str, Option<String>)>);

impl EnvGuard {
    fn new() -> Self {
        let names = ["NIXFLASH_TEST_SECRET", "SSH_AUTH_SOCK"];
        let previous = names
            .iter()
            .map(|name| (*name, std::env::var(name).ok()))
            .collect();
        std::env::set_var("NIXFLASH_TEST_SECRET", "faux-jeton-secret");
        std::env::set_var("SSH_AUTH_SOCK", "/tmp/agent-prive.sock");
        Self(previous)
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (name, value) in &self.0 {
            match value {
                Some(value) => std::env::set_var(name, value),
                None => std::env::remove_var(name),
            }
        }
    }
}

#[test]
fn nix_arguments_environment_and_output_are_controlled() {
    let _guard = EnvGuard::new();
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project with spaces");
    project(&root);
    let workspace = temp.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let image = temp.path().join("result.img");
    fs::write(&image, vec![5u8; 8192]).unwrap();
    let args_log = temp.path().join("args.log");
    let env_log = temp.path().join("env.log");
    let program = temp.path().join("fake-nix");
    fake_nix(
        &program,
        &format!(
            r#"if [ "$1" = "--version" ]; then
  printf '%s\n' 'nix (Nix) 2.0-test'
  exit 0
fi
printf '%s\n' "$@" > '{}'
env > '{}'
printf '%s' '[{{"outputs":{{"out":"{}"}}}}]'
"#,
            args_log.display(),
            env_log.display(),
            image.display()
        ),
    );
    let built = NixBuilder::with_program(program)
        .build(&request(&root, &workspace), &AtomicBool::new(false))
        .unwrap();
    assert_eq!(built.builder, BuilderKind::Nix);
    assert_eq!(built.nix_version.as_deref(), Some("nix (Nix) 2.0-test"));
    let args = fs::read_to_string(args_log).unwrap();
    for expected in [
        "build",
        "--json",
        "--no-update-lock-file",
        "accept-flake-config",
        ".#packages.aarch64-linux.sd-hdmi",
    ] {
        assert!(args.contains(expected), "argument absent: {}", expected);
    }
    let environment = fs::read_to_string(env_log).unwrap();
    assert!(environment.contains(&format!("HOME={}", workspace.join("home").display())));
    for forbidden in [
        "NIXFLASH_TEST_SECRET",
        "faux-jeton-secret",
        "SSH_AUTH_SOCK",
        "agent-prive",
    ] {
        assert!(!environment.contains(forbidden));
    }
    assert_eq!(
        inspect_project(&root).unwrap().lock_sha256,
        request(&root, &workspace).snapshot.lock_sha256
    );
}

#[test]
fn multiple_nix_outputs_are_refused() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    project(&root);
    let workspace = temp.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let first = temp.path().join("first.img");
    let second = temp.path().join("second.img");
    fs::write(&first, b"first").unwrap();
    fs::write(&second, b"second").unwrap();
    let program = temp.path().join("fake-nix");
    fake_nix(
        &program,
        &format!(
            r#"if [ "$1" = "--version" ]; then
  printf '%s\n' 'nix test'
  exit 0
fi
printf '%s' '[{{"outputs":{{"out":"{}","other":"{}"}}}}]'
"#,
            first.display(),
            second.display()
        ),
    );
    assert!(matches!(
        NixBuilder::with_program(program)
            .build(&request(&root, &workspace), &AtomicBool::new(false)),
        Err(CoreError::AmbiguousOutput)
    ));
}

#[test]
fn running_nix_process_is_killed_on_cancellation() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    project(&root);
    let workspace = temp.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let program = temp.path().join("fake-nix");
    fake_nix(
        &program,
        r#"if [ "$1" = "--version" ]; then
  printf '%s\n' 'nix test'
  exit 0
fi
exec sleep 30
"#,
    );
    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    let trigger = thread::spawn(move || {
        thread::sleep(Duration::from_millis(150));
        flag.store(true, Ordering::Relaxed);
    });
    let started = std::time::Instant::now();
    let result = NixBuilder::with_program(program).build(&request(&root, &workspace), &cancel);
    trigger.join().unwrap();
    assert!(matches!(result, Err(CoreError::Cancelled)));
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn missing_nix_is_an_explicit_blocker() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    project(&root);
    let workspace = temp.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let missing: PathBuf = temp.path().join("missing-nix");
    assert!(matches!(
        NixBuilder::with_program(missing)
            .build(&request(&root, &workspace), &AtomicBool::new(false)),
        Err(CoreError::BuilderUnavailable(_))
    ));
}
