//! Native commands. Long work runs off the event loop. Build requests and
//! consent travel over inherited pipes once and are never saved for replay.
use crate::BuildOptions;
use nixflash_core::{
    imager, inspect_project,
    jobs::{system_tool, Registry},
    monitor::{BuildMonitor, Outcome},
    report_for_error, update, validate_consent, verify_export, BuildRequest, Consent, CoreError,
    ImageManifest, NixBuilder,
};
use serde_json::{json, Value};
use std::fs;
use std::io::{self, BufRead, Read, Write};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::AtomicBool;

type Result<T> = std::result::Result<T, String>;

fn invalid() -> String {
    "invalid_input".into()
}

fn unavailable() -> String {
    "unavailable".into()
}

fn problem(error: io::Error) -> String {
    match error.kind() {
        io::ErrorKind::WouldBlock => "busy".into(),
        _ if error.raw_os_error() == Some(28) => "no_space".into(),
        _ => unavailable(),
    }
}

fn explain(error: CoreError) -> String {
    match error {
        CoreError::Io(e) => problem(e),
        _ => report_for_error(&error).code,
    }
}

fn field<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.contains('\0'))
        .ok_or_else(invalid)
}

fn consent(args: &Value) -> Result<Consent> {
    Ok(Consent {
        accepted: args["accepted"] == true,
        source_revision: field(args, "revision")?.into(),
        lock_sha256: field(args, "lock_sha256")?.into(),
    })
}

fn directory(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() || !path.symlink_metadata().map_err(problem)?.is_dir() {
        return Err(invalid());
    }
    let resolved = path.canonicalize().map_err(problem)?;
    if resolved != path {
        return Err(invalid());
    }
    Ok(resolved)
}

fn request(args: &Value, workspace: &Path) -> Result<BuildRequest> {
    let path = directory(Path::new(field(args, "path")?))?;
    let snapshot = inspect_project(&path).map_err(explain)?;
    let consent = consent(args)?;
    validate_consent(&snapshot, &consent).map_err(explain)?;
    let id = field(args, "profile")?;
    let profile = snapshot
        .profiles
        .iter()
        .find(|p| p.id == id)
        .cloned()
        .ok_or_else(invalid)?;
    Ok(BuildRequest {
        snapshot,
        consent,
        profile,
        workspace: workspace.to_owned(),
    })
}

fn plan(args: &Value) -> Result<Value> {
    let temp = tempfile::tempdir().map_err(problem)?;
    let request = request(args, temp.path())?;
    let _lease = Registry::local()
        .and_then(|store| store.exclusive())
        .map_err(problem)?;
    let builder = NixBuilder::default();
    let cancel = AtomicBool::new(false);
    let plan = if args["incremental"] == true {
        builder.plan(&request, &cancel)
    } else {
        builder.plan_image(&request, &cancel)
    }
    .map_err(explain)?;
    Ok(json!(plan))
}

fn start(args: &Value) -> Result<Value> {
    let data = serde_json::to_vec(args).map_err(|_| invalid())?;
    if data.len() > 32768 {
        return Err(invalid());
    }
    let mut child = Command::new(std::env::current_exe().map_err(problem)?)
        .arg("--nixflash-worker")
        .current_dir("/")
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(problem)?;
    let input = child.stdin.take().ok_or_else(unavailable)?;
    let output = child.stdout.take().ok_or_else(unavailable)?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    write_request(input, &data)?;
    let mut line = String::new();
    io::BufReader::new(output.take(524288))
        .read_line(&mut line)
        .map_err(problem)?;
    let reply: Value = serde_json::from_str(&line).map_err(|_| unavailable())?;
    if let Some(code) = reply["error"].as_str() {
        return Err(code.to_owned());
    }
    reply.get("job").cloned().ok_or_else(unavailable)
}

fn write_request(mut input: impl Write, data: &[u8]) -> Result<()> {
    input.write_all(data).map_err(problem)
}

fn reply(value: Value) -> io::Result<()> {
    let mut output = io::stdout().lock();
    writeln!(output, "{value}")?;
    output.flush()
}

