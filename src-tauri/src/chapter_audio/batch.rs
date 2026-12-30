//! Ordered chapter production, independent of playback and the assistant lifetime.
mod edit;
mod prepare;
mod store;
mod worker;
use super::{ChapterAudioError as Error, ChapterAudioMode};
use crate::{
    ai::{self, Configuration, runs::Lease},
    app_state::book_audio::{BookAudioChange, BookAudioPreferences, book_audio_settings},
    chapter_analysis,
    database::entity::chapter,
};
pub(crate) use edit::BatchEdit;
use sea_orm::{
    ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, TransactionTrait,
};
use std::sync::atomic::{AtomicBool, Ordering};
pub(crate) use store::ListeningBatch;
use store::{BatchChapter, BatchStatus, ChapterStage, Item, Record};
use tauri::Manager;
use tauri_specta::Event;
use tokio::sync::{Mutex, mpsc};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub(super) struct Controller {
    admission: Mutex<Option<ActiveBatch>>,
    active: AtomicBool,
}

impl Controller {
    // Editing and resuming hold this gate from the first read through publication.
    // A cleanup must not let a stale snapshot restore deleted run IDs.
    pub(super) fn guard_cleanup(&self, project: &str) -> Result<impl Drop + '_, Error> {
        let slot = self.admission.try_lock().map_err(|_| Error::Busy)?;
        if slot
            .as_ref()
            .is_some_and(|active| active.request.project_id == project)
        {
            return Err(Error::Busy);
        }
        Ok(slot)
    }
}

struct ActiveBatch {
    request: ListeningBatchRequested,
    token: CancellationToken,
    edits: mpsc::Sender<edit::Pending>,
}

impl ActiveBatch {
    fn matches(&self, project: &str, batch: &str) -> bool {
        self.request.project_id == project && self.request.batch_id == batch
    }
}

#[derive(Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningBatchRequested {
    project_id: String,
    batch_id: String,
}

/// A committed checkpoint invalidates status reads. It never grants playback.
#[derive(Clone, serde::Serialize, specta::Type, tauri_specta::Event)]
pub(crate) struct ListeningBatchChanged(ListeningBatchRequested);

impl Record {
    fn purpose(&self) -> crate::tts_routing::Purpose {
        if self.items.len() == 1 {
            crate::tts_routing::Purpose::Listening
        } else {
            crate::tts_routing::Purpose::Production
        }
    }

    fn identity(&self) -> ListeningBatchRequested {
        ListeningBatchRequested {
            project_id: self.project.clone(),
            batch_id: self.id.clone(),
        }
    }

    fn notify(&self, app: &tauri::AppHandle) {
        if ListeningBatchChanged(self.identity()).emit(app).is_err() {
            tracing::debug!(event = "listening_checkpoint_notification_failed");
        }
    }
}

pub(crate) fn init(app: &tauri::AppHandle, db: &DatabaseConnection) -> anyhow::Result<()> {
    tauri::async_runtime::block_on(store::interrupt_running(db))?;
    app.manage(Controller::default());
    Ok(())
}
pub(crate) fn active(app: &tauri::AppHandle) -> bool {
    app.state::<Controller>().active.load(Ordering::Acquire)
}

fn start_worker<'a>(
    app: &tauri::AppHandle,
    record: Record,
    slot: &'a mut Option<ActiveBatch>,
) -> &'a ListeningBatchRequested {
    let token = CancellationToken::new();
    let (edits, mut inbox) = mpsc::channel(16);
    let active = slot.insert(ActiveBatch {
        edits,
        request: record.identity(),
        token: token.clone(),
    });
    app.state::<Controller>()
        .active
        .store(true, Ordering::Release);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut record = record;
        let db = app.state::<DatabaseConnection>();
        let ctl = app.state::<Controller>();
        let mut delay = std::time::Duration::from_millis(350);
        let mut guard = loop {
            let execution = worker::produce(&app, &db, &mut record, &token, &mut inbox).await;
            // Close the mailbox and decide to finish under the same lock as admission.
            // An append racing the last checkpoint must either run here or start a worker.
            let guard = ctl.admission.lock().await;
            if execution.is_ok() && !token.is_cancelled() && !inbox.is_empty() {
                continue;
            }
            drop(inbox);
            record.status = if token.is_cancelled() {
                BatchStatus::Stopped
            } else if execution.is_err() {
                tracing::error!(name: "host.batch_interrupted", "listening batch interrupted");
                BatchStatus::Interrupted
            } else {
                BatchStatus::Finished
            };
            break guard;
        };
        let mut first_failure = true;
        loop {
            match record.save(db.inner()).await {
                Ok(()) => {
                    *guard = None;
                    ctl.active.store(false, Ordering::Release);
                    record.notify(&app);
                    break;
                }
                Err(_) if first_failure => {
                    first_failure = false;
                    tracing::error!(name: "host.batch_checkpoint_failed", "retrying final batch checkpoint");
                }
                Err(_) => tracing::debug!("retrying final batch checkpoint"),
            }
            drop(guard);
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(std::time::Duration::from_secs(10));
            guard = ctl.admission.lock().await;
        }
    });
    &active.request
}

