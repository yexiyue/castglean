//! Thin IPC commands; credentials and filesystem work never run on the WebView thread.
use super::{LlmState, providers, types::*};
use crate::request_registry::RequestRegistry;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct ProbeTasks(Mutex<RequestRegistry>);

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_snapshot(
    state: tauri::State<'_, Arc<LlmState>>,
) -> Result<LlmSnapshot, LlmError> {
    state.snapshot()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_update_connection(
    state: tauri::State<'_, Arc<LlmState>>,
    change: ConnectionChange,
    operation_id: String,
) -> Result<LlmSnapshot, LlmError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.update_idempotent(change, operation_id))
        .await
        .map_err(|_| LlmError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_delete_connection(
    state: tauri::State<'_, Arc<LlmState>>,
    id: String,
    revision: u32,
) -> Result<LlmSnapshot, LlmError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.delete(&id, revision))
        .await
        .map_err(|_| LlmError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_set_default(
    state: tauri::State<'_, Arc<LlmState>>,
    selected: Option<ModelSelection>,
) -> Result<LlmSnapshot, LlmError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.set_default(selected))
        .await
        .map_err(|_| LlmError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_list_remote_models(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<LlmState>>,
    connection_id: Option<String>,
    protocol: LlmProtocol,
    endpoint: String,
    credential: Option<String>,
) -> Result<Vec<ListedModel>, LlmError> {
    let endpoint = super::config::endpoint(&endpoint)?;
    let lease = connection_id
        .as_deref()
        .map(|id| state.acquire_connection(id))
        .transpose()?;
    let key = match credential {
        Some(key) => key,
        None => match &lease {
            Some(lease) => lease.key()?,
            None => String::new(),
        },
    };
    let result = providers::list(protocol, &endpoint, &key).await;
    if let Err(ref error) = result
        && !matches!(error, LlmError::Cancelled)
    {
        crate::telemetry::capture_error(
            &app,
            "llm_request_failed",
            serde_json::json!({
                "provider_kind": format!("{protocol:?}").to_ascii_lowercase(),
                "error_code": error.to_string(),
            }),
        );
    }
    result
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_probe(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<LlmState>>,
    selected: ModelSelection,
    kind: ProbeKind,
    request_id: String,
) -> Result<LlmSnapshot, LlmError> {
    use tauri::Manager;
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _admission = crate::desktop_updates::admit(gate.inner()).map_err(|()| LlmError::Busy)?;
    let request_id = Uuid::parse_str(&request_id).map_err(|_| LlmError::InvalidConfiguration)?;
    let lease = state.acquire(&selected)?;
    let tasks = app.state::<ProbeTasks>();
    let token = tasks
        .0
        .lock()
        .map_err(|_| LlmError::ReadFailed)?
        .register(request_id)
        .ok_or(LlmError::Busy)?;
    let result = providers::probe_cancellable(&lease, kind, &token).await;
    tasks
        .0
        .lock()
        .map_err(|_| LlmError::ReadFailed)?
        .finish(request_id);
    if let Err(ref error) = result
        && !matches!(error, LlmError::Cancelled)
    {
        crate::telemetry::capture_error(
            &app,
            "llm_request_failed",
            serde_json::json!({
                "provider_kind": format!("{:?}", lease.connection.protocol).to_ascii_lowercase(),
                "error_code": error.to_string(),
            }),
        );
    }
    let probe = ProbeResult {
        model_id: selected.model_id.clone(),
        kind,
        revision: lease.connection.revision,
        tested_at: crate::timestamp::unix_seconds(),
        failure: result.err(),
    };
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.record_probe(&selected, probe))
        .await
        .map_err(|_| LlmError::WriteFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) fn llm_cancel_probe(
    tasks: tauri::State<'_, ProbeTasks>,
    request_id: String,
) -> Result<(), LlmError> {
    let request_id = Uuid::parse_str(&request_id).map_err(|_| LlmError::InvalidConfiguration)?;
    tasks
        .0
        .lock()
        .map_err(|_| LlmError::ReadFailed)?
        .stop(request_id);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn llm_cleanup_credentials(
    state: tauri::State<'_, Arc<LlmState>>,
) -> Result<LlmSnapshot, LlmError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.cleanup()?;
        state.snapshot()
    })
    .await
    .map_err(|_| LlmError::WriteFailed)?
}
