//! Project ordered SQLite transcript parts into AG-UI message snapshots.
use crate::ai::{
    HistoryPage,
    messages::{
        MessagePart, ResultReference, SubagentEntry, SubagentTiming, SubagentView, ToolState,
    },
};
use ag_ui::{
    AssistantMessage, Message as WireMessage, ReasoningMessage, ToolCall, ToolMessage, UserMessage,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// A tool call a transcript may cite: a fact on the reply, or a task the
/// reply or one of its children delegated.
struct Calls<'a>(BTreeMap<&'a str, ToolCall>);

impl<'a> Calls<'a> {
    fn new(parts: &'a [MessagePart]) -> Self {
        let mut calls = Self(BTreeMap::new());
        for part in parts {
            let (id, call) = match part {
                MessagePart::Tool {
                    id, name, input, ..
                } => (
                    id.as_str(),
                    ToolCall::new(id.as_str(), name.as_str(), input.to_string()),
                ),
                MessagePart::Subagent { task } => {
                    (task.id.as_str(), subagent_call(&task.id, &task.title))
                }
                _ => continue,
            };
            calls.0.insert(id, call);
        }
        calls
    }
}

/// One ordered record of a transcript: a reasoning run, a text run, or the
/// tool calls the model made at that point.
#[derive(Debug)]
enum Passage<'a> {
    Reasoning(&'a str),
    Text(&'a str),
    Calls(Vec<ToolCall>),
}

fn push_call(passages: &mut Vec<Passage<'_>>, call: ToolCall) {
    match passages.last_mut() {
        Some(Passage::Calls(calls)) => calls.push(call),
        _ => passages.push(Passage::Calls(vec![call])),
    }
}

/// The reply itself, in the order it happened. A child's tool facts are stored
/// on the reply that dispatched it, but the calls are steps of the child's own
/// transcript and are streamed there; `delegated` tells which those are.
fn reply<'a>(
    parts: &'a [MessagePart],
    calls: &Calls<'a>,
    delegated: impl Fn(&str) -> bool,
) -> Vec<Passage<'a>> {
    let mut passages = Vec::new();
    for part in parts {
        match part {
            MessagePart::Reasoning { text } => passages.push(Passage::Reasoning(text)),
            MessagePart::Text { text } if !text.is_empty() => passages.push(Passage::Text(text)),
            MessagePart::Tool { id, .. } if !delegated(id) => {
                push_call(&mut passages, calls.0[id.as_str()].clone())
            }
            // A nested task is a step of its parent's transcript, not of the reply.
            MessagePart::Subagent { task } if task.parent.is_none() => {
                push_call(&mut passages, calls.0[task.id.as_str()].clone())
            }
            _ => {}
        }
    }
    passages
}

/// A child's work, in the order it happened.
fn transcript<'a>(task: &'a SubagentView, calls: &Calls<'a>) -> Vec<Passage<'a>> {
    let mut passages = Vec::new();
    for entry in &task.entries {
        match entry {
            // An entry is recorded before its fact exists, so it may cite a
            // call the reply does not carry; that step has nothing to show.
            SubagentEntry::Tool { call_id, .. } => {
                if let Some(call) = calls.0.get(call_id.as_str()) {
                    push_call(&mut passages, call.clone());
                }
            }
            SubagentEntry::Reasoning { text } => passages.push(Passage::Reasoning(text)),
            SubagentEntry::Text { text } => passages.push(Passage::Text(text)),
            SubagentEntry::ModelBoundary { .. } => {}
        }
    }
    passages
}

fn record(
    owner: &str,
    passage: Passage<'_>,
    run: Option<&str>,
    metadata: Option<ag_ui::JsonObject>,
) -> WireMessage {
    let subagent_run_id = run.map(Into::into);
    match passage {
        Passage::Reasoning(text) => WireMessage::Reasoning(ReasoningMessage {
            id: owner.into(),
            content: text.to_owned(),
            subagent_run_id,
            ..Default::default()
        }),
        Passage::Text(text) => WireMessage::Assistant(AssistantMessage {
            id: owner.into(),
            content: Some(text.to_owned()),
            subagent_run_id,
            metadata,
            ..Default::default()
        }),
        Passage::Calls(calls) => WireMessage::Assistant(AssistantMessage {
            id: owner.into(),
            tool_calls: Some(calls),
            subagent_run_id,
            metadata,
            ..Default::default()
        }),
    }
}