/// Selecting a chapter with character voices is explicit even on a narrator book.
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum BatchTarget {
    MultiRoleChapter,
    BookRange { count: u32 },
    PrepareRange { count: u32 },
}

impl BatchTarget {
    fn count(self) -> u32 {
        match self {
            Self::MultiRoleChapter => 1,
            Self::BookRange { count } | Self::PrepareRange { count } => count,
        }
    }

    fn requests_playback(self) -> bool {
        !matches!(self, Self::PrepareRange { .. })
    }

    fn mode(self, prefs: &BookAudioPreferences) -> ChapterAudioMode {
        match self {
            Self::MultiRoleChapter => ChapterAudioMode::MultiRole,
            Self::BookRange { .. } | Self::PrepareRange { .. } => {
                prefs.mode.unwrap_or(ChapterAudioMode::Narrator)
            }
        }
    }
}

#[derive(Clone, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BatchRequest {
    pub project_id: String,
    pub first_chapter_id: String,
    pub target: BatchTarget,
    pub request_id: String,
    pub configuration: Option<Configuration>,
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_batch_start(
    app: tauri::AppHandle,
    request: BatchRequest,
) -> Result<ListeningBatch, Error> {
    start_batch(app, request, None).await
}

pub(crate) async fn start_batch(
    app: tauri::AppHandle,
    request: BatchRequest,
    assistant: Option<&Lease>,
) -> Result<ListeningBatch, Error> {
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _usage = app
        .state::<crate::engine::EngineState>()
        .model_gate
        .enter()
        .map_err(|_| Error::Busy)?;
    let _gate = crate::desktop_updates::admit(gate.inner()).map_err(|_| Error::Busy)?;
    if request.target.count() == 0
        || request.request_id.is_empty()
        || request.request_id.len() > 256
        || request.request_id.chars().any(char::is_control)
    {
        return Err(Error::InvalidData);
    }
    let ctl = app.state::<Controller>();
    let mut slot = ctl.admission.lock().await;
    let db = app.state::<DatabaseConnection>();
    let project = &request.project_id;
    if let Some(previous) = store::read(db.inner(), project, Some(&request.request_id))
        .await
        .map_err(|_| Error::ReadFailed)?
    {
        if !previous.matches_request(&request) {
            return Err(Error::Conflict);
        }
        if let Some(lease) = assistant {
            publish_result(
                db.begin().await.map_err(|_| Error::WriteFailed)?,
                &previous,
                lease,
            )
            .await?;
        }
        return previous
            .view(db.inner())
            .await
            .map_err(|_| Error::ReadFailed);
    }
    if slot.is_some() {
        return Err(Error::Busy);
    }
    let prefs = book_audio_settings(app.clone(), project.clone(), None)
        .await
        .map_err(|_| Error::ReadFailed)?
        .preferences;
    let switch_mode = matches!(request.target, BatchTarget::MultiRoleChapter)
        && prefs.mode != Some(ChapterAudioMode::MultiRole);
    let playback = request.target.requests_playback();
    let mut record = admit_batch(db.inner(), request, prefs, assistant).await?;
    // Idempotent retries return above, so each accepted request counts only once.
    crate::telemetry::capture_analytics(
        &app,
        "listening_batch_accepted",
        serde_json::json!({
            "mode": record.mode,
            "playback_requested": playback,
            "assistant": assistant.is_some(),
            "chapter_band": match record.items.len() {
                1 => "one", 2..=5 => "2_5", 6..=10 => "6_10", _ => "11_plus"
            },
        }),
    );
    // The batch is durable. A failed preference write must not orphan or resubmit it.
    if switch_mode {
        record.settings_save_failed = book_audio_settings(
            app.clone(),
            record.project.clone(),
            Some(BookAudioChange::Mode(record.mode)),
        )
        .await
        .is_err();
    }
    // Once admitted the worker owns the batch, even if reading the reply fails.
    let view = record.view(db.inner()).await.map_err(|_| Error::ReadFailed);
    if !playback {
        record.notify(&app);
    }
    let identity = start_worker(&app, record, &mut slot);
    if playback && identity.emit(&app).is_err() {
        tracing::debug!(event = "listening_batch_notification_failed");
    }
    view
}

