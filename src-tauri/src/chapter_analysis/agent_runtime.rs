//! Native Rig execution shared by production and the no-write evaluation entry.
use super::agent_core::{self, SharedDraft};
use crate::ai::{
    RunFailure,
    dispatch::ToolDispatch,
    hook::{Hook, Policy, ToolOutcome},
    output::Output,
};
use crate::app_state::speech::StyleAnalysisMode;
use crate::engine::EmotionSession;
use rig_agent::tool::ToolSet;
use rig_core::{
    DynModel,
    completion::{CompletionRequest, Usage},
    operation::Completion,
};
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{sync::Arc, time::Instant};
use tokio::sync::{Mutex, watch};
use tokio_util::sync::CancellationToken;

pub(super) const PROTOCOL: &str = "chapter-attribution/1";

mod emotion;

#[derive(Default)]
pub(super) enum EmotionStrategy {
    #[default]
    Off,
    Local {
        session: Arc<EmotionSession>,
        allow_llm_on_retry: bool,
    },
    Llm,
}

impl EmotionStrategy {
    pub(super) fn resolve(
        mode: Option<StyleAnalysisMode>,
        local: impl FnOnce() -> Option<Arc<EmotionSession>>,
    ) -> Self {
        let Some(mode) = mode else { return Self::Off };
        if mode == StyleAnalysisMode::Llm {
            return Self::Llm;
        }
        let prefer_local = mode == StyleAnalysisMode::PreferLocal;
        match local() {
            Some(session) => Self::Local {
                session,
                allow_llm_on_retry: prefer_local,
            },
            None if prefer_local => Self::Llm,
            None => Self::Off,
        }
    }

    pub(super) fn allows_llm(&self) -> bool {
        matches!(
            self,
            Self::Llm
                | Self::Local {
                    allow_llm_on_retry: true,
                    ..
                }
        )
    }

    pub(super) fn local(&self) -> Option<&Arc<EmotionSession>> {
        match self {
            Self::Local { session, .. } => Some(session),
            _ => None,
        }
    }
}

pub(crate) struct Models {
    pub(super) client: DynModel<Completion>,
    pub(super) max_output: Option<u32>,
    pub(super) generation: Option<super::Generation>,
    pub(super) strategy: EmotionStrategy,
}

impl Models {
    pub(super) async fn for_job(
        model: crate::ai::tasks::Model,
        app: Option<tauri::AppHandle>,
        project: String,
    ) -> Self {
        let strategy = if let Some(app) = app {
            tokio::task::spawn_blocking(move || {
                use tauri::Manager;
                if !crate::app_state::auto_style_enabled(&app, &project) {
                    return EmotionStrategy::Off;
                }
                let mode = app
                    .state::<Arc<crate::app_state::AppState>>()
                    .style_analysis_mode(None);
                EmotionStrategy::resolve(mode.ok(), || {
                    app.state::<crate::engine::EngineState>().analysis_session()
                })
            })
            .await
            .unwrap_or_default()
        } else {
            EmotionStrategy::Off
        };
        Self {
            client: model.client,
            max_output: model.generation.model.max_output_tokens,
            generation: Some(model.generation),
            strategy,
        }
    }

    #[cfg(test)]
    pub(super) fn fixture(
        client: DynModel<Completion>,
        max_output: Option<u32>,
        emotion: Option<Arc<EmotionSession>>,
    ) -> Self {
        let mode = emotion.as_ref().map(|_| StyleAnalysisMode::PreferLocal);
        Self {
            client,
            max_output,
            generation: None,
            strategy: EmotionStrategy::resolve(mode, || emotion),
        }
    }

    #[cfg(test)]
    pub(super) fn fixture_llm(client: DynModel<Completion>, max_output: Option<u32>) -> Self {
        Self {
            strategy: EmotionStrategy::Llm,
            ..Self::fixture(client, max_output, None)
        }
    }

