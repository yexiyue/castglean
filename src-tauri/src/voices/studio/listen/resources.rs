//! The float gets no cache paths, arbitrary backend names or removal permissions.
use super::*;
use crate::engine::{self, DIALOGUE_BACKEND, DIALOGUE_MODEL, PrepareOutcome, commands as models};

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_dialogue(
    window: WebviewWindow,
    ticket: String,
) -> Result<engine::DialogueResource, String> {
    window::authorize(&window, &ticket)?;
    let resource = engine::dialogue_resource(window.app_handle()).await?;
    window::authorize(&window, &ticket)?;
    Ok(resource)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_prepare(
    window: WebviewWindow,
    ticket: String,
    fingerprint: String,
) -> Result<(), String> {
    window::authorize(&window, &ticket)?;
    match models::prepare_model(
        window.state(),
        window.state(),
        DIALOGUE_BACKEND.into(),
        Some(DIALOGUE_MODEL.into()),
        fingerprint,
    )
    .await
    .map_err(|_| "prepare_failed")?
    {
        PrepareOutcome::Started
        | PrepareOutcome::AlreadyReady
        | PrepareOutcome::AlreadyPreparing => Ok(()),
        PrepareOutcome::InsufficientSpace { .. } => Err("insufficient_space".into()),
        PrepareOutcome::PlanChanged => Err("plan_changed".into()),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_cancel_prepare(
    window: WebviewWindow,
    ticket: String,
) -> Result<(), String> {
    window::authorize(&window, &ticket)?;
    models::cancel_prepare(
        window.state(),
        DIALOGUE_BACKEND.into(),
        DIALOGUE_MODEL.into(),
    )
    .await
    .map(|_| ())
    .map_err(|_| "prepare_failed".into())
}
