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
use rig_agent::tool::ToolSet;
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

use super::effects::HostEffects;

pub(super) const ROOT: &str = "assistant";
const MAX_DELEGATIONS: usize = 8;

pub(super) struct Run {
    pub app: Option<(tauri::AppHandle, crate::llm::ModelSelection)>,
    pub model: DynModel<Completion>,
    pub tools: ToolSet,
    pub instructions: String,
    pub prompt: Option<String>,
    pub history: Vec<ModelMessage>,
    pub persist: Option<SessionStore>,
    pub output: Option<Output>,
    pub token: CancellationToken,
    pub effects: HostEffects,
    pub max_output: Option<u32>,
    pub subagents: bool,
    pub compact: bool,
    pub streaming: bool,
    pub context_window: Option<u32>,
    pub run_id: Option<String>,
}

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

pub(super) async fn execute(run: Run) -> Result<(), RunFailure> {
    let runtime = Handle::current();
    let _cancel_on_drop = run.token.clone().drop_guard();
    tokio::task::spawn_blocking(move || launch(run, runtime))
        .await
        .map_err(|_| RunFailure::StorageFailed)?
}

fn launch(run: Run, runtime: Handle) -> Result<(), RunFailure> {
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

    if run.subagents || run.compact {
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
    if run.subagents {
        access.extend(["task", "message", "wait"]);
    }
    let tools = ToolAccess::only(access);
    for definition in names {
        let registered = run
            .tools
            .get(definition.name.as_str())
            .ok_or(RunFailure::ToolFailed)?;
        let handler = run.effects.tool(registered.handler().clone());
        // CastGlean's typed tools own validation and bounded repair feedback.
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
    let handler = run.effects.model(
        ErasedHandler::new(ModelAdapter::<Completion>::new(spec.reference(), run.model)),
        run.streaming,
    );
    let mut connection = Connection {
        spec: Arc::new(spec),
        handler: Handler(handler),
    };
    let (models, model_instructions) = super::models::build(
        &mut connection,
        run.subagents.then_some(run.app.as_ref()).flatten(),
        run.effects.clone(),
        run.streaming,
    )?;
    app.insert_resource(models);
    let session = run
        .persist
        .as_ref()
        .map(|store| store.session_id().to_owned());
    let mut collaboration = Collaboration::default();
    if let Some(store) = run.persist {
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
        prompt: run.prompt,
        history: run.history,
        compact: run.compact,
        request_id: run.run_id.clone().map(RequestId),
        pending_notes: collaboration.pending,
    });
    app.insert_resource(Execution {
        root: None,
        end: None,
        result: result.clone(),
        token: run.token,
        effects: run.effects,
        output: run.output,
        runtime,
        stopped: false,
        resuming: false,
        compact: run.compact,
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
    let _controls = if run.subagents
        && let Some((app_handle, _)) = &run.app
        && let Some(run_id) = run.run_id
        && let Some(session) = session
        && let Some(controls) = app_handle.try_state::<Arc<Controls>>()
    {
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
    let mut spec = ModelSpec::new(provider, model.id().unwrap_or("castglean"));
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
            } if by == "castglean" => Ok(()),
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
                Decider::plugin("castglean"),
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
            TurnOutcome::Failed(_) => Err(RunFailure::InvalidResponse),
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

fn child_spawned(
    spawned: On<Add<SpawnedAgent>>,
    requests: Query<(&SpawnedAgent, &SpawnSubagent, &ForAgent)>,
    ids: Query<&AgentId>,
    start: Res<Start>,
    mut state: ResMut<Execution>,
) {
    let Ok((spawned, request, parent)) = requests.get(spawned.entity) else {
        return;
    };
    let (Ok(agent), Some(run)) = (ids.get(spawned.0), &start.request_id) else {
        return;
    };
    if state.children.contains_key(&agent.0) {
        return;
    }
    let delegator = ids.get(parent.0).ok().map(|id| id.0.clone());
    let parent = attach(&mut state, delegator, run, agent);
    state.mark_child_dirty(&agent.0);
    state.children.insert(
        agent.0.clone(),
        child_view(run, agent, &request.title, parent),
    );
}

/// A child's identity survives restoration: it is derived from the request
/// the run belongs to and from the child itself, never from this process.
fn child_id(run: &RequestId, agent: &AgentId) -> String {
    crate::project::hash(format!("rig-child:{}:{}", run.0, agent.0).as_bytes())
}

fn child_view(
    run: &RequestId,
    agent: &AgentId,
    title: &str,
    parent: Option<String>,
) -> SubagentView {
    SubagentView {
        id: child_id(run, agent),
        agent: agent.0.clone(),
        parent,
        title: title.chars().take(120).collect(),
        state: ToolState::Running,
        timing: Some(SubagentTiming {
            started_at_ms: crate::timestamp::unix_milliseconds(),
            completed_at_ms: None,
        }),
        entries: Vec::new(),
    }
}

/// Registers a delegation with the agent that made it. Delegating is a step
/// of the delegator's own transcript, recorded where it happened, so a nested
/// child can be shown between the text and tool calls around it. Returns the
/// parent's id; the root delegates too, but it is not a transcript of its own.
fn attach(
    state: &mut Execution,
    delegator: Option<String>,
    run: &RequestId,
    agent: &AgentId,
) -> Option<String> {
    let delegator = delegator?;
    let parent = state.children.get_mut(&delegator)?;
    let parent_id = parent.id.clone();
    let call = child_id(run, agent);
    if parent.record_tool(call, "task".into()) {
        state.mark_child_dirty(&delegator);
    } else {
        state.effects.fail(RunFailure::ToolFailed);
    }
    Some(parent_id)
}

fn child_started(
    started: On<Add<ActiveTurn>>,
    children: Query<(&AgentId, &AgentTitle, &SpawnedBy), With<Subtask>>,
    start: Res<Start>,
    mut state: ResMut<Execution>,
) {
    let (Ok((agent, title, lineage)), Some(run)) =
        (children.get(started.entity), &start.request_id)
    else {
        return;
    };
    if let Some(task) = state.children.get_mut(&agent.0) {
        task.set_state(ToolState::Running);
    } else {
        let delegator = children
            .get(lineage.parent())
            .ok()
            .map(|(id, _, _)| id.0.clone());
        let parent = attach(&mut state, delegator, run, agent);
        state
            .children
            .insert(agent.0.clone(), child_view(run, agent, &title.0, parent));
    }
    state.mark_child_dirty(&agent.0);
}

fn publish_stream(
    mut events: MessageReader<StreamDelta>,
    ids: Query<&AgentId>,
    state: ResMut<Execution>,
) {
    let state = state.into_inner();
    if state.output.is_none() {
        return;
    }
    // Rig runs BetweenStages after producing deltas and before it can start
    // the following tool calls. Flushing at the end of Update was too late:
    // a tool could already have written its receipt ahead of these fragments.
    let mut streamed = Vec::new();
    for event in events.read() {
        let fragment = match &event.event {
            StreamEvent::Text { text, .. } if !text.is_empty() => Streamed::Text(text),
            StreamEvent::Reasoning { text, .. } if !text.is_empty() => Streamed::Reasoning(text),
            _ => continue,
        };
        let anchor = state.model_anchors.remove(&event.effect);
        if event.agent == state.root {
            if let Some(anchor) = anchor {
                streamed.push(Streamed::BeginModel(anchor));
            }
            streamed.push(fragment);
            continue;
        }
        let Some(agent) = event.agent.and_then(|entity| ids.get(entity).ok()) else {
            continue;
        };
        let Some(child) = state.children.get_mut(&agent.0) else {
            continue;
        };
        if let Some(anchor) = anchor {
            child.begin_model(&anchor);
        }
        child.push_fragment(fragment.is_reasoning(), fragment.text());
        state.mark_child_dirty(&agent.0);
    }
    save_transcript(state, &streamed);
}

fn child_lifecycle_changed(
    event: On<Insert<Lifecycle>>,
    agents: Query<(&AgentId, &Lifecycle, Option<&Awaiting>)>,
    mut state: ResMut<Execution>,
) {
    let Ok((agent, lifecycle, awaiting)) = agents.get(event.entity) else {
        return;
    };
    let Some(child) = state.children.get_mut(&agent.0) else {
        return;
    };
    let next = match lifecycle {
        Lifecycle::WaitingOn(_) | Lifecycle::Working => ToolState::Running,
        // Rig finishes an idle waiter before delivering the stopped peer's report.
        // Awaiting survives restore, even when the transient Lifecycle does not.
        Lifecycle::Finished(_)
            if child.state == ToolState::Running
                && awaiting.is_some_and(|requests| !requests.0.is_empty()) =>
        {
            ToolState::Interrupted
        }
        Lifecycle::Finished(_) => return,
    };
    if child.set_state(next) {
        state.mark_child_dirty(&agent.0);
    }
}

fn delegation_depth(children: &HashMap<String, SubagentView>, task: &SubagentView) -> usize {
    let mut parent = task.parent.as_deref();
    let mut depth = 0;
    while let Some(id) = parent.filter(|_| depth < children.len()) {
        depth += 1;
        parent = children
            .values()
            .find(|task| task.id == id)
            .and_then(|task| task.parent.as_deref());
    }
    depth
}

fn save_transcript(state: &mut Execution, fragments: &[Streamed<'_>]) {
    let Some(output) = &state.output else {
        return;
    };
    let mut children: Vec<_> = state
        .dirty_children
        .iter()
        .filter_map(|id| state.children.get(id))
        .collect();
    // Parents are addressed by persisted task ID, not by the Rig AgentId
    // that keys the in-memory map. New parents must precede their children.
    children.sort_by_key(|task| delegation_depth(&state.children, task));
    let saved = state
        .runtime
        .block_on(output.append_transcript(fragments, children));
    if saved.is_err() {
        state.effects.fail(RunFailure::StorageFailed);
    } else {
        state.dirty_children.clear();
    }
    #[cfg(test)]
    if saved.is_ok()
        && fragments
            .iter()
            .any(|fragment| matches!(fragment, Streamed::Text(_)))
        && std::env::var_os("CASTGLEAN_CRASH_AFTER_TRANSCRIPT").is_some()
    {
        std::process::exit(79);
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
            commands.trigger(StopTurn::plugin(root, "castglean", "领域工具已提交结果"));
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
        let _ = request.supervised.send(result);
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
mod tests {
    use super::*;
    use crate::ai::{
        self,
        hook::{Hook, Policy},
        messages::{MessagePart, ResultReference, SubagentEntry},
        runs::{self, Lease},
        test_support::{fixture, request},
        tools,
    };
    use rig_core::test_utils::{MockCompletionModel, MockStreamEvent};
    use rig_ecs::spawn::{AgentSpec, Origin, spawn};
    use sea_orm::{DatabaseConnection, TransactionTrait};
    use serde_json::json;
    use tokio::runtime::Runtime;

    struct TestPolicy;
    impl Policy for TestPolicy {}

    struct Session {
        app: App,
        root: Entity,
        output: Output,
        lease: Lease,
        db: DatabaseConnection,
        runtime: Runtime,
        _dir: tempfile::TempDir,
    }

    impl Session {
        fn new() -> Self {
            let runtime = Runtime::new().unwrap();
            let (_dir, db, session) = runtime.block_on(fixture());
            let (lease, output) = runtime.block_on(async {
                let run = ai::start_run(&db, request(&session), None).await.unwrap();
                let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
                    .await
                    .unwrap()
                    .unwrap();
                let output = Output::new(db.clone(), lease.clone());
                output.start(1).await.unwrap();
                (lease, output)
            });
            let token = CancellationToken::new();
            let effects = {
                let _enter = runtime.enter();
                HostEffects::new(Hook::new(TestPolicy, None, token.clone()), 10)
            };
            let mut app = App::new();
            app.add_plugins((
                TaskPoolPlugin {
                    task_pool_options: rig_harness::task_pools(),
                },
                AgentPlugin,
                SessionLogPlugin,
                CommandPlugin,
                AskPlugin,
                PickPlugin,
            ))
            .insert_resource(Settings::default());
            rig_harness::load::<SubagentsPlugin>(&mut app, "rig-basics", "");
            let model = MockCompletionModel::from_stream_turns([[
                MockStreamEvent::text("follow-up answer"),
                MockStreamEvent::final_response_with_default_usage(),
            ]])
            .erase();
            let spec = Arc::new(model_spec(&model).unwrap());
            let connection = Connection {
                handler: Handler(ErasedHandler::new(ModelAdapter::<Completion>::new(
                    spec.reference(),
                    model,
                ))),
                spec,
            };
            let root = spawn_root(
                app.world_mut(),
                (
                    AgentId(ROOT.into()),
                    connection.clone(),
                    ModelChoice(connection.spec.reference()),
                ),
            )
            .id();
            app.insert_resource(Start {
                connection,
                instructions: String::new(),
                tools: ToolAccess::default(),
                prompt: None,
                history: Vec::new(),
                compact: false,
                request_id: Some(RequestId(lease.run_id().into())),
                pending_notes: Vec::new(),
            });
            app.insert_resource(Execution {
                root: Some(root),
                end: None,
                result: Default::default(),
                token,
                effects,
                output: Some(output.clone()),
                runtime: runtime.handle().clone(),
                stopped: false,
                resuming: false,
                compact: false,
                children: HashMap::new(),
                dirty_children: Default::default(),
                model_anchors: HashMap::new(),
            })
            .add_observer(turn_finished)
            .add_observer(child_lifecycle_changed)
            .add_observer(child_started)
            .add_systems(BetweenStages, publish_stream);
            app.finish();
            app.update();
            Self {
                app,
                root,
                output,
                lease,
                db,
                runtime,
                _dir,
            }
        }

        fn child(&mut self, parent: Entity, name: &str) -> Entity {
            let world = self.app.world_mut();
            let child = spawn(
                world,
                Origin::ChildOf(parent),
                AgentSpec {
                    id: Some(AgentId(name.into())),
                    ..Default::default()
                },
            )
            .unwrap();
            world
                .entity_mut(child)
                .insert((Subtask, AgentTitle(name.into())));
            world.spawn(TurnOf(child));
            child
        }

        fn answer(&mut self, agent: Entity) {
            let world = self.app.world_mut();
            let turn = world.get::<ActiveTurn>(agent).unwrap().turn();
            world
                .entity_mut(turn)
                .insert(TurnOutcome::Answered(ModelMessage::assistant("done")));
            self.app.update();
        }

        fn message(&self) -> ai::Message {
            self.runtime
                .block_on(ai::history_page(
                    &self.db,
                    self.lease.session_id(),
                    None,
                    20,
                ))
                .unwrap()
                .messages
                .pop()
                .unwrap()
        }

        fn check_exit(&mut self, expected: Option<Result<(), RunFailure>>) {
            self.app.world_mut().run_system_cached(finish).unwrap();
            let state = self.app.world().resource::<Execution>();
            assert_eq!(state.effects.failure(), None);
            assert_eq!(*state.result.lock().unwrap(), expected);
        }
    }

    fn child_state(message: &ai::Message, agent: &str) -> ToolState {
        message
            .parts
            .parts()
            .iter()
            .find_map(|part| match part {
                MessagePart::Subagent { task } if task.agent == agent => Some(task.state),
                _ => None,
            })
            .unwrap_or_else(|| panic!("missing child {agent}"))
    }

    fn receipt<'a>(
        message: &'a ai::Message,
        call: &str,
    ) -> (
        ToolState,
        Option<&'a serde_json::Value>,
        Option<&'a ResultReference>,
    ) {
        message
            .parts
            .parts()
            .iter()
            .find_map(|part| match part {
                MessagePart::Tool {
                    id,
                    state,
                    output,
                    result,
                    ..
                } if id == call => Some((*state, output.as_ref(), result.as_ref())),
                _ => None,
            })
            .unwrap_or_else(|| panic!("missing tool receipt {call}"))
    }

    #[test]
    fn stopping_a_child_settles_only_its_subtree_and_preserves_committed_results() {
        let mut session = Session::new();
        let child = session.child(session.root, "child");
        session.child(child, "descendant");
        let sibling = session.child(session.root, "sibling");
        let message_id = session.runtime.block_on(session.output.id()).unwrap();
        let reference = ResultReference {
            kind: "chapter_analysis".into(),
            id: "chapter-1".into(),
            summary: "saved".into(),
            notice: None,
        };
        let ownership = [
            ("child", &["saved", "pending"][..]),
            ("descendant", &["nested"][..]),
            ("sibling", &["other"][..]),
        ];
        session.runtime.block_on(async {
            let tx = session.db.begin().await.unwrap();
            for (_, calls) in ownership {
                for id in calls {
                    tools::begin(&tx, &session.lease, &message_id, id, "inspect", json!({}))
                        .await
                        .unwrap();
                }
            }
            tools::complete(
                &tx,
                &session.lease,
                &message_id,
                "saved",
                json!("result"),
                false,
                Some(reference.clone()),
            )
            .await
            .unwrap();
            runs::commit(tx, &session.lease).await.unwrap();
        });
        let world = session.app.world_mut();
        for (agent, calls) in ownership {
            world
                .resource_mut::<Execution>()
                .children
                .get_mut(agent)
                .unwrap()
                .entries = calls
                .iter()
                .map(|id| SubagentEntry::Tool {
                    call_id: (*id).to_owned(),
                    name: "inspect".into(),
                })
                .collect();
        }
        world.trigger(StopTurn::new(child));
        world.trigger(StopTurn::new(child));
        session.app.update();
        assert!(session.app.world().get::<ActiveTurn>(sibling).is_some());
        let message = session.message();
        for (agent, expected) in [
            ("child", ToolState::Interrupted),
            ("descendant", ToolState::Interrupted),
            ("sibling", ToolState::Running),
        ] {
            assert_eq!(child_state(&message, agent), expected, "{agent}");
        }
        for id in ["pending", "nested"] {
            assert_eq!(
                receipt(&message, id),
                (ToolState::Failed, Some(&json!({"error":"cancelled"})), None),
                "{id}"
            );
        }
        assert_eq!(
            receipt(&message, "saved"),
            (
                ToolState::Completed,
                Some(&json!("result")),
                Some(&reference)
            )
        );
        assert_eq!(receipt(&message, "other"), (ToolState::Running, None, None));
        session.runtime.block_on(async {
            let tx = session.db.begin().await.unwrap();
            tools::complete(
                &tx,
                &session.lease,
                &message_id,
                "other",
                json!("ok"),
                false,
                None,
            )
            .await
            .unwrap();
            runs::commit(tx, &session.lease).await.unwrap();
        });
        session.answer(sibling);
        session.runtime.block_on(async {
            session.output.complete().await.unwrap();
            let run = runs::finish(&session.db, &session.lease, ai::RunStatus::Succeeded, None)
                .await
                .unwrap();
            assert_eq!(run.status, ai::RunStatus::Succeeded);
        });
        assert_eq!(session.message().status, "complete");
        assert_eq!(
            session
                .app
                .world()
                .resource::<Execution>()
                .effects
                .failure(),
            None
        );
    }

    #[test]
    fn root_waits_for_delivery_and_completion_of_a_supervised_child_follow_up() {
        use tokio::sync::{mpsc, oneshot};

        let mut session = Session::new();
        let child = session.child(session.root, "returning");
        session.answer(child);
        let world = session.app.world_mut();
        world.spawn(TurnOf(session.root));
        session.answer(session.root);
        let world = session.app.world_mut();
        let target = world.resource::<Execution>().children["returning"]
            .id
            .clone();
        let (send, recv) = mpsc::channel(1);
        let (supervised, mut receipt) = oneshot::channel();
        world.insert_resource(Inbox(Mutex::new(recv)));
        send.try_send(super::super::control::Request {
            target: Some(target),
            action: AgentControl::Message {
                text: "one more question".into(),
            },
            supervised,
        })
        .unwrap();
        world.run_system_cached(control).unwrap();
        receipt.try_recv().unwrap().unwrap();
        session.check_exit(None);
        let world = session.app.world_mut();
        world.run_schedule(AgentPass);
        assert!(world.get::<ActiveTurn>(child).is_some());
        session.check_exit(None);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while session.app.world().get::<ActiveTurn>(child).is_some() {
            assert!(
                std::time::Instant::now() < deadline,
                "child turn never finished"
            );
            session.app.update();
            std::thread::yield_now();
        }
        let world = session.app.world();
        assert_eq!(
            world.resource::<Execution>().children["returning"].state,
            ToolState::Completed
        );
        let history = world.get::<Conversation>(child).unwrap();
        assert!(history.entries().any(|entry| {
            entry
                .author
                .and_then(|a| a.request.as_ref())
                .is_some_and(|id| id.0.starts_with("supervision/"))
        }));
        assert_eq!(
            history.messages().last().unwrap().final_answer().as_deref(),
            Some("follow-up answer")
        );
        session.check_exit(Some(Ok(())));
    }

    #[test]
    fn waiting_child_is_interrupted_when_the_peer_it_depends_on_stops() {
        let mut session = Session::new();
        let waiter = session.child(session.root, "waiter");
        let peer = session.child(session.root, "peer");
        let world = session.app.world_mut();
        world
            .entity_mut(waiter)
            .insert(Awaiting(vec![rig_basics::subagents::Request {
                id: RequestId("ask-peer".into()),
                to: AgentId("peer".into()),
            }]));
        session.answer(waiter);
        let world = session.app.world_mut();
        assert!(
            matches!(world.get::<Lifecycle>(waiter), Some(Lifecycle::WaitingOn(on)) if *on == peer)
        );
        assert_eq!(
            world.resource::<Execution>().children["waiter"].state,
            ToolState::Running
        );
        world.trigger(StopTurn::new(peer));
        session.app.update();
        let message = session.message();
        for agent in ["waiter", "peer"] {
            assert_eq!(
                child_state(&message, agent),
                ToolState::Interrupted,
                "{agent}"
            );
        }
    }
    fn text(part: u32, text: &str) -> StreamEvent {
        StreamEvent::Text {
            part: rig_core::streaming::Part::new(part),
            text: text.into(),
        }
    }

    fn reasoning(part: u32, text: &str) -> StreamEvent {
        StreamEvent::Reasoning {
            part: rig_core::streaming::Part::new(part),
            text: text.into(),
        }
    }

    /// Runs one frame's streamed fragments through `publish_stream`, in the
    /// order given.
    fn stream(session: &mut Session, deltas: &[(Entity, StreamEvent)]) {
        let world = session.app.world_mut();
        world.init_resource::<Messages<StreamDelta>>();
        let mut deltas_of = world.resource_mut::<Messages<StreamDelta>>();
        for (agent, event) in deltas {
            deltas_of.write(StreamDelta {
                effect: Entity::PLACEHOLDER,
                agent: Some(*agent),
                event: event.clone(),
            });
        }
        session
            .app
            .world_mut()
            .run_system_cached(publish_stream)
            .unwrap();
    }

    /// What the root streamed, in order.
    fn reply(message: &ai::Message) -> Vec<(&str, &str)> {
        message
            .parts
            .parts()
            .iter()
            .filter_map(|part| match part {
                MessagePart::Text { text } => Some(("text", text.as_str())),
                MessagePart::Reasoning { text } => Some(("reasoning", text.as_str())),
                _ => None,
            })
            .collect()
    }

    /// What a child streamed and dispatched, in order.
    fn entries<'a>(message: &'a ai::Message, agent: &str) -> Vec<(&'a str, &'a str)> {
        message
            .parts
            .parts()
            .iter()
            .find_map(|part| match part {
                MessagePart::Subagent { task } if task.agent == agent => {
                    Some(task.entries.iter().filter_map(|entry| match entry {
                        SubagentEntry::Text { text } => Some(("text", text.as_str())),
                        SubagentEntry::Reasoning { text } => Some(("reasoning", text.as_str())),
                        SubagentEntry::Tool { name, .. } => Some(("tool", name.as_str())),
                        SubagentEntry::ModelBoundary { .. } => None,
                    }))
                }
                _ => None,
            })
            .unwrap_or_else(|| panic!("missing child {agent}"))
            .collect()
    }

    fn task_of(message: &ai::Message, agent: &str) -> SubagentView {
        message
            .parts
            .parts()
            .iter()
            .find_map(|part| match part {
                MessagePart::Subagent { task } if task.agent == agent => Some(task.clone()),
                _ => None,
            })
            .unwrap_or_else(|| panic!("missing child {agent}"))
    }

    #[test]
    fn a_frame_keeps_the_order_of_what_the_root_and_a_child_streamed() {
        let mut session = Session::new();
        let child = session.child(session.root, "reader");
        session.app.update();
        let root = session.root;
        // Two agents stream in the same frame, and each one switches between
        // text and reasoning more than once.
        stream(
            &mut session,
            &[
                (root, text(0, "先看")),
                (child, text(0, "先读")),
                (root, text(0, "目录")),
                (child, text(0, "窗口")),
                (root, reasoning(1, "想想")),
                (child, reasoning(1, "考虑")),
                (root, text(2, "有两章")),
                (child, text(2, "读完了")),
            ],
        );
        // The next frame continues where this one ended.
        stream(
            &mut session,
            &[(root, text(2, "，开始")), (child, text(2, "。"))],
        );
        let message = session.message();
        assert_eq!(
            reply(&message),
            [
                ("text", "先看目录"),
                ("reasoning", "想想"),
                ("text", "有两章，开始"),
            ]
        );
        assert_eq!(
            entries(&message, "reader"),
            [
                ("text", "先读窗口"),
                ("reasoning", "考虑"),
                ("text", "读完了。"),
            ]
        );
    }

    #[test]
    fn a_nested_delegation_is_one_step_of_its_delegators_transcript() {
        let mut session = Session::new();
        let outer = session.child(session.root, "outer");
        let inner = session.child(outer, "inner");
        session.answer(inner);
        // A later turn announces the child again; that is not a second
        // delegation.
        let world = session.app.world_mut();
        world.spawn(TurnOf(inner));
        session.app.update();
        let message = session.message();
        let (delegator, delegate) = (task_of(&message, "outer"), task_of(&message, "inner"));
        assert_eq!(delegate.parent.as_deref(), Some(delegator.id.as_str()));
        assert_eq!(entries(&message, "outer"), [("tool", "task")]);
        assert_eq!(delegate.state, ToolState::Running);
        session.answer(inner);
        let message = session.message();
        assert_eq!(task_of(&message, "inner").state, ToolState::Completed);
        assert_eq!(entries(&message, "outer"), [("tool", "task")]);
    }

    #[test]
    fn run_finalization_settles_a_child_that_never_got_a_turn() {
        let mut session = Session::new();
        // Delegated, recorded in memory, never started and never persisted.
        let mut state = session.app.world_mut().resource_mut::<Execution>();
        state.mark_child_dirty("idle");
        state.children.insert(
            "idle".into(),
            SubagentView {
                id: "idle".into(),
                agent: "idle".into(),
                parent: None,
                title: "分析第三章".into(),
                state: ToolState::Running,
                timing: None,
                entries: Vec::new(),
            },
        );
        let world = session.app.world_mut();
        world.spawn(TurnOf(session.root));
        session.answer(session.root);
        session.check_exit(Some(Ok(())));
        session
            .runtime
            .block_on(runs::finish(
                &session.db,
                &session.lease,
                ai::RunStatus::Succeeded,
                None,
            ))
            .unwrap();
        let message = session.message();
        assert_eq!(task_of(&message, "idle").state, ToolState::Interrupted);
        assert_eq!(
            message
                .parts
                .parts()
                .iter()
                .filter(|part| matches!(part, MessagePart::Subagent { .. }))
                .count(),
            1,
            "the child is recorded once"
        );
    }

    #[test]
    fn cancelling_before_flush_keeps_delegations_in_dispatch_order() {
        let mut session = Session::new();
        let mut state = session.app.world_mut().resource_mut::<Execution>();
        for id in ["task-z", "task-a"] {
            state.children.insert(
                id.into(),
                SubagentView {
                    id: id.into(),
                    agent: id.into(),
                    parent: None,
                    title: id.into(),
                    state: ToolState::Running,
                    timing: None,
                    entries: Vec::new(),
                },
            );
            state.mark_child_dirty(id);
        }
        let cancelled = session
            .runtime
            .block_on(runs::cancel(&session.db, session.lease.run_id()))
            .unwrap();
        assert_eq!(cancelled.status, ai::RunStatus::Cancelling);
        save_transcript(&mut state, &[]);
        session
            .runtime
            .block_on(runs::finish(
                &session.db,
                &session.lease,
                ai::RunStatus::Cancelled,
                None,
            ))
            .unwrap();
        let message = session.message();
        let tasks: Vec<_> = message
            .parts
            .parts()
            .iter()
            .filter_map(|part| match part {
                MessagePart::Subagent { task } => Some((task.id.as_str(), task.state)),
                _ => None,
            })
            .collect();
        assert_eq!(
            tasks,
            [
                ("task-z", ToolState::Interrupted),
                ("task-a", ToolState::Interrupted)
            ]
        );
    }
}
