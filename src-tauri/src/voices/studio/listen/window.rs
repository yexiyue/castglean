//! Only a host-created local WebView can acquire the editing lease.
use super::*;
use ListenOwner::*;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, WebviewUrl, WebviewWindowBuilder, WindowEvent};

pub(crate) fn allows_command(label: &str, name: &str) -> bool {
    label == MAIN
        || (label == MINI
            && matches!(
                name,
                "listen_snapshot"
                    | "listen_sources"
                    | "listen_control"
                    | "listen_lease"
                    | "listen_waveform"
                    | "listen_dialogue"
                    | "listen_prepare"
                    | "listen_cancel_prepare"
            ))
}

pub(crate) fn blocked(app: &AppHandle) -> bool {
    app.try_state::<State>().is_some_and(|state| state.busy())
}

pub(crate) fn allows_audio(app: &AppHandle, label: &str, path: &str) -> bool {
    if label == MAIN {
        return !blocked(app);
    }
    if label != MINI {
        return false;
    }
    let Some(id) = path.strip_prefix('/') else {
        return false;
    };
    app.try_state::<State>().is_some_and(|state| {
        state.slot.lock().is_ok_and(|slot| {
            slot.as_ref()
                .is_some_and(|s| s.view.capture.is_none() && s.require_audio(id).is_ok())
        })
    })
}

pub(super) fn capture_error(error: String) -> String {
    match error.as_str() {
        "input_busy"
        | "capture_unsupported"
        | "capture_unavailable"
        | "capture_permission"
        | "capture_interrupted"
        | "capture_no_speech"
        | "capture_silent" => error,
        _ => "capture_unavailable".into(),
    }
}

pub(super) fn with_session<T>(
    window: &WebviewWindow,
    ticket: &str,
    f: impl FnOnce(&mut Session) -> Result<T, String>,
) -> Result<T, String> {
    if window.label() != MINI {
        return Err(EXPIRED.into());
    }
    current(window.app_handle(), ticket, |s| {
        if s.view.owner != Listen {
            return Err(EXPIRED.into());
        }
        f(s)
    })
}

pub(super) fn current<T>(
    app: &AppHandle,
    ticket: &str,
    f: impl FnOnce(&mut Session) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<State>();
    let mut slot = state.slot.lock().map_err(|_| BUSY)?;
    let s = slot
        .as_mut()
        .filter(|s| s.view.ticket == ticket)
        .ok_or(EXPIRED)?;
    f(s)
}

pub(super) fn authorize(window: &WebviewWindow, ticket: &str) -> Result<(), String> {
    with_session(window, ticket, |_| Ok(()))
}

pub(super) fn changed(app: &AppHandle) {
    let _ = app.emit_to(MAIN, "listen-changed", ());
}

fn restore(app: &AppHandle) {
    if !crate::desktop_window::closing(app)
        && let Some(window) = app.get_webview_window(MAIN)
    {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    changed(app);
}

fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MINI) {
        let _ = window.destroy();
    }
    restore(app);
}

pub(super) async fn open(window: &WebviewWindow, capacity: u32) -> Result<ListenSnapshot, String> {
    if window.label() != MAIN {
        return Err(EXPIRED.into());
    }
    let app = window.app_handle();
    let state = app.state::<State>();
    let _open = state.opening.lock().await;
    let existing = state
        .slot
        .lock()
        .map_err(|_| BUSY)?
        .as_ref()
        .map(|s| s.snapshot(MAIN));
    if let Some(view) = existing {
        if view.owner == Listen
            && let Some(mini) = app.get_webview_window(MINI)
        {
            mini.show().map_err(|_| BUSY)?;
            let _ = mini.set_focus();
        }
        return Ok(view);
    }
    let origin = window.url().map_err(|_| EXPIRED)?;
    let session = Session::new(capacity);
    let view = session.view.clone();
    *state.slot.lock().map_err(|_| BUSY)? = Some(session);
    let result = WebviewWindowBuilder::new(app, MINI, WebviewUrl::App("listen".into()))
        .title("TaleTwill")
        .inner_size(320., 380.)
        .min_inner_size(280., 180.)
        .decorations(false)
        .always_on_top(true)
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            url.scheme() == origin.scheme()
                && url.host_str() == origin.host_str()
                && url.port() == origin.port()
                && url.path() == "/listen"
                && url.query().is_none()
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build();
    if result.is_err() {
        state.slot.lock().map_err(|_| BUSY)?.take();
        restore(app);
        return Err("listen_window_failed".into());
    }
    tauri::async_runtime::spawn(watch(app.clone(), view.ticket.clone()));
    Ok(view)
}

