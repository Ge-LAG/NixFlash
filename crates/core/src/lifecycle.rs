//! The CLI and Tauri share an identical, isolated Python distribution.
//! No caller-supplied module names, dynamic code, shell or source tree access.
use crate::jobs::system_tool;
use serde_json::Value;
use std::io::{Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::process::{Command, Stdio};

const MODULES: &[(&str, &str)] = &[
    ("cache.py", include_str!("../../../scripts/cache.py")),
    ("images.py", include_str!("../../../scripts/images.py")),
    ("usb.py", include_str!("../../../scripts/usb.py")),
    ("vault.py", include_str!("../../../scripts/vault.py")),
    ("storage.py", include_str!("../../../scripts/storage.py")),
    (
        "lifecycle.py",
        include_str!("../../../scripts/lifecycle.py"),
    ),
];

fn execute(request: &[u8]) -> Option<(bool, Value)> {
    let base = std::fs::symlink_metadata("/tmp").ok()?;
    if !base.is_dir() || base.uid() != 0 || base.mode() & 0o1000 == 0 {
        return None;
    }
    let dir = tempfile::Builder::new()
        .prefix("nixflash-tools-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")
        .ok()?;
    for (name, source) in MODULES {
        std::fs::File::create_new(dir.path().join(name))
            .ok()?
            .write_all(source.as_bytes())
            .ok()?;
    }
    let mut cmd = Command::new(system_tool("python3")?);
    cmd.current_dir("/")
        .env_clear()
        .env("HOME", std::env::var_os("HOME")?)
        .env("PATH", std::env::var_os("PATH")?)
        .env("LC_ALL", "C.UTF-8")
        .arg("-IB")
        .arg(dir.path().join("lifecycle.py"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let result = child.stdin.take()?.write_all(request);
    let mut output = Vec::new();
    const MAX: u64 = 32 * 1024 * 1024;
    if result.is_err()
        || child
            .stdout
            .take()?
            .take(MAX + 1)
            .read_to_end(&mut output)
            .is_err()
        || output.len() as u64 > MAX
    {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    }
    let status = child.wait().ok()?;
    Some((status.success(), serde_json::from_slice(&output).ok()?))
}

pub fn dispatch(args: &Value) -> Result<Value, String> {
    let failure = || "lifecycle_failed".to_owned();
    let data = serde_json::to_vec(args).map_err(|_| failure())?;
    if data.len() > 131072 || !args.is_object() {
        return Err(failure());
    }
    if args["area"] == "usb" && args["action"] == "preview" {
        let invalid = || "usb_image".to_owned();
        let image = std::path::Path::new(args["file"].as_str().ok_or_else(invalid)?);
        if !image.is_absolute() || image.extension().and_then(|v| v.to_str()) != Some("iso") {
            return Err(invalid());
        }
        let sidecar = image.with_extension("json");
        let manifest = crate::verify_export(image, &sidecar).map_err(|_| invalid())?;
        if !manifest.is_pc_installer()
            || args["expected"] != serde_json::to_value(&manifest).map_err(|_| invalid())?
        {
            return Err(invalid());
        }
    }
    let (success, response) = execute(&data).ok_or_else(failure)?;
    if success {
        return Ok(response);
    }
    Err(response["error"]
        .as_str()
        .filter(|s| s.len() <= 40 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
        .map_or_else(failure, str::to_owned))
}