/// A child's transcript on the wire, followed by its latest task state.
fn append_transcript(
    messages: &mut Vec<WireMessage>,
    task: &SubagentView,
    calls: &Calls<'_>,
    reply: &str,
) {
    let owner = child_message_id(&task.id);
    let passages = transcript(task, calls);
    if passages.is_empty() {
        messages.push(WireMessage::Assistant(AssistantMessage {
            id: owner.as_str().into(),
            content: Some(String::new()),
            subagent_run_id: Some(task.id.as_str().into()),
            ..Default::default()
        }));
    }
    for passage in passages {
        messages.push(record(&owner, passage, Some(&task.id), None));
    }
    let parent = task.parent.as_deref().map(child_message_id);
    messages.push(WireMessage::Tool(subagent_state(
        &task.id,
        task.parent.as_deref(),
        task.state,
        task.timing.as_ref(),
        parent.as_deref().unwrap_or(reply),
    )));
}

pub(super) fn subagent_state(
    id: &str,
    parent: Option<&str>,
    state: ToolState,
    timing: Option<&SubagentTiming>,
    owner: &str,
) -> ToolMessage {
    // Snapshots explicitly carry Running too. The runtime preserves a tool
    // result when the next snapshot omits it, so omission cannot express a
    // delegate starting another turn after it reported.
    let content = match timing {
        Some(timing) => json!({"status": state, "timing": timing}),
        None => json!({"status": state}),
    };
    ToolMessage {
        id: format!("{owner}:tool:{id}").into(),
        tool_call_id: id.into(),
        content: content.to_string().into(),
        subagent_run_id: parent.map(Into::into),
        error: matches!(state, ToolState::Failed | ToolState::Interrupted)
            .then(|| "tool_failed".into()),
        ..Default::default()
    }
}

