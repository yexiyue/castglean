//! AG-UI is the only UI protocol. Domain facts remain authoritative in SQLite.
use super::messages::{MessagePart, ResultReference, SubagentTiming, SubagentView, ToolState};
use super::{
    AiError, Configuration, HistoryPage, RunInfo, RunStatus, SessionInfo, WorkspaceContext,
};
use ag_ui::{Event, Message as WireMessage, RunAgentInput, ToolCallStartEvent};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

mod transcript;
pub(crate) use transcript::messages;
use transcript::{child_message_id, subagent_call, subagent_state};

#[derive(Clone, Debug, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentRequest {
    #[specta(type = specta_typescript::Unknown)]
    pub input: Value,
    pub configuration: Configuration,
    pub confirm_rebind: bool,
    pub expected_project_revision: u32,
    pub workspace_context: Option<WorkspaceContext>,
}

impl AgentRequest {
    pub(crate) fn into_start(self) -> Result<super::StartRun, AiError> {
        let input: RunAgentInput =
            serde_json::from_value(self.input).map_err(|_| AiError::InvalidRequest)?;
        // The client transcript is a display copy, never authoritative tool/system history.
        let mut message = input
            .messages
            .iter()
            .rev()
            .find_map(|message| match message {
                WireMessage::User(user) => user.content.as_text().map(str::to_owned),
                _ => None,
            })
            .unwrap_or_default();
        if input
            .resume
            .as_ref()
            .is_some_and(|answers| !answers.is_empty())
        {
            // Store the user's answer in conversation history; routing identities remain
            // authoritative interrupt facts rather than visible chat text.
            message = input
                .resume
                .as_ref()
                .into_iter()
                .flatten()
                .map(|answer| match &answer.payload {
                    Some(Value::String(text)) => text.clone(),
                    Some(value) if value["decision"] == "approve" => "已批准选中的试听。".into(),
                    Some(value) if value["decision"] == "reject" => "已拒绝本批试听。".into(),
                    Some(_) => "已提交任务决定。".into(),
                    None => "用户结束了本次提问。".to_owned(),
                })
                .collect::<Vec<_>>()
                .join("\n");
        }
        let props = &input.forwarded_props;
        let trigger = if let Some(id) = props.get("retryRunId").and_then(Value::as_str) {
            super::Trigger::Retry {
                run_id: id.to_owned(),
            }
        } else if let Some(id) = props.get("continueRunId").and_then(Value::as_str) {
            super::Trigger::Continue {
                run_id: id.to_owned(),
                message,
            }
        } else if props.get("compact").and_then(Value::as_bool) == Some(true) {
            if !input.messages.is_empty()
                || input.resume.as_ref().is_some_and(|items| !items.is_empty())
            {
                return Err(AiError::InvalidRequest);
            }
            super::Trigger::Compact
        } else {
            super::Trigger::Message { message }
        };
        Ok(super::StartRun {
            resume: input.resume.unwrap_or_default(),
            session_id: input.thread_id.to_string(),
            request_id: input.run_id.to_string(),
            configuration: self.configuration,
            confirm_rebind: self.confirm_rebind,
            expected_project_revision: self.expected_project_revision,
            workspace_context: self.workspace_context,
            trigger,
        })
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    pub forkable: bool,
    pub id: String,
    pub role: String,
    pub run_id: Option<String>,
    pub status: String,
    pub usage: Option<super::types::TokenUsage>,
    pub results: Vec<ResultReference>,
    pub tools: BTreeMap<String, ResultReference>,
    pub subagents: Vec<SubagentStatus>,
}

/// The application's collaboration state. Transcript entries travel through
/// the ordered AG-UI snapshot, not through a second IPC representation.
#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SubagentStatus {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub plan: Vec<super::plan::PlanItem>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub results: Vec<ResultReference>,
    pub id: String,
    pub parent: Option<String>,
    pub title: String,
    pub state: ToolState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timing: Option<SubagentTiming>,
}

