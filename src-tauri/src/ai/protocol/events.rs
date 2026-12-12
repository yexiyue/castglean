//! AG-UI event ordering, restore and incremental lifecycle transitions.
use super::transcript::{child_message_id, subagent_call, subagent_state};
use super::{AgentPage, Record, RunInfo, SubagentStatus};
use crate::ai::{AiError, RunStatus, messages::ToolState};
use ag_ui::{Event, ToolCallStartEvent};
use serde_json::{Value, json};

pub(super) fn page_declarations(
    records: &[Record],
    run: Option<&RunInfo>,
) -> Result<Vec<Value>, AiError> {
    encode_events(declarations(records, run))
}

fn active(run: &RunInfo) -> bool {
    matches!(
        run.status,
        RunStatus::Queued | RunStatus::Running | RunStatus::Cancelling
    )
}

/// Introduces every subagent the records show: started under the call that
/// delegated it, and closed if it no longer runs. The runtime nests a
/// subagent's messages under the `task` call that
/// `SUBAGENT_STARTED.parentToolCallId` names, but only for runs it has
/// already seen, so the declarations have to cover every record or an older
/// subagent's reply lands in the main thread as a stray assistant message and
/// its `task` call reads as waiting for input. The protocol also wants every
/// subagent closed before the run ends.
fn declarations(records: &[Record], run: Option<&RunInfo>) -> Vec<Event> {
    let live_run = run.filter(|run| active(run)).map(|run| &run.id);
    let mut events = Vec::new();
    for record in records {
        for task in &record.subagents {
            let parent = task.parent.as_deref().map(child_message_id);
            events.push(subagent_started(
                task,
                parent.as_deref().unwrap_or(&record.id),
            ));
            if live_run.is_none() || record.run_id.as_ref() != live_run {
                events.push(subagent_settled(task));
            }
        }
    }
    events
}

/// A complete replay boundary for a new reader. It never launches work.
pub(crate) fn restore(page: &AgentPage) -> Result<Vec<Value>, AiError> {
    // A fork starts with inherited messages and no application run. Give
    // its read-only replay an AG-UI boundary without creating a job.
    let history_id;
    let run_id = match &page.run {
        Some(run) => run.id.as_str(),
        None => {
            history_id = format!("history:{}", page.session.id);
            &history_id
        }
    };
    let mut events = vec![Event::run_started(page.session.id.as_str(), run_id)];
    events.extend(declarations(&page.records, page.run.as_ref()));
    append_lifecycle(&mut events, None, page);
    append_snapshot(&mut events, page);
    match &page.run {
        Some(run) if !active(run) => events.push(terminal(page, run)),
        None => events.push(Event::run_finished_success(
            page.session.id.as_str(),
            run_id,
        )),
        Some(_) => {}
    }
    encode_events(events)
}

pub(crate) fn update(previous: &AgentPage, page: &AgentPage) -> Result<Vec<Value>, AiError> {
    if previous.run.as_ref().map(|run| &run.id) != page.run.as_ref().map(|run| &run.id) {
        return restore(page);
    }
    if !previous.run.as_ref().is_some_and(active) {
        // The frame can carry a newer application page, but the native run's
        // event boundary is already closed.
        return Ok(Vec::new());
    }
    let mut events = Vec::new();
    append_lifecycle(&mut events, Some(previous), page);
    append_snapshot(&mut events, page);
    if let Some(run) = &page.run
        && !active(run)
    {
        events.push(terminal(page, run));
    }
    encode_events(events)
}

fn append_snapshot(events: &mut Vec<Event>, page: &AgentPage) {
    events.push(Event::messages_snapshot(page.messages.clone()));
    events.push(Event::state_snapshot(json!({
        "castingProgress": page.casting_progress,
        "interrupts": page.interrupts,
    })));
}