pub fn worker() {
    let mut data = Vec::new();
    let result = io::stdin()
        .take(32769)
        .read_to_end(&mut data)
        .map_err(problem)
        .and_then(|n| {
            if n > 32768 {
                return Err(invalid());
            }
            serde_json::from_slice(&data).map_err(|_| invalid())
        })
        .and_then(|args| perform(&args));
    if let Err(code) = result {
        let _ = reply(json!({"error": code}));
    }
}

fn perform(args: &Value) -> Result<()> {
    let temp = tempfile::tempdir().map_err(problem)?;
    let request = request(args, temp.path())?;
    let options = BuildOptions {
        eco: args["eco"] == true,
        notify: args["notify"] == true,
        incremental: args["incremental"] == true,
    };
    options
        .check_profile(&request.profile, false)
        .map_err(|_| invalid())?;
    let archive = args["archive"] == true;
    if archive && !options.incremental {
        return Err(invalid());
    }
    let parent = match args["output"].as_str() {
        None | Some("") => PathBuf::from(std::env::var_os("HOME").ok_or_else(unavailable)?),
        Some(path) => PathBuf::from(path),
    };
    let parent = directory(&parent)?;
    if parent.starts_with(&request.snapshot.root) {
        return Err(invalid());
    }
    let registry = Registry::local().map_err(problem)?;
    let dir = tempfile::Builder::new()
        .prefix("nixflash-")
        .permissions(private_mode())
        .tempdir_in(parent)
        .map_err(problem)?;
    let mut builder = NixBuilder::default();
    if options.incremental {
        builder = builder.with_system_root(dir.path().to_owned());
    }
    let worker = registry.begin(&request, &builder).map_err(explain)?;
    // A window can disappear after consent, even before reading the reply.
    // The durable journal is authoritative in that race.
    let _ = reply(json!({"job": worker.current()}));
    let destination = dir.keep();
    let monitor = BuildMonitor::new(options.eco);
    let result = worker.run(&monitor, builder, &request, &destination, archive);
    if options.notify {
        let outcome = match result {
            Ok(_) => Outcome::Verified,
            Err(CoreError::Cancelled) => Outcome::Cancelled,
            Err(_) => Outcome::Failed,
        };
        outcome.notify();
    }
    Ok(())
}

fn private_mode() -> fs::Permissions {
    use std::os::unix::fs::PermissionsExt;
    fs::Permissions::from_mode(0o700)
}

fn tool(name: &str) -> Result<Command> {
    let mut cmd = Command::new(system_tool(name).ok_or_else(unavailable)?);
    cmd.current_dir("/")
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    Ok(cmd)
}

fn picker(args: &Value) -> Result<Value> {
    let kind = match field(args, "kind")? {
        "folder" => "--getexistingdirectory",
        "file" => "--getopenfilename",
        _ => return Err(invalid()),
    };
    let title = field(args, "title")?;
    if title.starts_with('-') || title.chars().any(char::is_control) {
        return Err(invalid());
    }
    let result = tool("kdialog")?
        .args(["--title", title, kind])
        .arg(std::env::var_os("HOME").ok_or_else(unavailable)?)
        .output()
        .map_err(problem)?;
    if result.status.code() == Some(1) {
        return Ok(Value::Null);
    }
    if !result.status.success() {
        return Err(unavailable());
    }
    let output = String::from_utf8(result.stdout).map_err(|_| invalid())?;
    let value = output.strip_suffix('\n').unwrap_or(&output);
    if !Path::new(value).is_absolute() || value.chars().any(char::is_control) {
        return Err(invalid());
    }
    Ok(json!(value))
}

