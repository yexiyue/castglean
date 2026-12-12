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
            HostEffects::new(
                Hook::new(TestPolicy, None, token.clone()),
                10,
                crate::ai::ecs::effects::Streaming::Enabled,
            )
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
