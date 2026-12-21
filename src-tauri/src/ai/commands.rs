//! IPC validates the current model binding; use cases own persisted state.
use super::{
    AiError, CreateSession, RunInfo, SessionCursor, SessionInfo, SessionPage, WorkspaceAction,
    create_session, history, interrupts, protocol, runs, service, stream,
};
use crate::jobs::Runtime;
use sea_orm::DatabaseConnection;
use std::sync::Arc;
use tauri::Manager;

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_queue(
    db: tauri::State<'_, DatabaseConnection>,
    session_id: String,
) -> Result<crate::ai::queue::MessageQueue, AiError> {
    crate::ai::queue::read(db.inner(), &session_id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_queue_edit(
    app: tauri::AppHandle,
    db: tauri::State<'_, DatabaseConnection>,
    runtime: tauri::State<'_, Arc<Runtime>>,
    session_id: String,
    revision: u32,
    edit: crate::ai::queue::QueueEdit,
) -> Result<crate::ai::queue::MessageQueue, AiError> {
    let queue = crate::ai::queue::edit(db.inner(), &session_id, revision, edit).await?;
    crate::ai::queue::notify(&app, &session_id);
    runtime.wake();
    Ok(queue)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_session_activity(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
) -> Result<Vec<history::ActiveSession>, AiError> {
    history::session_activity(db.inner(), &project_id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_sessions(
    db: tauri::State<'_, DatabaseConnection>,
    project_id: String,
    before: Option<SessionCursor>,
) -> Result<SessionPage, AiError> {
    history::sessions(db.inner(), &project_id, before).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_request_status(
    db: tauri::State<'_, DatabaseConnection>,
    request: protocol::AgentRequest,
) -> Result<Option<RunInfo>, AiError> {
    service::replay(db.inner(), &request.into_start()?).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_session_create(
    db: tauri::State<'_, DatabaseConnection>,
    request: CreateSession,
) -> Result<SessionInfo, AiError> {
    create_session(db.inner(), request).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_history(
    db: tauri::State<'_, DatabaseConnection>,
    session_id: String,
    before: Option<u32>,
    limit: u32,
) -> Result<protocol::AgentPage, AiError> {
    protocol::snapshot(db.inner(), &session_id, before, limit).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_cancel(
    runtime: tauri::State<'_, Arc<Runtime>>,
    db: tauri::State<'_, DatabaseConnection>,
    run_id: String,
) -> Result<RunInfo, AiError> {
    let result = runs::cancel(db.inner(), &run_id).await?;
    runtime.cancel(&run_id);
    runtime.stream().notify(&result.session_id).await;
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_fork(
    db: tauri::State<'_, DatabaseConnection>,
    session_id: String,
    message_id: String,
) -> Result<SessionInfo, AiError> {
    crate::ai::ecs::fork(db.inner(), &session_id, &message_id).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_control(
    controls: tauri::State<'_, Arc<crate::ai::ecs::Controls>>,
    session_id: String,
    run_id: String,
    subagent_id: Option<String>,
    action: crate::ai::ecs::AgentControl,
) -> Result<(), AiError> {
    controls
        .send(&session_id, &run_id, subagent_id, action)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_start(
    app: tauri::AppHandle,
    request: protocol::AgentRequest,
) -> Result<RunInfo, AiError> {
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _admission = crate::desktop_updates::admit(gate.inner()).map_err(|()| AiError::Busy)?;
    let request = request.into_start()?;
    let runtime = app.state::<Arc<Runtime>>();
    let db = app.state::<DatabaseConnection>();
    // A lost response must still be recoverable after model settings have changed.
    if let Some(run) = service::replay(db.inner(), &request).await? {
        runtime.stream().notify(&run.session_id).await;
        return Ok(run);
    }
    let configuration = service::run_configuration(db.inner(), &request).await?;
    let llm = app.state::<Arc<crate::llm::LlmState>>();
    let lease = llm
        .acquire(&configuration.selection)
        .map_err(|_| AiError::ConfigurationUnavailable)?;
    if lease.connection.revision != configuration.revision {
        return Err(AiError::ConfigurationChanged);
    }
    let casting_catalog = if request
        .workspace_context
        .as_ref()
        .is_some_and(|context| context.action == WorkspaceAction::Cast)
    {
        Some(
            crate::voice_binding::read_catalog(app.clone())
                .await
                .map_err(|_| AiError::StorageFailed)?
                .for_casting(&app)
                .await,
        )
    } else {
        None
    };
    let approval_inventory = if request.resume.is_empty() {
        None
    } else {
        crate::voice_binding::suggest::auditions::read_approval_inventory(
            &app,
            &request.resume,
            &interrupts::pending(db.inner(), &request.session_id).await?,
        )
        .await?
    };
    let result = service::start_desktop(
        db.inner(),
        request,
        casting_catalog,
        approval_inventory.as_ref(),
    )
    .await?;
    runtime.stream().notify(&result.session_id).await;
    runtime.wake();
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_subscribe(
    runtime: tauri::State<'_, Arc<Runtime>>,
    session_id: String,
    subscription_id: String,
    after: u32,
    channel: tauri::ipc::Channel<stream::AgentFrame>,
) -> Result<(), AiError> {
    let stream = runtime.stream();
    let mut subscription = stream
        .subscribe(&session_id, &subscription_id, after)
        .await?;
    tauri::async_runtime::spawn(async move {
        while let Some(event) = subscription.next().await {
            if channel.send(Arc::unwrap_or_clone(event)).is_err() {
                break;
            }
        }
        stream.unsubscribe(&session_id, &subscription_id).await;
    });
    Ok(())
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_acknowledge(
    runtime: tauri::State<'_, Arc<Runtime>>,
    session_id: String,
    subscription_id: String,
    sequence: u32,
) -> Result<(), AiError> {
    runtime
        .stream()
        .acknowledge(&session_id, &subscription_id, sequence)
        .await
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_unsubscribe(
    runtime: tauri::State<'_, Arc<Runtime>>,
    session_id: String,
    subscription_id: String,
) -> Result<(), AiError> {
    runtime
        .stream()
        .unsubscribe(&session_id, &subscription_id)
        .await;
    Ok(())
}

/// Navigation alone moves focus. A model choice also persists the next
/// configuration without starting an inference or touching an accepted run.
#[tauri::command]
#[specta::specta]
pub(crate) async fn agent_remember_model(
    db: tauri::State<'_, DatabaseConnection>,
    llm: tauri::State<'_, Arc<crate::llm::LlmState>>,
    project_id: String,
    session_id: String,
    known: bool,
    configuration: Option<super::Configuration>,
    initialize_default: bool,
) -> Result<bool, AiError> {
    let lease = if let Some(choice) = &configuration {
        let lease = llm
            .acquire(&choice.selection)
            .map_err(|_| AiError::ConfigurationUnavailable)?;
        if lease.connection.revision != choice.revision {
            return Err(AiError::ConfigurationChanged);
        }
        lease
            .completion_options_with(choice.reasoning)
            .map_err(|_| AiError::InvalidRequest)?;
        Some(lease)
    } else {
        None
    };
    super::focus::remember(
        db.inner(),
        &project_id,
        &session_id,
        known,
        configuration.as_ref(),
    )
    .await?;
    // The session is durable at this point. Report default-file failure separately.
    if initialize_default && let Some(choice) = configuration {
        let state = llm.inner().clone();
        return Ok(matches!(
            tauri::async_runtime::spawn_blocking(move || {
                state.initialize_default(&choice.selection, choice.revision)
            })
            .await,
            Ok(Ok(_))
        ));
    }
    drop(lease);
    Ok(true)
}
