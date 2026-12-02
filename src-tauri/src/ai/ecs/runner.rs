//! Drives Rig's event loop on a blocking worker, with Tauri-owned effects.
use super::store::SessionStore;
use crate::ai::{
    RunFailure,
    messages::{MessagePart, SubagentView, ToolState},
    output::Output,
};
use bevy_app::{App, AppExit, Last, Startup, TaskPoolPlugin, Update};
use bevy_ecs::prelude::*;
use rig_agent::tool::ToolSet;
use rig_basics::{
    compaction::{Compact, CompactionPlugin},
    subagents::{Awaiting, Lifecycle, SpawnSubagent, SpawnedAgent, SubagentsPlugin},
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
        ActiveTurn, AgentId, Conversation, StopTurn, SystemPrompt, ToolAccess, TurnOf, TurnOutcome,
    },
    effects::Handler,
    inbox::{Deliver, DeliveryMode, Incoming},
    model::{Connection, ModelChoice},
    restore::{CarryOn, Interrupted, Restored},
    retry::RetryPolicy,
    session_log::{SessionLog, SessionLogPlugin, open_session},
    spawn::spawn_root,
    stage::{
        AgentPass, Decision, Effect, ForAgent, Outcome, PrepareSystems, ReadyToStart, Settled,
        Stage,
    },
    tasks::Wake,
    tools::{InReply, ToolOptions, ToolRequest, WorldToolsExt},
    turn::{ModelRequest, StreamDelta},
};
use rig_harness::{
    ask::AskPlugin, clock::ClockPlugin, commands::CommandPlugin, host::runner::RunnerPlugin,
    pick::PickPlugin, services::TokioRuntime, settings::Settings,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::runtime::Handle;
use tokio_util::sync::CancellationToken;

use super::effects::HostEffects;

const ROOT: &str = "assistant";
const MAX_DELEGATIONS: usize = 4;
const CHILD_TOOLS: [&str; 4] = [
    "directory",
    "search_headings",
    "read_context",
    "read_analysis",
];

pub(super) struct Run {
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
    max_output: Option<u32>,
    resuming: bool,
    compact: bool,
    children: HashMap<String, SubagentView>,
    dirty_children: std::collections::HashSet<String>,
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

    if let Some(store) = run.persist {
        open_session(app.world_mut(), Arc::new(store)).map_err(|_| RunFailure::StorageFailed)?;
    }
    if run.subagents || run.compact {
        rig_harness::load::<SubagentsPlugin>(&mut app, "rig-basics", "");
        app.add_systems(AgentPass, limit_child_tools.in_set(PrepareSystems::Edit))
            .add_systems(AgentPass, limit_delegations.in_set(Stage::Gate))
            .add_observer(child_spawned);
    }
    if run.compact || run.subagents {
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
        access.extend(["task", "wait"]);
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
                    footprint: Some(Touches::Writes(Scope::Anything)),
                },
            )
            .is_none()
        {
            return Err(RunFailure::ToolFailed);
        }
    }

    let mut spec = model_spec(&run.model);
    if let Some(window) = run.context_window {
        spec.context_window = Some(window);
    }
    let handler = run.effects.model(
        ErasedHandler::new(ModelAdapter::<Completion>::new(spec.reference(), run.model)),
        run.streaming,
    );
    let result = Arc::new(Mutex::new(None));
    app.insert_resource(Start {
        connection: Connection {
            spec: Arc::new(spec),
            handler: Handler(handler),
        },
        instructions: run.instructions,
        tools,
        prompt: run.prompt,
        history: run.history,
        compact: run.compact,
        request_id: run.run_id.map(RequestId),
    });
    let children = run
        .output
        .as_ref()
        .map(|output| runtime.block_on(output.subagents()))
        .transpose()
        .map_err(|_| RunFailure::StorageFailed)?
        .unwrap_or_default()
        .into_iter()
        .map(|child| (child.agent.clone(), child))
        .collect();
    app.insert_resource(Execution {
        root: None,
        end: None,
        result: result.clone(),
        token: run.token,
        effects: run.effects,
        output: run.output,
        runtime,
        stopped: false,
        max_output: run.max_output,
        resuming: false,
        compact: run.compact,
        children,
        dirty_children: Default::default(),
    });
    app.add_systems(Startup, init.before(StartupSystems::FirstAgent))
        .add_systems(Startup, prompt.after(StartupSystems::Reconcile))
        .add_systems(
            AgentPass,
            (
                (prepare, retry_interrupted).in_set(PrepareSystems::Edit),
                carry_on.in_set(Stage::Gate),
            ),
        )
        .add_observer(turn_finished)
        .add_systems(
            Update,
            (publish_stream, publish_children, cancel)
                .chain()
                .after(rig_ecs::stage::AgentLoop),
        )
        .add_systems(Last, finish)
        .add_systems(Persist, persistent_failure.after(WriteLogs));
    let wake = app.world().resource::<Wake>().clone();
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

