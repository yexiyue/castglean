//! Desktop integration for the Rig ECS runtime.
mod control;
mod effects;
mod fork;
mod models;
mod runner;
mod store;

use crate::ai::{
    RunFailure,
    hook::{Hook, Policy},
    output::Output,
    runs::Lease,
};
pub(crate) use control::{AgentControl, Controls};
pub(crate) use fork::fork;
use rig_agent::tool::ToolSet;
use rig_core::{DynModel, message::Message, operation::Completion};
use sea_orm::DatabaseConnection;
use tokio_util::sync::CancellationToken;

/// Capture the tool's model budget before moving nested work to a Tokio task.
pub(super) fn inherit_model_slots<F: Future>(work: F) -> impl Future<Output = F::Output> {
    let slots = effects::MODEL_SLOTS.try_with(std::sync::Arc::clone).ok();
    async move {
        match slots {
            Some(slots) => effects::MODEL_SLOTS.scope(slots, work).await,
            None => work.await,
        }
    }
}

pub(crate) struct Request {
    pub app: Option<(tauri::AppHandle, crate::llm::ModelSelection)>,
    pub model: DynModel<Completion>,
    pub tools: ToolSet,
    pub instructions: String,
    pub prompt: String,
    pub history: Vec<Message>,
    pub session: Option<(DatabaseConnection, Lease)>,
    pub run_id: Option<String>,
    pub output: Option<Output>,
    pub token: CancellationToken,
    pub max_output: Option<u32>,
    pub max_requests: usize,
    pub subagents: bool,
    pub compact: bool,
    pub streaming: bool,
    pub context_window: Option<u32>,
}

pub(crate) async fn execute<P: Policy + 'static>(
    request: Request,
    hook: Hook<P>,
) -> Result<(), RunFailure> {
    let persist = request.session.map(|(database, lease)| {
        store::SessionStore::new(database, tokio::runtime::Handle::current(), lease)
    });
    let effects = effects::HostEffects::new(hook, request.max_requests);
    runner::execute(runner::Run {
        app: request.app,
        model: request.model,
        tools: request.tools,
        instructions: request.instructions,
        prompt: Some(request.prompt),
        history: request.history,
        persist,
        output: request.output,
        token: request.token,
        effects,
        max_output: request.max_output,
        subagents: request.subagents,
        compact: request.compact,
        streaming: request.streaming,
        context_window: request.context_window,
        run_id: request.run_id,
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[tokio::test]
    async fn spawned_analysis_inherits_the_callers_model_semaphore() {
        let slots = Arc::new(tokio::sync::Semaphore::new(4));
        let work = effects::MODEL_SLOTS.sync_scope(slots.clone(), || {
            inherit_model_slots(async { effects::MODEL_SLOTS.with(Arc::clone) })
        });
        assert!(Arc::ptr_eq(&slots, &tokio::spawn(work).await.unwrap()));
    }
}
