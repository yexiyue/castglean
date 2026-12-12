//! AG-UI is the only UI protocol. Domain facts remain authoritative in SQLite.
use super::{RunInfo, SessionInfo, WorkspaceContext};
use ag_ui::Message as WireMessage;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

mod events;
mod page;
mod request;
mod transcript;

use crate::voice_binding::suggest::auditions::CastingProgress;
pub(crate) use events::{restore, update};
pub(crate) use page::page;
use page::{Record, SubagentStatus};
pub(crate) use request::AgentRequest;
pub(crate) use transcript::messages;

/// History reads and live subscriptions use exactly the same host projection.
pub(super) async fn snapshot(
    db: &sea_orm::DatabaseConnection,
    session: &str,
    before: Option<u32>,
    limit: u32,
) -> Result<AgentPage, super::AiError> {
    page(db, super::history::page(db, session, before, limit).await?).await
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentPage {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub plan: Vec<super::plan::PlanItem>,
    #[specta(type = Vec<specta_typescript::Unknown>)]
    pub interrupts: Vec<Value>,
    pub contexts: BTreeMap<String, WorkspaceContext>,
    pub session: SessionInfo,
    #[specta(type = Vec<specta_typescript::Unknown>)]
    pub messages: Vec<WireMessage>,
    pub records: Vec<Record>,
    pub casting_progress: BTreeMap<String, CastingProgress>,
    pub runs: Vec<RunInfo>,
    pub run: Option<RunInfo>,
    pub before: Option<u32>,
    /// The subagent events that introduce every subagent the page shows. A
    /// runtime nests a subagent's transcript under the call it declares before
    /// the records arrive, so a page read on its own, such as an older one a
    /// client merges into what it holds, has to carry them with it.
    #[specta(type = Vec<specta_typescript::Unknown>)]
    pub declarations: Vec<Value>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        self, RunStatus,
        messages::{SubagentEntry, SubagentView, ToolState},
        output::Output,
        runs, stream,
        test_support::{fixture, request},
        tools,
    };
    use sea_orm::{DatabaseConnection, TransactionTrait};
    use serde_json::json;
    use std::sync::Arc;

    pub(super) fn types(events: &[Value]) -> Vec<&str> {
        events
            .iter()
            .map(|event| event["type"].as_str().unwrap())
            .collect()
    }

    /// Replaces each uuid with a stable name, in order of first appearance,
    /// so a recording depends on what happened and not on which ids were drawn.
    fn anonymize(json: &str) -> String {
        fn uuid(text: &str) -> bool {
            text.len() == 36
                && text.bytes().enumerate().all(|(at, byte)| match at {
                    8 | 13 | 18 | 23 => byte == b'-',
                    _ => byte.is_ascii_hexdigit(),
                })
        }
        let mut names: Vec<&str> = Vec::new();
        let mut out = String::with_capacity(json.len());
        let mut at = 0;
        while at < json.len() {
            let boundary = at == 0
                || !(json.as_bytes()[at - 1].is_ascii_hexdigit()
                    || json.as_bytes()[at - 1] == b'-');
            let candidate = json[at..]
                .get(..36)
                .filter(|text| uuid(text))
                .filter(|_| boundary);
            match candidate {
                Some(id) => {
                    let index = match names.iter().position(|known| *known == id) {
                        Some(index) => index,
                        None => {
                            names.push(id);
                            names.len() - 1
                        }
                    };
                    out.push_str(&format!("<id-{}>", index + 1));
                    at += 36;
                }
                None => {
                    let character = json[at..].chars().next().unwrap();
                    out.push(character);
                    at += character.len_utf8();
                }
            }
        }
        out
    }

    const FRAMES: &str = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/agent-frames"
    );

    /// What the hub delivers while a run is written the way the executor
    /// writes it: one frame per commit, acknowledged the way the desktop
    /// client acknowledges them.
    struct Tape {
        db: DatabaseConnection,
        hub: Arc<stream::Hub>,
        session: String,
        subscription: String,
        receiver: stream::Subscription,
        frames: Vec<Value>,
    }

    impl Tape {
        /// Subscribes to a queued run, then claims it: the frames a desktop
        /// client sees from the moment it starts following a run.
        async fn start(
            db: &DatabaseConnection,
            session: &SessionInfo,
            run: &str,
        ) -> (Self, runs::Lease) {
            let hub = stream::Hub::new(db.clone());
            let mut tape = Self::subscribe(db, session, hub).await;
            let lease = Self::claim(&mut tape, run).await;
            (tape, lease)
        }

        /// Claims the run and publishes, the way the job runtime does: a
        /// claim moves the cursor before any reply is written.
        async fn claim(tape: &mut Tape, run: &str) -> runs::Lease {
            let lease = runs::claim(&tape.db, run, &uuid::Uuid::new_v4().to_string())
                .await
                .unwrap()
                .unwrap()
                .with_stream(tape.hub.clone());
            tape.published().await;
            lease
        }

        async fn subscribe(
            db: &DatabaseConnection,
            session: &SessionInfo,
            hub: Arc<stream::Hub>,
        ) -> Self {
            let before = ai::history_page(db, &session.id, None, 20).await.unwrap();
            let subscription = uuid::Uuid::new_v4().to_string();
            let receiver = hub
                .subscribe(&session.id, &subscription, before.session.sequence)
                .await
                .unwrap();
            let mut tape = Self {
                db: db.clone(),
                hub,
                session: session.id.clone(),
                subscription,
                receiver,
                frames: Vec::new(),
            };
            tape.take().await;
            tape
        }

        async fn take(&mut self) {
            loop {
                let frame =
                    tokio::time::timeout(std::time::Duration::from_secs(2), self.receiver.next())
                        .await
                        .expect("the hub published no frame")
                        .unwrap();
                let json = serde_json::to_value(frame.as_ref()).unwrap();
                let cursor = json["cursor"].as_u64().unwrap() as u32;
                let reset = json["type"] == "reset";
                self.frames.push(json);
                if !reset {
                    self.hub
                        .acknowledge(&self.session, &self.subscription, cursor)
                        .await
                        .unwrap();
                    return;
                }
                // A commit moved the cursor by more than one step. The client
                // rebuilds through a new subscription, the way the desktop
                // does, and that subscription opens with a restore.
                self.subscription = uuid::Uuid::new_v4().to_string();
                self.receiver = self
                    .hub
                    .subscribe(&self.session, &self.subscription, cursor)
                    .await
                    .unwrap();
            }
        }

        /// A commit made outside the lease still reaches subscribers: the
        /// desktop publishes after a run is accepted.
        async fn published(&mut self) {
            self.hub.publish(&self.session).await.unwrap();
            self.take().await;
        }

        /// The recording as the frontend replays it, one frame a line, with
        /// the lifecycle rules the official client enforces checked across
        /// the frames.
        fn recording(&self) -> String {
            // Keep the wire shape and types, but make the test independent of wall time.
            fn sample_clock(run: &mut Value) {
                if let Some(start) = run.get_mut("startedAtSeconds").filter(|v| !v.is_null()) {
                    assert!(start.as_u64().is_some_and(|value| value > 0));
                    *start = json!(1_800_000_000);
                }
                if let Some(elapsed) = run.get_mut("elapsedSeconds").filter(|v| !v.is_null()) {
                    assert!(elapsed.as_u64().is_some());
                    *elapsed = json!(1);
                }
            }
            let mut lifecycles = Lifecycles::default();
            // Each subscription is a stream of its own to the client.
            for frame in &self.frames {
                if frame["type"] == "events" {
                    lifecycles.frame(frame["events"].as_array().unwrap());
                } else {
                    lifecycles = Lifecycles::default();
                }
            }
            // Named across the whole recording: the same id has to read the
            // same in every frame, whichever frame shows it first.
            let lines: Vec<String> = self
                .frames
                .iter()
                .cloned()
                .map(|mut frame| {
                    if let Some(page) = frame.get_mut("page") {
                        if let Some(run) = page.get_mut("run") {
                            sample_clock(run);
                        }
                        if let Some(runs) = page["runs"].as_array_mut() {
                            runs.iter_mut().for_each(sample_clock);
                        }
                    }
                    serde_json::to_string(&frame).unwrap()
                })
                .collect();
            anonymize(&lines.join("\n")) + "\n"
        }
    }

    async fn call(
        db: &DatabaseConnection,
        lease: &runs::Lease,
        reply: &str,
        id: &str,
        name: &str,
        input: Value,
    ) {
        let tx = db.begin().await.unwrap();
        tools::begin(&tx, lease, reply, id, name, input)
            .await
            .unwrap();
        runs::commit(tx, lease).await.unwrap();
    }

    async fn answer(
        db: &DatabaseConnection,
        lease: &runs::Lease,
        reply: &str,
        id: &str,
        output: Value,
    ) {
        let tx = db.begin().await.unwrap();
        tools::complete(&tx, lease, reply, id, output, false, None)
            .await
            .unwrap();
        runs::commit(tx, lease).await.unwrap();
    }

    fn view(
        id: &str,
        parent: Option<&str>,
        state: ToolState,
        entries: Vec<SubagentEntry>,
    ) -> SubagentView {
        SubagentView {
            id: id.into(),
            agent: format!("{id}-agent"),
            parent: parent.map(Into::into),
            title: match parent {
                None => "分析第二章".into(),
                Some(_) => "核对窗口".into(),
            },
            state,
            timing: None,
            entries,
        }
    }

    fn text_entry(text: &str) -> SubagentEntry {
        SubagentEntry::Text { text: text.into() }
    }

    fn reasoning_entry(text: &str) -> SubagentEntry {
        SubagentEntry::Reasoning { text: text.into() }
    }

    fn tool_entry(call_id: &str, name: &str) -> SubagentEntry {
        SubagentEntry::Tool {
            call_id: call_id.into(),
            name: name.into(),
        }
    }

    /// A reply that narrates, reads the directory, reasons and concludes.
    async fn reply_order() -> (tempfile::TempDir, Tape) {
        let (root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let (mut tape, lease) = Tape::start(&db, &session, &run.id).await;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        tape.take().await;
        output.text("先看目录").await.unwrap();
        tape.take().await;
        let reply = output.id().await.unwrap();
        call(&db, &lease, &reply, "c1", "directory", json!({})).await;
        tape.take().await;
        answer(
            &db,
            &lease,
            &reply,
            "c1",
            json!({"chapters": ["第一章", "第二章"]}),
        )
        .await;
        tape.take().await;
        output.reasoning("目录有两章").await.unwrap();
        tape.take().await;
        output.text("有两章").await.unwrap();
        tape.take().await;
        output.complete().await.unwrap();
        tape.take().await;
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        tape.take().await;
        (root, tape)
    }

    /// A new run in a session that already delegated once. The run delegates,
    /// the delegate reads and delegates once more, and both settle.
    async fn nested_child() -> (tempfile::TempDir, Tape) {
        let (root, db, session) = fixture().await;
        let earlier = ai::start_run(&db, request(&session), None).await.unwrap();
        let first = runs::claim(&db, &earlier.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), first.clone());
        output.start(1).await.unwrap();
        let reply = output.id().await.unwrap();
        output.text("先看目录").await.unwrap();
        call(
            &db,
            &first,
            &reply,
            "c-read",
            "read_source",
            json!({"window": 1}),
        )
        .await;
        answer(&db, &first, &reply, "c-read", json!({"lines": 48})).await;
        output
            .subagent(view(
                "task-a",
                None,
                ToolState::Completed,
                vec![
                    tool_entry("c-read", "read_source"),
                    text_entry("窗口一有 48 行。"),
                ],
            ))
            .await
            .unwrap();
        output.text("有两章。").await.unwrap();
        output.complete().await.unwrap();
        runs::finish(&db, &first, RunStatus::Succeeded, None)
            .await
            .unwrap();

        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let (mut tape, lease) = Tape::start(&db, &session, &run.id).await;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        tape.take().await;
        let reply = output.id().await.unwrap();
        output.text("再看一次目录").await.unwrap();
        tape.take().await;
        // The outer delegate is announced as soon as it is delegated.
        output
            .subagent(view("outer", None, ToolState::Running, Vec::new()))
            .await
            .unwrap();
        tape.take().await;
        let read = vec![text_entry("先读窗口。"), tool_entry("read", "read_source")];
        output
            .subagent(view("outer", None, ToolState::Running, read.clone()))
            .await
            .unwrap();
        tape.take().await;
        call(
            &db,
            &lease,
            &reply,
            "read",
            "read_source",
            json!({"window": 1}),
        )
        .await;
        tape.take().await;
        answer(&db, &lease, &reply, "read", json!({"lines": 48})).await;
        tape.take().await;
        // The outer delegate thinks and delegates once more. The delegation is
        // a step of its transcript before the delegate exists.
        let mut transcript = read;
        transcript.push(reasoning_entry("窗口一够了，内层去核对。"));
        transcript.push(tool_entry("inner", "task"));
        output
            .subagent(view("outer", None, ToolState::Running, transcript.clone()))
            .await
            .unwrap();
        tape.take().await;
        output
            .subagent(view("inner", Some("outer"), ToolState::Running, Vec::new()))
            .await
            .unwrap();
        tape.take().await;
        let mut inner = vec![text_entry("内层核对完成。")];
        for state in [ToolState::Running, ToolState::Completed, ToolState::Running] {
            output
                .subagent(view("inner", Some("outer"), state, inner.clone()))
                .await
                .unwrap();
            tape.take().await;
        }
        inner[0] = text_entry("内层核对完成。补查无误。");
        output
            .subagent(view("inner", Some("outer"), ToolState::Completed, inner))
            .await
            .unwrap();
        tape.take().await;
        transcript.push(text_entry("核对完毕。"));
        output
            .subagent(view("outer", None, ToolState::Completed, transcript))
            .await
            .unwrap();
        tape.take().await;
        output.text("结论：两章。").await.unwrap();
        tape.take().await;
        output.complete().await.unwrap();
        tape.take().await;
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        tape.take().await;
        (root, tape)
    }

    /// A run that ends while its record still shows a delegate running.
    async fn stale_child() -> (tempfile::TempDir, Tape) {
        let (root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let hub = stream::Hub::new(db.clone());
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap()
            .with_stream(hub.clone());
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        output.text("正在分析第三章。").await.unwrap();
        output
            .subagent(view(
                "stale",
                None,
                ToolState::Running,
                vec![text_entry("读了一半")],
            ))
            .await
            .unwrap();
        let mut tape = Tape::subscribe(&db, &session, hub).await;
        runs::finish(
            &db,
            &lease,
            RunStatus::Failed,
            Some(ai::RunFailure::InvalidResponse),
        )
        .await
        .unwrap();
        tape.take().await;
        (root, tape)
    }

    /// A reply that streams across frames: its text in three commits, then a
    /// reasoning run in two, then the text that answers it.
    async fn streaming() -> (tempfile::TempDir, Tape) {
        let (root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let (mut tape, lease) = Tape::start(&db, &session, &run.id).await;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        tape.take().await;
        for fragment in ["先", "看", "目录"] {
            output.text(fragment).await.unwrap();
            tape.take().await;
        }
        for fragment in ["目录", "有两章"] {
            output.reasoning(fragment).await.unwrap();
            tape.take().await;
        }
        output.text("有两章").await.unwrap();
        tape.take().await;
        output.complete().await.unwrap();
        tape.take().await;
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        tape.take().await;
        (root, tape)
    }

    /// A run that stops on a question, and the run that answers it.
    async fn interrupt() -> (tempfile::TempDir, Tape) {
        let (root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let (mut tape, lease) = Tape::start(&db, &session, &run.id).await;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        tape.take().await;
        let reply = output.id().await.unwrap();
        call(
            &db,
            &lease,
            &reply,
            "ask",
            "request_input",
            json!({"message":"标题用数字还是汉字？"}),
        )
        .await;
        tape.take().await;
        answer(&db, &lease, &reply, "ask", json!({"status":"waiting"})).await;
        tape.take().await;
        output.complete().await.unwrap();
        tape.take().await;
        let tx = db.begin().await.unwrap();
        let gate = ai::interrupts::request(&tx, &lease, "ask", "标题用数字还是汉字？")
            .await
            .unwrap();
        runs::commit(tx, &lease).await.unwrap();
        tape.take().await;
        runs::finish(&db, &lease, RunStatus::WaitingForInput, None)
            .await
            .unwrap();
        tape.take().await;
        let mut answer = request(&session);
        answer.trigger = ai::Trigger::Continue {
            run_id: run.id.clone(),
            message: "数字标题".into(),
        };
        answer.resume = vec![ag_ui::ResumeEntry::resolved(
            gate["id"].as_str().unwrap(),
            "数字标题",
        )];
        let continued = ai::start_run(&db, answer, None).await.unwrap();
        tape.published().await;
        let lease = Tape::claim(&mut tape, &continued.id).await;
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        tape.take().await;
        output.text("好的，标题用数字。").await.unwrap();
        tape.take().await;
        output.complete().await.unwrap();
        tape.take().await;
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        tape.take().await;
        (root, tape)
    }

    /// The frames the desktop client is fed, recorded through the real hub
    /// while a run is written the way the executor writes it. The frontend
    /// replays them through its real runtime in
    /// `tests/unit/agent-host-frames.test.mjs`. A change here means the host
    /// now says something else to the client: rerecord with
    /// `UPDATE_AGENT_FRAMES=1` and read the new recording before it ships.
    #[tokio::test]
    async fn recorded_host_frames_match_what_the_projection_derives() {
        let recordings = [
            ("reply-order", reply_order().await.1),
            ("streaming", streaming().await.1),
            ("nested-child", nested_child().await.1),
            ("stale-child", stale_child().await.1),
            ("interrupt", interrupt().await.1),
        ];
        let rerecord = std::env::var_os("UPDATE_AGENT_FRAMES").is_some();
        for (name, tape) in recordings {
            let path = std::path::Path::new(FRAMES).join(format!("{name}.json"));
            let recording = tape.recording();
            if rerecord {
                std::fs::create_dir_all(FRAMES).unwrap();
                std::fs::write(&path, &recording).unwrap();
            } else {
                // UUID keys are sorted before anonymization. Their relative order
                // can change on each run, while events and frame order must match.
                let frames = |text: &str| {
                    text.lines()
                        .map(|line| serde_json::from_str::<Value>(line).unwrap())
                        .collect::<Vec<_>>()
                };
                let expected = std::fs::read_to_string(&path).unwrap();
                assert_eq!(
                    frames(&expected),
                    frames(&recording),
                    "{name}: the host derives other frames than the recording; \
                 rerecord with UPDATE_AGENT_FRAMES=1 and replay it in the frontend"
                );
            }
        }
    }

    /// The lifecycle rules the official `@ag-ui/client` enforces on an event
    /// stream before the runtime sees it. A frame that breaks one of them
    /// fails the whole stream in the desktop app, which no Rust assertion on
    /// event contents would notice.
    #[derive(Default)]
    pub(super) struct Lifecycles {
        started: bool,
        ended: bool,
        texts: Vec<String>,
        spans: Vec<String>,
        reasons: Vec<String>,
        tools: Vec<String>,
        open: Vec<String>,
        closed: Vec<String>,
    }

    impl Lifecycles {
        pub(super) fn frame(&mut self, events: &[Value]) {
            for event in events {
                self.check(event);
            }
        }

        fn take(list: &mut Vec<String>, id: &str) -> bool {
            match list.iter().position(|open| open == id) {
                Some(at) => {
                    list.remove(at);
                    true
                }
                None => false,
            }
        }

        fn check(&mut self, event: &Value) {
            let kind = event["type"].as_str().unwrap();
            let id = |field: &str| event[field].as_str().unwrap().to_owned();
            if !self.started {
                assert!(
                    matches!(kind, "RUN_STARTED" | "RUN_ERROR"),
                    "first event is {kind}"
                );
                self.started = true;
                return;
            }
            assert!(
                kind != "RUN_STARTED" || self.ended,
                "a second run starts only after the first ended: {kind}"
            );
            if kind == "RUN_STARTED" {
                *self = Self {
                    started: true,
                    ..Self::default()
                };
                return;
            }
            assert!(
                !self.ended || kind == "RUN_STARTED",
                "{kind} after the run ended"
            );
            match kind {
                "TEXT_MESSAGE_START" => {
                    assert!(!self.texts.contains(&id("messageId")));
                    self.texts.push(id("messageId"));
                }
                "TEXT_MESSAGE_CONTENT" => assert!(self.texts.contains(&id("messageId"))),
                "TEXT_MESSAGE_END" => assert!(
                    Self::take(&mut self.texts, &id("messageId")),
                    "{kind} {}",
                    id("messageId")
                ),
                "REASONING_START" => {
                    assert!(!self.spans.contains(&id("messageId")));
                    self.spans.push(id("messageId"));
                }
                "REASONING_END" => assert!(Self::take(&mut self.spans, &id("messageId"))),
                "REASONING_MESSAGE_START" => {
                    assert!(!self.reasons.contains(&id("messageId")));
                    self.reasons.push(id("messageId"));
                }
                "REASONING_MESSAGE_CONTENT" => assert!(self.reasons.contains(&id("messageId"))),
                "REASONING_MESSAGE_END" => assert!(Self::take(&mut self.reasons, &id("messageId"))),
                "TOOL_CALL_START" => {
                    assert!(!self.tools.contains(&id("toolCallId")));
                    self.tools.push(id("toolCallId"));
                }
                "TOOL_CALL_ARGS" => assert!(self.tools.contains(&id("toolCallId"))),
                "TOOL_CALL_END" => assert!(Self::take(&mut self.tools, &id("toolCallId"))),
                "SUBAGENT_STARTED" => {
                    assert!(!self.open.contains(&id("subagentRunId")));
                    assert!(!self.closed.contains(&id("subagentRunId")));
                    self.open.push(id("subagentRunId"));
                }
                "SUBAGENT_FINISHED" | "SUBAGENT_ERROR" => {
                    assert!(
                        Self::take(&mut self.open, &id("subagentRunId")),
                        "{kind} {}",
                        id("subagentRunId")
                    );
                    self.closed.push(id("subagentRunId"));
                }
                "RUN_FINISHED" => {
                    assert!(self.texts.is_empty(), "text still open: {:?}", self.texts);
                    assert!(self.spans.is_empty() && self.reasons.is_empty());
                    assert!(self.tools.is_empty(), "tools still open: {:?}", self.tools);
                    assert!(
                        self.open.is_empty(),
                        "subagents still open: {:?}",
                        self.open
                    );
                    self.ended = true;
                }
                "RUN_ERROR" => self.ended = true,
                _ => {}
            }
        }
    }

    /// One committed step of a run, as a subscriber sees it: the page after
    /// the step and the frame the host derives from it.
    pub(super) async fn step(
        db: &DatabaseConnection,
        session: &str,
        lifecycles: &mut Lifecycles,
        previous: Option<&AgentPage>,
    ) -> (AgentPage, Vec<Value>) {
        let current = page(db, ai::history_page(db, session, None, 20).await.unwrap())
            .await
            .unwrap();
        let events = match previous {
            None => restore(&current),
            Some(previous) => update(previous, &current),
        }
        .unwrap();
        lifecycles.frame(&events);
        (current, events)
    }
}
