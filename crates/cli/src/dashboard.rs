use super::Result;
use clap::Args;
use nixflash_core::{
    jobs::Registry,
    monitor::{BuildMonitor, BuildStatus, Outcome, Phase},
    BuildRequest, CoreError, ExportedImage, NixBuilder,
};
use std::io::{self, IsTerminal, Write};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

#[derive(Debug, Args, Default)]
pub(super) struct Options {
    /// Demander un maintien Éco temporaire. Refuser si non confirmé au départ.
    #[arg(long)]
    eco: bool,
    /// Demander une notification locale après vérification ou échec.
    #[arg(long)]
    notify: bool,
    /// Afficher aussi les mesures sur stderr redirigé (désactivé par défaut).
    #[arg(long, conflicts_with = "no_progress")]
    progress: bool,
    /// Désactiver le tableau de bord du terminal.
    #[arg(long)]
    no_progress: bool,
}

fn elapsed(seconds: u64) -> String {
    format!(
        "{:02}:{:02}:{:02}",
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60
    )
}

fn reading(value: Option<f64>, unit: &str) -> String {
    value.map_or_else(|| "—".into(), |v| format!("{v:.0}{unit}"))
}

fn lines(status: &BuildStatus) -> [String; 3] {
    let host = &status.host;
    let activity = &status.activity;
    let phase = match status.phase {
        Phase::Preparing => "Préparation",
        Phase::Building => "Construction Nix",
        Phase::Exporting => "Export et SHA-256",
        Phase::Verifying => "Relecture SHA-256",
    };
    let profile = match status.profile {
        Some("power-saver") => "Éco",
        _ if status.eco_requested => "Éco non confirmé",
        Some("balanced") => "Équilibré",
        Some("performance") => "Performance",
        _ => "—",
    };
    let ram = match (host.memory_used_bytes, host.memory_total_bytes) {
        (Some(used), Some(total)) => format!(
            "{:.1}/{:.1} Gio",
            used as f64 / 1073741824.,
            total as f64 / 1073741824.
        ),
        _ => "—".to_string(),
    };
    let total = activity
        .expected
        .map_or_else(|| "?".into(), |n| n.to_string());
    let component: String = activity
        .component
        .as_deref()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || "+._-".contains(*c))
        .take(33)
        .collect();
    let component = if component.is_empty() {
        "—"
    } else {
        &component
    };
    [
        format!(
            "{} · {phase} · {profile} · Nix {}/{total}",
            elapsed(status.elapsed_secs),
            activity.built
        ),
        format!(
            "CPU {} · {} · RAM {ram} · AMDGPU {}",
            reading(host.cpu_percent, "%"),
            reading(host.temperature_c, "°C"),
            reading(host.power_w, " W")
        ),
        format!(
            "Calculs {} · Transferts {} · {component}",
            activity.building, activity.downloading
        ),
    ]
}

fn render(status: &BuildStatus, interactive: bool, redraw: bool) {
    let rows = lines(status);
    let mut output = io::stderr().lock();
    if interactive {
        if redraw {
            let _ = write!(output, "\x1b[3A");
        }
        for row in rows {
            let _ = writeln!(output, "\r\x1b[2K{row}");
        }
    } else {
        let _ = writeln!(output, "{}", rows.join(" · "));
    }
}

impl Options {
    pub fn run(
        &self,
        builder: NixBuilder,
        request: &BuildRequest,
        destination: &Path,
        archive: bool,
    ) -> Result<ExportedImage> {
        nixflash_core::validate_consent(&request.snapshot, &request.consent)?;
        let registry = Registry::local()?;
        let worker = registry.begin(request, &builder).inspect_err(|error| {
            if matches!(error, CoreError::Io(e) if e.kind() == io::ErrorKind::WouldBlock) {
                eprintln!("Opération déjà active • nixflash jobs");
            }
        })?;
        eprintln!("NixFlash • {}", worker.current().id);
        let id = worker.current().id.clone();
        let job = BuildMonitor::new(self.eco);
        let terminal = io::stderr().is_terminal();
        let interactive = terminal && std::env::var("TERM").is_ok_and(|v| v != "dumb");
        let display = !self.no_progress && (terminal || self.progress);
        let result = std::thread::scope(|scope| {
            let (stop, receiver) = mpsc::channel::<()>();
            let monitor = &job;
            if display {
                scope.spawn(move || {
                    let mut redraw = false;
                    loop {
                        let status = monitor.snapshot();
                        if receiver.try_recv().is_ok() {
                            break;
                        }
                        render(&status, interactive, redraw);
                        redraw = true;
                        let delay = Duration::from_secs(if interactive { 2 } else { 10 });
                        if !matches!(
                            receiver.recv_timeout(delay),
                            Err(mpsc::RecvTimeoutError::Timeout)
                        ) {
                            break;
                        }
                    }
                });
            }
            let result = worker.run(&job, builder, request, destination, archive);
            let _ = stop.send(());
            result
        });
        if archive && result.is_ok() {
            let jobs = registry.history()?;
            if let Some(path) = jobs
                .iter()
                .find(|j| j.id == id)
                .and_then(|j| j.archive.as_ref())
            {
                eprintln!("Archive • {path:?}");
            } else {
                eprintln!("Archive indisponible • image vérifiée et conservée");
            }
        }
        let (outcome, label) = match &result {
            Ok(_) => (Outcome::Verified, "Image relue et vérifiée"),
            Err(CoreError::Cancelled) => (Outcome::Cancelled, "Préparation annulée"),
            Err(_) => (Outcome::Failed, "Échec de la préparation"),
        };
        if display {
            eprintln!("{label} · {}", elapsed(job.elapsed_secs()));
        }
        if self.notify && !outcome.notify() {
            eprintln!("Notification de bureau indisponible.");
        }
        Ok(result?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nixflash_core::{activity::Activity, monitor::HostMetrics};

    #[test]
    fn unknown_total_is_not_a_percentage_and_missing_sensors_are_explicit() {
        let mut status = BuildStatus {
            elapsed_secs: 3700,
            phase: Phase::Building,
            host: HostMetrics::default(),
            profile: None,
            eco_requested: true,
            eco_active: false,
            activity: Activity::default(),
        };
        let report = lines(&status).join("\n");
        assert!(report.contains("01:01:40"));
        assert!(report.contains("0/?") && !report.contains('%'));
        assert!(report.contains("Éco non confirmé") && report.contains("AMDGPU —"));
        status.activity.expected = Some(8);
        status.activity.built = 3;
        status.activity.component = Some("example-1\x1b\n".into());
        status.host.cpu_percent = Some(76.);
        let report = lines(&status).join(" ");
        assert!(report.contains("3/8") && report.contains("76%"));
        assert!(!report.contains(['\n', '\x1b']));
    }

    #[test]
    fn opt_in_features_do_not_apply_to_inspection_or_simulation() {
        use crate::Cli;
        use clap::Parser;
        for args in [
            vec!["pi", "repo", "--inspect", "--eco"],
            vec!["pi", "repo", "--inspect", "--notify"],
            vec!["pi", "repo", "--progress", "--no-progress"],
            vec![
                "export",
                "repo",
                "pi5",
                "rev",
                "lock",
                "out",
                "--synthetic",
                "--eco",
            ],
        ] {
            assert!(Cli::try_parse_from(std::iter::once("nixflash").chain(args)).is_err());
        }
        assert!(Cli::try_parse_from(["nixflash", "pi", "repo", "--eco", "--notify"]).is_ok());
    }
}