/// The runtime uses an assistant ID event to bind interactive prompts and
/// task call events to propagate subagent status. The snapshot alone owns
/// transcript content, including growing text, reasoning and tool results.
fn append_lifecycle(events: &mut Vec<Event>, previous: Option<&AgentPage>, page: &AgentPage) {
    let Some(run) = &page.run else { return };
    // Rig permits another turn under the same delegation. The AG-UI
    // invocation remains open until its root ends.
    let closing = !active(run) && previous.is_none_or(|page| page.run.as_ref().is_some_and(active));
    for record in page
        .records
        .iter()
        .filter(|record| record.role == "assistant" && record.run_id.as_ref() == Some(&run.id))
    {
        let old = previous.and_then(|page| page.records.iter().find(|old| old.id == record.id));
        if old.is_none() {
            events.extend([
                Event::text_message_start(record.id.as_str(), ag_ui::TextMessageRole::Assistant),
                Event::text_message_end(record.id.as_str()),
            ]);
        }
        for task in &record.subagents {
            let prior =
                old.and_then(|record| record.subagents.iter().find(|old| old.id == task.id));
            let parent = task.parent.as_deref().map(child_message_id);
            let owner = parent.as_deref().unwrap_or(&record.id);
            let in_parent = |event: Event| match &task.parent {
                Some(id) => event.with_subagent_run_id(id.as_str()),
                None => event,
            };
            if prior.is_none() {
                let call = subagent_call(&task.id, &task.title);
                events.extend([
                    in_parent(Event::ToolCallStart(ToolCallStartEvent::new(
                        task.id.as_str(),
                        call.function.name.as_str(),
                    ))),
                    in_parent(Event::tool_call_args(
                        task.id.as_str(),
                        call.function.arguments.as_str(),
                    )),
                    in_parent(Event::tool_call_end(task.id.as_str())),
                ]);
                if previous.is_some() {
                    events.push(subagent_started(task, owner));
                }
            }
            if closing {
                if previous.is_some() {
                    events.push(subagent_settled(task));
                }
                let state = subagent_state(
                    &task.id,
                    task.parent.as_deref(),
                    task.state,
                    task.timing.as_ref(),
                    owner,
                );
                events.push(in_parent(Event::tool_call_result(
                    state.id,
                    state.tool_call_id,
                    state.content,
                )));
            }
        }
    }
}

/// Announces a subagent and names the `task` call it nests under.
fn subagent_started(task: &SubagentStatus, parent: &str) -> Event {
    Event::SubagentStarted(
        ag_ui::SubagentStartedEvent::new(task.id.as_str(), task.title.as_str())
            .with_parent_tool_call(task.id.as_str())
            .with_parent_message(parent),
    )
}

/// Closes a subagent the run has let go of.
fn subagent_settled(task: &SubagentStatus) -> Event {
    match task.state {
        ToolState::Completed => {
            Event::SubagentFinished(ag_ui::SubagentFinishedEvent::new(task.id.as_str()))
        }
        ToolState::Interrupted => Event::SubagentError(ag_ui::SubagentErrorEvent::new(
            task.id.as_str(),
            "cancelled",
        )),
        _ => Event::SubagentError(ag_ui::SubagentErrorEvent::new(
            task.id.as_str(),
            "task_failed",
        )),
    }
}

fn terminal(page: &AgentPage, run: &RunInfo) -> Event {
    let session = page.session.id.as_str();
    let id = run.id.as_str();
    match (run.status, page.interrupts.as_slice()) {
        (RunStatus::Failed, _) | (RunStatus::Interrupted, []) => Event::run_error(
            run.error
                .map(|failure| format!("{failure:?}"))
                .unwrap_or_else(|| "task_failed".into()),
        ),
        (RunStatus::Cancelled, _) => {
            let mut event = ag_ui::RunFinishedEvent::new(session, id);
            event.outcome = Some(ag_ui::RunOutcome::Cancelled);
            Event::RunFinished(event)
        }
        (_, []) => Event::run_finished_success(session, id),
        (_, interrupts) => Event::run_finished_interrupt(
            session,
            id,
            interrupts
                .iter()
                .cloned()
                .filter_map(|value| serde_json::from_value(value).ok())
                .collect::<Vec<ag_ui::Interrupt>>(),
        ),
    }
}

