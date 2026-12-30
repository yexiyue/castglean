//! Application contracts. Database rows and framework types never cross IPC.
use super::messages::MessageParts;
use crate::llm::{ModelSelection, ReasoningSetting};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type, thiserror::Error)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AiError {
    #[error("invalid_request")]
    InvalidRequest,
    #[error("not_found")]
    NotFound,
    #[error("conflict")]
    Conflict,
    #[error("busy")]
    Busy,
    #[error("configuration_changed")]
    ConfigurationChanged,
    #[error("configuration_unavailable")]
    ConfigurationUnavailable,
    #[error("budget_exhausted")]
    BudgetExhausted,
    #[error("storage_failed")]
    StorageFailed,
}
impl From<sea_orm::DbErr> for AiError {
    fn from(_: sea_orm::DbErr) -> Self {
        Self::StorageFailed
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Configuration {
    pub selection: ModelSelection,
    pub revision: u32,
    /// Per-run reasoning override. `None` keeps the model's configured
    /// default effort; an override is validated against the per-model catalog
    /// when the lease resolves. Frozen with the run at creation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<ReasoningSetting>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Budget {
    pub requests: u32,
    pub input_bytes: u32,
    pub tool_calls: u32,
    pub tool_bytes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RunStatus {
    Queued,
    Running,
    Cancelling,
    WaitingForInput,
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RunFailure {
    Interrupted,
    Cancelled,
    Timeout,
    BudgetExhausted,
    ConfigurationChanged,
    ConfigurationUnavailable,
    Authentication,
    CredentialUnavailable,
    PermissionDenied,
    RequestRejected,
    ModelNotFound,
    CapabilityUnavailable,
    RateLimited,
    Network,
    ServiceUnavailable,
    ContextOverflow,
    TooLarge,
    StaleProject,
    InvalidResponse,
    ToolFailed,
    StorageFailed,
    Unknown,
}
impl RunFailure {
    pub(crate) fn key(self) -> String {
        serde_json::to_value(self)
            .ok()
            .and_then(|value| value.as_str().map(str::to_owned))
            .unwrap_or_else(|| "unknown".into())
    }
}

impl RunStatus {
    pub(crate) fn storage_key(self) -> Result<String, AiError> {
        match encode(&self)? {
            serde_json::Value::String(key) => Ok(key),
            _ => Err(AiError::InvalidRequest),
        }
    }

    pub(crate) fn parse(value: &str) -> Result<Self, AiError> {
        serde_json::from_value(serde_json::Value::String(value.into()))
            .map_err(|_| AiError::StorageFailed)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateSession {
    pub id: String,
    pub project_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Trigger {
    Message { message: String },
    Compact,
    Retry { run_id: String },
    Continue { run_id: String, message: String },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WorkspaceAction {
    #[default]
    Auto,
    Analyze,
    Listen,
    Cast,
    Compact,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WorkspaceContext {
    pub action: WorkspaceAction,
    pub chapter_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(skip)]
    pub(crate) analysis_base_revision: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<crate::chapter_analysis::SelectionAttributionTarget>,
    /// Local source for a casting preview only. Does not scope the assistant to attribution.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audition: Option<crate::chapter_analysis::FrozenExcerpt>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StartRun {
    #[serde(default)]
    #[specta(type = Vec<specta_typescript::Unknown>)]
    pub resume: Vec<ag_ui::ResumeEntry>,
    #[serde(default)]
    pub workspace_context: Option<WorkspaceContext>,
    pub session_id: String,
    pub request_id: String,
    pub configuration: Configuration,
    pub confirm_rebind: bool,
    pub expected_project_revision: u32,
    pub trigger: Trigger,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionInfo {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub configuration: Option<Configuration>,
    pub context_compaction_run_id: Option<String>,
    pub budget: Budget,
    pub sequence: u32,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunInfo {
    pub workspace_context: Option<WorkspaceContext>,
    pub started_at_seconds: Option<u32>,
    pub elapsed_seconds: Option<u32>,
    pub id: String,
    pub session_id: String,
    pub retry_of: Option<String>,
    pub status: RunStatus,
    pub configuration: Configuration,
    pub base_revision: u32,
    pub budget: Budget,
    pub error: Option<RunFailure>,
}

impl RunInfo {
    pub(super) fn can_fork_reply(&self) -> bool {
        self.status == RunStatus::Succeeded
            && self.workspace_context.as_ref().is_some_and(|context| {
                context.action == WorkspaceAction::Auto && context.selection.is_none()
            })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TokenUsage {
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub cached_input_tokens: Option<u32>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub usage: Option<TokenUsage>,
    pub id: String,
    pub run_id: Option<String>,
    pub ordinal: u32,
    pub role: String,
    pub version: u32,
    pub parts: MessageParts,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryPage {
    pub plan: Vec<super::plan::PlanItem>,
    #[specta(type = Vec<specta_typescript::Unknown>)]
    pub interrupts: Vec<serde_json::Value>,
    pub contexts: std::collections::BTreeMap<String, WorkspaceContext>,
    pub session: SessionInfo,
    pub messages: Vec<Message>,
    pub runs: Vec<RunInfo>,
    pub run: Option<RunInfo>,
    pub before: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SessionCursor {
    pub created_at: String,
    pub id: String,
}
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionPage {
    pub focus: Option<super::focus::AssistantFocus>,
    pub sessions: Vec<SessionInfo>,
    pub before: Option<SessionCursor>,
}

pub(super) fn encode<T: Serialize>(value: &T) -> Result<serde_json::Value, AiError> {
    serde_json::to_value(value).map_err(|_| AiError::InvalidRequest)
}
pub(super) fn decode<T: serde::de::DeserializeOwned>(
    value: serde_json::Value,
) -> Result<T, AiError> {
    serde_json::from_value(value).map_err(|_| AiError::StorageFailed)
}

#[cfg(test)]
mod configuration_tests {
    use super::*;

    fn selection() -> ModelSelection {
        ModelSelection {
            connection_id: "c".into(),
            model_id: "m".into(),
        }
    }

    #[test]
    fn reasoning_override_is_optional_and_round_trips() {
        let legacy: Configuration = serde_json::from_value(serde_json::json!({
            "selection": {"connectionId": "c", "modelId": "m"},
            "revision": 3
        }))
        .unwrap();
        assert_eq!(legacy.reasoning, None);
        let with_override: Configuration = serde_json::from_value(serde_json::json!({
            "selection": {"connectionId": "c", "modelId": "m"},
            "revision": 3,
            "reasoning": "high"
        }))
        .unwrap();
        assert_eq!(with_override.reasoning, Some(ReasoningSetting::High));
        assert_eq!(
            serde_json::to_value(&with_override).unwrap()["reasoning"],
            "high"
        );
        // None 序列化时省略，旧格式读者不会看到空字段。
        let omitted = serde_json::to_value(&legacy).unwrap();
        assert!(omitted.get("reasoning").is_none());
        let _ = selection();
    }
}