async fn admit_batch(
    db: &DatabaseConnection,
    request: BatchRequest,
    prefs: BookAudioPreferences,
    assistant: Option<&Lease>,
) -> Result<Record, Error> {
    let project = &request.project_id;
    let tx = db.begin().await.map_err(|_| Error::ReadFailed)?;
    // Serialize the range snapshot with directory changes and book deletion.
    let revision = crate::project::store::lock(&tx, project)
        .await
        .map_err(|_| Error::NotFound)?;
    if let Some(lease) = assistant {
        let run = ai::runs::lock(&tx, lease, false)
            .await
            .map_err(|_| Error::Conflict)?;
        if run.base_revision as u32 != revision {
            return Err(Error::Conflict);
        }
    }
    let items = freeze_range(
        &tx,
        project,
        &request.first_chapter_id,
        request.target.count(),
    )
    .await?;
    let mut record = Record {
        format_version: store::record_version(),
        id: request.request_id,
        initial: Some((request.first_chapter_id, Some(request.target))),
        project: request.project_id,
        status: BatchStatus::Running,
        items,
        mode: request.target.mode(&prefs),
        settings_save_failed: false,
        device: prefs.device,
        narrator_route: None,
        narrator: None,
        configuration: request.configuration,
    };
    record.capture_narrator(&tx).await?;
    record.save(&tx).await.map_err(|_| Error::WriteFailed)?;
    if let Some(lease) = assistant {
        publish_result(tx, &record, lease).await?;
    } else {
        tx.commit().await.map_err(|_| Error::WriteFailed)?;
    }
    Ok(record)
}

async fn freeze_range(
    tx: &sea_orm::DatabaseTransaction,
    project: &str,
    first_chapter_id: &str,
    count: u32,
) -> Result<Vec<Item>, Error> {
    if count == 0 {
        return Err(Error::InvalidData);
    }
    let first = chapter::Entity::find_by_id(first_chapter_id)
        .one(tx)
        .await
        .map_err(|_| Error::ReadFailed)?
        .filter(|c| c.project_id == project)
        .ok_or(Error::NotFound)?;
    use sea_orm::QuerySelect;
    let chapters = chapter::Entity::find()
        .filter(chapter::Column::ProjectId.eq(project))
        .filter(chapter::Column::Ordinal.gte(first.ordinal))
        .order_by_asc(chapter::Column::Ordinal)
        .limit(u64::from(count))
        .all(tx)
        .await
        .map_err(|_| Error::ReadFailed)?;
    if chapters.len() != count as usize {
        return Err(Error::InvalidData);
    }
    let mut items = Vec::with_capacity(chapters.len());
    for c in chapters {
        let source = chapter_analysis::analysis_binding(tx, project, &c.id).await?;
        items.push(Item {
            source,
            analysis_id: None,
            chapter: BatchChapter {
                chapter_id: c.id,
                title: c.title,
                stage: ChapterStage::Queued,
                run_id: None,
                error: None,
            },
        });
    }
    Ok(items)
}