fn verified(action: &str, args: &Value) -> Result<Value> {
    let path = Path::new(field(args, "file")?);
    if !matches!(
        path.extension().and_then(|v| v.to_str()),
        Some("img" | "iso" | "json")
    ) {
        return Err(invalid());
    }
    let parent = directory(path.parent().ok_or_else(invalid)?)?;
    let raw = path.with_extension("img");
    let iso = path.with_extension("iso");
    let image = match (fs::symlink_metadata(&raw), fs::symlink_metadata(&iso)) {
        (Ok(_), Err(e)) if e.kind() == io::ErrorKind::NotFound => raw,
        (Err(e), Ok(_)) if e.kind() == io::ErrorKind::NotFound => iso,
        _ => return Err("verification_failed".into()),
    };
    let file = path.with_extension("json");
    if path != file && path != image {
        return Err("verification_failed".into());
    }
    let expected: Option<ImageManifest> =
        serde_json::from_value(args["expected"].clone()).map_err(|_| invalid())?;
    let manifest = verify_export(&image, &file).map_err(explain)?;
    if expected.as_ref().is_some_and(|v| v != &manifest) {
        return Err("verification_failed".into());
    }
    match action {
        "imager" => {
            let history = Registry::local()
                .and_then(|store| store.history())
                .map_err(problem)?;
            let known = history.iter().any(|job| {
                job.manifest.as_ref() == Some(&manifest)
                    && job
                        .location
                        .as_ref()
                        .is_some_and(|loc| loc["manifest_path"] == json!(file))
            });
            if expected.is_none() || (!known && args["trusted_sha256"] != manifest.sha256) {
                return Err("consent_required".into());
            }
            let catalog = imager::prepare_catalog(&image, &file, &manifest).map_err(explain)?;
            let status = tool("rpi-imager")?
                .arg("--repo")
                .arg(catalog)
                .stdout(Stdio::null())
                .status()
                .map_err(problem)?;
            if !status.success() {
                return Err(unavailable());
            }
            Ok(Value::Null)
        }
        "report" => {
            let mut report = tempfile::Builder::new()
                .prefix("nixflash-report-")
                .suffix(".json")
                .tempfile_in(parent)
                .map_err(problem)?;
            let public = json!({
                "schema": 1,
                "verified": true,
                "architecture": manifest.architecture,
                "kind": manifest.profile_kind,
                "builder": manifest.builder,
                "size_bytes": manifest.size_bytes,
                "media_write": null,
                "boot": null
            });
            writeln!(report, "{public:#}").map_err(problem)?;
            report.as_file().sync_all().map_err(problem)?;
            Ok(json!(report.keep().map_err(|e| problem(e.error))?.1))
        }
        _ => Ok(json!({
            "manifest": manifest,
            "location": { "image_path": image, "manifest_path": file }
        })),
    }
}

// Only the matching window process can use a preview, once. Never persist
// approval in the project, in WebView storage or in the job history.
static GIT_PREVIEW: std::sync::Mutex<Option<Value>> = std::sync::Mutex::new(None);

