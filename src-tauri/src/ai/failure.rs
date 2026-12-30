//! Shared safe execution failure classification for both native Agent paths.
use super::RunFailure;

pub(crate) fn provider(error: crate::llm::LlmError) -> RunFailure {
    use crate::llm::LlmError;
    match error {
        LlmError::Timeout => RunFailure::Timeout,
        LlmError::Cancelled => RunFailure::Cancelled,
        LlmError::Authentication => RunFailure::Authentication,
        LlmError::CredentialUnavailable => RunFailure::CredentialUnavailable,
        LlmError::PermissionDenied => RunFailure::PermissionDenied,
        LlmError::RequestRejected => RunFailure::RequestRejected,
        LlmError::ModelNotFound => RunFailure::ModelNotFound,
        LlmError::CapabilityUnavailable => RunFailure::CapabilityUnavailable,
        LlmError::RateLimited => RunFailure::RateLimited,
        LlmError::ServiceUnavailable => RunFailure::ServiceUnavailable,
        LlmError::Network => RunFailure::Network,
        LlmError::TooLarge => RunFailure::TooLarge,
        LlmError::InvalidResponse => RunFailure::InvalidResponse,
        LlmError::ReadFailed | LlmError::WriteFailed => RunFailure::StorageFailed,
        LlmError::Conflict | LlmError::Busy => RunFailure::ConfigurationChanged,
        LlmError::InvalidConfiguration | LlmError::UnsupportedVersion => {
            RunFailure::ConfigurationUnavailable
        }
    }
}

#[cfg(test)]
pub(crate) fn prompt(error: rig_agent::run::PromptError) -> RunFailure {
    use rig_agent::run::PromptError;
    use rig_core::error::{ErrorKind, ProviderError};
    match error {
        PromptError::Provider(e) => provider(crate::llm::provider_failure(e)),
        PromptError::Report(report) if matches!(report.kind, ErrorKind::Tool(_)) => {
            RunFailure::ToolFailed
        }
        PromptError::Report(report) => provider(crate::llm::provider_failure(
            ProviderError::Relayed(Box::new(report)),
        )),
        PromptError::Cancelled { .. } => RunFailure::Cancelled,
        PromptError::MaxTurns { .. } => RunFailure::BudgetExhausted,
        PromptError::Memory { .. } => RunFailure::StorageFailed,
        PromptError::UnknownToolCall { .. } => RunFailure::ToolFailed,
        _ => RunFailure::InvalidResponse,
    }
}

pub(crate) fn valid_response(response: &rig_core::completion::CompletionResponse) -> bool {
    response.error.is_none()
        && response.aborted.is_none()
        && !response
            .finish_reason()
            .is_some_and(|reason| reason.truncated_output())
}
