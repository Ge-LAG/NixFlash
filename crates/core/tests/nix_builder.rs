#![cfg(unix)]

use nixflash_core::{
    export_image, inspect_project, BuildRequest, BuilderKind, Consent, CoreError, ImageBuilder,
    NixBuilder, ProjectSnapshot, SyntheticBuilder,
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
        "--no-write-lock-file",
        "accept-flake-config",
        "path:.#packages.aarch64-linux.sd-hdmi",
    ] {
        assert!(args.contains(expected), "argument absent: {}", expected);
    }
    let environment = fs::read_to_string(env_log).unwrap();
    assert!(environment.contains("/run/current-system/sw/bin"));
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
fn committed_modules_and_single_nixos_sd_image_are_used() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    project(&root);
    let config_file = root.join("nixflash.toml");
    let config = fs::read_to_string(&config_file).unwrap();
    fs::write(config_file, config.replace("\"raw\"", "\"zstd\"")).unwrap();
    fs::create_dir(root.join("modules")).unwrap();
    fs::write(root.join(".gitignore"), "private/\n").unwrap();
    fs::write(root.join(".gitattributes"), "modules/* export-ignore\n").unwrap();
    let module = root.join("modules/desktop.nix");
    fs::write(&module, "committed").unwrap();
    for args in [
        vec!["add", "."],
        vec!["commit", "-q", "-m", "modules"],
        vec!["update-index", "--assume-unchanged", "modules/desktop.nix"],
    ] {
        assert!(Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    fs::write(module, "local checkout").unwrap();
    fs::create_dir(root.join("private")).unwrap();
    fs::write(root.join("private/ignored"), "local only").unwrap();
    let workspace = temp.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let output = temp.path().join("derivation.img.zst");
    fs::create_dir_all(output.join("sd-image")).unwrap();
    fs::create_dir(output.join("nix-support")).unwrap();
    let image = output.join("sd-image/pi.img.zst");
    let raw = vec![3; 8192];
    fs::write(&image, zstd::stream::encode_all(&raw[..], 3).unwrap()).unwrap();
    let program = temp.path().join("fake-nix");
    fake_nix(
        &program,
        &format!(
            r#"if [ "$1" = "--version" ]; then
  echo 'nix (Nix) 2.35.6'
  exit 0
fi
set -e
test ! -e .git
test ! -e private
test "$(cat modules/desktop.nix)" = committed
printf '%s' '[{{"drvPath":"/nix/store/example.drv","outputs":{{"out":"{}"}}}}]'
"#,
            output.display()
        ),
    );
    let cancel = AtomicBool::new(false);
    let built = NixBuilder::with_program(program)
        .build(&request(&root, &workspace), &cancel)
        .unwrap();
    assert_eq!(built.path, image);
    let exported = export_image(&built, temp.path(), &cancel).unwrap();
    assert_eq!(fs::read(exported.image_path).unwrap(), raw);
}

#[test]
fn undeclared_attributes_do_not_reach_nix() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    project(&root);
    let workspace = tempfile::tempdir().unwrap();
    let mut request = request(&root, workspace.path());
    request.profile.target_attribute = "packages.aarch64-linux.other".into();
    let cancel = AtomicBool::new(false);
    let builder = NixBuilder::with_program(temp.path().join("never-run"));
    assert!(matches!(
        builder.build(&request, &cancel),
        Err(CoreError::ConsentRequired)
    ));
    assert!(matches!(
        SyntheticBuilder::default().build(&request, &cancel),
        Err(CoreError::ConsentRequired)
    ));
    request.snapshot.profiles[0] = request.profile.clone();
    assert!(matches!(
        builder.build(&request, &cancel),
        Err(CoreError::ConsentRequired)
    ));
}