pub fn dispatch(action: &str, args: Value) -> Result<Value> {
    match action {
        "locale" => Ok(json!(["LC_ALL", "LC_MESSAGES", "LANG"]
            .iter()
            .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty())))),
        "lifecycle" => nixflash_core::lifecycle::dispatch(&args),
        "picker" => picker(&args),
        "source" => {
            let (project, branch) =
                update::source(Path::new(field(&args, "path")?)).map_err(explain)?;
            let origin = update::github::origin(&project.root);
            Ok(json!({
                "path": project.root, "branch": branch, "origin": origin, "project": project
            }))
        }
        "github_import" => {
            let parent = directory(Path::new(field(&args, "parent")?))?;
            let url = field(&args, "url")?;
            let branch = args["branch"].as_str().ok_or_else(invalid)?;
            let _lease = Registry::local()
                .and_then(|store| store.exclusive())
                .map_err(problem)?;
            let path =
                update::github::import(&parent, url, branch).map_err(|error| match error {
                    CoreError::DestinationExists => "github_exists".into(),
                    CoreError::BuilderUnavailable(_) => "github_access".into(),
                    CoreError::Io(e) => problem(e),
                    _ => "github_project".into(),
                })?;
            Ok(json!(path))
        }
        "plan" => plan(&args),
        "start" => start(&args),
        "history" => Ok(json!(Registry::local()
            .and_then(|store| store.history())
            .map_err(problem)?)),
        "cancel" => {
            let id = field(&args, "id")?;
            Registry::local()
                .and_then(|store| store.cancel(id))
                .map_err(problem)?;
            Ok(Value::Null)
        }
        "diagnostics" => {
            let path = args["path"].as_str().filter(|s| !s.is_empty());
            Ok(nixflash_core::doctor::checks(path.map(Path::new)))
        }
        "git_preview" | "git_apply" => {
            let path = Path::new(field(&args, "path")?);
            let accepted = consent(&args)?;
            let _lease = Registry::local()
                .and_then(|store| store.exclusive())
                .map_err(problem)?;
            let git_error = |_| "git_failed".to_owned();
            if action == "git_preview" {
                *GIT_PREVIEW.lock().map_err(|_| invalid())? = None;
                let origin = args["origin"].as_str();
                let review = update::preview_from(path, &accepted, origin).map_err(git_error)?;
                *GIT_PREVIEW.lock().map_err(|_| invalid())? = Some(json!([
                    path,
                    accepted.source_revision,
                    accepted.lock_sha256,
                    review.branch,
                    review.target
                ]));
                return Ok(json!(review));
            }
            let reviewed = GIT_PREVIEW.lock().map_err(|_| invalid())?.take();
            if reviewed
                != Some(json!([
                    path,
                    accepted.source_revision,
                    accepted.lock_sha256,
                    field(&args, "branch")?,
                    field(&args, "target")?
                ]))
            {
                return Err("consent_required".into());
            }
            update::apply(
                path,
                &accepted,
                field(&args, "branch")?,
                field(&args, "target")?,
            )
            .map_err(git_error)?;
            Ok(Value::Null)
        }
        "open" => {
            let path = directory(Path::new(field(&args, "path")?))?;
            if !tool("xdg-open")?
                .arg(path)
                .stdout(Stdio::null())
                .status()
                .map_err(problem)?
                .success()
            {
                return Err(unavailable());
            }
            Ok(Value::Null)
        }
        "verify" | "report" | "imager" => verified(action, &args),
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopening_rechecks_bytes_and_keeps_paths_out_of_the_report() {
        let home = tempfile::tempdir().unwrap();
        let image = home.path().canonicalize().unwrap().join("private.img");
        fs::write(&image, b"synthetic data").unwrap();
        let (bytes, hash) = nixflash_core::hash_raw_file(&image).unwrap();
        let manifest = json!({
            "format_version": 1, "profile_id": "private", "profile_name": "private",
            "profile_kind": "sd_card", "architecture": "aarch64", "encoding": "raw",
            "target_attribute": "packages.aarch64-linux.private",
            "source_revision": "a".repeat(40), "lock_sha256": "b".repeat(64),
            "builder": "synthetic", "nix_version": null, "size_bytes": bytes, "sha256": hash
        });
        let file = image.with_extension("json");
        fs::write(&file, manifest.to_string()).unwrap();
        let args = json!({"file": file, "expected": manifest});
        assert_eq!(
            dispatch("verify", args.clone()).unwrap()["manifest"],
            manifest
        );
        let location = dispatch("report", args.clone()).unwrap();
        let report = fs::read_to_string(location.as_str().unwrap()).unwrap();
        assert!(!report.contains("private") && !report.contains(home.path().to_str().unwrap()));
        let mut changed = manifest.clone();
        changed["profile_name"] = json!("replaced");
        fs::write(&file, changed.to_string()).unwrap();
        assert!(dispatch("verify", args.clone()).is_err());
        fs::write(&file, manifest.to_string()).unwrap();
        let duplicate = file.with_extension("iso");
        fs::write(&duplicate, b"ambiguous").unwrap();
        assert!(dispatch("verify", args.clone()).is_err());
        fs::remove_file(duplicate).unwrap();
        fs::write(image, b"changed").unwrap();
        assert!(dispatch("report", args).is_err());
    }

    #[test]
    fn reject_invalid_desktop_requests_before_running_external_tools() {
        assert!(dispatch("shell", json!({})).is_err());
        assert!(dispatch("source", json!({"path": "."})).is_err());
        assert!(dispatch("verify", json!({"file": "/dev/null"})).is_err());
        assert!(consent(&json!({"accepted": true})).is_err());
    }
}
