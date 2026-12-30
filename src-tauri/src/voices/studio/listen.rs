//! A single host-owned batch. Neither WebView owns the capture clock or the queue.
mod analytics;
mod isolation;
mod preview;
mod processing;
mod resources;
mod session;
#[cfg(test)]
mod tests;
mod types;
mod window;
use super::{StudioState, VoiceWaveform, capture, commands, editing, store};
pub(crate) use isolation::*;
pub(crate) use preview::*;
pub(crate) use resources::*;
use session::Session;
pub(crate) use session::State;
use tauri::{Manager, WebviewWindow};
use types::*;
pub(crate) use window::{allows_audio, allows_command, blocked, disconnected, on_event, shutdown};

const EXPIRED: &str = "listen_expired";
const BUSY: &str = "listen_busy";
const INVALID: &str = "listen_invalid";
const CAPACITY: &str = "listen_capacity";
const MAIN: &str = "main";
const MINI: &str = "listen";

pub(super) fn init(app: &tauri::AppHandle) {
    app.manage(State::default());
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn open_listen(
    window: WebviewWindow,
    capacity: u32,
) -> Result<ListenSnapshot, String> {
    window::open(&window, capacity).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_snapshot(
    window: WebviewWindow,
) -> Result<Option<ListenSnapshot>, String> {
    window::snapshot(&window)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_sources(
    window: WebviewWindow,
    ticket: Option<String>,
) -> Result<Vec<(String, String)>, String> {
    if window.label() != MAIN {
        window::authorize(&window, ticket.as_deref().ok_or(EXPIRED)?)?;
    }
    let sources = tauri::async_runtime::spawn_blocking(capture::sources)
        .await
        .map_err(|_| "capture_unavailable")?
        .map_err(window::capture_error)?;
    if sources.is_empty() {
        return Err("capture_unavailable".into());
    }
    if window.label() == MINI {
        window::with_session(&window, ticket.as_deref().ok_or(EXPIRED)?, |s| {
            s.sources = sources.iter().map(|(id, _)| id.clone()).collect();
            Ok(())
        })?;
    }
    Ok(sources)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_control(
    window: WebviewWindow,
    ticket: String,
    action: ListenAction,
) -> Result<ListenSnapshot, String> {
    window::control(window, ticket, action).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_lease(
    window: WebviewWindow,
    ticket: String,
    audio: String,
    playing: bool,
    lease: String,
) -> Result<(), String> {
    window::with_session(&window, &ticket, |s| {
        s.lease(window.app_handle(), audio, playing, lease)
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listen_waveform(
    window: WebviewWindow,
    ticket: String,
    audio: String,
) -> Result<VoiceWaveform, String> {
    let authorize = || window::with_session(&window, &ticket, |s| s.require_audio(&audio));
    authorize()?;
    let waveform = commands::voice_audio_waveform(window.app_handle().clone(), audio.clone())
        .await
        .map_err(|_| INVALID)?;
    // A playback lease can keep deleted media readable past the handoff.
    authorize()?;
    Ok(waveform)
}