#[test]
fn committed_symlink_is_refused_before_nix() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    project(&root);
    std::os::unix::fs::symlink("../outside", root.join("module.nix")).unwrap();
    for args in [vec!["add", "."], vec!["commit", "-q", "-m", "symlink"]] {
        assert!(Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    let workspace = tempfile::tempdir().unwrap();
    let request = request(&root, workspace.path());
    assert!(matches!(
        NixBuilder::with_program(temp.path().join("never-run"))
            .build(&request, &AtomicBool::new(false)),
        Err(CoreError::InvalidProject(_))
    ));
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

#[test]
fn image_only_plan_needs_no_named_system() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    project(&root);
    let config = root.join("nixflash.toml");
    let text = fs::read_to_string(&config).unwrap();
    let text = text.replace("pi5-hdmi", "demo.arm");
    fs::write(config, text.replace("sd-hdmi", "my-images.demo")).unwrap();
    assert!(Command::new("git")
        .current_dir(&root)
        .args(["commit", "-qam", "image only"])
        .status()
        .unwrap()
        .success());
    let program = tmp.path().join("fake-nix");
    fake_nix(
        &program,
        r#"if [ "$1" = --version ]; then echo "nix test"; exit 0; fi
case "$*" in *nixosConfigurations*) exit 4 ;; esac
case "$*" in *--dry-run*path:.#packages.aarch64-linux.my-images.demo) echo '[]' ;; *) exit 5 ;; esac"#,
    );
    let builder = NixBuilder::with_program(program);
    let cancel = AtomicBool::new(false);
    let scratch = tempfile::tempdir().unwrap();
    let req = request(&root, scratch.path());
    assert!(req.system_attribute().is_err());
    let plan = builder.plan_image(&req, &cancel).unwrap();
    assert_eq!(plan.local_outputs_of_two, None);
}

#[test]
fn incremental_plan_and_build_use_the_same_two_locked_targets() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    project(&root);
    let export = tmp.path().join("private export");
    fs::create_dir(&export).unwrap();
    let system = tmp.path().join("system");
    fs::create_dir(&system).unwrap();
    let image = tmp.path().join("sample.img");
    fs::write(&image, b"example").unwrap();
    let old = export.join("previous.img");
    fs::write(&old, b"keep").unwrap();
    let program = tmp.path().join("fake-nix");
    fake_nix(
        &program,
        &format!(
            r#"set -eu
if [ "$1" = "--version" ]; then echo "nix test"; exit 0; fi
test -f flake.lock
test ! -d .git
case " $* " in
  *" --no-update-lock-file --no-write-lock-file "*) ;;
  *) exit 1 ;;
esac
system='path:.#nixosConfigurations.pi5-hdmi.config.system.build.toplevel'
image='path:.#packages.aarch64-linux.sd-hdmi'
case " $* " in
  *" --dry-run --no-link "*" $system $image ")
    echo 'these 19 derivations will be built:' >&2
    echo 'this path will be fetched (secret):' >&2
    echo '[]'
    exit 0 ;;
esac
while [ "$1" != "--out-link" ]; do shift; done
case "$3" in
  "$system")
    ln -s '{}' "$2"
    echo '[{{"outputs":{{"out":"{}"}}}}]' ;;
  "$image")
    test -L '{}'
    echo '[{{"outputs":{{"out":"{}"}}}}]' ;;
  *) exit 1 ;;
esac
"#,
            system.display(),
            system.display(),
            export.join("gc-pi5-hdmi/system").display(),
            image.display()
        ),
    );
    let builder = NixBuilder::with_program(program);
    let cancel = AtomicBool::new(false);
    let scratch = tempfile::tempdir().unwrap();
    let mut req = request(&root, scratch.path());
    req.consent.accepted = false;
    assert!(matches!(
        builder.plan(&req, &cancel),
        Err(CoreError::ConsentRequired)
    ));
    req.consent.accepted = true;
    let plan = builder.plan(&req, &cancel).unwrap();
    assert_eq!(plan.derivations_to_build, Some(19));
    assert_eq!(plan.paths_to_fetch, Some(1));
    assert_eq!(plan.local_outputs_of_two, None);
    assert!(!serde_json::to_string(&plan).unwrap().contains("secret"));
    assert_eq!(fs::read_dir(&export).unwrap().count(), 1);
    let scratch = tempfile::tempdir().unwrap();
    let builder = builder.with_system_root(export.clone());
    let built = builder
        .build(&request(&root, scratch.path()), &cancel)
        .unwrap();
    assert_eq!(built.path, image);
    let link = export.join("gc-pi5-hdmi/system");
    assert_eq!(fs::read_link(&link).unwrap(), system);
    let scratch = tempfile::tempdir().unwrap();
    assert!(builder
        .build(&request(&root, scratch.path()), &cancel)
        .is_err());
    assert_eq!(fs::read_link(&link).unwrap(), system);
    assert_eq!(fs::read(old).unwrap(), b"keep");
}
