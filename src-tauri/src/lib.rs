pub mod cache;
#[cfg(feature = "desktop")]
mod commands;
mod engine;
pub mod session;

pub use engine::{
    BuildOptions, DeviceInventory, Engine, EngineError, EngineResult, ExportLocation,
    InstallCommand,
};

#[cfg(feature = "desktop")]
pub fn run() {
    use tauri::Manager;

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        if !matches!(std::fs::metadata("/proc/self"), Ok(info) if info.uid() != 0) {
            eprintln!("Lancez NixFlash depuis votre session utilisateur, sans sudo.");
            return;
        }
    }

    if std::env::args_os().nth(1).is_some_and(|s| s == "--nixflash-worker") {
        session::worker();
        return;
    }

    tauri::Builder::default()
        .setup(|app| {
            let root = app.path().app_data_dir()?;
            let engine = Engine::new(root)?;
            app.manage(std::sync::Arc::new(engine));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::desktop_action,
            commands::inspect_project,
            commands::list_profiles,
            commands::cache_action,
            commands::build_and_export,
            commands::build_status,
            commands::cancel_build,
            commands::open_imager,
            commands::list_devices,
            commands::create_write_plan,
            commands::confirm_plan,
            commands::flash_virtual,
            commands::create_offline_bundle,
            commands::install_virtual,
            commands::export_location,
            commands::verify_stored,
        ])
        .run(tauri::generate_context!())
        .expect("erreur pendant l’exécution de NixFlash Desktop");
}

#[cfg(not(feature = "desktop"))]
pub fn run() {
    eprintln!(
        "NixFlash Desktop nécessite la feature Rust `desktop` et les bibliothèques système Tauri."
    );
}
