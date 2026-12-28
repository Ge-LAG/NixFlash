//! Optional Linux desktop services. Never use a shell, project tool, persistent
//! profile switch or a recovery write that can override a manual choice.
use crate::project::TOOL_PATH;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

fn system_tool(name: &str) -> Option<PathBuf> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    // Keep the installed name. Some distributions dispatch coreutils by argv[0]
    // and link /usr/bin/cat to a multicall executable under /usr/lib.
    for dir in [
        "/run/current-system/sw/bin",
        "/nix/var/nix/profiles/default/bin",
        "/usr/bin",
        "/bin",
    ] {
        let path = Path::new(dir).join(name);
        if path.is_file() {
            return Some(path);
        }
    }
    // Only the optional notifier is added by our Nix shell. Do not select
    // power-management programs from the caller's environment.
    if name != "notify-send" {
        return None;
    }
    let shell = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&shell)
        .filter(|dir| dir.starts_with("/nix/store"))
        .filter_map(|dir| dir.join(name).canonicalize().ok())
        .find(|bin| bin.is_file() && bin.starts_with("/nix/store"))
}

fn tool(path: &Path) -> Command {
    let mut command = Command::new(path);
    command
        .current_dir("/")
        .env_clear()
        .env("PATH", TOOL_PATH)
        .env("LANG", "C.UTF-8")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for name in [
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_RUNTIME_DIR",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "HOME",
    ] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    command
}

// Never let a stalled desktop service hang the build or the shutdown path.
fn wait(child: &mut Child, timeout: Duration) -> bool {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if start.elapsed() < timeout => sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn read_profile(program: &Path) -> Option<&'static str> {
    let mut child = tool(program)
        .arg("get")
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    if !wait(&mut child, Duration::from_millis(850)) {
        return None;
    }
    let mut data = String::new();
    child
        .stdout
        .take()?
        .take(64)
        .read_to_string(&mut data)
        .ok()?;
    match data.trim() {
        "power-saver" => Some("power-saver"),
        "balanced" => Some("balanced"),
        "performance" => Some("performance"),
        _ => None,
    }
}

pub(crate) fn profile() -> Option<&'static str> {
    read_profile(&system_tool("powerprofilesctl")?)
}

// Keep a pipe open for exactly one operation. Even if the UI is killed, the
// kernel closes our write end, cat sees EOF and the launcher releases its hold.
pub(crate) struct EcoHold(Child);

impl EcoHold {
    pub fn acquire() -> Option<Self> {
        Self::start(&system_tool("powerprofilesctl")?, &system_tool("cat")?)
    }

    fn start(program: &Path, reader: &Path) -> Option<Self> {
        let mut hold = Self(
            tool(program)
                .args([
                    "launch",
                    "--profile",
                    "power-saver",
                    "--appid",
                    "NixFlash",
                    "--reason",
                    "NixOS image build",
                ])
                .arg(reader)
                .stdin(Stdio::piped())
                .spawn()
                .ok()?,
        );
        for _ in 0..6 {
            sleep(Duration::from_millis(100));
            if hold.0.try_wait().ok()?.is_some() {
                return None;
            }
            if read_profile(program) == Some("power-saver") && hold.0.try_wait().ok()?.is_none() {
                return Some(hold);
            }
        }
        None
    }
}

impl Drop for EcoHold {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        wait(&mut self.0, Duration::from_millis(900));
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Verified,
    Cancelled,
    Failed,
}

impl Outcome {
    pub fn notify(self) -> bool {
        let Some(program) = system_tool("notify-send") else {
            return false;
        };
        let body = match self {
            Self::Verified => "Image exportée et vérifiée. Aucune carte écrite.",
            Self::Cancelled => "Préparation annulée.",
            Self::Failed => "Échec de la préparation. Consulter NixFlash.",
        };
        tool(&program)
            .args(["--app-name=NixFlash", "NixFlash", body])
            .spawn()
            .is_ok_and(|mut child| wait(&mut child, Duration::from_secs(2)))
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

    #[test]
    fn temporary_hold_releases_on_drop_and_rejects_an_unconfirmed_profile() {
        let tmp = tempfile::tempdir().unwrap();
        let program = tmp.path().join("ctl");
        let done = tmp.path().join("ctl.done");
        let fake = |profile: &str| {
            fs::write(
                &program,
                format!(
                    r#"#!/bin/sh
case "$1" in
 get) echo '{profile}' ;;
 launch) [ "$2" = "--profile" ] && [ "$3" = "power-saver" ] || exit 1
         "$8" || exit 3
         echo done > "$0.done" ;;
 *) exit 2 ;;
esac
"#
                ),
            )
            .unwrap();
            fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
        };
        fake("power-saver");
        let reader = system_tool("cat").expect("cat");
        let hold = EcoHold::start(&program, &reader).unwrap();
        assert!(!done.exists());
        drop(hold);
        assert!(done.exists());
        fs::remove_file(&done).unwrap();
        fake("balanced");
        assert!(EcoHold::start(&program, &reader).is_none());
        assert!(done.exists());
        fake("unexpected-private-output");
        assert_eq!(read_profile(&program), None);
    }
}