    pub(super) fn window<'a>(
        &'a self,
        persistence: &'a Persistence,
        revision: Option<&str>,
    ) -> WindowRun<'a> {
        WindowRun {
            persistence,
            emotion: self
                .strategy
                .local()
                .filter(|_| revision == Some(taletwill_emotion::REVISION)),
        }
    }
}

pub(super) struct WindowRun<'a> {
    persistence: &'a Persistence,
    emotion: Option<&'a Arc<EmotionSession>>,
}

#[derive(Clone)]
pub(super) struct Persistence {
    pub db: DatabaseConnection,
    pub lease: super::jobs::Job,
    pub dependencies: super::types::Dependencies,
    pub facts: Option<(Output, ToolDispatch)>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum RequestStatus {
    InFlight,
    Completed,
    InvalidResponse,
    FailedOrCancelled,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum TraceStatus {
    Running,
    Completed,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct RequestFact {
    pub input_hash: String,
    pub input_bytes: usize,
    pub tool_schema_hash: String,
    pub offered_tools: usize,
    pub elapsed_ms: Option<u64>,
    pub usage: Option<Usage>,
    pub status: RequestStatus,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Trace {
    pub id: String,
    pub protocol: String,
    pub stage: String,
    pub prompt_hash: String,
    pub requests: Vec<RequestFact>,
    pub elapsed_ms: u64,
    pub status: TraceStatus,
    pub run_id: Option<String>,
    pub started_at_ms: u64,
    pub observed_at_ms: u64,
}
struct State {
    trace: Trace,
    request_started: Option<Instant>,
    tool_started: Option<Instant>,
}
#[derive(Clone)]
struct AnalysisPolicy {
    draft: SharedDraft,
    state: Arc<Mutex<State>>,
    persistence: Option<Persistence>,
}
pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn summary(value: &Value) -> Value {
    let bytes = serde_json::to_vec(value).unwrap_or_default();
    json!({"sha256": crate::project::hash(&bytes),"bytes":bytes.len()})
}
impl Policy for AnalysisPolicy {
    fn terminal(&self) -> bool {
        self.draft.lock().is_ok_and(|draft| draft.terminal())
    }

    fn tool_name<'a>(&self, name: &'a str) -> Option<&'a str> {
        Some(agent_core::known_tool(name).unwrap_or("invalid_tool"))
    }

    fn tool_input(&self, input: &Value) -> Value {
        summary(input)
    }

    async fn before_request(
        &self,
        request: &CompletionRequest,
        bytes: &[u8],
    ) -> Result<Option<crate::llm::RequestAccounting>, RunFailure> {
        let tool_bytes =
            serde_json::to_vec(&request.tools).map_err(|_| RunFailure::InvalidResponse)?;
        let mut meter = None;
        if let Some(p) = &self.persistence {
            let db = &p.db;
            let dependencies = &p.dependencies;
            super::store::check_dependencies(db, dependencies, dependencies.analysis_revision != 0)
                .await
                .map_err(super::execution::failure)?;
            meter = p.lease.reserve(db, bytes.len()).await?;
        }
        let mut state = self.state.lock().await;
        state.trace.requests.push(RequestFact {
            input_hash: crate::project::hash(bytes),
            input_bytes: bytes.len(),
            tool_schema_hash: crate::project::hash(&tool_bytes),
            offered_tools: request.tools.len(),
            elapsed_ms: None,
            usage: None,
            status: RequestStatus::InFlight,
        });
        state.request_started = Some(Instant::now());
        Ok(meter)
    }

    async fn tool_dispatched(&self) {
        self.state.lock().await.tool_started = Some(Instant::now());
    }

    async fn completion(&self, usage: Usage, validity: Result<(), RunFailure>) {
        let mut state = self.state.lock().await;
        let elapsed = state
            .request_started
            .take()
            .map(|t| t.elapsed().as_millis() as u64);
        if let Some(request) = state.trace.requests.last_mut() {
            request.elapsed_ms = elapsed;
            request.usage = Some(usage);
            request.status = if validity.is_err() {
                RequestStatus::InvalidResponse
            } else {
                RequestStatus::Completed
            };
        }
    }

    async fn tool_result(&self, outcome: &ToolOutcome<'_>) -> (Value, bool) {
        let elapsed = self
            .state
            .lock()
            .await
            .tool_started
            .take()
            .map(|t| t.elapsed().as_millis() as u64);
        let value = outcome.value;
        let error = value.get("error").and_then(Value::as_str).filter(|code| {
            code.len() < 100 && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        });
        // Keep raw source text in the model loop, outside persisted observations.
        let observation = json!({
            "result": summary(value), "elapsedMs": elapsed, "ok": value.get("ok"), "error": error,
        });
        (observation, outcome.failed)
    }
}

pub(super) async fn run(
    model: DynModel<Completion>,
    draft: SharedDraft,
    max_output: Option<u32>,
    token: &CancellationToken,
    window: Option<&WindowRun<'_>>,
    stage: &str,
) -> (Result<(), RunFailure>, Trace) {
    let start = Instant::now();
    let persist = window.map(|run| run.persistence);
    let instructions = draft
        .lock()
        .map(|draft| draft.prompt())
        .unwrap_or(agent_core::prompt_for(false));
    let state = Arc::new(Mutex::new(State {
        trace: Trace {
            id: uuid::Uuid::new_v4().to_string(),
            protocol: PROTOCOL.into(),
            stage: stage.into(),
            prompt_hash: crate::project::hash(instructions.as_bytes()),
            requests: vec![],
            elapsed_ms: 0,
            status: TraceStatus::Running,
            run_id: persist.map(|p| p.lease.id().to_owned()),
            started_at_ms: now_ms(),
            observed_at_ms: now_ms(),
        },
        request_started: None,
        tool_started: None,
    }));
    let facts = persist
        .and_then(|p| p.facts.as_ref())
        .map(|(output, dispatch)| (output.clone(), dispatch.for_agent()));
    let output = facts
        .as_ref()
        .filter(|_| stage != "review")
        .map(|(output, _)| output.clone());
    let streaming = if output.is_some() {
        crate::ai::ecs::Streaming::Enabled
    } else {
        crate::ai::ecs::Streaming::Disabled
    };
    let hook = Hook::new(
        AnalysisPolicy {
            draft: draft.clone(),
            state: Arc::clone(&state),
            persistence: persist.cloned(),
        },
        facts,
        token.clone(),
    );
    let result = async {
        let input = draft
            .lock()
            .map_err(|_| RunFailure::InvalidResponse)?
            .input()
            .map_err(|_| RunFailure::InvalidResponse)?
            .to_string();
        let mut tools = ToolSet::default();
        agent_core::register_tools(&mut tools, draft.clone())
            .map_err(|_| RunFailure::ToolFailed)?;
        let drain = if stage == "analysis"
            && let Some(session) = window.and_then(|w| w.emotion)
        {
            let (drain, active) = watch::channel(());
            tools.add_tool(emotion::EmotionTool {
                draft: draft.clone(),
                session: session.clone(),
                token: token.clone(),
                active,
            });
            Some(drain)
        } else {
            None
        };
        let outcome = crate::ai::ecs::execute(
            crate::ai::ecs::Request {
                model,
                tools,
                instructions: instructions.into(),
                prompt: input,
                history: Vec::new(),
                session: None,
                output,
                token: token.child_token(),
                max_output,
                max_requests: 40,
                streaming,
                context_window: None,
            },
            hook,
        )
        .await;
        if let Some(drain) = drain {
            drain.closed().await;
        }
        if token.is_cancelled() {
            return Err(RunFailure::Cancelled);
        }
        outcome?;
        if draft.lock().is_ok_and(|d| d.finished()) {
            Ok(())
        } else {
            Err(RunFailure::InvalidResponse)
        }
    }
    .await;
    {
        let mut s = state.lock().await;
        s.trace.elapsed_ms = start.elapsed().as_millis() as u64;
        s.trace.status = if result.is_ok() {
            TraceStatus::Completed
        } else {
            TraceStatus::Failed
        };
        let elapsed = s
            .request_started
            .take()
            .map(|t| t.elapsed().as_millis() as u64);
        if let Some(f) = s
            .trace
            .requests
            .last_mut()
            .filter(|f| f.status == RequestStatus::InFlight)
        {
            f.status = RequestStatus::FailedOrCancelled;
            f.elapsed_ms = elapsed;
        }
    }
    let trace = state.lock().await.trace.clone();
    (result, trace)
}

#[cfg(test)]
pub(crate) fn fixture_response(body: &Value, index: usize) -> Value {
    let prompt: Value = serde_json::from_str(
        body["messages"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .find(|m| m["role"] == "user")
            .unwrap()["content"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert!(body.get("response_format").is_none());
    let review = prompt["evaluationTask"] == "review";
    assert_eq!(
        body["tools"].as_array().unwrap().len(),
        if review { 1 } else { 3 }
    );
    let args = if review {
        json!({"expectedRevision":prompt["revision"],"issues":[]})
    } else {
        json!({"operationId":"finish","expectedRevision":prompt["revision"],"characters":[],"runs":[{"end":prompt["pieceCount"].as_u64().unwrap()-1,"kind":"n","speaker":"narrator"}]})
    };
    json!({"id":"fixture","object":"chat.completion","model":"test","choices":[{"index":0,"message":{"role":"assistant","content":null,"tool_calls":[{"id":format!("call-{index}"),"type":"function","function":{"name":"finish_analysis","arguments":args.to_string()}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn real_agent_keeps_http_error_categories() {
        for (status, expected) in [
            (401, RunFailure::Authentication),
            (403, RunFailure::PermissionDenied),
            (404, RunFailure::ModelNotFound),
            (405, RunFailure::CapabilityUnavailable),
            (422, RunFailure::RequestRejected),
            (503, RunFailure::ServiceUnavailable),
            (408, RunFailure::Timeout),
            (429, RunFailure::RateLimited),
        ] {
            let server = crate::llm::test_support::Fixture::new(move |_, _, _| {
                (status, json!({"error":{"message":"fixture failure"}}))
            });
            let (_dir, state, selection, _) =
                crate::llm::test_support::configured(&server.endpoint);
            let connection = state.acquire_for_run(&selection).unwrap();
            let model = crate::llm::configured_model(&connection, None, None).unwrap();
            let draft = agent_core::Draft::analysis("公开合成文本。", vec![], Value::Null).unwrap();
            let (result, trace) = run(
                model,
                draft,
                None,
                &CancellationToken::new(),
                None,
                "analysis",
            )
            .await;
            assert_eq!(result.unwrap_err(), expected);
            assert_eq!(trace.requests.len(), 1);
            assert!(trace.requests[0].usage.is_none());
            assert_eq!(trace.status, TraceStatus::Failed);
        }
    }
    #[test]
    fn supplier_timeout_and_tool_failures_keep_distinct_categories() {
        use rig_agent::run::PromptError;
        use rig_core::{
            error::{ErrorKind, ErrorReport},
            tool::ToolErrorKind,
        };
        for (kind, status, expected) in [
            (
                ErrorKind::ProviderResponse,
                Some(401),
                RunFailure::Authentication,
            ),
            (ErrorKind::Timeout, None, RunFailure::Timeout),
            (ErrorKind::Http, None, RunFailure::Network),
            (
                ErrorKind::ProviderResponse,
                Some(429),
                RunFailure::RateLimited,
            ),
            (
                ErrorKind::Tool(ToolErrorKind::Other),
                None,
                RunFailure::ToolFailed,
            ),
        ] {
            let mut report = ErrorReport::new(kind, "private provider body must not be persisted");
            report.http_status = status;
            assert_eq!(
                crate::ai::failure::prompt(PromptError::Report(report)),
                expected
            );
        }
    }
}
