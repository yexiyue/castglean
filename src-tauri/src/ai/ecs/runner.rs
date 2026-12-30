//! Drives Rig's event loop on a blocking worker, with Tauri-owned effects.
use super::{
    AgentControl, Controls,
    control::{Collaboration, Inbox, supervision_message},
    store::SessionStore,
};
use crate::ai::{
    AiError, RunFailure,
    messages::{SubagentTiming, SubagentView, ToolState},
    output::{Output, Streamed},
};
use bevy_app::{App, AppExit, Last, Startup, TaskPoolPlugin, Update};
use bevy_ecs::prelude::*;
use rig_basics::{
    compaction::{Compact, CompactionPlugin},
    subagents::{Awaiting, Lifecycle, SpawnSubagent, SpawnedAgent, SubagentsPlugin, Subtask},
};
use rig_core::{
    DynModel,
    catalog::ModelSpec,
    completion::ToolDefinition,
    conversation::{Author, RequestId, StopCause, TurnEnd},
    effect::Decider,
    message::Message as ModelMessage,
    operation::Completion,
    providers::registry::ProviderId,
    serve::{ErasedHandler, adapters::ModelAdapter},
    streaming::StreamEvent,
    tool::{Scope, Touches},
};
use rig_ecs::{
    AgentPlugin, Persist, StartupSystems, WriteLogs,
    agent::{
        ActiveTurn, AgentId, Conversation, SpawnedBy, StopTurn, SystemPrompt, ToolAccess, TurnOf,
        TurnOutcome,
    },
    effects::Handler,
    inbox::{Deliver, DeliveryMode, Incoming},
    model::{Connection, ModelChoice},
    restore::{CarryOn, Interrupted, Restored},
    retry::RetryPolicy,
    session_log::{SessionLog, SessionLogPlugin, open_session},
    spawn::spawn_root,
    stage::{
        AgentPass, BetweenStages, Decision, Effect, ForAgent, Outcome, PrepareSystems,
        ReadyToStart, Settled, Stage,
    },
    tasks::Wake,
    tools::{InReply, ToolOptions, ToolRequest, WorldToolsExt},
    turn::{ModelRequest, StreamDelta, TurnCall},
};
use rig_harness::{
    agent_title::AgentTitle, ask::AskPlugin, clock::ClockPlugin, commands::CommandPlugin,
    host::runner::RunnerPlugin, pick::PickPlugin, services::TokioRuntime, settings::Settings,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::Manager;
use tokio::runtime::Handle;
use tokio_util::sync::CancellationToken;

use super::{Request, SessionMode, effects::HostEffects};
mod transcript;
use transcript::{
    child_lifecycle_changed, child_spawned, child_started, publish_stream, save_transcript,
};

pub(super) const ROOT: &str = "assistant";
const MAX_DELEGATIONS: usize = 8;

#[derive(Resource)]
struct ToolSchemas(HashMap<String, Arc<ToolDefinition>>);

#[derive(Resource)]
struct Start {
    connection: Connection,
    instructions: String,
    tools: ToolAccess,
    prompt: Option<String>,
    history: Vec<ModelMessage>,
    compact: bool,
    request_id: Option<RequestId>,
    pending_notes: Vec<(String, Incoming)>,
}

#[derive(Resource)]
struct Execution {
    root: Option<Entity>,
    end: Option<Result<(), RunFailure>>,
    result: Arc<Mutex<Option<Result<(), RunFailure>>>>,
    token: CancellationToken,
    effects: HostEffects,
    output: Option<Output>,
    runtime: Handle,
    stopped: bool,
    resuming: bool,
    compact: bool,
    children: HashMap<String, SubagentView>,
    dirty_children: Vec<String>,
    model_anchors: HashMap<Entity, String>,
}

impl Execution {
    fn mark_child_dirty(&mut self, id: &str) {
        if !self.dirty_children.iter().any(|dirty| dirty == id) {
            self.dirty_children.push(id.to_owned());
        }
    }
}

pub(super) async fn execute(run: Request, effects: HostEffects) -> Result<(), RunFailure> {
    let runtime = Handle::current();
    let _cancel_on_drop = run.token.clone().drop_guard();
    tokio::task::spawn_blocking(move || launch(run, effects, runtime))
        .await
        .map_err(|_| RunFailure::StorageFailed)?
}

fn launch(run: Request, effects: HostEffects, runtime: Handle) -> Result<(), RunFailure> {
    let mut app = App::new();
    app.add_plugins((
        TaskPoolPlugin {
            task_pool_options: rig_harness::task_pools(),
        },
        AgentPlugin,
        SessionLogPlugin,
        ClockPlugin,
        RunnerPlugin,
        CommandPlugin,
        AskPlugin,
        PickPlugin,
    ));
    app.insert_resource(RetryPolicy {
        max_retries: 0,
        ..RetryPolicy::default()
    });
    app.insert_resource(Settings::default())
        .insert_resource(TokioRuntime(runtime.clone()));

    let (store, mode) = run
        .session
        .map(|session| {
            (
                SessionStore::new(session.db, runtime.clone(), session.lease),
                session.mode,
            )
        })
        .unzip();
    let compact = matches!(mode, Some(SessionMode::Compact));
    let subagents = matches!(mode, Some(SessionMode::Assistant { .. }));
    let desktop = match &mode {
        Some(SessionMode::Assistant { desktop }) => desktop.as_ref(),
        _ => None,
    };
    if subagents || compact {
        rig_harness::load::<SubagentsPlugin>(&mut app, "rig-basics", "");
        app.add_systems(AgentPass, limit_delegations.in_set(Stage::Gate))
            .add_observer(child_spawned)
            .add_observer(child_started);
        rig_harness::load::<CompactionPlugin>(&mut app, "rig-basics", "");
    }

    let names = run.tools.tool_definitions();
    let schemas = names
        .iter()
        .map(|def| (def.name.to_string(), def.clone()))
        .collect();
    app.insert_resource(ToolSchemas(schemas));
    let mut access: Vec<&str> = names.iter().map(|def| def.name.as_str()).collect();
    if subagents {
        access.extend(["task", "message", "wait"]);
    }
    let tools = ToolAccess::only(access);
    for definition in names {
        let registered = run
            .tools
            .get(definition.name.as_str())
            .ok_or(RunFailure::ToolFailed)?;
        let handler = effects.tool(registered.handler().clone());
        // TaleTwill's typed tools own validation and bounded repair feedback.
        // Keep the complete schema on model requests, while allowing rejected
        // argument objects to reach the application's receipt and audit path.
        let mut dispatch_definition = (*definition).clone();
        dispatch_definition.parameters = serde_json::json!({"type": "object"});
        if app
            .world_mut()
            .spawn_tool(
                dispatch_definition,
                handler,
                ToolOptions {
                    footprint: Some(if definition.name.as_str() == "analyze_chapter" {
                        Touches::Independent
                    } else {
                        Touches::Writes(Scope::Anything)
                    }),
                },
            )
            .is_none()
        {
            return Err(RunFailure::ToolFailed);
        }
    }

    let mut spec = model_spec(&run.model)?;
    if let Some(window) = run.context_window {
        spec.context_window = Some(window);
    }
    spec.max_output_tokens = run.max_output;
    let handler = effects.model(ErasedHandler::new(ModelAdapter::<Completion>::new(
        spec.reference(),
        run.model,
    )));
    let mut connection = Connection {
        spec: Arc::new(spec),
        handler: Handler(handler),
    };
    let (models, model_instructions) =
        super::models::build(&mut connection, desktop, effects.clone())?;
    app.insert_resource(models);
    let mut collaboration = Collaboration::default();
    let mut request_id = None;
    let mut control_target = None;
    if let Some(store) = store {
        if subagents {
            request_id = Some(RequestId(store.run_id().to_owned()));
            if let Some((handle, _)) = desktop
                && let Some(controls) = handle.try_state::<Arc<Controls>>()
            {
                control_target = Some((
                    controls,
                    store.session_id().to_owned(),
                    store.run_id().to_owned(),
                ));
            }
        }
        if let Some(output) = &run.output {
            let parts = runtime
                .block_on(output.collaboration_parts())
                .map_err(|_| RunFailure::StorageFailed)?;
            collaboration = Collaboration::restore(parts, &store)?;
        }
        open_session(app.world_mut(), Arc::new(store)).map_err(|_| RunFailure::StorageFailed)?;
    }
    let result = Arc::new(Mutex::new(None));
    app.insert_resource(Start {
        connection,
        instructions: format!("{}{model_instructions}", run.instructions),
        tools,
        prompt: Some(run.prompt),
        history: run.history,
        compact,
        request_id,
        pending_notes: collaboration.pending,
    });
    app.insert_resource(Execution {
        root: None,
        end: None,
        result: result.clone(),
        token: run.token,
        effects,
        output: run.output,
        runtime,
        stopped: false,
        resuming: false,
        compact,
        children: collaboration.children,
        dirty_children: Default::default(),
        model_anchors: HashMap::new(),
    });
    app.add_systems(Startup, init.before(StartupSystems::FirstAgent))
        .add_systems(
            Startup,
            (prompt, restore_controls)
                .chain()
                .after(StartupSystems::Reconcile),
        )
        .add_systems(
            AgentPass,
            (
                (retry_interrupted, prepare_models, prepare_tools)
                    .chain()
                    .in_set(PrepareSystems::Edit),
                carry_on.in_set(Stage::Gate),
            ),
        )
        .add_observer(turn_finished)
        .add_observer(child_lifecycle_changed)
        .add_systems(BetweenStages, publish_stream)
        .add_systems(Update, cancel.after(rig_ecs::stage::AgentLoop))
        .add_systems(Last, finish)
        .add_systems(Persist, persistent_failure.after(WriteLogs));
    let wake = app.world().resource::<Wake>().clone();
    let _controls = if let Some((controls, session, run_id)) = control_target {
        let (registration, inbox) = controls
            .inner()
            .register(session, run_id, wake.clone())
            .map_err(|_| RunFailure::StorageFailed)?;
        app.insert_resource(inbox)
            .add_systems(Update, control.before(rig_ecs::stage::AgentLoop));
        Some(registration)
    } else {
        None
    };
    let state = app.world().resource::<Execution>();
    let token = state.token.clone();
    let cancel_wake = state.runtime.spawn(async move {
        token.cancelled().await;
        wake.wake();
    });
    app.run();
    cancel_wake.abort();
    result
        .lock()
        .map_err(|_| RunFailure::StorageFailed)?
        .take()
        .unwrap_or(Err(RunFailure::StorageFailed))
}

fn model_spec(model: &DynModel<Completion>) -> Result<ModelSpec, RunFailure> {
    if let Some(spec) = model.spec() {
        return Ok(spec.clone());
    }
    let provider = ProviderId::catalog(model.name())
        .or_else(|| ProviderId::catalog("openai"))
        .ok_or(RunFailure::ConfigurationUnavailable)?;
    let mut spec = ModelSpec::new(provider, model.id().unwrap_or("taletwill"));
    spec.tools = true;
    Ok(spec)
}

fn init(world: &mut World) {
    let start = world.resource::<Start>();
    let connection = start.connection.clone();
    let choice = ModelChoice(connection.spec.reference());
    let configuration = (
        connection,
        choice,
        SystemPrompt(start.instructions.clone()),
        start.tools.clone(),
    );
    let existing = world
        .query::<(Entity, &AgentId)>()
        .iter(world)
        .find_map(|(entity, id)| (id.0 == ROOT).then_some(entity));
    let root = if let Some(root) = existing {
        world.entity_mut(root).insert(configuration);
        root
    } else {
        let history = std::mem::take(&mut world.resource_mut::<Start>().history);
        let conversation =
            Conversation(rig_core::conversation::Conversation::from_messages(history));
        spawn_root(
            world,
            (AgentId(ROOT.to_owned()), configuration, conversation),
        )
        .id()
    };
    world.resource_mut::<Execution>().root = Some(root);
    let start = world.resource::<Start>();
    let Some(history) = world.get::<Conversation>(root) else {
        world
            .resource::<Execution>()
            .effects
            .fail(RunFailure::StorageFailed);
        return;
    };
    let request = start.request_id.as_ref().and_then(|request| {
        history
            .entries()
            .find(|entry| entry.author.and_then(|author| author.request.as_ref()) == Some(request))
    });
    if request.is_some() {
        let terminal = history.turns().next_back().and_then(|(_, turn)| turn.end);
        // The Rig log resumes execution. The committed message is already
        // the transcript and must retain its interleaving with tool facts.
        let mut state = world.resource_mut::<Execution>();
        state.resuming = true;
        state.end = terminal.map(|end| match end {
            TurnEnd::Answered { .. } => Ok(()),
            TurnEnd::Failed { .. } => Err(RunFailure::InvalidResponse),
            TurnEnd::Stopped {
                by: Some(StopCause::Plugin { by, .. }),
                ..
            } if by == "taletwill" => Ok(()),
            TurnEnd::Stopped { .. } => Err(RunFailure::Cancelled),
        });
    }
}

fn prompt(mut start: ResMut<Start>, state: Res<Execution>, mut commands: Commands) {
    let Some(root) = state.root else {
        return;
    };
    if state.resuming {
        return;
    }
    if start.compact {
        commands.trigger(Compact {
            entity: root,
            focus: "保留用户约束、工程决定和未解决问题。".into(),
        });
    } else if let Some(prompt) = start.prompt.take() {
        let mut author = Author::user();
        author.request = start.request_id.clone();
        commands.trigger(
            Deliver::new(root, prompt, DeliveryMode::Queue)
                .literal()
                .with_author(author),
        );
    }
}

type RestoredTurn = (With<TurnOf>, With<Restored>, Without<CarryOn>);

fn carry_on(state: Res<Execution>, turns: Query<Entity, RestoredTurn>, mut commands: Commands) {
    if state.resuming {
        for turn in &turns {
            commands.entity(turn).insert(CarryOn);
        }
    }
}

fn retry_interrupted(
    state: Res<Execution>,
    calls: Query<(Entity, &Interrupted, &ToolRequest), With<Restored>>,
    mut commands: Commands,
) {
    if state.resuming {
        for (entity, interruption, request) in &calls {
            if matches!(interruption, Interrupted::Started)
                && !matches!(
                    request.call.function.name.as_str(),
                    "task" | "wait" | "message"
                )
            {
                // The handler checks the SQLite receipt first, before any effect.
                commands.entity(entity).remove::<Interrupted>();
            }
        }
    }
}

fn limit_delegations(
    state: Res<Execution>,
    mut requests: Query<&mut Decision, (With<SpawnSubagent>, ReadyToStart)>,
) {
    let mut remaining = MAX_DELEGATIONS.saturating_sub(state.children.len());
    for mut decision in &mut requests {
        if remaining == 0 {
            decision.decide(
                Decider::plugin("taletwill"),
                Outcome::refused("delegation_limit"),
            );
        } else {
            remaining -= 1;
        }
    }
}

type ModelRequestData = (
    Entity,
    &'static Effect,
    &'static ForAgent,
    &'static mut ModelRequest,
    Has<TurnCall>,
);

fn prepare_models(
    mut state: ResMut<Execution>,
    schemas: Res<ToolSchemas>,
    mut requests: Query<ModelRequestData, Added<rig_ecs::stage::Admitted>>,
    connections: Query<&Connection>,
    conversations: Query<&Conversation>,
) {
    for (entity, effect, agent, mut model, turn_call) in &mut requests {
        if turn_call
            && let Ok(conversation) = conversations.get(agent.0)
            && let Some(entry) = conversation.entries().next_back()
        {
            // Rig saves the input conversation before it starts the effect.
            // A rerun after a crash has this same anchor even with a new entity.
            state
                .model_anchors
                .insert(entity, format!("{}:{}", entry.made, entry.id));
        }
        let request = model.request_mut();
        if let Some(max) = connections
            .get(agent.0)
            .ok()
            .and_then(|connection| connection.spec.max_output_tokens)
        {
            request.max_tokens = Some(u64::from(max));
        }
        for tool in &mut request.tools {
            if let Some(schema) = schemas.0.get(tool.name.as_str()) {
                *tool = schema.clone();
            }
        }
        if Some(agent.0) != state.root {
            state.effects.identify_child_model(effect.id());
        }
    }
}

fn prepare_tools(
    mut state: ResMut<Execution>,
    start: Res<Start>,
    schemas: Res<ToolSchemas>,
    tool_calls: Query<
        (&Effect, &InReply, &ForAgent, &ToolRequest),
        Added<rig_ecs::stage::Admitted>,
    >,
    agents: Query<&AgentId>,
) {
    // Unlike the per-process EffectId, the call position survives restoration.
    let mut identities = HashMap::new();
    let mut has_child_calls = false;
    for (effect, call, agent, request) in &tool_calls {
        if let Ok(agent_id) = agents.get(agent.0)
            && schemas.0.contains_key(request.call.function.name.as_str())
        {
            let position = format!("{}:{}", agent_id.0, call.at().wire());
            if Some(agent.0) != state.root
                && let Some(run_id) = &start.request_id
                && let Ok(id) = crate::ai::dispatch::conversation_call_id(&run_id.0, &position)
                && let Some(child) = state.children.get_mut(&agent_id.0)
            {
                if !child.record_tool(id, request.call.function.name.to_string()) {
                    state.effects.fail(RunFailure::ToolFailed);
                    continue;
                }
                has_child_calls = true;
                state.mark_child_dirty(&agent_id.0);
            }
            identities.insert(
                effect.id(),
                crate::ai::dispatch::EcsCall {
                    position,
                    delegated: Some(agent.0) != state.root,
                },
            );
        }
    }
    if has_child_calls {
        // Persist attribution before a tool starts publishing its own receipt.
        save_transcript(&mut state, &[]);
    }
    state.effects.identify(identities);
}

fn turn_finished(
    event: On<Add<Settled>>,
    turns: Query<(&ForAgent, &TurnOutcome)>,
    agents: Query<&AgentId>,
    state: ResMut<Execution>,
) {
    let Ok((ForAgent(agent), outcome)) = turns.get(event.entity) else {
        return;
    };
    let state = state.into_inner();
    if state.root == Some(*agent) {
        state.end = Some(match outcome {
            TurnOutcome::Answered(_) => Ok(()),
            TurnOutcome::Failed(_) => Err(state.effects.terminal_model_failure()),
            TurnOutcome::Stopped(stop)
                if state.compact
                    && matches!(stop.cause(), StopCause::Plugin { by, why } if by == "compaction" && matches!(why.as_str(), "compacted" | "nothing to compact")) =>
            {
                Ok(())
            }
            TurnOutcome::Stopped(_) => Err(RunFailure::Cancelled),
        });
    } else if let Ok(agent) = agents.get(*agent)
        && let Some(child) = state.children.get_mut(&agent.0)
    {
        child.set_state(match outcome {
            TurnOutcome::Answered(_) => ToolState::Completed,
            TurnOutcome::Failed(_) => ToolState::Failed,
            TurnOutcome::Stopped(_) => ToolState::Interrupted,
        });
        if child.state == ToolState::Interrupted
            && !state.token.is_cancelled()
            && let Some(output) = &state.output
            && state
                .runtime
                .block_on(output.cancel_subagent_calls(
                    &child.tool_call_ids().map(Into::into).collect::<Vec<_>>(),
                ))
                .is_err()
        {
            state.effects.fail(RunFailure::StorageFailed);
        }
        state.mark_child_dirty(&agent.0);
    }
}

fn cancel(mut state: ResMut<Execution>, mut commands: Commands) {
    if !state.stopped
        && let Some(root) = state.root
        && (state.token.is_cancelled()
            || state.effects.finished()
            || state.effects.failure().is_some())
    {
        state.stopped = true;
        if state.effects.finished() {
            commands.trigger(StopTurn::plugin(root, "taletwill", "领域工具已提交结果"));
        } else {
            commands.trigger(StopTurn::new(root));
        }
    }
}

fn restore_controls(
    mut start: ResMut<Start>,
    state: Res<Execution>,
    agents: Query<(Entity, &AgentId)>,
    mut commands: Commands,
) {
    for (target, message) in start.pending_notes.drain(..) {
        if let Some((agent, _)) = agents.iter().find(|(_, id)| id.0 == target) {
            commands.spawn((message, ForAgent(agent)));
        } else {
            state.effects.fail(RunFailure::StorageFailed);
        }
    }
}

fn control(
    inbox: Res<Inbox>,
    state: Res<Execution>,
    agents: Query<(Entity, &AgentId)>,
    mut commands: Commands,
) {
    let Ok(mut pending) = inbox.0.lock() else {
        return;
    };
    while let Ok(request) = pending.try_recv() {
        let result = (|| {
            if state.stopped || state.token.is_cancelled() || state.effects.finished() {
                return Err(AiError::Conflict);
            }
            let agent = match &request.target {
                None => state.root.ok_or(AiError::NotFound)?,
                Some(id) => {
                    let child = state
                        .children
                        .values()
                        .find(|child| child.id == *id)
                        .ok_or(AiError::NotFound)?;
                    agents
                        .iter()
                        .find_map(|(entity, id)| (id.0 == child.agent).then_some(entity))
                        .ok_or(AiError::NotFound)?
                }
            };
            match request.action {
                AgentControl::Message { text } => {
                    let output = state.output.as_ref().ok_or(AiError::Conflict)?;
                    let id = uuid::Uuid::new_v4().to_string();
                    state.runtime.block_on(output.supervision(
                        id.clone(),
                        request.target,
                        text.clone(),
                    ))?;
                    commands.spawn((supervision_message(&id, text), ForAgent(agent)));
                }
                AgentControl::Stop => commands.trigger(StopTurn::new(agent)),
            }
            Ok(())
        })();
        if request.supervised.send(result).is_err() {
            tracing::debug!(event = "supervision_receiver_closed");
        }
    }
}

fn persistent_failure(state: Res<Execution>, log: Option<Res<SessionLog>>) {
    if log.as_ref().is_some_and(|log| log.failure().is_some())
        && let Ok(mut result) = state.result.lock()
        && result.is_some()
    {
        *result = Some(Err(RunFailure::StorageFailed));
    }
}

fn finish(
    state: ResMut<Execution>,
    active: Query<(), With<ActiveTurn>>,
    awaiting: Query<&Awaiting>,
    incoming: Query<(), (With<Incoming>, Without<Settled>)>,
    log: Option<Res<SessionLog>>,
    mut exit: MessageWriter<AppExit>,
) {
    let Some(root) = state.root else {
        return;
    };
    if active.contains(root) {
        return;
    }
    if !state.stopped
        && (!active.is_empty()
            || awaiting
                .get(root)
                .is_ok_and(|waiting| !waiting.0.is_empty())
            || !incoming.is_empty())
    {
        return;
    }
    let answer = if state.token.is_cancelled() {
        Err(RunFailure::Cancelled)
    } else if log.as_ref().is_some_and(|log| log.failure().is_some()) {
        Err(RunFailure::StorageFailed)
    } else if let Some(error) = state.effects.failure() {
        Err(error)
    } else if state.effects.finished() {
        Ok(())
    } else if let Some(result) = state.end {
        result
    } else {
        return;
    };
    // Flush the last observations before the run owner settles the message
    // and unfinished calls together with the terminal run status.
    let state = state.into_inner();
    save_transcript(state, &[]);
    let answer = answer.and_then(|()| state.effects.failure().map_or(Ok(()), Err));
    if let Ok(mut result) = state.result.lock() {
        *result = Some(answer);
    }
    exit.write(AppExit::Success);
}

#[cfg(test)]
#[path = "runner_test.rs"]
mod tests;
