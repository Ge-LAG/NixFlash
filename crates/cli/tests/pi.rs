#![cfg(target_os = "linux")]
use std::fs;
use std::process::{Command, Stdio};

#[test]
fn inspect_and_cancel_without_building_or_opening_imager() {
    use std::os::unix::fs::MetadataExt;
    if std::fs::metadata("/proc/self").unwrap().uid() == 0 {
        return; // the subcommand refuses elevated execution
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("local clone");
    let out = tmp.path().join("exports");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&out).unwrap();
    fs::create_dir(root.join("modules")).unwrap();
    fs::write(root.join("modules/display.nix"), "{}").unwrap();
    fs::write(root.join("flake.nix"), "throw \"do not evaluate\"").unwrap();
    fs::write(root.join("flake.lock"), "{}").unwrap();
    fs::write(
        root.join("nixflash.toml"),
        r#"schema_version = 1
[[profiles]]
id = "portable-arm"
name = "Pi"
description = "Pi 5"
architecture = "aarch64"
kind = "sd_card"
encoding = "zstd"
target_attribute = "packages.aarch64-linux.sd"
"#,
    )
    .unwrap();
    for args in [
        vec!["init", "-q"],
        vec!["add", "."],
        vec!["commit", "-qm", "test"],
    ] {
        assert!(Command::new("git")
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .args([
                "-c",
                "user.name=Tests",
                "-c",
                "user.email=tests@example.invalid"
            ])
            .args(args)
            .status()
            .unwrap()
            .success());
    }
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_nixflash"))
            .arg("pi")
            .arg(&root)
            .arg("--output")
            .arg(&out)
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap()
    };
    let inspected = run(&["--inspect"]);
    assert!(inspected.status.success(), "{:?}", inspected.stderr);
    let status: serde_json::Value = serde_json::from_slice(&inspected.stdout).unwrap();
    assert_eq!(status["profiles"][0]["id"], "portable-arm");
    assert!(!run(&["--inspect", "--profile", "missing"]).status.success());
    assert!(!run(&["--inspect", "--imager"]).status.success());
    for args in [
        vec!["--inspect", "--incremental"],
        vec!["--inspect", "--plan"],
        vec!["--plan", "--incremental"],
        vec!["--plan", "--imager"],
        vec!["--plan", "--notify"],
        vec!["--plan", "--eco"],
    ] {
        assert_eq!(run(&args).status.code(), Some(2));
    }
    for args in [vec!["--plan"], vec!["--incremental", "--notify"]] {
        let abort = run(&args);
        assert!(String::from_utf8_lossy(&abort.stderr).contains("cancelled"));
    }
    let cancelled = run(&["--imager"]);
    assert!(!cancelled.status.success());
    assert!(String::from_utf8_lossy(&cancelled.stderr).contains("cancelled"));
    // Export has the same monitor as pi, but can inject a test executable.
    // No Nix daemon, desktop service, external store or card is required.
    let program = tmp.path().join("mock-nix");
    let image = tmp.path().join("example.img.zst");
    let raw = b"synthetic monitor fixture";
    fs::write(&image, zstd::stream::encode_all(&raw[..], 1).unwrap()).unwrap();
    fs::write(
        &program,
        format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "nix test"; exit 0; fi
[ "$1" = "--log-format" ] && [ "$2" = "internal-json" ] || exit 4
echo '@nix {{"action":"msg","msg":"secret-not-for-export"}}' >&2
echo '[{{"outputs":{{"out":"{}"}}}}]'
"#,
            image.display()
        ),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    let result = Command::new(env!("CARGO_BIN_EXE_nixflash"))
        .arg("export")
        .arg(&root)
        .arg("portable-arm")
        .arg(status["revision"].as_str().unwrap())
        .arg(status["lock_sha256"].as_str().unwrap())
        .arg(tmp.path())
        .args(["--accept", "--progress", "--nix-program"])
        .arg(&program)
        .output()
        .unwrap();
    assert!(result.status.success(), "{:?}", result.stderr);
    let exported: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(
        fs::read(exported["image_path"].as_str().unwrap()).unwrap(),
        raw
    );
    let logs = String::from_utf8_lossy(&result.stderr);
    assert!(logs.contains("Image relue et vérifiée"));
    assert!(!logs.contains("secret-not-for-export"));
    assert!(!exported.to_string().contains("temperature_c"));
    // A project may offer multiple eligible images. No board gets priority.
    let config = root.join("nixflash.toml");
    let mut text = fs::read_to_string(&config).unwrap();
    let (_, profile) = text.split_once("[[profiles]]").unwrap();
    let other = profile.replace("portable-arm", "pi5");
    text.push_str("[[profiles]]");
    text.push_str(&other);
    fs::write(config, text).unwrap();
    assert!(Command::new("git")
        .current_dir(&root)
        .args(["-c", "user.name=Tests"])
        .args(["-c", "user.email=tests@example.invalid"])
        .args(["commit", "-qam", "another board"])
        .status()
        .unwrap()
        .success());
    let ambiguous = run(&[]);
    assert!(!ambiguous.status.success());
    assert!(String::from_utf8_lossy(&ambiguous.stderr).contains("--profile"));
    for id in ["portable-arm", "pi5"] {
        assert!(run(&["--inspect", "--profile", id]).status.success());
    }
    fs::write(root.join("modules/display.nix"), "{ changed = true; }").unwrap();
    assert!(!run(&["--inspect"]).status.success());
    assert_eq!(fs::read_dir(out).unwrap().count(), 0);
}