pub(super) fn snapshot(window: &WebviewWindow) -> Result<Option<ListenSnapshot>, String> {
    let (snapshot, hide) = {
        let state = window.state::<State>();
        let mut slot = state.slot.lock().map_err(|_| BUSY)?;
        let Some(s) = slot.as_mut() else {
            return Ok(None);
        };
        let mut hide = false;
        if window.label() == MINI {
            if s.view.owner != Listen {
                return Err(EXPIRED.into());
            }
            s.seen = Instant::now();
            hide = !s.connected;
            s.connected = true;
        } else if window.label() != MAIN {
            return Err(EXPIRED.into());
        }
        (s.snapshot(window.label()), hide)
    };
    if hide && let Some(main) = window.get_webview_window(MAIN) {
        let _ = main.hide();
        if authorize(window, &snapshot.ticket).is_err() {
            restore(window.app_handle())
        }
    }
    Ok(Some(snapshot))
}

pub(crate) fn on_event(window: &tauri::Window, event: &WindowEvent) {
    if !matches!(
        event,
        WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
    ) {
        return;
    }
    let app = window.app_handle();
    if window.label() == MAIN && matches!(event, WindowEvent::Destroyed) {
        shutdown(app);
        return;
    }
    if window.label() != MINI {
        return;
    }
    let Some(state) = app.try_state::<State>() else {
        return;
    };
    let restore_main = if let Ok(mut slot) = state.slot.lock()
        && let Some(s) = slot.as_mut()
        && s.view.owner == Listen
    {
        s.finish(app, matches!(event, WindowEvent::Destroyed));
        true
    } else {
        false
    };
    if restore_main {
        restore(app)
    }
}

// A reload or WebKit process loss must not silently continue a prior recording.
pub(crate) fn disconnected(webview: &tauri::Webview) {
    if webview.label() != MINI {
        return;
    }
    let app = webview.app_handle();
    let Some(state) = app.try_state::<State>() else {
        return;
    };
    let lost = if let Ok(mut slot) = state.slot.lock()
        && let Some(s) = slot.as_mut()
        && s.connected
        && s.view.owner == Listen
    {
        s.finish(app, true);
        true
    } else {
        false
    };
    if lost {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { close(&app) });
    }
}

pub(crate) fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<State>()
        && let Ok(mut slot) = state.slot.lock()
        && let Some(mut s) = slot.take()
    {
        s.discard(app);
    }
    if let Some(window) = app.get_webview_window(MINI) {
        let _ = window.destroy();
    }
}

async fn watch(app: AppHandle, ticket: String) {
    loop {
        tokio::time::sleep(Duration::from_millis(60)).await;
        let tick = app.clone();
        let key = ticket.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            current(&tick, &key, |s| {
                let timeout = s.view.owner == Listen
                    && s.seen.elapsed() > Duration::from_secs(if s.connected { 12 } else { 30 });
                if timeout {
                    s.finish(&tick, true);
                }
                let recording = s.view.capture.is_some();
                if recording {
                    s.poll_capture(&tick);
                    s.bump();
                }
                processing::dispatch(&tick, s);
                let complete = s.view.owner == Returning
                    && s.view.capture.is_none()
                    && s.active.is_none()
                    && s.queue.is_empty();
                if complete {
                    s.view.owner = Pending;
                    s.bump();
                }
                Ok((timeout, complete, recording && s.view.capture.is_none()))
            })
        })
        .await;
        let Ok(Ok((timeout, complete, frozen))) = result else {
            break;
        };
        if timeout {
            close(&app)
        }
        if complete || frozen {
            changed(&app)
        }
        if complete {
            break;
        }
    }
    let state = app.state::<State>();
    let _drained = state.processing.lock().await;
    crate::engine::release_dialogue(&app).await;
}