fn model_spec(model: &DynModel<Completion>) -> ModelSpec {
    model.spec().cloned().unwrap_or_else(|| {
        let provider = ProviderId::catalog(model.name())
            .or_else(|| ProviderId::catalog("openai"))
            .expect("Rig registers the OpenAI provider");
        let mut spec = ModelSpec::new(provider, model.id().unwrap_or("castglean"));
        spec.tools = true;
        spec
    })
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
        let restored = world
            .query_filtered::<Entity, With<AgentId>>()
            .iter(world)
            .filter(|entity| *entity != root)
            .collect::<Vec<_>>();
        for entity in restored {
            world.entity_mut(entity).insert(configuration.0.clone());
        }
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
    let history = world
        .get::<Conversation>(root)
        .expect("Rig root has a conversation");
    let request = start.request_id.as_ref().and_then(|request| {
        history
            .entries()
            .find(|entry| entry.author.and_then(|author| author.request.as_ref()) == Some(request))
    });
    if let Some(entry) = request {
        let terminal = history.turns().next_back().and_then(|(_, turn)| turn.end);
        let restored = history
            .entries()
            .skip(entry.index + 1)
            .filter_map(|entry| {
                let ModelMessage::Assistant(reply) = entry.message else {
                    return None;
                };
                Some(reply.content.iter())
            })
            .flatten()
            .filter_map(|part| {
                use rig_core::message::AssistantContent;
                match part {
                    AssistantContent::Text(value) => Some(MessagePart::Text {
                        text: value.text.clone(),
                    }),
                    AssistantContent::Reasoning(value)
                        if !value.redacted && !value.text.is_empty() =>
                    {
                        Some(MessagePart::Reasoning {
                            text: value.text.clone(),
                        })
                    }
                    _ => None,
                }
            })
            .collect();
        let mut state = world.resource_mut::<Execution>();
        if let Some(output) = &state.output
            && state
                .runtime
                .block_on(output.restore_reply(restored))
                .is_err()
        {
            state.effects.fail(RunFailure::StorageFailed);
        }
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

fn limit_child_tools(mut requests: Query<&mut SpawnSubagent>) {
    for mut request in &mut requests {
        request.tools = Some(
            CHILD_TOOLS
                .iter()
                .filter(|name| {
                    request
                        .tools
                        .as_ref()
                        .is_none_or(|tools| tools.iter().any(|tool| tool == **name))
                })
                .map(|name| (*name).to_owned())
                .collect(),
        );
        request.model = None;
        request.effort = None;
        request.peers = false;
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

fn prepare(
    mut state: ResMut<Execution>,
    start: Res<Start>,
    schemas: Res<ToolSchemas>,
    mut requests: Query<(&Effect, &ForAgent, &mut ModelRequest), Added<rig_ecs::stage::Admitted>>,
    tool_calls: Query<
        (&Effect, &InReply, &ForAgent, &ToolRequest),
        Added<rig_ecs::stage::Admitted>,
    >,
    agents: Query<&AgentId>,
) {
    for (effect, agent, mut model) in &mut requests {
        let request = model.request_mut();
        if let Some(max) = state.max_output {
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
                && !child.tool_call_ids.contains(&id)
            {
                child.tool_call_ids.push(id);
                has_child_calls = true;
                state.dirty_children.insert(agent_id.0.clone());
            }
            identities.insert(effect.id(), position);
        }
    }
    if has_child_calls {
        // Persist attribution before a tool starts publishing its own receipt.
        save_children(&mut state);
    }
    state.effects.identify(identities);
}

fn turn_finished(
    event: On<Add<Settled>>,
    turns: Query<(&ForAgent, &TurnOutcome)>,
    agents: Query<&AgentId>,
    mut state: ResMut<Execution>,
) {
    let Ok((ForAgent(agent), outcome)) = turns.get(event.entity) else {
        return;
    };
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
        child.state = match outcome {
            TurnOutcome::Answered(_) => ToolState::Completed,
            TurnOutcome::Failed(_) => ToolState::Failed,
            TurnOutcome::Stopped(_) => ToolState::Interrupted,
        };
        state.dirty_children.insert(agent.0.clone());
    }
}

fn child_spawned(
    spawned: On<Add<SpawnedAgent>>,
    requests: Query<(&SpawnedAgent, &SpawnSubagent)>,
    ids: Query<&AgentId>,
    mut state: ResMut<Execution>,
) {
    let Ok((spawned, request)) = requests.get(spawned.entity) else {
        return;
    };
    let Ok(agent) = ids.get(spawned.0) else {
        return;
    };
    let task = SubagentView {
        id: crate::project::hash(format!("rig-child:{}", agent.0).as_bytes()),
        agent: agent.0.clone(),
        title: request.title.chars().take(120).collect(),
        state: ToolState::Running,
        text: String::new(),
        tool_call_ids: Vec::new(),
    };
    state.dirty_children.insert(task.agent.clone());
    state.children.insert(task.agent.clone(), task);
}

fn publish_stream(
    mut events: MessageReader<StreamDelta>,
    ids: Query<&AgentId>,
    mut state: ResMut<Execution>,
) {
    let Some(output) = state.output.clone() else {
        return;
    };
    let mut text = String::new();
    let mut reasoning = String::new();
    for event in events.read() {
        if event.agent != state.root {
            if let Some(agent) = event.agent.and_then(|entity| ids.get(entity).ok())
                && let Some(child) = state.children.get_mut(&agent.0)
                && let StreamEvent::Text { text, .. } = &event.event
                && child.text.len().saturating_add(text.len()) <= 256 * 1024
            {
                child.text.push_str(text);
                state.dirty_children.insert(agent.0.clone());
            }
            continue;
        }
        match &event.event {
            StreamEvent::Text { text: delta, .. } => text.push_str(delta),
            StreamEvent::Reasoning { text: delta, .. } => reasoning.push_str(delta),
            _ => {}
        }
    }
    if text.is_empty() && reasoning.is_empty() {
        return;
    }
    if state
        .runtime
        .block_on(async {
            if !reasoning.is_empty() {
                output.reasoning(&reasoning).await?;
            }
            if !text.is_empty() {
                output.text(&text).await?;
            }
            Ok::<(), crate::ai::AiError>(())
        })
        .is_err()
    {
        state.effects.fail(RunFailure::StorageFailed);
    }
}

fn publish_children(
    lifecycles: Query<(&AgentId, &Lifecycle), Changed<Lifecycle>>,
    mut state: ResMut<Execution>,
) {
    for (agent, lifecycle) in &lifecycles {
        if !matches!(lifecycle, Lifecycle::Finished(_))
            && let Some(child) = state.children.get_mut(&agent.0)
            && child.state != ToolState::Running
        {
            child.state = ToolState::Running;
            state.dirty_children.insert(agent.0.clone());
        }
    }
    save_children(&mut state);
}

fn save_children(state: &mut Execution) {
    let Some(output) = state.output.clone() else {
        return;
    };
    for id in std::mem::take(&mut state.dirty_children) {
        if let Some(task) = state.children.get(&id)
            && state
                .runtime
                .block_on(output.subagent(task.clone()))
                .is_err()
        {
            state.effects.fail(RunFailure::StorageFailed);
        }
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

fn persistent_failure(state: Res<Execution>, log: Option<Res<SessionLog>>) {
    if log.as_ref().is_some_and(|log| log.failure().is_some())
        && let Ok(mut result) = state.result.lock()
        && result.is_some()
    {
        *result = Some(Err(RunFailure::StorageFailed));
    }
}

fn finish(
    state: Res<Execution>,
    active: Query<(), With<ActiveTurn>>,
    awaiting: Query<&Awaiting>,
    incoming: Query<&rig_ecs::stage::ForAgent, With<Incoming>>,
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
        && (awaiting
            .get(root)
            .is_ok_and(|waiting| !waiting.0.is_empty())
            || incoming.iter().any(|message| message.0 == root))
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
    if let Ok(mut result) = state.result.lock() {
        *result = Some(answer);
    }
    exit.write(AppExit::Success);
}
