//! Capability hints only. Never dump a remote builder URI, path, key or
//! service configuration into the UI, the journal or a shareable report.
use super::{json, system_tool, tool, Value};
use std::fs;
use std::process::Stdio;
use std::time::{Duration, Instant};

fn short(name: &str, args: &[&str]) -> Option<String> {
    let mut child = tool(name)
        .ok()?
        .args(args)
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let start = Instant::now();
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            if !status.success() {
                return None;
            }
            return String::from_utf8(child.wait_with_output().ok()?.stdout).ok();
        }
        if start.elapsed() >= Duration::from_secs(3) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn setting(name: &str) -> Option<String> {
    short(
        "nix",
        &[
            "--extra-experimental-features",
            "nix-command flakes",
            "config",
            "show",
            name,
        ],
    )
}

fn enabled_arm_handler() -> bool {
    let Ok(entries) = fs::read_dir("/proc/sys/fs/binfmt_misc") else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry.file_name().to_string_lossy().contains("aarch64")
            && fs::read_to_string(entry.path()).is_ok_and(|v| v.starts_with("enabled"))
    })
}

pub fn checks(args: &Value) -> Value {
    let mut rows = Vec::new();
    let mut add = |id: &str, level: &str, value: Option<String>| {
        rows.push(json!({"id": id, "level": level, "value": value}));
    };
    for name in ["nix", "git"] {
        let version = short(name, &["--version"])
            .map(|s| s.trim().to_owned())
            .filter(|s| s.len() <= 128 && !s.chars().any(char::is_control));
        add(
            name,
            if version.is_some() { "ok" } else { "blocked" },
            version,
        );
    }
    let features = setting("experimental-features");
    let flakes = features.as_ref().is_some_and(|s| {
        ["flakes", "nix-command"]
            .iter()
            .all(|flag| s.split_whitespace().any(|part| part == *flag))
    });
    add("flakes", if flakes { "ok" } else { "unknown" }, None);
    let arch = std::env::consts::ARCH;
    add("host", "ok", Some(arch.to_owned()));
    let emulation = enabled_arm_handler();
    let platforms = setting("extra-platforms").unwrap_or_default();
    let native = arch == "aarch64";
    let cross = emulation && platforms.split_whitespace().any(|p| p == "aarch64-linux");
    add(
        "arm64",
        if native || cross { "ok" } else { "unknown" },
        None,
    );
    let remote = setting("builders").is_some_and(|v| {
        let value = v.trim();
        !value.is_empty() && !value.starts_with('@')
    });
    add("builders", if remote { "ok" } else { "unknown" }, None);
    add("emulation", if emulation { "ok" } else { "optional" }, None);
    let notifications = short(
        "gdbus",
        &[
            "call",
            "--session",
            "--dest",
            "org.freedesktop.DBus",
            "--object-path",
            "/org/freedesktop/DBus",
            "--method",
            "org.freedesktop.DBus.NameHasOwner",
            "org.freedesktop.Notifications",
        ],
    )
    .is_some_and(|s| s.contains("true"));
    for (name, available) in [
        ("zstd", system_tool("zstd").is_some()),
        ("restic", system_tool("restic").is_some()),
        ("python", system_tool("python3").is_some()),
        (
            "age",
            system_tool("age").is_some() && system_tool("age-keygen").is_some(),
        ),
        (
            "notifications",
            notifications && system_tool("notify-send").is_some(),
        ),
        ("imager", system_tool("rpi-imager").is_some()),
        ("eco", short("powerprofilesctl", &["get"]).is_some()),
    ] {
        add(name, if available { "ok" } else { "optional" }, None);
    }
    let home = std::env::var("HOME").unwrap_or_default();
    let output = args["path"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(&home);
    let path = std::path::Path::new(output);
    let bytes = nixflash_core::jobs::free_space(path);
    let level = match bytes {
        Some(0) => "blocked",
        Some(_) => "ok",
        None => "unknown",
    };
    add("disk", level, bytes.map(|b| b.to_string()));
    let access = super::directory(path).is_ok()
        && tool("test").is_ok_and(|mut test| {
            test.args(["-w", output])
                .status()
                .is_ok_and(|s| s.success())
        });
    add("permissions", if access { "ok" } else { "blocked" }, None);
    Value::Array(rows)
}