pub(super) fn allowed(owner: ListenOwner, label: &str, action: &ListenAction) -> bool {
    use ListenAction::*;
    match (owner, label, action) {
        (Listen, MINI, Accept | Release) => false,
        (Listen, MINI, _)
        | (Listen, MAIN, Stop { .. } | Finish | Discard)
        | (Returning, MAIN, Finish | Discard)
        | (Pending, MAIN, Finish | Accept | Discard)
        | (Main, MAIN, Accept | Release) => true,
        _ => false,
    }
}

pub(super) async fn control(
    window: WebviewWindow,
    ticket: String,
    action: ListenAction,
) -> Result<ListenSnapshot, String> {
    use ListenAction::*;
    let app = window.app_handle();
    // Bind before any readiness check or scheduling delay, including retries.
    let consent = match &action {
        Start { .. } | Retry { .. } => analytics::Consent::current(app),
        _ => analytics::Consent::default(),
    };
    current(app, &ticket, |s| {
        if allowed(s.view.owner, window.label(), &action) {
            Ok(())
        } else {
            Err(EXPIRED.into())
        }
    })?;
    if let Resize { width, height } = &action {
        window
            .set_size(tauri::LogicalSize::new(
                (*width).clamp(280, 850),
                (*height).clamp(180, 1200),
            ))
            .map_err(|_| INVALID)?;
    }
    if let Start {
        source,
        isolate: true,
        replace,
        ..
    } = &action
    {
        with_session(&window, &ticket, |s| {
            s.can_start(source, replace.as_deref())
        })?;
        // Check local readiness before touching the device. A busy model thread must
        // never serialize recording the next sentence behind the previous inference.
        if !matches!(
            crate::engine::dialogue_resource(app).await?.state,
            crate::engine::ResourceState::Ready
        ) {
            return Err("dialogue_resource_unavailable".into());
        }
    }
    let app = app.clone();
    let (view, closing) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let app = window.app_handle();
        let state = app.state::<State>();
        let mut slot = state.slot.lock().map_err(|_| BUSY)?;
        let s = slot
            .as_mut()
            .filter(|s| s.view.ticket == ticket && allowed(s.view.owner, window.label(), &action))
            .ok_or(EXPIRED)?;
        let closing = s.view.owner == Listen && matches!(action, Finish | Discard);
        match action {
            Finish => s.finish(app, false),
            Accept => s.accept()?,
            Release => s.view.owner = Closed,
            Discard => s.discard(app),
            Resize { .. } => {}
            Start {
                source,
                smart,
                isolate,
                replace,
            } => {
                if let Some(cancel) = s.start(app, source, smart, isolate, replace, consent)? {
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let state = handle.state::<State>();
                        if let Some(_permit) = state.processing_permit(&cancel).await {
                            let _ = crate::engine::warm_dialogue(&handle, cancel).await;
                        }
                    });
                }
            }
            Stop { capture, discard } => s.stop(&capture, discard)?,
            Manual { capture } => s.manual(&capture)?,
            other => processing::edit(app, s, other, consent)?,
        }
        s.bump();
        let snapshot = s.snapshot(window.label());
        if snapshot.owner == Closed {
            slot.take();
        }
        Ok((snapshot, closing))
    })
    .await
    .map_err(|_| BUSY)??;
    if closing {
        close(&app)
    } else if view.owner != Listen {
        changed(&app)
    }
    Ok(view)
}
