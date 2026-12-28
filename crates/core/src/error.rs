use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("projet invalide: {0}")]
    InvalidProject(String),
    #[error("consentement requis ou périmé")]
    ConsentRequired,
    #[error("opération annulée")]
    Cancelled,
    #[error("mode Éco non confirmé, vérifier powerprofilesctl ou relancer sans --eco")]
    EcoUnavailable,
    #[error("constructeur indisponible: {0}")]
    BuilderUnavailable(String),
    #[error("construction Nix échouée: {0}")]
    Nix(String),
    #[error("sortie de construction ambiguë")]
    AmbiguousOutput,
    #[error("flux tronqué ou invalide: {0}")]
    InvalidStream(String),
    #[error("la destination existe déjà")]
    DestinationExists,
    #[error("empreinte ou manifeste invalide")]
    InvalidManifest,
    #[error("erreur de diagnostic")]
    InvalidDiagnostic,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Toml(#[from] toml::de::Error),
}
