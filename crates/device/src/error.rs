use crate::ProtectionReason;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum DeviceError {
    #[error("cible protégée: {0:?}")]
    Protected(Vec<ProtectionReason>),
    #[error("cible virtuelle invalide")]
    InvalidTarget,
    #[error("identité de la cible modifiée")]
    IdentityChanged,
    #[error("confirmation absente ou périmée")]
    ConfirmationExpired,
    #[error("image modifiée")]
    ImageChanged,
    #[error("capacité insuffisante")]
    Capacity,
    #[error("cible déjà verrouillée")]
    Locked,
    #[error("opération annulée")]
    Cancelled,
    #[error("synchronisation ou relecture échouée")]
    Verification,
    #[error("fault injectée: {0}")]
    Injected(String),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}