fn encode_events(events: Vec<Event>) -> Result<Vec<Value>, AiError> {
    events
        .into_iter()
        .map(serde_json::to_value)
        .collect::<Result<_, _>>()
        .map_err(|_| AiError::StorageFailed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::protocol::{
        page,
        tests::{Lifecycles, step, types},
    };
    use crate::ai::{
        self,
        messages::{SubagentEntry, SubagentView},
        output::Output,
        runs,
        test_support::{fixture, request},
        tools,
    };
    use sea_orm::{DatabaseConnection, TransactionTrait};

    /// A reply that dispatched one subagent which read a source window and
    /// settled. Written the way the executor writes it: the child's tool call
    /// is registered on the parent's assistant message, and its id in
    /// `tool_call_ids` is what makes the projection attribute it to the child.
    async fn settled_subagent_reply(db: &DatabaseConnection, lease: &runs::Lease, task: &str) {
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        output.text("先看目录").await.unwrap();
        let view = |state: ToolState, text: &str, calls: Vec<String>| SubagentView {
            id: task.into(),
            agent: format!("{task}-agent"),
            parent: None,
            title: "分析第二章".into(),
            state,
            timing: None,
            entries: calls
                .into_iter()
                .map(|call_id| SubagentEntry::Tool {
                    call_id,
                    name: "read_source".into(),
                })
                .chain((!text.is_empty()).then(|| SubagentEntry::Text { text: text.into() }))
                .collect(),
        };
        output
            .subagent(view(ToolState::Running, "", Vec::new()))
            .await
            .unwrap();
        let read = format!("{task}-read");
        let message = output.id().await.unwrap();
        let tx = db.begin().await.unwrap();
        tools::begin(
            &tx,
            lease,
            &message,
            &read,
            "read_source",
            json!({"window": 1}),
        )
        .await
        .unwrap();
        runs::commit(tx, lease).await.unwrap();
        output
            .subagent(view(
                ToolState::Completed,
                "已读完窗口一。",
                vec![read.clone()],
            ))
            .await
            .unwrap();
        let tx = db.begin().await.unwrap();
        tools::complete(
            &tx,
            lease,
            &message,
            &read,
            json!({"output": {"lines": 48}}),
            false,
            None,
        )
        .await
        .unwrap();
        runs::commit(tx, lease).await.unwrap();
        output.complete().await.unwrap();
    }

    #[tokio::test]
    async fn restoring_a_finished_session_nests_settled_subagents_under_their_task_call() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        settled_subagent_reply(&db, &lease, "task-a").await;
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        // A later run makes the settled reply historical: `page.run` no
        // longer owns the record that carries the subagent.
        let later = ai::start_run(&db, request(&session), None).await.unwrap();
        let page = page(
            &db,
            ai::history_page(&db, &session.id, None, 20).await.unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(page.run.as_ref().unwrap().id, later.id);

        let events = restore(&page).unwrap();
        let types = types(&events);
        let snapshot = types
            .iter()
            .position(|t| *t == "MESSAGES_SNAPSHOT")
            .unwrap();
        // The declaration must precede the snapshot, or the runtime cannot nest.
        let started = types[..snapshot]
            .iter()
            .position(|t| *t == "SUBAGENT_STARTED")
            .expect("historical subagent is declared before the snapshot");
        assert_eq!(events[started]["parentToolCallId"], "task-a");
        let reply = page
            .records
            .iter()
            .find(|record| record.subagents.iter().any(|task| task.id == "task-a"))
            .unwrap();
        assert_eq!(events[started]["parentMessageId"], reply.id);
        // A historical record is not re-streamed: its text, the `task` result
        // and the child's tool calls all arrive inside the snapshot, which the
        // runtime reconciles by message id. Only the declaration has to be an
        // event, because it is the sole input to the nesting map. The protocol
        // also closes the subagent, since nothing closes it later.
        assert_eq!(
            types[..snapshot],
            ["RUN_STARTED", "SUBAGENT_STARTED", "SUBAGENT_FINISHED"],
            "history is declared and closed, then the snapshot; the queued run has \
             no reply yet and its user turn arrives by snapshot: {types:?}"
        );
        let wire = events[snapshot]["messages"].as_array().unwrap();
        let reply = wire
            .iter()
            .find(|message| message["role"] == "assistant" && message["toolCalls"].is_array())
            .unwrap();
        let call = &reply["toolCalls"].as_array().unwrap()[0];
        assert_eq!(call["function"]["name"], "task");
        assert_eq!(call["id"], "task-a");
        let result = wire
            .iter()
            .find(|message| message["toolCallId"] == "task-a")
            .expect("the snapshot carries the settled task result");
        assert_eq!(result["role"], "tool");
        assert!(result.get("subagentRunId").is_none());
        let child = wire
            .iter()
            .find(|message| message["subagentRunId"] == "task-a" && message["role"] == "assistant")
            .expect("the child reply is attributed to its run");
        assert_eq!(child["id"], "task-a:reply");
    }

    #[tokio::test]
    async fn a_run_that_ended_closes_the_subagents_its_record_still_shows_running() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        output.text("正在分析").await.unwrap();
        output
            .subagent(SubagentView {
                id: "stale".into(),
                agent: "stale-agent".into(),
                parent: None,
                title: "分析第三章".into(),
                state: ToolState::Running,
                timing: None,
                entries: Vec::new(),
            })
            .await
            .unwrap();
        // While the run is active the child is live and stays open.
        let mut lifecycles = Lifecycles::default();
        let (active, events) = step(&db, &session.id, &mut lifecycles, None).await;
        assert_eq!(
            events
                .iter()
                .filter(|event| event["type"].as_str().unwrap().starts_with("SUBAGENT"))
                .map(|event| event["type"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["SUBAGENT_STARTED"]
        );
        // A crash leaves the run finished with the child still marked running.
        runs::finish(
            &db,
            &lease,
            RunStatus::Failed,
            Some(ai::RunFailure::InvalidResponse),
        )
        .await
        .unwrap();
        let (_, events) = step(&db, &session.id, &mut lifecycles, Some(&active)).await;
        assert_eq!(
            events
                .iter()
                .filter(|event| event["type"].as_str().unwrap().starts_with("SUBAGENT"))
                .map(|event| event["type"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["SUBAGENT_ERROR"],
            "the stale child is closed before the run ends: {:?}",
            types(&events)
        );
        assert_eq!(events.last().unwrap()["type"], "RUN_ERROR");
    }

    #[tokio::test]
    async fn a_nested_subagent_is_declared_against_its_parents_reply_on_restore() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        output.text("分两层处理").await.unwrap();
        for (id, parent, title) in [
            ("outer", None, "分析第二章"),
            ("inner", Some("outer"), "预审第二章"),
        ] {
            output
                .subagent(SubagentView {
                    id: id.into(),
                    agent: format!("{id}-agent"),
                    parent: parent.map(Into::into),
                    title: title.into(),
                    state: ToolState::Completed,
                    timing: None,
                    entries: Vec::new(),
                })
                .await
                .unwrap();
        }
        output.complete().await.unwrap();
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        ai::start_run(&db, request(&session), None).await.unwrap();
        let page = page(
            &db,
            ai::history_page(&db, &session.id, None, 20).await.unwrap(),
        )
        .await
        .unwrap();

        let events = restore(&page).unwrap();
        let started: Vec<&Value> = events
            .iter()
            .filter(|event| event["type"] == "SUBAGENT_STARTED")
            .collect();
        assert_eq!(started.len(), 2, "both nested levels are declared");
        let (outer, inner) = (started[0], started[1]);
        let reply = page
            .records
            .iter()
            .find(|record| record.subagents.iter().any(|task| task.id == "outer"))
            .unwrap();
        // The outer task hangs off the root reply; the inner one off the
        // outer task's own reply, so the runtime nests it one level deeper.
        assert_eq!(outer["parentToolCallId"], "outer");
        assert_eq!(outer["parentMessageId"], reply.id);
        assert_eq!(inner["parentToolCallId"], "inner");
        assert_eq!(inner["parentMessageId"], "outer:reply");
        // Declarations precede the snapshot that carries the messages.
        let types = types(&events);
        let snapshot = types
            .iter()
            .position(|t| *t == "MESSAGES_SNAPSHOT")
            .unwrap();
        assert_eq!(
            types[..snapshot]
                .iter()
                .filter(|t| **t == "SUBAGENT_STARTED")
                .count(),
            2
        );
    }

    #[tokio::test]
    async fn a_running_subagent_is_declared_without_a_result_on_restore() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        output.text("正在分析").await.unwrap();
        output
            .subagent(SubagentView {
                id: "task-live".into(),
                agent: "live-agent".into(),
                parent: None,
                title: "分析第三章".into(),
                state: ToolState::Running,
                timing: None,
                entries: vec![SubagentEntry::Text {
                    text: "读到窗口二。".into(),
                }],
            })
            .await
            .unwrap();
        let page = page(
            &db,
            ai::history_page(&db, &session.id, None, 20).await.unwrap(),
        )
        .await
        .unwrap();

        let events = restore(&page).unwrap();
        let types = types(&events);
        assert!(
            types.iter().filter(|t| **t == "SUBAGENT_STARTED").count() == 1,
            "a subagent is declared exactly once: {types:?}"
        );
        assert!(
            !types.contains(&"TOOL_CALL_RESULT"),
            "a running task has no result: {types:?}"
        );
        assert!(!types.contains(&"SUBAGENT_FINISHED"));
        assert_eq!(
            events
                .iter()
                .find(|event| event["type"] == "SUBAGENT_STARTED")
                .unwrap()["subagentRunId"],
            "task-live"
        );
    }
}