async fn publish_result(
    tx: sea_orm::DatabaseTransaction,
    record: &Record,
    lease: &Lease,
) -> Result<(), Error> {
    ai::output::Output::commit_result(
        tx,
        lease,
        ai::messages::ResultReference {
            kind: "listening_batch".into(),
            id: record.id.clone(),
            summary: if record.items.len() == 1 {
                "本章多角色收听".into()
            } else {
                format!("连续收听 {} 章", record.items.len())
            },
            notice: None,
        },
    )
    .await
    .map(|_| ())
    .map_err(|_| Error::WriteFailed)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_batch_status(
    app: tauri::AppHandle,
    project_id: String,
    batch_id: Option<String>,
) -> Result<Option<ListeningBatch>, Error> {
    let db = app.state::<DatabaseConnection>();
    // A resumed batch keeps its original rowid. Prefer it to a newer finished range.
    let batch_id = match batch_id {
        Some(id) => Some(id),
        None => app
            .state::<Controller>()
            .admission
            .lock()
            .await
            .as_ref()
            .filter(|active| active.request.project_id == project_id)
            .map(|active| active.request.batch_id.clone()),
    };
    let Some(record) = store::read(db.inner(), &project_id, batch_id.as_deref())
        .await
        .map_err(|_| Error::ReadFailed)?
    else {
        return Ok(None);
    };
    record
        .view(db.inner())
        .await
        .map(Some)
        .map_err(|_| Error::ReadFailed)
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_batch_edit(
    app: tauri::AppHandle,
    project_id: String,
    batch_id: String,
    edit: BatchEdit,
) -> Result<ListeningBatch, Error> {
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _usage = app
        .state::<crate::engine::EngineState>()
        .model_gate
        .enter()
        .map_err(|_| Error::Busy)?;
    let _gate = crate::desktop_updates::admit(gate.inner()).map_err(|_| Error::Busy)?;
    let ctl = app.state::<Controller>();
    let mut slot = ctl.admission.lock().await;
    if let Some(active) = slot.as_ref() {
        let receipt = active.submit(&project_id, &batch_id, edit)?;
        drop(slot);
        return receipt.await.map_err(|_| Error::Busy)?;
    }
    let db = app.state::<DatabaseConnection>();
    let record = store::read(db.inner(), &project_id, Some(&batch_id))
        .await
        .map_err(|_| Error::ReadFailed)?
        .ok_or(Error::NotFound)?;
    let (updated, view) = edit::commit(db.inner(), &record, edit, None).await?;
    updated.notify(&app);
    if updated.status == BatchStatus::Running {
        start_worker(&app, updated, &mut slot);
    }
    Ok(view)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_batch_resume(
    app: tauri::AppHandle,
    project_id: String,
    batch_id: String,
    configuration: Option<Configuration>,
) -> Result<ListeningBatch, Error> {
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _usage = app
        .state::<crate::engine::EngineState>()
        .model_gate
        .enter()
        .map_err(|_| Error::Busy)?;
    let _gate = crate::desktop_updates::admit(gate.inner()).map_err(|_| Error::Busy)?;
    let ctl = app.state::<Controller>();
    let mut slot = ctl.admission.lock().await;
    let db = app.state::<DatabaseConnection>();
    let mut record = store::read(db.inner(), &project_id, Some(&batch_id))
        .await
        .map_err(|_| Error::ReadFailed)?
        .ok_or(Error::NotFound)?;
    if let Some(active) = slot.as_ref() {
        return if active.matches(&project_id, &batch_id) {
            record.view(db.inner()).await.map_err(|_| Error::ReadFailed)
        } else {
            Err(Error::Busy)
        };
    }
    if configuration.is_some()
        && record.items.iter().any(|item| {
            item.chapter
                .error
                .as_deref()
                .is_some_and(|code| code.starts_with("analysis_"))
        })
    {
        record.configuration = configuration;
    }
    for i in &mut record.items {
        let mut valid = false;
        if i.chapter.stage.ready()
            && let Some(id) = &i.chapter.run_id
            && let Ok(row) = super::store::find(db.inner(), id).await
            && row.project_id == record.project
            && row.chapter_id == i.chapter.chapter_id
            && row.status == "succeeded"
            && row.adoption != "rejected"
            && chapter_analysis::analysis_binding(db.inner(), &row.project_id, &row.chapter_id)
                .await
                .ok()
                .as_ref()
                == Some(&i.source)
        {
            valid =
                super::store::complete(db.inner(), &app.state::<super::ChapterAudioState>(), &row)
                    .await?;
        }
        if !valid {
            i.requeue();
        }
    }
    if record.items.iter().all(|i| i.chapter.stage.ready()) {
        return record.view(db.inner()).await.map_err(|_| Error::ReadFailed);
    }
    record.status = BatchStatus::Running;
    let view = record
        .view(db.inner())
        .await
        .map_err(|_| Error::ReadFailed)?;
    record
        .save(db.inner())
        .await
        .map_err(|_| Error::WriteFailed)?;
    record.notify(&app);
    start_worker(&app, record, &mut slot);
    Ok(view)
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_batch_stop(
    app: tauri::AppHandle,
    project_id: String,
    batch_id: String,
) -> Result<(), Error> {
    let ctl = app.state::<Controller>();
    let slot = ctl.admission.lock().await;
    if let Some(active) = slot.as_ref()
        && active.matches(&project_id, &batch_id)
    {
        active.token.cancel();
    }
    Ok(())
}

/// Keep the initial request identity, but never advertise a cleaned version as playable.
pub(super) async fn forget_recordings(
    db: &impl sea_orm::ConnectionTrait,
    project: &str,
    ids: &[String],
) -> anyhow::Result<()> {
    use sea_orm::{DbBackend, Statement};
    let rows = db.query_all_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT DISTINCT b.id FROM listening_batches b, json_each(b.record,'$.items') item
         WHERE b.project_id=?1 AND json_extract(item.value,'$.chapter.runId') IN (SELECT value FROM json_each(?2))",
        [project.into(), serde_json::to_string(ids)?.into()],
    )).await?;
    let removed = ids.iter().collect::<std::collections::HashSet<_>>();
    for row in rows {
        let id: String = row.try_get("", "id")?;
        let mut record = store::read(db, project, Some(&id))
            .await?
            .ok_or_else(|| anyhow::anyhow!("missing batch"))?;
        anyhow::ensure!(record.status == BatchStatus::Finished, "batch still in use");
        record.preserve_initial();
        record.items.retain(|item| {
            !item
                .chapter
                .run_id
                .as_ref()
                .is_some_and(|id| removed.contains(id))
        });
        record.save(db).await?;
    }
    Ok(())
}

#[cfg(test)]
mod admission_tests {
    use super::*;
    use crate::ai::{messages::MessagePart, output::Output};
    use sea_orm::ConnectionTrait;

    async fn assistant_range() -> (tempfile::TempDir, DatabaseConnection, Lease, BatchRequest) {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None)
            .await
            .unwrap();
        let session = ai::create_session(
            &db,
            ai::CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "project".into(),
                title: "范围".into(),
            },
        )
        .await
        .unwrap();
        let run = ai::start_run(
            &db,
            ai::StartRun {
                resume: vec![],
                workspace_context: Some(ai::WorkspaceContext {
                    action: ai::WorkspaceAction::Listen,
                    chapter_id: Some("chapter".into()),
                    analysis_base_revision: None,
                    audition: None,
                    selection: None,
                }),
                request_id: uuid::Uuid::new_v4().to_string(),
                session_id: session.id,
                configuration: Configuration {
                    selection: crate::llm::ModelSelection {
                        connection_id: "connection".into(),
                        model_id: "model".into(),
                    },
                    revision: 1,
                    reasoning: None,
                },
                expected_project_revision: project.document.project.revision,
                confirm_rebind: false,
                trigger: ai::Trigger::Message {
                    message: "请读一章".into(),
                },
            },
            None,
        )
        .await
        .unwrap();
        let lease = ai::runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let request = BatchRequest {
            project_id: "project".into(),
            first_chapter_id: "chapter".into(),
            request_id: run.id,
            target: BatchTarget::MultiRoleChapter,
            configuration: Some(run.configuration),
        };
        (root, db, lease, request)
    }

    #[test]
    fn ipc_exposes_listening_as_a_batch_only() {
        let base = serde_json::json!({
            "projectId":"p", "firstChapterId":"c", "requestId":"r",
            "target":{"kind":"multi_role_chapter"}
        });
        let request: BatchRequest = serde_json::from_value(base.clone()).unwrap();
        assert_eq!(request.target.count(), 1);
        let mut override_request = base.clone();
        override_request["narrator"] = serde_json::Value::Null;
        assert!(serde_json::from_value::<BatchRequest>(override_request).is_err());
        assert!(
            serde_json::from_str::<crate::chapter_audio::ChapterAudioInput>(
                r#"{"mode":"narrator","voice":{"kind":"library","id":"override"}}"#
            )
            .is_err()
        );
        let mut old = base;
        old.as_object_mut().unwrap().remove("target");
        old["count"] = 1.into();
        assert!(serde_json::from_value::<BatchRequest>(old).is_err());
        assert!(
            serde_json::from_str::<crate::chapter_audio::ChapterAudioInput>(
                r#"{"mode":"listening"}"#
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn chapter_and_range_freeze_different_intents_without_a_model() {
        let (_root, db, _lease, mut request) = assistant_range().await;
        request.configuration = None;
        let prefs = BookAudioPreferences {
            device: Some(crate::chapter_audio::ChapterAudioDeviceChoice::Cpu),
            ..Default::default()
        };
        let chapter = admit_batch(&db, request.clone(), prefs.clone(), None)
            .await
            .unwrap();
        assert_eq!(chapter.mode, ChapterAudioMode::MultiRole);
        assert!(matches!(
            chapter.device,
            Some(crate::chapter_audio::ChapterAudioDeviceChoice::Cpu)
        ));
        assert!(chapter.configuration.is_none());
        let changed = ListeningBatchChanged(chapter.identity());
        assert_eq!(
            serde_json::to_value(changed).unwrap(),
            serde_json::json!({
                "projectId":"project", "batchId":request.request_id
            })
        );
        request.request_id = "range".into();
        request.target = BatchTarget::BookRange { count: 1 };
        let range = admit_batch(&db, request, prefs, None).await.unwrap();
        assert_eq!(range.mode, ChapterAudioMode::Narrator);
        assert_eq!(range.purpose(), crate::tts_routing::Purpose::Listening);
    }

    #[tokio::test]
    async fn range_and_reference_share_one_commit_and_one_root_message() {
        let (_root, db, lease, request) = assistant_range().await;
        let out = Output::new(db.clone(), lease.clone());
        out.start(12).await.unwrap();
        let message_id = out.id().await.unwrap();
        let page = || ai::history_page(&db, lease.session_id(), None, 10);
        let before = page().await.unwrap();
        assert_eq!(before.messages.last().unwrap().status, "streaming");

        db.execute_unprepared("CREATE TRIGGER reject_reference BEFORE UPDATE OF parts ON ai_messages BEGIN SELECT RAISE(ABORT,'injected'); END").await.unwrap();
        assert!(matches!(
            admit_batch(&db, request.clone(), Default::default(), Some(&lease)).await,
            Err(Error::WriteFailed)
        ));
        assert!(
            store::read(&db, "project", Some(&request.request_id))
                .await
                .unwrap()
                .is_none()
        );
        assert_eq!(
            before.session.sequence,
            page().await.unwrap().session.sequence
        );

        db.execute_unprepared("DROP TRIGGER reject_reference")
            .await
            .unwrap();
        let batch = admit_batch(&db, request, Default::default(), Some(&lease))
            .await
            .unwrap();
        assert!(
            store::read(&db, "project", Some(&batch.id))
                .await
                .unwrap()
                .is_some()
        );
        publish_result(db.begin().await.unwrap(), &batch, &lease)
            .await
            .unwrap();
        assert_eq!(
            page().await.unwrap().session.sequence,
            before.session.sequence + 1
        );
        ai::runs::finish(&db, &lease, ai::RunStatus::Succeeded, None)
            .await
            .unwrap();
        let page = page().await.unwrap();
        assert_eq!(page.messages.len(), 2);
        let root = page.messages.last().unwrap();
        assert_eq!(root.id, message_id);
        assert_eq!(root.status, "complete");
        assert!(
            matches!(root.parts.parts(), [MessagePart::Result { reference }] if reference.id == batch.id && reference.kind == "listening_batch")
        );
    }

    #[tokio::test]
    async fn directory_edit_after_assistant_acceptance_rejects_range() {
        let (_root, db, lease, request) = assistant_range().await;
        let tx = db.begin().await.unwrap();
        tx.execute_unprepared("UPDATE chapters SET start=3 WHERE id='chapter'")
            .await
            .unwrap();
        tx.execute_unprepared("UPDATE projects SET revision=revision+1 WHERE id='project'")
            .await
            .unwrap();
        tx.commit().await.unwrap();
        assert!(matches!(
            admit_batch(&db, request, Default::default(), Some(&lease)).await,
            Err(Error::Conflict)
        ));
        assert!(store::read(&db, "project", None).await.unwrap().is_none());
        assert_eq!(
            ai::history_page(&db, lease.session_id(), None, 10)
                .await
                .unwrap()
                .messages
                .len(),
            1
        );
    }
}
