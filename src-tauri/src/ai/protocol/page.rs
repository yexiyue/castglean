//! Project stored messages and workflow receipts onto the application page.
use super::{AgentPage, CastingProgress, events, messages};
use crate::ai::{
    AiError, HistoryPage,
    messages::{MessagePart, ResultReference, SubagentTiming, ToolState},
};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    pub forkable: bool,
    pub id: String,
    pub role: String,
    pub run_id: Option<String>,
    pub status: String,
    pub usage: Option<crate::ai::types::TokenUsage>,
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
    pub plan: Vec<crate::ai::plan::PlanItem>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub results: Vec<ResultReference>,
    pub id: String,
    pub parent: Option<String>,
    pub title: String,
    pub state: ToolState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timing: Option<SubagentTiming>,
}

pub(crate) async fn page(
    db: &DatabaseConnection,
    history: HistoryPage,
) -> Result<AgentPage, AiError> {
    let casting_progress = load_casting_progress(db, &history).await?;
    let messages = messages(&history);
    let records: Vec<Record> = history
        .messages
        .into_iter()
        .map(|message| {
            let forkable = message.role == "assistant"
                && message.status == "complete"
                && history.session.task_kind == "project_assistant"
                && (message.parts.fork_boundary().is_some()
                    || history.runs.iter().any(|run| {
                        Some(&run.id) == message.run_id.as_ref() && run.can_fork_reply()
                    }));
            let mut results = Vec::new();
            let mut tools = BTreeMap::new();
            let mut children = Vec::new();
            let mut facts = BTreeMap::new();
            for part in message.parts.into_parts() {
                match part {
                    MessagePart::Result { reference } => results.push(reference),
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
                            tools.insert(id.clone(), reference);
                        }
                        if state == ToolState::Completed
                            && let Some(output) = output
                        {
                            facts.insert(id, (name, output));
                        }
                    }
                    _ => {}
                }
            }
            let subagents = children
                .into_iter()
                .map(|task| {
                    let mut plan = Vec::new();
                    let mut links: Vec<ResultReference> = Vec::new();
                    for id in task.tool_call_ids() {
                        let Some((name, output)) = facts.get(id) else {
                            continue;
                        };
                        if let Some(reference) = tools
                            .get(id)
                            .or_else(|| published_workflow_result(name, output, &results))
                            && !links
                                .iter()
                                .any(|r| r.kind == reference.kind && r.id == reference.id)
                        {
                            links.push(reference.clone());
                        }
                        if name == "update_plan"
                            && let Ok(items) = Vec::deserialize(output)
                        {
                            plan = items;
                        }
                    }
                    SubagentStatus {
                        plan,
                        results: links,
                        id: task.id,
                        parent: task.parent,
                        title: task.title,
                        state: task.state,
                        timing: task.timing,
                    }
                })
                .collect();
            Record {
                forkable,
                id: message.id,
                role: message.role,
                run_id: message.run_id,
                status: message.status,
                usage: message.usage,
                results,
                tools,
                subagents,
            }
        })
        .collect();
    let declarations = events::page_declarations(&records, history.run.as_ref())?;
    Ok(AgentPage {
        messages,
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
        .filter(|(_, c)| c.action == crate::ai::WorkspaceAction::Cast)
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
            && let Some(snapshot) =
                CastingProgress::read(&response).map_err(|_| AiError::StorageFailed)?
        {
            progress.insert(id, snapshot);
        }
    }
    Ok(progress)
}

