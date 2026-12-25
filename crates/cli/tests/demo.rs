use serde_json::Value;
use std::fs;
use std::path::Path;
use std::process::Command;

fn binary() -> Command {
    Command::new(env!("CARGO_BIN_EXE_nixflash"))
}

fn files(root: &Path) -> Vec<(String, Vec<u8>)> {
    let mut entries: Vec<(String, Vec<u8>)> = fs::read_dir(root)
        .unwrap()
        .map(|entry| {
            let entry = entry.unwrap();
            (
                entry.file_name().to_string_lossy().to_string(),
                fs::read(entry.path()).unwrap(),
            )
        })
        .collect();
    entries.sort_by(|left, right| left.0.cmp(&right.0));
    entries
}

#[test]
fn demo_cli_exports_flashes_installs_and_never_overwrites() {
    let temp = tempfile::tempdir().unwrap();
    let output = temp.path().join("result");
    fs::create_dir(&output).unwrap();
    let result = binary().arg("demo").arg(&output).output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["manifest"]["builder"], "synthetic");
    assert_eq!(report["copy"]["read_back"], true);
    assert_eq!(report["install"]["simulation"], true);
    assert_eq!(report["install"]["reboot_observed"], false);
    for name in [
        "copy.virtual",
        "target.virtual",
        "boot.virtual",
        "witness.virtual",
    ] {
        assert!(output.join(name).is_file());
    }
    let image = fs::read_dir(&output)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().and_then(|value| value.to_str()) == Some("img"))
        .unwrap();
    let manifest = fs::read_dir(&output)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().and_then(|value| value.to_str()) == Some("json"))
        .unwrap();
    let verified = binary()
        .arg("verify")
        .arg(&image)
        .arg(&manifest)
        .output()
        .unwrap();
    assert!(
        verified.status.success(),
        "{}",
        String::from_utf8_lossy(&verified.stderr)
    );

    let before = files(&output);
    let repeated = binary().arg("demo").arg(&output).output().unwrap();
    assert!(!repeated.status.success());
    let diagnostic: Value = serde_json::from_slice(&repeated.stderr).unwrap();
    assert_eq!(diagnostic["code"], "destination_exists");
    assert_eq!(files(&output), before);
}

#[test]
fn cli_errors_are_allowlisted_and_do_not_echo_secrets() {
    let result = binary()
        .arg("diagnostic")
        .arg("build")
        .arg("secret-token-/home/alice")
        .arg("retry_build")
        .output()
        .unwrap();
    assert!(!result.status.success());
    let stderr = String::from_utf8_lossy(&result.stderr);
    assert!(!stderr.contains("secret-token"));
    assert!(!stderr.contains("alice"));
    let diagnostic: Value = serde_json::from_slice(&result.stderr).unwrap();
    assert_eq!(diagnostic["code"], "verification_failed");
}
