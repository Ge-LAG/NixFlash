use crate::engine::{DeviceInventory, Engine, EngineResult, ExportLocation, InstallCommand};
use nixflash_core::{DiagnosticReport, ImageManifest, Profile, ProjectSnapshot};
use nixflash_device::{CopyReport, WritePlan};
use nixflash_installer::{InstallReport, OfflineBundle};
use std::path::PathBuf;
use tauri::State;

fn convert<T>(result: EngineResult<T>) -> Result<T, DiagnosticReport> {
    result.map_err(|error| error.diagnostic())
}

#[tauri::command]
pub fn inspect_project(
    engine: State<'_, Engine>,
    path: String,
) -> Result<ProjectSnapshot, DiagnosticReport> {
    convert(engine.inspect_project(&PathBuf::from(path)))
}

#[tauri::command]
pub fn list_profiles(
    engine: State<'_, Engine>,
    path: String,
    revision: String,
    lock_sha256: String,
    accepted: bool,
) -> Result<Vec<Profile>, DiagnosticReport> {
    convert(engine.list_profiles(&PathBuf::from(path), &revision, &lock_sha256, accepted))
}

#[tauri::command]
pub fn build_and_export(
    engine: State<'_, Engine>,
    path: String,
    profile_id: String,
    revision: String,
    lock_sha256: String,
    accepted: bool,
    synthetic: bool,
) -> Result<ImageManifest, DiagnosticReport> {
    convert(engine.build_export(
        &PathBuf::from(path),
        &profile_id,
        &revision,
        &lock_sha256,
        accepted,
        synthetic,
    ))
}

#[tauri::command]
pub fn list_devices(engine: State<'_, Engine>) -> Result<DeviceInventory, DiagnosticReport> {
    convert(engine.list_devices())
}

#[tauri::command]
pub fn create_write_plan(
    engine: State<'_, Engine>,
    device_id: String,
    manifest_sha256: String,
) -> Result<WritePlan, DiagnosticReport> {
    convert(engine.create_write_plan(&device_id, &manifest_sha256))
}

#[tauri::command]
pub fn confirm_plan(
    engine: State<'_, Engine>,
    plan_id: String,
    phrase: String,
) -> Result<WritePlan, DiagnosticReport> {
    convert(engine.confirm_write_plan(&plan_id, &phrase))
}

#[tauri::command]
pub fn flash_virtual(
    engine: State<'_, Engine>,
    plan_id: String,
    phrase: String,
) -> Result<CopyReport, DiagnosticReport> {
    convert(engine.flash(&plan_id, &phrase))
}

#[tauri::command]
pub fn create_offline_bundle(
    engine: State<'_, Engine>,
    manifest_sha256: String,
) -> Result<OfflineBundle, DiagnosticReport> {
    convert(engine.create_bundle(&manifest_sha256))
}

#[tauri::command]
pub fn install_virtual(
    engine: State<'_, Engine>,
    manifest_sha256: String,
    target_id: String,
    boot_id: String,
    plan_id: String,
    flash_phrase: String,
    install_phrase: String,
    machine_id: String,
) -> Result<InstallReport, DiagnosticReport> {
    convert(engine.install(InstallCommand {
        manifest_sha256: &manifest_sha256,
        target_id: &target_id,
        boot_id: &boot_id,
        plan_id: &plan_id,
        flash_phrase: &flash_phrase,
        install_phrase: &install_phrase,
        machine_id: &machine_id,
    }))
}

#[tauri::command]
pub fn export_location(
    engine: State<'_, Engine>,
    manifest_sha256: String,
) -> Result<ExportLocation, DiagnosticReport> {
    convert(engine.export_location(&manifest_sha256))
}

#[tauri::command]
pub fn verify_stored(
    engine: State<'_, Engine>,
    manifest_sha256: String,
) -> Result<ImageManifest, DiagnosticReport> {
    convert(engine.verify_stored(&manifest_sha256))
}