#[cfg(test)]
mod tests {
    use super::super::restore;
    use super::*;
    use crate::ai::{
        self, RunStatus,
        output::Output,
        runs,
        test_support::{fixture, request},
    };
    use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};
    use serde_json::json;

    #[tokio::test]
    async fn legacy_agent_records_are_preserved_but_never_listed_claimed_or_resumed() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE ai_sessions SET protocol_version = 0 WHERE id = ?",
            [session.id.clone().into()],
        ))
        .await
        .unwrap();
        assert!(ai::history_page(&db, &session.id, None, 20).await.is_err());
        assert!(
            ai::history::sessions(&db, "p", "chapter_splitting", None, None)
                .await
                .unwrap()
                .sessions
                .is_empty()
        );
        assert_eq!(ai::active_tasks(&db).await.unwrap(), 0);
        assert!(
            runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
                .await
                .unwrap()
                .is_none()
        );
        assert!(ai::start_run(&db, request(&session), None).await.is_err());
        let saved = db
            .query_one_raw(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT count(*) AS n FROM ai_messages WHERE session_id = ?",
                [session.id.clone().into()],
            ))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(saved.try_get::<i64>("", "n").unwrap(), 1);
    }

    #[tokio::test]
    async fn cancelling_a_run_closes_its_gate_and_child_before_the_native_terminal() {
        let (_root, db, session) = fixture().await;
        let mut request = request(&session);
        request.request_id = "officialRuntimeOpaqueId".into();
        let run = ai::start_run(&db, request, None).await.unwrap();
        let parent = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let child = parent.clone();
        let output = Output::new(db.clone(), child.clone());
        output.start(1).await.unwrap();
        output.reasoning("先核对章节规则").await.unwrap();
        output.text("需要用户回答").await.unwrap();
        let tx = db.begin().await.unwrap();
        ai::interrupts::request(&tx, &child, "question", "使用哪种规则？")
            .await
            .unwrap();
        runs::commit(tx, &child).await.unwrap();
        runs::cancel(&db, &run.id).await.unwrap();
        assert!(
            !ai::interrupts::pending(&db, &session.id)
                .await
                .unwrap()
                .is_empty()
        );
        runs::finish(
            &db,
            &parent,
            RunStatus::Cancelled,
            Some(ai::RunFailure::Cancelled),
        )
        .await
        .unwrap();
        let page = page(
            &db,
            ai::history_page(&db, &session.id, None, 20).await.unwrap(),
        )
        .await
        .unwrap();
        assert!(page.interrupts.is_empty());
        let events = restore(&page).unwrap();
        assert!(
            events
                .iter()
                .all(|event| !event["type"].as_str().unwrap().starts_with("SUBAGENT"))
        );
        let snapshot = events
            .iter()
            .find(|event| event["type"] == "MESSAGES_SNAPSHOT")
            .unwrap();
        let records = snapshot["messages"].as_array().unwrap();
        assert!(records.iter().any(|message| message["role"] == "assistant"
            && message["content"] == "需要用户回答"
            && message.get("subagentRunId").is_none()));
        assert!(records.iter().any(
            |message| message["role"] == "reasoning" && message["content"] == "先核对章节规则"
        ));
        assert_eq!(events.last().unwrap()["outcome"]["type"], "cancelled");
    }

    #[tokio::test]
    async fn a_crash_after_gate_commit_restores_an_answerable_suspended_child_without_model_work() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let parent = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let child = parent.clone();
        let output = Output::new(db.clone(), child.clone());
        output.start(1).await.unwrap();
        output.text("等待回答").await.unwrap();
        output.complete().await.unwrap();
        let tx = db.begin().await.unwrap();
        let gate = ai::interrupts::request(&tx, &child, "ask", "哪种规则？")
            .await
            .unwrap();
        runs::commit(tx, &child).await.unwrap();
        runs::interrupt_previous(&db, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap();
        let restored = page(
            &db,
            ai::history_page(&db, &session.id, None, 20).await.unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(
            restore(&restored).unwrap().last().unwrap()["outcome"]["type"],
            "interrupt"
        );
        assert_eq!(restored.run.unwrap().budget.requests, 1);
        let mut answer = request(&session);
        answer.trigger = ai::Trigger::Continue {
            run_id: run.id,
            message: "数字标题".into(),
        };
        answer.resume = vec![ag_ui::ResumeEntry::resolved(
            gate["id"].as_str().unwrap(),
            "数字标题",
        )];
        let continued = ai::start_run(&db, answer, None).await.unwrap();
        let parent = runs::claim(&db, &continued.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(parent.run_id(), continued.id);
    }

    #[tokio::test]
    async fn necessary_answers_are_atomic_and_cannot_cross_sessions_or_be_consumed_twice() {
        let (_root, db, session) = fixture().await;
        let first = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &first.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let tx = db.begin().await.unwrap();
        let a = ai::interrupts::request(&tx, &lease, "ask-a", "章节规则？")
            .await
            .unwrap();
        let b = ai::interrupts::request(&tx, &lease, "ask-b", "保留卷名？")
            .await
            .unwrap();
        runs::commit(tx, &lease).await.unwrap();
        runs::finish(&db, &lease, RunStatus::WaitingForInput, None)
            .await
            .unwrap();
        let mut answer = request(&session);
        answer.trigger = ai::Trigger::Continue {
            run_id: first.id.clone(),
            message: "数字标题，保留卷名".into(),
        };
        answer.resume = vec![
            ag_ui::ResumeEntry::resolved(a["id"].as_str().unwrap(), "数字标题"),
            ag_ui::ResumeEntry::resolved(b["id"].as_str().unwrap(), "保留"),
        ];
        let mut incomplete = answer.clone();
        incomplete.resume.pop();
        assert!(ai::start_run(&db, incomplete, None).await.is_err());
        let mut duplicate = answer.clone();
        duplicate.resume[1] = duplicate.resume[0].clone();
        assert!(ai::start_run(&db, duplicate, None).await.is_err());
        assert_eq!(
            ai::interrupts::pending(&db, &session.id)
                .await
                .unwrap()
                .len(),
            2
        );
        let other = ai::service::create(
            &db,
            ai::CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "p".into(),
                task_kind: "chapter_splitting".into(),
                chapter_id: None,
                title: "另一会话".into(),
            },
        )
        .await
        .unwrap();
        let mut foreign = answer.clone();
        foreign.session_id = other.id;
        assert!(ai::start_run(&db, foreign, None).await.is_err());
        let accepted = ai::start_run(&db, answer.clone(), None).await.unwrap();
        assert_eq!(
            ai::start_run(&db, answer.clone(), None).await.unwrap().id,
            accepted.id
        );
        answer.request_id = uuid::Uuid::new_v4().to_string();
        assert!(ai::start_run(&db, answer, None).await.is_err());
        assert!(
            ai::interrupts::pending(&db, &session.id)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn casting_approval_recovers_and_consumes_one_edited_selection() {
        use crate::database::entity::{ai_interrupt, casting_input};
        use crate::engine::{InferenceDevice, ModelCapabilities, ModelEntry, ResourceState};
        use crate::voice_binding::{CatalogSnapshot, suggest::auditions::ApprovalInventory};
        use sea_orm::{ActiveModelTrait, EntityTrait, IntoActiveModel, Set};
        let (_root, db, session) = fixture().await;
        let first = ai::start_run(&db, request(&session), None).await.unwrap();
        let parent = runs::claim(&db, &first.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let child = parent.clone();
        let catalog: CatalogSnapshot = serde_json::from_value(serde_json::json!({
            "library": [],
            "presets": [{"backend":"test","model":"model","voice":"preset","name":"Preview"}],
        }))
        .unwrap();
        let digest =
            crate::voice_binding::suggest::current_character_digest(&db, &session.project_id)
                .await
                .unwrap();
        casting_input::ActiveModel {
            run_id: Set(first.id.clone()),
            project_id: Set(session.project_id.clone()),
            content: Set(serde_json::json!({})),
        }
        .insert(&db)
        .await
        .unwrap();
        let tx = db.begin().await.unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let interrupt = serde_json::from_value(serde_json::json!({
        "id": id,
        "reason": "casting_audition_approval",
        "responseSchema": {"type":"object"},
        "metadata": {"castingAuditionPlan": {
            "characterDigest": digest, "catalogDigest": catalog.digest(),
            "items": (["one","two"].map(|id| serde_json::json!({
                "id":id, "target":{"kind":"narrator"}, "targetName":"Narrator", "text":"Original",
                "source":{"kind":"directory","voice":{"kind":"preset","backend":"test","model":"model","voice":"preset"},
                    "backend":"test","model":"model","label":"Preview","device":"Cpu"},
                "resource":"Ready",
            }))),
        }},
    })).unwrap();
        ai::interrupts::persist(&tx, &child, interrupt)
            .await
            .unwrap();
        runs::commit(tx, &child).await.unwrap();
        runs::finish(&db, &parent, RunStatus::WaitingForInput, None)
            .await
            .unwrap();
        runs::interrupt_previous(&db, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap();
        let restored = ai::interrupts::pending(&db, &session.id).await.unwrap();
        assert_eq!(restored[0].id, id);

        let mut answer = request(&session);
        answer.trigger = ai::Trigger::Continue {
            run_id: first.id,
            message: "Approve preview".into(),
        };
        answer.resume = vec![ag_ui::ResumeEntry::resolved(
            &id,
            serde_json::json!({
                "decision":"approve", "items":[{"id":"two","text":"Edited excerpt"}]
            }),
        )];
        let resources = ApprovalInventory {
            catalog,
            designers: vec![],
            models: vec![ModelEntry {
                backend: "test".into(),
                model: "model".into(),
                name: "Model".into(),
                compiled_devices: vec![InferenceDevice::Cpu],
                available_devices: vec![InferenceDevice::Cpu],
                voice_catalog: vec![],
                default_voice: String::new(),
                capabilities: ModelCapabilities {
                    preset: true,
                    reference_cloning: false,
                    style: false,
                },
                voices: 1,
                resource: ResourceState::Ready,
                unavailable_reason: None,
            }],
        };
        let mut duplicate = answer.clone();
        duplicate.request_id = uuid::Uuid::new_v4().to_string();
        let (first, second) = tokio::join!(
            ai::service::start_desktop(&db, answer.clone(), None, Some(&resources)),
            ai::service::start_desktop(&db, duplicate.clone(), None, Some(&resources)),
        );
        let accepted = match (first, second) {
            (Ok(run), Err(_)) => (run, answer),
            (Err(_), Ok(run)) => (run, duplicate),
            pair => panic!("expected one accepted response, got {pair:?}"),
        };
        let persisted = ai_interrupt::Entity::find_by_id(id)
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let mut receipt = persisted.response.clone().unwrap();
        let attempts = receipt["castingReceipt"]["attempts"].as_array().unwrap();
        assert_eq!(attempts.len(), 1);
        assert_eq!(attempts[0]["item"], "two");
        assert_eq!(attempts[0]["request"]["text"], "Edited excerpt");
        assert_eq!(
            ai::service::start_desktop(&db, accepted.1, None, None)
                .await
                .unwrap()
                .id,
            accepted.0.id
        );

        let lease = runs::claim(&db, &accepted.0.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        receipt["castingPreviews"] = json!([{
            "id": attempts[0]["id"], "status": "available"
        }]);
        receipt["castingPublished"] = json!(accepted.0.id);
        let mut row = persisted.into_active_model();
        let row_response = receipt.clone();
        row.response = Set(Some(receipt));
        row.update(&db).await.unwrap();
        runs::finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();

        let next = ai::start_run(&db, request(&session), None).await.unwrap();
        let history = ai::history_page(&db, &session.id, None, 100).await.unwrap();
        let page = page(&db, history).await.unwrap();
        assert_eq!(page.run.as_ref().unwrap().id, next.id);
        assert!(
            restore(&page)
                .unwrap()
                .iter()
                .all(|event| event["type"] != "SUBAGENT_STARTED")
        );
        assert_eq!(
            CastingProgress::read(&row_response)
                .unwrap()
                .unwrap()
                .finished,
            1
        );
    }

    #[tokio::test]
    async fn child_plan_and_artifacts_only_follow_owned_successful_calls() {
        use crate::ai::messages::MessageParts;
        let (_root, db, session) = fixture().await;
        ai::start_run(&db, request(&session), None).await.unwrap();
        let mut history = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let msg = history.messages.last_mut().unwrap();
        msg.role = "assistant".into();
        let reference = json!({"kind":"chapter_analysis","id":"published","summary":"已保存"});
        let plan = json!([{"id":"first","text":"检查归属","status":"done"}]);
        let tool = |id: &str, name: &str, output: Value, result: Value| json!({"type":"tool","id":id,"name":name,"input":{},"state":"completed","output":output,"result":result});
        let parts = json!([
            {"type":"subagent","task":{"id":"a","agent":"a","title":"归属","state":"completed","parent":null,"entries":[
                {"tool":{"call_id":"todo","name":"update_plan"}},{"tool":{"call_id":"analysis","name":"analyze_chapter"}}]}},
            tool("root","update_plan",json!([]),Value::Null),
            tool("todo","update_plan",plan,Value::Null),
            tool("analysis","analyze_chapter",reference.clone(),reference),
            tool("unowned","finish_splitting",json!({}),json!({"kind":"chapter_split_proposal","id":"other","summary":"other"}))
        ]);
        msg.parts =
            serde_json::from_value::<MessageParts>(json!({"version":2,"parts":parts})).unwrap();
        let page = page(&db, history).await.unwrap();
        assert!(page.plan.is_empty());
        let child = &page.records.last().unwrap().subagents[0];
        assert_eq!(child.plan[0].id, "first");
        assert_eq!(child.results.len(), 1);
        assert_eq!(child.results[0].id, "published");
    }
}
