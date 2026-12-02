//! Thin IPC commands; credentials and filesystem work never run on the WebView thread.
use super::{LlmState, providers, types::*};
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct ProbeTasks(Mutex<ProbeRegistry>);

#[derive(Default)]
struct ProbeRegistry {
    active: HashMap<Uuid, CancellationToken>,
    early_stops: VecDeque<Uuid>,
}

impl ProbeRegistry {
    fn register(&mut self, id: Uuid) -> Result<CancellationToken, LlmError> {
        if self.active.len() >= 4 || self.active.contains_key(&id) {
            return Err(LlmError::Busy);
        }
        let token = CancellationToken::new();
        if let Some(index) = self.early_stops.iter().position(|pending| *pending == id) {
            self.early_stops.remove(index);
            token.cancel();
        }
        self.active.insert(id, token.clone());
        Ok(token)
    }

    fn stop(&mut self, id: Uuid) {
        if let Some(token) = self.active.get(&id) {
            token.cancel();
        } else if !self.early_stops.contains(&id) {
            // The stop command can reach the host before the matching probe.
            if self.early_stops.len() >= 32 {
                self.early_stops.pop_front();
            }
            self.early_stops.push_back(id);
        }
    }
}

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
    providers::list(protocol, &endpoint, &key).await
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
        .register(request_id)?;
    let result = providers::probe_cancellable(&lease, kind, &token).await;
    tasks
        .0
        .lock()
        .map_err(|_| LlmError::ReadFailed)?
        .active
        .remove(&request_id);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn early_stop_cancels_only_the_matching_probe() {
        let mut registry = ProbeRegistry::default();
        let id = Uuid::new_v4();
        registry.stop(id);
        assert!(!registry.register(Uuid::new_v4()).unwrap().is_cancelled());
        assert!(registry.register(id).unwrap().is_cancelled());
        assert!(registry.early_stops.is_empty());
    }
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