impl From<&SubagentView> for SubagentStatus {
    fn from(task: &SubagentView) -> Self {
        Self {
            plan: Vec::new(),
            results: Vec::new(),
            id: task.id.clone(),
            parent: task.parent.clone(),
            title: task.title.clone(),
            state: task.state,
            timing: task.timing.clone(),
        }
    }
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CastingProgress {
    pub total: u32,
    pub finished: u32,
    pub failed: u32,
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

pub(crate) async fn page(
    db: &DatabaseConnection,
    history: HistoryPage,
) -> Result<AgentPage, AiError> {
    let casting_progress = load_casting_progress(db, &history).await?;
    let records: Vec<Record> = history
        .messages
        .iter()
        .map(|message| {
            let mut results = Vec::new();
            let mut tools = BTreeMap::new();
            let mut children = Vec::new();
            let mut facts = BTreeMap::new();
            for part in message.parts.parts() {
                match part {
                    MessagePart::Result { reference } => results.push(reference.clone()),
                    MessagePart::Subagent { task } => children.push(task),
                    MessagePart::Tool {
                        id,
                        name,
                        state,
                        output,
                        result,
                        ..
                    } => {
                        if let Some(reference) = result {
                            tools.insert(id.clone(), reference.clone());
                        }
                        if *state == ToolState::Completed {
                            facts.insert(
                                id.as_str(),
                                (name.as_str(), output.as_ref(), result.as_ref()),
                            );
                        }
                    }
                    _ => {}
                }
            }
            let subagents = children
                .into_iter()
                .map(|task| {
                    let mut status = SubagentStatus::from(task);
                    for (name, output, reference) in
                        task.tool_call_ids().filter_map(|id| facts.get(id).copied())
                    {
                        if let Some(reference) =
                            reference.or_else(|| published_workflow_result(name, output?, &results))
                            && !status
                                .results
                                .iter()
                                .any(|r| r.kind == reference.kind && r.id == reference.id)
                        {
                            status.results.push(reference.clone());
                        }
                        if name == "update_plan"
                            && let Some(output) = output
                            && let Ok(items) = serde_json::from_value(output.clone())
                        {
                            status.plan = items;
                        }
                    }
                    status
                })
                .collect();
            let forkable = message.role == "assistant"
                && message.status == "complete"
                && history.session.task_kind == "project_assistant"
                && (message.parts.fork_boundary().is_some()
                    || history.runs.iter().any(|run| {
                        Some(&run.id) == message.run_id.as_ref() && run.can_fork_reply()
                    }));
            Record {
                forkable,
                id: message.id.clone(),
                role: message.role.clone(),
                run_id: message.run_id.clone(),

                status: message.status.clone(),
                usage: message.usage.clone(),
                results,
                tools,
                subagents,
            }
        })
        .collect();
    let declarations = encode_events(declarations(&records, history.run.as_ref()))?;
    Ok(AgentPage {
        messages: messages(&history),
        plan: history.plan,
        interrupts: history.interrupts,
        records,
        declarations,
        casting_progress,
        contexts: history.contexts,
        session: history.session,
        runs: history.runs,
        run: history.run,
        before: history.before,
    })
}

// Earlier workflow receipts identify an already published domain result in their
// output. Match both type and ID inside the owning reply before exposing a link.
fn published_workflow_result<'a>(
    name: &str,
    output: &Value,
    results: &'a [ResultReference],
) -> Option<&'a ResultReference> {
    let (kind, id) = match name {
        "listen_to_chapter" if output.get("batch_id").is_some() => {
            ("listening_batch", output["batch_id"].as_str()?)
        }
        "listen_to_chapter" => ("chapter_audio", output["audio_id"].as_str()?),
        "analyze_chapter" => ("chapter_analysis", output["id"].as_str()?),
        "cast_voices" => ("casting_suggestion", output["id"].as_str()?),
        _ => return None,
    };
    results.iter().find(|r| r.kind == kind && r.id == id)
}

