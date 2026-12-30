mod dashboard;
mod pi;

use clap::{Parser, Subcommand};
use nixflash_core::{
    export_image, hash_raw_file, inspect_project, list_profiles, report_for_error,
    shareable_report, verify_export, Architecture, Consent, CoreError, DiagnosticReport,
    ImageBuilder, ImageManifest, NixBuilder, SyntheticBuilder,
};
use nixflash_device::{
    confirm_plan, confirmation_phrase, create_plan, evaluate_device, flash_virtual,
    inspect_virtual, scan_linux, DeviceError, Inventory, VirtualDisk,
};
use nixflash_installer::{
    confirm_install, create_offline_bundle, install_confirmation_phrase, install_virtual,
    InstallError, InstallReport, InstallRequest, REQUIRED_COMPONENTS,
};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use tempfile::TempDir;
use thiserror::Error;

#[derive(Debug, Parser)]
#[command(
    name = "nixflash",
    version,
    about = "Préparer NixOS pour une clé USB UEFI ou une carte Raspberry Pi"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Check desktop requirements and the selected output directory, without writing.
    Doctor {
        #[arg(long)]
        output: Option<PathBuf>,
    },
    /// Manage images, USB installers, snapshots or replicas. Read JSON from stdin.
    Lifecycle {
        #[arg(value_parser = ["images", "vault", "storage", "activity", "usb"])]
        area: String,
        action: String,
    },
    /// Local build history, including operations started from the desktop.
    Jobs {
        /// Only display the requested operation.
        id: Option<String>,
    },
    /// Request cancellation of one active operation.
    Cancel {
        id: String,
    },
    /// Construire un profil SD ARM64 d'un clone local, après confirmation.
    Pi {
        project: PathBuf,
        #[arg(long, default_value = "pi5")]
        profile: String,
        /// Dossier existant pour un nouvel export privé.
        #[arg(long)]
        output: Option<PathBuf>,
        /// Ouvrir le catalogue dans l'interface d'Imager, sans choisir le support.
        #[arg(long)]
        imager: bool,
        /// Lire et contrôler uniquement le projet et le profil sélectionné.
        #[arg(long, conflicts_with_all = ["imager", "eco", "notify", "progress", "no_progress"])]
        inspect: bool,
        #[command(flatten)]
        reuse: pi::Reuse,
        #[command(flatten)]
        dashboard: dashboard::Options,
    },
    Inspect {
        project: PathBuf,
    },
    Profiles {
        project: PathBuf,
        revision: String,
        lock_sha256: String,
        #[arg(long)]
        accept: bool,
    },
    Export {
        project: PathBuf,
        profile: String,
        revision: String,
        lock_sha256: String,
        output: PathBuf,
        #[arg(long)]
        accept: bool,
        #[arg(long, conflicts_with_all = ["eco", "notify", "progress", "no_progress"])]
        synthetic: bool,
        #[arg(long)]
        nix_program: Option<PathBuf>,
        #[command(flatten)]
        dashboard: dashboard::Options,
    },
    Verify {
        image: PathBuf,
        manifest: PathBuf,
    },
    Devices {
        #[arg(long)]
        source: Vec<PathBuf>,
    },
    PlanVirtual {
        image: PathBuf,
        disk: PathBuf,
    },
    FlashVirtual {
        image: PathBuf,
        disk: PathBuf,
        phrase: String,
    },
    PlanInstall {
        image: PathBuf,
        manifest: PathBuf,
        target: PathBuf,
        boot: PathBuf,
        witness: PathBuf,
        machine_id: String,
    },
    InstallVirtual {
        image: PathBuf,
        manifest: PathBuf,
        target: PathBuf,
        boot: PathBuf,
        witness: PathBuf,
        machine_id: String,
        flash_phrase: String,
        install_phrase: String,
    },
    Demo {
        output: PathBuf,
    },
    Diagnostic {
        phase: String,
        code: String,
        action: String,
        architecture: Option<String>,
        target_attribute: Option<String>,
    },
}

