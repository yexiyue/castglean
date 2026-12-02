//! Desktop integration for the Rig ECS runtime.
mod effects;
mod runner;
mod store;

use crate::ai::{
    RunFailure,
    hook::{Hook, Policy},
    output::Output,
    runs::Lease,
};
use rig_agent::tool::ToolSet;
use rig_core::{DynModel, message::Message, operation::Completion};
use sea_orm::DatabaseConnection;
use tokio_util::sync::CancellationToken;

pub(crate) struct Request {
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