async fn load_casting_progress(
    db: &DatabaseConnection,
    history: &HistoryPage,
) -> Result<BTreeMap<String, CastingProgress>, AiError> {
    use crate::database::entity::ai_interrupt;
    let mut progress = BTreeMap::new();
    let ids = history
        .contexts
        .iter()
        .filter(|(_, c)| c.action == super::WorkspaceAction::Cast)
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    if ids.is_empty() {
        return Ok(progress);
    }
    let rows = ai_interrupt::Entity::find()
        .filter(ai_interrupt::Column::SessionId.eq(&history.session.id))
        .filter(ai_interrupt::Column::ConsumedBy.is_in(ids))
        .all(db)
        .await?;
    for row in rows {
        if let (Some(id), Some(response)) = (row.consumed_by, row.response)
            && response["castingReceipt"]["decision"] == "approved"
        {
            progress.insert(id, casting_progress(&response)?);
        }
    }
    Ok(progress)
}

fn casting_progress(response: &Value) -> Result<CastingProgress, AiError> {
    let attempts = response["castingReceipt"]["attempts"]
        .as_array()
        .ok_or(AiError::StorageFailed)?;
    let mut progress = CastingProgress {
        total: attempts.len() as u32,
        finished: 0,
        failed: 0,
    };
    if let Some(previews) = response["castingPreviews"].as_array() {
        for attempt in attempts {
            let Some(preview) = previews
                .iter()
                .find(|preview| preview["id"] == attempt["id"])
            else {
                continue;
            };
            match preview["status"].as_str() {
                Some("available") => progress.finished += 1,
                Some("failed" | "interrupted") => {
                    progress.finished += 1;
                    progress.failed += 1;
                }
                _ => {}
            }
        }
    }
    Ok(progress)
}

pub(crate) fn active(run: &RunInfo) -> bool {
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
    let run_id = page.run.as_ref().map_or_else(
        || format!("history:{}", page.session.id),
        |run| run.id.clone(),
    );
    let mut events = vec![Event::run_started(page.session.id.clone(), run_id.clone())];
    events.extend(declarations(&page.records, page.run.as_ref()));
    append_lifecycle(&mut events, None, page);
    append_snapshot(&mut events, page);
    match &page.run {
        Some(run) if !active(run) => events.push(terminal(page, run)),
        None => events.push(Event::run_finished_success(page.session.id.clone(), run_id)),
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
                let state = subagent_state(task, owner);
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
    match run.status {
        RunStatus::Interrupted if !page.interrupts.is_empty() => Event::run_finished_interrupt(
            page.session.id.clone(),
            run.id.clone(),
            page.interrupts
                .iter()
                .cloned()
                .filter_map(|value| serde_json::from_value(value).ok())
                .collect::<Vec<ag_ui::Interrupt>>(),
        ),
        RunStatus::Failed | RunStatus::Interrupted => Event::run_error(
            run.error
                .map(|failure| format!("{failure:?}"))
                .unwrap_or_else(|| "task_failed".into()),
        ),
        RunStatus::Cancelled => {
            let mut event = ag_ui::RunFinishedEvent::new(page.session.id.clone(), run.id.clone());
            event.outcome = Some(ag_ui::RunOutcome::Cancelled);
            Event::RunFinished(event)
        }
        _ if !page.interrupts.is_empty() => Event::run_finished_interrupt(
            page.session.id.clone(),
            run.id.clone(),
            page.interrupts
                .iter()
                .cloned()
                .filter_map(|value| serde_json::from_value(value).ok())
                .collect::<Vec<ag_ui::Interrupt>>(),
        ),
        _ => Event::run_finished_success(page.session.id.clone(), run.id.clone()),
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
mod tests;