#[derive(Debug, Error)]
enum AppError {
    #[error(transparent)]
    Core(#[from] CoreError),
    #[error(transparent)]
    Device(#[from] DeviceError),
    #[error(transparent)]
    Install(#[from] InstallError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("entrée invalide")]
    Input,
}

type Result<T> = std::result::Result<T, AppError>;

fn report(phase: &str, code: &str, action: &str) -> DiagnosticReport {
    shareable_report(phase, code, action, None, None).expect("diagnostic statique valide")
}

fn device_diagnostic(error: &DeviceError) -> DiagnosticReport {
    match error {
        DeviceError::Protected(reasons)
            if reasons.contains(&nixflash_device::ProtectionReason::TooSmall) =>
        {
            report(
                "plan",
                "target_too_small",
                "select_unprotected_virtual_target",
            )
        }
        DeviceError::Protected(_) | DeviceError::InvalidTarget | DeviceError::Locked => report(
            "plan",
            "protected_device",
            "select_unprotected_virtual_target",
        ),
        DeviceError::IdentityChanged => report(
            "confirmation",
            "identity_changed",
            "reselect_target_and_confirm",
        ),
        DeviceError::ConfirmationExpired => report(
            "confirmation",
            "confirmation_expired",
            "reselect_target_and_confirm",
        ),
        DeviceError::ImageChanged => report(
            "verify",
            "verification_failed",
            "restart_from_original_image",
        ),
        DeviceError::Capacity => report(
            "plan",
            "target_too_small",
            "select_unprotected_virtual_target",
        ),
        DeviceError::Cancelled => report("write", "cancelled", "resume_with_new_operation"),
        DeviceError::Verification => report(
            "verify",
            "verification_failed",
            "restart_from_original_image",
        ),
        DeviceError::Injected(_) => report("write", "copy_failed", "restart_from_original_image"),
        DeviceError::Io(_) | DeviceError::Json(_) => {
            report("write", "copy_failed", "restart_from_original_image")
        }
    }
}

impl AppError {
    fn diagnostic(&self) -> DiagnosticReport {
        match self {
            Self::Core(error) => report_for_error(error),
            Self::Device(error) => device_diagnostic(error),
            Self::Install(error) => match error {
                InstallError::BundleIncomplete => report(
                    "install",
                    "bundle_incomplete",
                    "provide_complete_offline_bundle",
                ),
                InstallError::ProtectedTarget => report(
                    "install",
                    "protected_device",
                    "select_unprotected_virtual_target",
                ),
                InstallError::ConfirmationExpired => report(
                    "confirmation",
                    "confirmation_expired",
                    "reselect_target_and_confirm",
                ),
                InstallError::MachineChanged => report(
                    "confirmation",
                    "identity_changed",
                    "reselect_target_and_confirm",
                ),
                InstallError::WitnessChanged => report(
                    "verify",
                    "verification_failed",
                    "restart_from_original_image",
                ),
                InstallError::Incomplete { .. } => {
                    report("install", "install_failed", "restart_from_original_image")
                }
                InstallError::Device(error) => device_diagnostic(error),
                InstallError::Io(_) => {
                    report("install", "install_failed", "retry_on_new_virtual_disk")
                }
            },
            Self::Io(_) | Self::Json(_) | Self::Input => {
                report("inspection", "invalid_project", "select_valid_project")
            }
        }
    }
}

#[derive(Debug, Serialize)]
struct ExportOutput {
    manifest: ImageManifest,
    image_path: PathBuf,
    manifest_path: PathBuf,
}

#[derive(Debug, Serialize)]
struct DevicesOutput {
    inventory: Inventory,
    eligibility: Vec<nixflash_device::Eligibility>,
}

#[derive(Debug, Serialize)]
struct VirtualPlanOutput {
    plan: nixflash_device::WritePlan,
    phrase: String,
}

#[derive(Debug, Serialize)]
struct InstallPlanOutput {
    flash_phrase: String,
    install_phrase: String,
    plan_id: String,
}

#[derive(Debug, Serialize)]
struct DemoOutput {
    manifest: ImageManifest,
    copy: nixflash_device::CopyReport,
    install: InstallReport,
}

fn print_json<T: Serialize>(value: &T) -> Result<()> {
    println!("{}", serde_json::to_string_pretty(value)?);
    Ok(())
}

fn consent(revision: &str, lock_sha256: &str, accept: bool) -> Consent {
    Consent {
        source_revision: revision.into(),
        lock_sha256: lock_sha256.into(),
        accepted: accept,
    }
}

fn existing_directory(path: &Path) -> Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(AppError::Input);
    }
    Ok(())
}

fn virtual_plan(image: &Path, disk: &Path) -> Result<nixflash_device::WritePlan> {
    let device = inspect_virtual(disk)?;
    let inventory = Inventory {
        generation: 1,
        devices: vec![device.clone()],
    };
    let (_, sha256) = hash_raw_file(image)?;
    Ok(create_plan(
        &inventory,
        &device.identity.id,
        image,
        &sha256,
    )?)
}

struct InstallContext {
    inventory: Inventory,
    plan: nixflash_device::WritePlan,
    request: InstallRequest,
}

fn install_context(
    image: &Path,
    manifest_path: &Path,
    target: &Path,
    boot: &Path,
    witness: &Path,
    machine_id: &str,
) -> Result<InstallContext> {
    let manifest = verify_export(image, manifest_path)?;
    let boot = inspect_virtual(boot)?;
    let target = inspect_virtual(target)?;
    let witness = inspect_virtual(witness)?;
    let inventory = Inventory {
        generation: 1,
        devices: vec![boot.clone(), target.clone(), witness.clone()],
    };
    let plan = create_plan(&inventory, &target.identity.id, image, &manifest.sha256)?;
    let available: Vec<String> = REQUIRED_COMPONENTS
        .iter()
        .map(|component| (*component).to_string())
        .collect();
    let bundle = create_offline_bundle(&manifest, &available);
    let request = InstallRequest {
        bundle,
        target: target.identity.clone(),
        boot_device_id: boot.identity.id.clone(),
        witness_device_ids: vec![witness.identity.id.clone()],
        machine_id: machine_id.into(),
        confirmation_token: None,
    };
    Ok(InstallContext {
        inventory,
        plan,
        request,
    })
}

fn demo_project() -> Result<(TempDir, PathBuf)> {
    let temp = tempfile::tempdir()?;
    let root = temp.path().join("projet démonstratif");
    fs::create_dir(&root)?;
    fs::write(root.join("flake.nix"), "synthetic demo — never evaluated")?;
    fs::write(root.join("flake.lock"), "{}")?;
    fs::write(
        root.join("nixflash.toml"),
        r#"schema_version = 1
[[profiles]]
id = "pc-uefi-installer"
name = "PC UEFI — démonstrateur"
description = "Image synthétique non amorçable"
architecture = "x86_64"
kind = "installer"
encoding = "raw"
target_attribute = "packages.x86_64-linux.installer"
"#,
    )?;
    for args in [
        vec!["init", "-q"],
        vec!["config", "user.email", "tests@example.invalid"],
        vec!["config", "user.name", "NixFlash Demo"],
        vec!["add", "."],
        vec!["commit", "-q", "-m", "demo"],
    ] {
        let status = std::process::Command::new("git")
            .arg("-C")
            .arg(&root)
            .args(args)
            .env("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z")
            .env("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z")
            .status()?;
        if !status.success() {
            return Err(AppError::Input);
        }
    }
    Ok((temp, root))
}

fn demo(output: &Path) -> Result<DemoOutput> {
    existing_directory(output)?;
    let (_project_temp, root) = demo_project()?;
    let snapshot = inspect_project(&root)?;
    let profile = snapshot.profiles.first().ok_or(AppError::Input)?.clone();
    let consent = consent(&snapshot.revision, &snapshot.lock_sha256, true);
    let workspace = tempfile::tempdir()?;
    let request = nixflash_core::BuildRequest {
        snapshot: snapshot.clone(),
        profile,
        consent,
        workspace: workspace.path().to_path_buf(),
    };
    let built = SyntheticBuilder { size_bytes: 65536 }
        .build(&request, &std::sync::atomic::AtomicBool::new(false))?;
    let exported = export_image(&built, output, &std::sync::atomic::AtomicBool::new(false))?;
    let manifest = verify_export(&exported.image_path, &exported.manifest_path)?;
    let capacity = manifest.size_bytes + 8192;
    let copy_disk = VirtualDisk::create(&output.join("copy.virtual"), capacity)?;
    let target = VirtualDisk::create(&output.join("target.virtual"), capacity)?;
    let boot = VirtualDisk::create(&output.join("boot.virtual"), capacity)?;
    let witness = VirtualDisk::create(&output.join("witness.virtual"), capacity)?;
    let inventory = Inventory {
        generation: 1,
        devices: vec![
            copy_disk.clone(),
            target.clone(),
            boot.clone(),
            witness.clone(),
        ],
    };
    let mut copy_plan = create_plan(
        &inventory,
        &copy_disk.identity.id,
        &exported.image_path,
        &manifest.sha256,
    )?;
    let copy_phrase = confirmation_phrase(&copy_plan);
    let copy_token = confirm_plan(&mut copy_plan, &copy_phrase)?;
    let copy = flash_virtual(
        &copy_plan,
        &copy_token,
        &inventory,
        &exported.image_path,
        &std::sync::atomic::AtomicBool::new(false),
    )?;
    let mut install_plan = create_plan(
        &inventory,
        &target.identity.id,
        &exported.image_path,
        &manifest.sha256,
    )?;
    let flash_phrase = confirmation_phrase(&install_plan);
    confirm_plan(&mut install_plan, &flash_phrase)?;
    let available: Vec<String> = REQUIRED_COMPONENTS
        .iter()
        .map(|component| (*component).to_string())
        .collect();
    let bundle = create_offline_bundle(&manifest, &available);
    let mut install_request = InstallRequest {
        bundle,
        target: target.identity.clone(),
        boot_device_id: boot.identity.id.clone(),
        witness_device_ids: vec![witness.identity.id.clone()],
        machine_id: "virtual-demo".into(),
        confirmation_token: None,
    };
    let install_phrase = install_confirmation_phrase(&install_request, &install_plan);
    confirm_install(
        &mut install_request,
        &install_plan,
        "virtual-demo",
        &install_phrase,
    )?;
    let install = install_virtual(
        &install_request,
        &inventory,
        &exported.image_path,
        &install_plan,
        "virtual-demo",
        &std::sync::atomic::AtomicBool::new(false),
    )?;
    Ok(DemoOutput {
        manifest,
        copy,
        install,
    })
}

fn run(cli: Cli) -> Result<()> {
    match cli.command {
        Commands::Doctor { output } => {
            print_json(&nixflash_core::doctor::checks(output.as_deref()))
        }
        Commands::Lifecycle { area, action } => {
            use std::io::Read;
            let mut input = Vec::new();
            std::io::stdin().take(131073).read_to_end(&mut input)?;
            if input.len() > 131072 {
                return Err(AppError::Input);
            }
            let mut args: serde_json::Value = serde_json::from_slice(&input)?;
            if !args.is_object() {
                return Err(AppError::Input);
            }
            args["area"] = area.into();
            args["action"] = action.into();
            match nixflash_core::lifecycle::dispatch(&args) {
                Ok(value) => print_json(&value),
                Err(code) => {
                    eprintln!("{code}");
                    Err(AppError::Input)
                }
            }
        }
        Commands::Jobs { id } => {
            let jobs = nixflash_core::jobs::Registry::local()?.history()?;
            if let Some(id) = id {
                print_json(
                    &jobs
                        .iter()
                        .find(|job| job.id == id)
                        .ok_or(AppError::Input)?,
                )
            } else {
                print_json(&jobs)
            }
        }
        Commands::Cancel { id } => {
            nixflash_core::jobs::Registry::local()?.cancel(&id)?;
            print_json(&serde_json::json!({"requested": id}))
        }
        Commands::Pi {
            project,
            profile,
            output,
            imager,
            inspect,
            reuse,
            dashboard,
        } => pi::run(
            &project, &profile, output, imager, inspect, reuse, dashboard,
        )
        .map_err(|error| {
            eprintln!("Préparation Pi interrompue • {error}");
            error
        }),
        Commands::Inspect { project } => print_json(&inspect_project(&project)?),
        Commands::Profiles {
            project,
            revision,
            lock_sha256,
            accept,
        } => print_json(&list_profiles(
            &project,
            &consent(&revision, &lock_sha256, accept),
        )?),
        Commands::Export {
            project,
            profile,
            revision,
            lock_sha256,
            output,
            accept,
            synthetic,
            nix_program,
            dashboard,
        } => {
            existing_directory(&output)?;
            let snapshot = inspect_project(&project)?;
            let profile = snapshot
                .profiles
                .iter()
                .find(|item| item.id == profile)
                .ok_or(AppError::Input)?
                .clone();
            let workspace = tempfile::tempdir()?;
            let request = nixflash_core::BuildRequest {
                snapshot: snapshot.clone(),
                profile,
                consent: consent(&revision, &lock_sha256, accept),
                workspace: workspace.path().to_path_buf(),
            };
            let cancel = std::sync::atomic::AtomicBool::new(false);
            let exported = if synthetic {
                let built = SyntheticBuilder::default().build(&request, &cancel)?;
                export_image(&built, &output, &cancel)?
            } else {
                let builder = nix_program
                    .map(NixBuilder::with_program)
                    .unwrap_or_default();
                dashboard.run(builder, &request, &output, false)?
            };
            print_json(&ExportOutput {
                manifest: exported.manifest,
                image_path: exported.image_path,
                manifest_path: exported.manifest_path,
            })
        }
        Commands::Verify { image, manifest } => print_json(&verify_export(&image, &manifest)?),
        Commands::Devices { source } => {
            let inventory = scan_linux(&source)?;
            let eligibility = inventory
                .devices
                .iter()
                .map(|device| evaluate_device(device, 0))
                .collect();
            print_json(&DevicesOutput {
                inventory,
                eligibility,
            })
        }
        Commands::PlanVirtual { image, disk } => {
            let plan = virtual_plan(&image, &disk)?;
            let phrase = confirmation_phrase(&plan);
            print_json(&VirtualPlanOutput { plan, phrase })
        }
        Commands::FlashVirtual {
            image,
            disk,
            phrase,
        } => {
            let mut plan = virtual_plan(&image, &disk)?;
            let token = confirm_plan(&mut plan, &phrase)?;
            let device = inspect_virtual(&disk)?;
            let inventory = Inventory {
                generation: 1,
                devices: vec![device],
            };
            print_json(&flash_virtual(
                &plan,
                &token,
                &inventory,
                &image,
                &std::sync::atomic::AtomicBool::new(false),
            )?)
        }
        Commands::PlanInstall {
            image,
            manifest,
            target,
            boot,
            witness,
            machine_id,
        } => {
            let context =
                install_context(&image, &manifest, &target, &boot, &witness, &machine_id)?;
            let output = InstallPlanOutput {
                flash_phrase: confirmation_phrase(&context.plan),
                install_phrase: install_confirmation_phrase(&context.request, &context.plan),
                plan_id: context.plan.plan_id.clone(),
            };
            print_json(&output)
        }
        Commands::InstallVirtual {
            image,
            manifest,
            target,
            boot,
            witness,
            machine_id,
            flash_phrase,
            install_phrase,
        } => {
            let context =
                install_context(&image, &manifest, &target, &boot, &witness, &machine_id)?;
            let mut plan = context.plan.clone();
            confirm_plan(&mut plan, &flash_phrase)?;
            let mut request = context.request.clone();
            confirm_install(&mut request, &plan, &machine_id, &install_phrase)?;
            print_json(&install_virtual(
                &request,
                &context.inventory,
                &image,
                &plan,
                &machine_id,
                &std::sync::atomic::AtomicBool::new(false),
            )?)
        }
        Commands::Demo { output } => print_json(&demo(&output)?),
        Commands::Diagnostic {
            phase,
            code,
            action,
            architecture,
            target_attribute,
        } => {
            let architecture = match architecture.as_deref() {
                Some("x86_64") => Some(Architecture::X86_64),
                Some("aarch64") => Some(Architecture::Aarch64),
                Some(_) => return Err(AppError::Input),
                None => None,
            };
            print_json(&shareable_report(
                &phase,
                &code,
                &action,
                architecture,
                target_attribute,
            )?)
        }
    }
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!(
                "{}",
                serde_json::to_string(&error.diagnostic())
                    .unwrap_or_else(|_| "{\"code\":\"invalid_project\"}".into())
            );
            ExitCode::FAILURE
        }
    }
}
