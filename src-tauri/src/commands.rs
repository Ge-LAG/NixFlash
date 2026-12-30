use crate::engine::{
    DeviceInventory, Engine, EngineError, EngineResult, ExportLocation, InstallCommand,
};
use nixflash_core::{DiagnosticReport, ImageManifest, Profile, ProjectSnapshot};
use nixflash_device::{CopyReport, WritePlan};
use nixflash_installer::{InstallReport, OfflineBundle};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;

fn convert<T>(result: EngineResult<T>) -> Result<T, DiagnosticReport> {
    result.map_err(|error| error.diagnostic())
}

async fn background<T: Send + 'static>(
    engine: State<'_, Arc<Engine>>,
    operation: impl FnOnce(&Engine) -> EngineResult<T> + Send + 'static,
) -> Result<T, DiagnosticReport> {
    let engine = Arc::clone(engine.inner());
    let result = tauri::async_runtime::spawn_blocking(move || operation(&engine))
        .await
        .map_err(|_| EngineError::Input.diagnostic())?;
    convert(result)
}

#[tauri::command]
pub async fn inspect_project(
    engine: State<'_, Arc<Engine>>,
    path: String,
) -> Result<ProjectSnapshot, DiagnosticReport> {
    background(engine, move |engine| {
        engine.inspect_project(&PathBuf::from(path))
    })
    .await
}

#[tauri::command]
pub async fn list_profiles(
    engine: State<'_, Arc<Engine>>,
    path: String,
    revision: String,
    lock_sha256: String,
    accepted: bool,
) -> Result<Vec<Profile>, DiagnosticReport> {
    background(engine, move |engine| {
        engine.list_profiles(&PathBuf::from(path), &revision, &lock_sha256, accepted)
    })
    .await
}

#[tauri::command]
pub fn list_devices(engine: State<'_, Arc<Engine>>) -> Result<DeviceInventory, DiagnosticReport> {
    convert(engine.list_devices())
}

#[tauri::command]
pub async fn create_write_plan(
    engine: State<'_, Arc<Engine>>,
    device_id: String,
    manifest_sha256: String,
) -> Result<WritePlan, DiagnosticReport> {
    background(engine, move |engine| {
        engine.create_write_plan(&device_id, &manifest_sha256)
    })
    .await
}

#[tauri::command]
pub fn confirm_plan(
    engine: State<'_, Arc<Engine>>,
    plan_id: String,
    phrase: String,
) -> Result<WritePlan, DiagnosticReport> {
    convert(engine.confirm_write_plan(&plan_id, &phrase))
}

#[tauri::command]
pub async fn flash_virtual(
    engine: State<'_, Arc<Engine>>,
    plan_id: String,
    phrase: String,
) -> Result<CopyReport, DiagnosticReport> {
    background(engine, move |engine| engine.flash(&plan_id, &phrase)).await
}

#[tauri::command]
pub fn create_offline_bundle(
    engine: State<'_, Arc<Engine>>,
    manifest_sha256: String,
) -> Result<OfflineBundle, DiagnosticReport> {
    convert(engine.create_bundle(&manifest_sha256))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn install_virtual(
    engine: State<'_, Arc<Engine>>,
    manifest_sha256: String,
    target_id: String,
    boot_id: String,
    plan_id: String,
    flash_phrase: String,
    install_phrase: String,
    machine_id: String,
) -> Result<InstallReport, DiagnosticReport> {
    background(engine, move |engine| {
        engine.install(InstallCommand {
            manifest_sha256: &manifest_sha256,
            target_id: &target_id,
            boot_id: &boot_id,
            plan_id: &plan_id,
            flash_phrase: &flash_phrase,
            install_phrase: &install_phrase,
            machine_id: &machine_id,
        })
    })
    .await
}

#[tauri::command]
pub fn export_location(
    engine: State<'_, Arc<Engine>>,
    manifest_sha256: String,
) -> Result<ExportLocation, DiagnosticReport> {
    convert(engine.export_location(&manifest_sha256))
}

#[tauri::command]
pub async fn verify_stored(
    engine: State<'_, Arc<Engine>>,
    manifest_sha256: String,
) -> Result<ImageManifest, DiagnosticReport> {
    background(engine, move |engine| engine.verify_stored(&manifest_sha256)).await
}

#[tauri::command]
pub async fn cache_action(
    engine: State<'_, Arc<Engine>>,
    request: crate::cache::CacheRequest,
) -> Result<String, DiagnosticReport> {
    background(engine, move |engine| engine.manage_cache(request)).await
}

#[tauri::command]
pub async fn desktop_action(
    app: tauri::AppHandle,
    action: String,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if action == "quit" {
        app.exit(0);
        return Ok(serde_json::Value::Null);
    }
    tauri::async_runtime::spawn_blocking(move || crate::session::dispatch(&action, args))
        .await
        .map_err(|_| "unavailable".to_owned())?
}
