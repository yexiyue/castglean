//! Only projected JS frames and registered command names can cross this boundary.
use super::{Report, TelemetryState};
use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;

#[derive(Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum IpcReason {
    Storage,
    Network,
    Runtime,
    Transport,
    Unknown,
}

#[derive(Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum FrontendCategory {
    ScriptError,
    UnhandledRejection,
    RenderError,
    RouteError,
    PlaybackError,
    RecordingError,
    CloneError,
    ImportError,
    ModelSubscriptionError,
    AssistantError,
}

#[derive(Deserialize, Serialize, Type)]
pub(crate) enum JavascriptError {
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    ReferenceError,
    URIError,
    EvalError,
    AggregateError,
}

#[derive(Deserialize, Type)]
pub(crate) struct BundleFrame {
    chunk_id: String,
    lineno: u32,
    colno: u32,
}

impl BundleFrame {
    fn project(self) -> Option<serde_json::Value> {
        let id = uuid::Uuid::parse_str(&self.chunk_id).ok()?;
        // A caller-supplied basename can contain private text even without a path.
        // Source map lookup uses the release chunk ID.
        Some(
            json!({"platform":"web:javascript", "in_app":true, "filename":"bundle.js",
            "chunk_id":id.to_string(), "lineno":self.lineno, "colno":self.colno}),
        )
    }
}

#[derive(Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum FrontendFault {
    Ipc {
        command: String,
        reason: IpcReason,
    },
    Webview {
        category: FrontendCategory,
        error_type: JavascriptError,
        route: String,
        frames: Vec<BundleFrame>,
        stack: Option<String>,
        playback_id: Option<String>,
    },
}

impl FrontendFault {
    pub(crate) fn record(self, state: &TelemetryState) {
        let playback = match &self {
            Self::Webview {
                category: FrontendCategory::PlaybackError,
                playback_id: Some(id),
                ..
            } => uuid::Uuid::parse_str(id).ok(),
            _ => None,
        };
        if let Some(report) = self.project() {
            tracing::error!(target:"frontend", event = report.kind, stage = report.stage, reason = %report.reason);
            state.report_once(report, playback);
        }
    }

    pub(super) fn project(self) -> Option<Report> {
        match self {
            Self::Ipc { command, reason } => {
                if let Some(event) = crate::registered_event(&command) {
                    return Some(Report::failure("subscription_failed", event, "transport"));
                }
                let stage = crate::registered_command(&command)?;
                if stage == "frontend_log" {
                    return None;
                }
                Some(Report::failure(
                    "ipc_failed",
                    stage,
                    json!(reason).as_str()?,
                ))
            }
            Self::Webview {
                category,
                error_type,
                route,
                frames,
                stack,
                ..
            } => {
                let handled = !matches!(
                    category,
                    FrontendCategory::ScriptError | FrontendCategory::UnhandledRejection
                );
                let category = json!(category);
                let mut report = Report::failure("frontend_error", "webview", category.as_str()?);
                let mut exception = json!({"type":error_type, "value":category,
                    "mechanism":{"handled":handled,"type":category}});
                let frames: Vec<_> = frames
                    .into_iter()
                    .take(8)
                    .filter_map(BundleFrame::project)
                    .collect();
                if !frames.is_empty() {
                    exception["stacktrace"] = json!({"type":"raw","frames":frames});
                } else if let Some(stack) = stack
                    && valid_stack(&stack)
                {
                    report.fields.insert("sanitized_stack".into(), stack.into());
                }
                if matches!(
                    route.as_str(),
                    "/" | "/setup"
                        | "/import"
                        | "/models"
                        | "/settings"
                        | "/voices"
                        | "/voices/design"
                        | "/voices/clone"
                        | "/project/:id"
                        | "/other"
                ) {
                    report.fields.insert("route_template".into(), route.into());
                }
                report.fields.insert("source".into(), json!("web_frontend"));
                report.fields.insert("category".into(), category);
                report.fields.insert("error_type".into(), json!(error_type));
                report
                    .fields
                    .insert("$exception_list".into(), json!([exception]));
                Some(report)
            }
        }
    }
}

fn valid_stack(value: &str) -> bool {
    value.len() <= 256
        && value.split('\n').count() <= 8
        && value.split('\n').all(|frame| {
            let mut parts = frame.split(':');
            matches!(parts.next(), Some("<app>" | "<path>"))
                && (0..2).all(|_| {
                    parts.next().is_some_and(|n| {
                        !n.is_empty() && n.len() <= 9 && n.bytes().all(|b| b.is_ascii_digit())
                    })
                })
                && parts.next().is_none()
        })
}
