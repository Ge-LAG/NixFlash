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
id = "pi5"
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
    assert_eq!(status["profiles"][0]["id"], "pi5");
    assert!(!run(&["--inspect", "--profile", "missing"]).status.success());
    assert!(!run(&["--inspect", "--imager"]).status.success());
    let cancelled = run(&["--imager"]);
    assert!(!cancelled.status.success());
    assert!(String::from_utf8_lossy(&cancelled.stderr).contains("cancelled"));
    fs::write(root.join("modules/display.nix"), "{ changed = true; }").unwrap();
    assert!(!run(&["--inspect"]).status.success());
    assert_eq!(fs::read_dir(out).unwrap().count(), 0);
}
