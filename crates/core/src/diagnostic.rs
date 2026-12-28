use crate::{Architecture, CoreError, DiagnosticReport};

pub const DIAGNOSTIC_PHASES: &[&str] = &[
    "inspection",
    "consent",
    "profile",
    "build",
    "export",
    "inventory",
    "plan",
    "confirmation",
    "write",
    "verify",
    "install",
    "reboot",
];
pub const DIAGNOSTIC_CODES: &[&str] = &[
    "invalid_project",
    "consent_required",
    "builder_unavailable",
    "eco_unavailable",
    "build_failed",
    "cancelled",
    "truncated_input",
    "destination_exists",
    "ambiguous_output",
    "protected_device",
    "target_too_small",
    "identity_changed",
    "confirmation_expired",
    "copy_failed",
    "verification_failed",
    "bundle_incomplete",
    "install_failed",
    "unsupported",
];
pub const DIAGNOSTIC_ACTIONS: &[&str] = &[
    "select_valid_project",
    "review_source_and_consent",
    "install_nix_or_select_synthetic",
    "retry_build",
    "check_profile_or_disable_eco",
    "resume_with_new_operation",
    "choose_new_destination",
    "select_supported_profile",
    "select_unprotected_virtual_target",
    "reselect_target_and_confirm",
    "restart_from_original_image",
    "provide_complete_offline_bundle",
    "retry_on_new_virtual_disk",
    "use_supported_virtual_profile",
];

pub fn shareable_report(
    phase: &str,
    code: &str,
    action: &str,
    architecture: Option<Architecture>,
    target_attribute: Option<String>,
) -> Result<DiagnosticReport, CoreError> {
    if !DIAGNOSTIC_PHASES.contains(&phase)
        || !DIAGNOSTIC_CODES.contains(&code)
        || !DIAGNOSTIC_ACTIONS.contains(&action)
    {
        return Err(CoreError::InvalidDiagnostic);
    }
    if let Some(attribute) = &target_attribute {
        if attribute.len() > 256
            || !(attribute.starts_with("packages.")
                || attribute.starts_with("nixosConfigurations."))
            || !attribute
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        {
            return Err(CoreError::InvalidDiagnostic);
        }
    }
    Ok(DiagnosticReport {
        phase: phase.into(),
        code: code.into(),
        action: action.into(),
        architecture,
        target_attribute,
    })
}

pub fn report_for_error(error: &CoreError) -> DiagnosticReport {
    let (phase, code, action) = match error {
        CoreError::InvalidProject(_) => ("inspection", "invalid_project", "select_valid_project"),
        CoreError::ConsentRequired => ("consent", "consent_required", "review_source_and_consent"),
        CoreError::BuilderUnavailable(_) => (
            "build",
            "builder_unavailable",
            "install_nix_or_select_synthetic",
        ),
        CoreError::Nix(_) => ("build", "build_failed", "retry_build"),
        CoreError::EcoUnavailable => ("build", "eco_unavailable", "check_profile_or_disable_eco"),
        CoreError::Cancelled => ("build", "cancelled", "resume_with_new_operation"),
        CoreError::AmbiguousOutput => ("build", "ambiguous_output", "select_supported_profile"),
        CoreError::InvalidStream(_) => ("export", "truncated_input", "restart_from_original_image"),
        CoreError::DestinationExists => ("export", "destination_exists", "choose_new_destination"),
        CoreError::InvalidManifest => (
            "verify",
            "verification_failed",
            "restart_from_original_image",
        ),
        CoreError::InvalidDiagnostic => (
            "verify",
            "verification_failed",
            "restart_from_original_image",
        ),
        CoreError::Io(_) | CoreError::Json(_) | CoreError::Toml(_) => {
            ("inspection", "invalid_project", "select_valid_project")
        }
    };
    DiagnosticReport {
        phase: phase.into(),
        code: code.into(),
        action: action.into(),
        architecture: None,
        target_attribute: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_secrets_never_reach_shareable_report() {
        let error = CoreError::Nix(
            "token=faux-jeton /home/alice/prive git@private.example serial=XYZ".into(),
        );
        let report = report_for_error(&error);
        let encoded = serde_json::to_string(&report).unwrap();
        for secret in ["faux-jeton", "alice", "private.example", "XYZ"] {
            assert!(!encoded.contains(secret));
        }
        assert_eq!(report.code, "build_failed");
        assert!(!report.action.is_empty());
    }

    #[test]
    fn arbitrary_fields_are_rejected() {
        assert!(
            shareable_report("build", "secret /home/alice", "retry_build", None, None).is_err()
        );
        assert!(shareable_report(
            "build",
            "build_failed",
            "retry_build",
            None,
            Some("packages.x86_64-linux.sd\nTOKEN=secret".into()),
        )
        .is_err());
    }
}
