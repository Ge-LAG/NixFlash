use super::{consent, existing_directory, print_json, ExportOutput, Result};
use nixflash_core::{
    imager::prepare_catalog, inspect_project, require_ready, Architecture, BuildRequest, CoreError,
    NixBuilder, ProfileKind,
};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, clap::Args)]
pub(super) struct Reuse {
    /// Prévoir le travail Nix du mode incrémental sans exporter ni épingler.
    #[arg(long, conflicts_with_all = ["inspect", "incremental", "imager", "eco", "notify", "progress", "no_progress"])]
    plan: bool,
    /// Conserver le système du profil contre le nettoyage du store Nix.
    #[arg(long, conflicts_with = "inspect")]
    incremental: bool,
    /// Archiver également le système une fois vérifié.
    #[arg(long, requires = "incremental")]
    archive: bool,
}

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
    requested: Option<String>,
    output: Option<PathBuf>,
    imager: bool,
    inspect: bool,
    reuse: Reuse,
    dashboard: super::dashboard::Options,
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
    let mut eligible = snapshot.profiles.iter().filter(|p| {
        p.architecture == Architecture::Aarch64
            && p.kind == ProfileKind::SdCard
            && requested.as_ref().is_none_or(|id| id == &p.id)
    });
    let profile = eligible
        .next()
        .ok_or_else(|| CoreError::InvalidProject("profil SD ARM64 absent".into()))?
        .clone();
    if inspect {
        return print_json(&snapshot);
    }
    if eligible.next().is_some() {
        let message = "plusieurs profils SD ARM64, préciser --profile ID";
        return Err(CoreError::InvalidProject(message.into()).into());
    }
    let id = profile.id.clone();
    eprintln!(
        "Projet {:?}\nGit {}\nVerrou SHA-256 {}\nProfil {} • {}",
        snapshot.root,
        snapshot.revision,
        snapshot.lock_sha256,
        profile.id,
        profile.target_attribute
    );
    let destination = output.unwrap_or(std::env::current_dir()?);
    existing_directory(&destination)?;
    let destination = destination.canonicalize()?;
    if destination.starts_with(&snapshot.root) {
        return Err(CoreError::InvalidProject("export requis hors du clone source".into()).into());
    }
    eprintln!("Dossier parent de l’export {destination:?}");
    if reuse.plan || reuse.incremental {
        eprintln!("Système associé • nixosConfigurations.{id}.config.system.build.toplevel");
    }
    let prompt = if reuse.plan {
        "Autoriser l’évaluation Nix et la consultation des caches pour cette révision de confiance"
    } else if reuse.incremental {
        "Autoriser la construction et conserver le système dans le store tant que le lien existe"
    } else {
        "Autoriser l’évaluation et la construction Nix de cette révision de confiance"
    };
    confirm(prompt, &snapshot.revision[..12])?;
    let workspace = tempfile::tempdir()?;
    let request = BuildRequest {
        consent: consent(&snapshot.revision, &snapshot.lock_sha256, true),
        snapshot,
        profile,
        workspace: workspace.path().to_path_buf(),
    };
    if reuse.plan {
        let _lease = nixflash_core::jobs::Registry::local()?.exclusive()?;
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let plan = NixBuilder::default().plan(&request, &cancel)?;
        let count = |n: Option<u64>| n.map_or_else(|| "?".to_owned(), |v| v.to_string());
        eprintln!(
            "Prévision • constructions {} • téléchargements {} • sorties présentes {}/2",
            count(plan.derivations_to_build),
            count(plan.paths_to_fetch),
            count(plan.local_outputs_of_two.map(|v| v as u64))
        );
        eprintln!("? signifie inconnu. Aucun export ni lien permanent créé.");
        return print_json(&plan);
    }
    eprintln!(
        "Construction Nix en cours. Les téléchargements et compilations ARM64 peuvent être longs."
    );
    let dir = tempfile::Builder::new()
        .prefix("nixflash-")
        .tempdir_in(destination)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700))?;
    }
    let mut builder = NixBuilder::default();
    if reuse.incremental {
        eprintln!("Réutilisation du store • système puis image, compteurs distincts.");
        builder = builder.with_system_root(dir.path().to_owned());
    }
    let saved = dir.keep();
    let exported = dashboard.run(builder, &request, &saved, reuse.archive)?;
    if reuse.incremental {
        let root = saved.join(format!("gc-{id}/system"));
        eprintln!("Système conservé • garder ce lien à sa place pour protéger le cache {root:?}");
    }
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
    }
    print_json(&ExportOutput {
        manifest: exported.manifest,
        image_path: exported.image_path,
        manifest_path: exported.manifest_path,
    })
}
