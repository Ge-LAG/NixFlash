use super::{consent, existing_directory, print_json, ExportOutput, Result};
use nixflash_core::{
    export_image, imager::prepare_catalog, inspect_project, require_ready, verify_export,
    Architecture, BuildRequest, CoreError, ImageBuilder, NixBuilder, ProfileKind,
};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

fn confirm(prompt: &str, phrase: &str) -> Result<()> {
    eprint!("{prompt} • saisir {phrase} pour continuer, Entrée pour annuler > ");
    io::stderr().flush()?;
    let mut line = String::new();
    if io::stdin().read_line(&mut line)? == 0 || line.trim() != phrase {
        return Err(CoreError::Cancelled.into());
    }
    Ok(())
}

pub(super) fn run(
    project: &Path,
    id: &str,
    output: Option<PathBuf>,
    imager: bool,
    inspect: bool,
) -> Result<()> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::MetadataExt;
        if std::fs::metadata("/proc/self")?.uid() == 0 {
            return Err(
                CoreError::InvalidProject("utiliser un compte sans élévation".into()).into(),
            );
        }
    }
    let snapshot = inspect_project(project)?;
    require_ready(&snapshot)?;
    let profile = snapshot
        .profiles
        .iter()
        .find(|p| {
            p.id == id && p.architecture == Architecture::Aarch64 && p.kind == ProfileKind::SdCard
        })
        .ok_or_else(|| CoreError::InvalidProject("profil SD ARM64 absent".into()))?
        .clone();
    eprintln!(
        "Projet {:?}\nGit {}\nVerrou SHA-256 {}\nProfil {} • {}",
        snapshot.root,
        snapshot.revision,
        snapshot.lock_sha256,
        profile.id,
        profile.target_attribute
    );
    if inspect {
        return print_json(&snapshot);
    }
    let destination = output.unwrap_or(std::env::current_dir()?);
    existing_directory(&destination)?;
    let destination = destination.canonicalize()?;
    if destination.starts_with(&snapshot.root) {
        return Err(CoreError::InvalidProject("export requis hors du clone source".into()).into());
    }
    eprintln!("Dossier parent de l’export {destination:?}");
    confirm(
        "Autoriser l’évaluation et la construction Nix de cette révision de confiance",
        &snapshot.revision[..12],
    )?;
    let workspace = tempfile::tempdir()?;
    let request = BuildRequest {
        consent: consent(&snapshot.revision, &snapshot.lock_sha256, true),
        snapshot,
        profile,
        workspace: workspace.path().to_path_buf(),
    };
    let cancel = AtomicBool::new(false);
    eprintln!(
        "Construction Nix en cours. Les téléchargements et compilations ARM64 peuvent être longs."
    );
    let built = NixBuilder::default().build(&request, &cancel)?;
    eprintln!("Export de l’image brute et calcul SHA-256…");
    let dir = tempfile::Builder::new()
        .prefix("nixflash-")
        .tempdir_in(destination)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700))?;
    }
    let exported = export_image(&built, dir.path(), &cancel)?;
    let _saved = dir.keep();
    eprintln!(
        "Image {:?}\nManifeste {:?}\nSHA-256 {}",
        exported.image_path, exported.manifest_path, exported.manifest.sha256
    );
    if imager {
        confirm("Ouvrir Imager sans choisir de disque. L’écriture effacera le support choisi dans Imager",
            "IMAGER")?;
        let catalog = prepare_catalog(
            &exported.image_path,
            &exported.manifest_path,
            &exported.manifest,
        )?;
        eprintln!("Catalogue {catalog:?}\nVérifier le profil et la capacité du support. Ignorer la personnalisation Pi OS. Laisser Imager effectuer sa vérification.");
        let paths = std::env::var_os("PATH").unwrap_or_default();
        let program = std::env::split_paths(&paths)
            .filter(|dir| dir.is_absolute())
            .filter_map(|dir| dir.join("rpi-imager").canonicalize().ok())
            .find(|bin| {
                bin.is_file() && (bin.starts_with("/nix/store") || bin.starts_with("/usr/bin"))
            })
            .ok_or_else(|| {
                CoreError::BuilderUnavailable("rpi-imager absent des chemins système".into())
            })?;
        let status = Command::new(program)
            .arg("--repo")
            .arg(catalog)
            .current_dir("/")
            .stdin(std::process::Stdio::null())
            .status()
            .map_err(|_| {
                CoreError::BuilderUnavailable(
                    "Impossible de lancer rpi-imager. L’image est conservée.".into(),
                )
            })?;
        if !status.success() {
            return Err(CoreError::BuilderUnavailable("Imager a renvoyé une erreur".into()).into());
        }
        eprintln!("Imager fermé. Aucun résultat de copie ou de démarrage déduit.");
    } else if verify_export(&exported.image_path, &exported.manifest_path)? != exported.manifest {
        return Err(CoreError::InvalidManifest.into());
    }
    print_json(&ExportOutput {
        manifest: exported.manifest,
        image_path: exported.image_path,
        manifest_path: exported.manifest_path,
    })
}