pub(crate) fn messages(page: &HistoryPage) -> Vec<WireMessage> {
    let mut messages = Vec::new();
    for message in &page.messages {
        let parts = message.parts.parts();
        if message.role == "user" {
            let text = parts
                .iter()
                .filter_map(|part| match part {
                    MessagePart::Text { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n\n");
            messages.push(WireMessage::user(message.id.clone(), text));
            continue;
        }
        let calls = Calls::new(parts);
        // A child's tool results belong to the child that made them.
        let owners: BTreeMap<_, _> = parts
            .iter()
            .filter_map(|part| match part {
                MessagePart::Subagent { task } => Some(task),
                _ => None,
            })
            .flat_map(|task| task.tool_call_ids().map(|call| (call, task.id.as_str())))
            .collect();
        let metadata = ag_ui::JsonObject::from_iter([(
            "castglean".into(),
            json!({
                "runId": message.run_id, "status": message.status, "usage": message.usage
            }),
        )]);
        let reply = reply(parts, &calls, |id| owners.contains_key(id));
        for passage in reply {
            messages.push(record(&message.id, passage, None, Some(metadata.clone())));
        }
        // The final empty record keeps the reply present even before it has
        // content, and leaves the runtime's identity event empty.
        messages.push(WireMessage::Assistant(AssistantMessage {
            id: message.id.clone().into(),
            content: Some(String::new()),
            metadata: Some(metadata),
            ..Default::default()
        }));
        // A result follows the record that announces its call, or the runtime
        // reads it as a call of its own and shows the tool twice. The reply's
        // own results come here; a child's follow the child's transcript,
        // wherever the facts were stored among the parts.
        let result_of = |id: &str,
                         state: &ToolState,
                         output: &Option<Value>,
                         result: &Option<ResultReference>,
                         owner: Option<&str>| {
            (*state != ToolState::Running).then(|| {
                WireMessage::Tool(ToolMessage {
                    id: format!("{}:tool:{id}", message.id).into(),
                    tool_call_id: id.into(),
                    content: json!({"output": output, "reference": result})
                        .to_string()
                        .into(),
                    error: (*state != ToolState::Completed).then(|| "tool_failed".into()),
                    subagent_run_id: owner.map(Into::into),
                    ..Default::default()
                })
            })
        };
        let facts: Vec<_> = parts
            .iter()
            .filter_map(|part| match part {
                MessagePart::Tool {
                    id,
                    state,
                    output,
                    result,
                    ..
                } => Some((id.as_str(), state, output, result)),
                _ => None,
            })
            .collect();
        for (id, state, output, result) in &facts {
            let (id, state, output, result) = (*id, *state, output, result);
            if !owners.contains_key(id)
                && let Some(fact) = result_of(id, state, output, result, None)
            {
                messages.push(fact);
            }
        }
        for part in parts {
            let MessagePart::Subagent { task } = part else {
                continue;
            };
            append_transcript(&mut messages, task, &calls, &message.id);
            for (id, state, output, result) in &facts {
                if owners.get(id) == Some(&task.id.as_str())
                    && let Some(fact) = result_of(id, state, output, result, Some(&task.id))
                {
                    messages.push(fact);
                }
            }
        }
        // Notes to a running subagent are user turns; they follow the reply so
        // they cannot split the reply's records.
        for part in parts {
            if let MessagePart::Supervision { id, target, text } = part {
                messages.push(WireMessage::User(UserMessage {
                    id: id.as_str().into(),
                    content: text.clone().into(),
                    subagent_run_id: target.as_deref().map(Into::into),
                    ..Default::default()
                }));
            }
        }
    }
    messages
}

pub(super) fn child_message_id(id: &str) -> String {
    format!("{id}:reply")
}

pub(super) fn subagent_call(id: &str, title: &str) -> ToolCall {
    ToolCall::new(id, "task", json!({"description": title}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::protocol::{
        AgentPage, page, restore,
        tests::{Lifecycles, step, types},
    };
    use crate::ai::{
        self, RunStatus,
        output::Output,
        runs,
        test_support::{fixture, request},
        tools,
    };
    use sea_orm::TransactionTrait;

    /// One transcript's wire records in order: role, then text or tool ids.
    fn wire_of<'a>(page: &'a AgentPage, owner: &str, run: Option<&str>) -> Vec<(&'a str, String)> {
        page.messages
            .iter()
            .filter(|message| match message {
                WireMessage::Assistant(message) => {
                    message.id.as_str() == owner && message.subagent_run_id.as_deref() == run
                }
                WireMessage::Reasoning(message) => {
                    message.id.as_str() == owner && message.subagent_run_id.as_deref() == run
                }
                _ => false,
            })
            .map(|message| match message {
                WireMessage::Reasoning(message) => ("reasoning", message.content.to_string()),
                WireMessage::Assistant(message) => (
                    "assistant",
                    match (&message.content, &message.tool_calls) {
                        (Some(text), None) => text.clone(),
                        (None | Some(_), Some(calls)) => calls
                            .iter()
                            .map(|call| call.id.to_string())
                            .collect::<Vec<_>>()
                            .join(","),
                        _ => String::new(),
                    },
                ),
                _ => unreachable!(),
            })
            .collect()
    }

    #[tokio::test]
    async fn snapshots_publish_one_reply_in_transcript_order() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        let mut lifecycles = Lifecycles::default();

        output.start(1).await.unwrap();
        let (first, events) = step(&db, &session.id, &mut lifecycles, None).await;
        let reply = output.id().await.unwrap();
        assert_eq!(
            types(&events)[..3],
            ["RUN_STARTED", "TEXT_MESSAGE_START", "TEXT_MESSAGE_END"]
        );
        assert_eq!(
            events[1]["messageId"], reply,
            "the reply claims its id first"
        );

        output.text("先看目录").await.unwrap();
        let tx = db.begin().await.unwrap();
        tools::begin(&tx, &lease, &reply, "c1", "directory", json!({}))
            .await
            .unwrap();
        runs::commit(tx, &lease).await.unwrap();
        let (second, events) = step(&db, &session.id, &mut lifecycles, Some(&first)).await;
        assert_eq!(types(&events), ["MESSAGES_SNAPSHOT", "STATE_SNAPSHOT"]);
        assert_eq!(
            wire_of(&second, &reply, None),
            [
                ("assistant", "先看目录".into()),
                ("assistant", "c1".into()),
                ("assistant", String::new()),
            ]
        );

        // The tool settles, then the model reasons and narrates again.
        let tx = db.begin().await.unwrap();
        tools::complete(&tx, &lease, &reply, "c1", json!({"count": 2}), false, None)
            .await
            .unwrap();
        runs::commit(tx, &lease).await.unwrap();
        output.reasoning("目录有两章").await.unwrap();
        output.text("有两章").await.unwrap();
        let (third, events) = step(&db, &session.id, &mut lifecycles, Some(&second)).await;
        assert_eq!(types(&events), ["MESSAGES_SNAPSHOT", "STATE_SNAPSHOT"]);
        assert_eq!(
            wire_of(&third, &reply, None),
            [
                ("assistant", "先看目录".into()),
                ("assistant", "c1".into()),
                ("reasoning", "目录有两章".into()),
                ("assistant", "有两章".into()),
                ("assistant", String::new()),
            ]
        );
        output.complete().await.unwrap();
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        let (_, events) = step(&db, &session.id, &mut lifecycles, Some(&third)).await;
        assert_eq!(
            types(&events),
            ["MESSAGES_SNAPSHOT", "STATE_SNAPSHOT", "RUN_FINISHED"]
        );
    }

    #[tokio::test]
    async fn a_child_transcript_keeps_its_reasoning_and_nested_task_where_they_happened() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        let reply = output.id().await.unwrap();
        output.text("先看目录").await.unwrap();
        let tx = db.begin().await.unwrap();
        tools::begin(
            &tx,
            &lease,
            &reply,
            "read",
            "read_source",
            json!({"window": 1}),
        )
        .await
        .unwrap();
        tools::complete(
            &tx,
            &lease,
            &reply,
            "read",
            json!({"lines": 48}),
            false,
            None,
        )
        .await
        .unwrap();
        runs::commit(tx, &lease).await.unwrap();
        let view = |id: &str, parent: Option<&str>, entries: Vec<SubagentEntry>| SubagentView {
            id: id.into(),
            agent: format!("{id}-agent"),
            parent: parent.map(Into::into),
            title: "分析第二章".into(),
            state: ToolState::Completed,
            timing: None,
            entries,
        };
        // The outer child reads, thinks, delegates once more, then concludes.
        output
            .subagent(view(
                "outer",
                None,
                vec![
                    SubagentEntry::Text {
                        text: "先读窗口".into(),
                    },
                    SubagentEntry::Tool {
                        call_id: "read".into(),
                        name: "read_source".into(),
                    },
                    SubagentEntry::Reasoning {
                        text: "想想".into(),
                    },
                    SubagentEntry::Tool {
                        call_id: "inner".into(),
                        name: "task".into(),
                    },
                    SubagentEntry::Text {
                        text: "读完了".into(),
                    },
                ],
            ))
            .await
            .unwrap();
        output
            .subagent(view(
                "inner",
                Some("outer"),
                vec![SubagentEntry::Text {
                    text: "内层结论".into(),
                }],
            ))
            .await
            .unwrap();
        output.text("结论").await.unwrap();
        output.complete().await.unwrap();
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        let current = page(
            &db,
            ai::history_page(&db, &session.id, None, 20).await.unwrap(),
        )
        .await
        .unwrap();
        let mut lifecycles = Lifecycles::default();
        let events = restore(&current).unwrap();
        lifecycles.frame(&events);

        assert_eq!(
            wire_of(&current, "outer:reply", Some("outer")),
            [
                ("assistant", "先读窗口".into()),
                ("assistant", "read".into()),
                ("reasoning", "想想".into()),
                ("assistant", "inner".into()),
                ("assistant", "读完了".into()),
            ]
        );
        assert_eq!(
            wire_of(&current, "inner:reply", Some("inner")),
            [("assistant", "内层结论".into())]
        );
        // The nested delegation is a step of its delegator's transcript.
        let nested = events
            .iter()
            .position(|event| {
                event["type"] == "SUBAGENT_STARTED" && event["subagentRunId"] == "inner"
            })
            .unwrap();
        assert_eq!(events[nested]["parentToolCallId"], "inner");
        assert_eq!(events[nested]["parentMessageId"], "outer:reply");
        let started = events
            .iter()
            .filter(|event| event["type"] == "TOOL_CALL_START")
            .map(|event| {
                (
                    event["toolCallId"].as_str().unwrap(),
                    event["subagentRunId"].as_str().unwrap_or(""),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(started, [("outer", ""), ("inner", "outer")]);
        assert_eq!(
            wire_of(&current, &reply, None),
            [
                ("assistant", "先看目录".into()),
                ("assistant", "outer".into()),
                ("assistant", "结论".into()),
                ("assistant", String::new()),
            ]
        );
        // Each `task` call's result is attributed to the agent that made it.
        let results = events
            .iter()
            .filter(|event| event["type"] == "TOOL_CALL_RESULT")
            .filter_map(|event| match event["toolCallId"].as_str()? {
                "outer" | "inner" => Some((
                    event["toolCallId"].as_str().unwrap(),
                    event["subagentRunId"].as_str().unwrap_or(""),
                )),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(results, [("outer", ""), ("inner", "outer")]);
    }
}
