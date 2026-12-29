//! The release-only updater. The WebView never supplies URLs, signatures or packages.
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tauri_specta::Event;
use tokio::sync::{Mutex as AsyncMutex, RwLock, RwLockReadGuard};

const CHANNEL: Option<&str> = option_env!("TALETWILL_UPDATE_CHANNEL");
const RELEASES: &str = "https://github.com/yexiyue/taletwill/releases";

mod cache;
mod history;
mod offer;
pub(crate) use history::reset_analytics;
use offer::UpdateOffer;
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Default, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum UpdatePhase {
    #[default]
    Idle,
    Disabled,
    Checking,
    Current,
    Available,
    Downloading,
    Verifying,
    Ready,
    Installing,
    Failed,
}
use UpdatePhase::*;
#[derive(Clone, Default, Serialize, specta::Type)]
pub(crate) struct DesktopUpdateStatus {
    revision: u32,
    status: UpdatePhase,
    offer: Option<UpdateOffer>,
    problem: Option<UpdateProblem>,
    received: u32,
    total: Option<u32>,
    checked: Option<f64>,
    pending: bool,
    notified: bool,
    restarted: Option<bool>,
}
#[derive(Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum UpdateProblem {
    Check,
    Download,
    Signature,
    Storage,
    Busy,
    Unknown,
    Install,
}
#[derive(Clone, Serialize, specta::Type, tauri_specta::Event)]
pub(crate) struct DesktopUpdateChanged(pub DesktopUpdateStatus);
#[derive(Clone, Serialize, specta::Type, tauri_specta::Event)]
pub(crate) struct DesktopUpdateInstallRequested(pub u32);
#[derive(Default)]
pub(crate) struct UpdateState {
    action: AsyncMutex<()>,
    status: Mutex<DesktopUpdateStatus>,
    candidate: Mutex<Option<(Update, bool)>>,
    cancel: Mutex<Option<(u32, CancellationToken)>>,
    analytics: Mutex<()>,
    history: Mutex<()>,
}
#[derive(Default)]
pub(crate) struct InstallGate(RwLock<()>);

pub(crate) fn admit(gate: &InstallGate) -> Result<RwLockReadGuard<'_, ()>, ()> {
    gate.0.try_read().map_err(|_| ())
}

fn release_target() -> Option<(&'static str, &'static str, &'static str)> {
    target_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn target_for(os: &str, arch: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match (os, arch) {
        ("macos", "aarch64") => Some(("darwin-aarch64", "aarch64", ".app.tar.gz")),
        ("linux", "x86_64") => Some(("linux-x86_64", "amd64", ".AppImage")),
        ("windows", "x86_64") => Some(("windows-x86_64", "x64", "-setup.exe")),
        _ => None,
    }
}

pub(crate) fn enabled() -> bool {
    !cfg!(debug_assertions)
        && matches!(CHANNEL, Some("stable" | "candidate"))
        && release_target().is_some()
}

pub(crate) fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry, tauri_plugin_updater::Config> {
    let builder = tauri_plugin_updater::Builder::new();
    if let Some((target, _, _)) = release_target() {
        builder.target(target).build()
    } else {
        builder.build()
    }
}

impl DesktopUpdateStatus {
    fn transition(&mut self, phase: UpdatePhase, problem: Option<UpdateProblem>) {
        self.status = phase;
        self.problem = problem;
        if phase != Downloading {
            self.total = None;
            self.received = 0;
        }
        self.revision = self.revision.wrapping_add(1);
    }
    // Progress events advance the revision. Only accept a click from this transfer.
    fn accepts_cancel(&self, start: u32, clicked: u32) -> bool {
        self.status == Downloading && clicked > start && clicked <= self.revision
    }
    fn accepts(&self, revision: u32, phase: UpdatePhase) -> bool {
        self.revision == revision && self.status == phase && self.offer.is_some()
    }
}
fn publish(
    app: &AppHandle,
    phase: UpdatePhase,
    problem: Option<UpdateProblem>,
    edit: impl FnOnce(&mut DesktopUpdateStatus),
) {
    let state = app.state::<UpdateState>();
    let snapshot = {
        let mut s = state
            .status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        edit(&mut s);
        s.transition(phase, problem);
        s.clone()
    };
    let _ = DesktopUpdateChanged(snapshot).emit(app);
}
fn phase(app: &AppHandle, phase: UpdatePhase) {
    publish(app, phase, None, |_| {});
}
fn failure(
    app: &AppHandle,
    next: UpdatePhase,
    p: UpdateProblem,
    origin: &str,
    reason: &'static str,
) {
    let snapshot = desktop_update_status(app.clone());
    let stage = match p {
        UpdateProblem::Signature => "verify",
        UpdateProblem::Storage => "storage",
        UpdateProblem::Check => "check",
        UpdateProblem::Download => "download",
        UpdateProblem::Install => "install",
        _ => {
            publish(app, next, Some(p), |_| {});
            return;
        }
    };
    crate::telemetry::report_update(app, stage, reason);
    history::event(
        app,
        snapshot.offer.as_ref().map(|o| o.version.as_str()),
        "desktop_update_failed",
        json!({"origin":origin,"stage":stage,"reason":reason}),
    );
    publish(app, next, Some(p), |_| {});
}
pub(crate) fn start(app: &AppHandle) {
    if enabled() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if crate::telemetry::analytics_identity(&app).is_none() {
                reset_analytics(&app);
            }
            let outcome = history::recover(&app);
            let mut h = history::History::get(&app);
            if outcome == Some(false) {
                crate::telemetry::report_update(&app, "install", "version_unchanged");
            }
            if outcome == Some(true) {
                if let Ok(dir) = cache::root(&app) {
                    cache::clear(&dir);
                }
                h.checked = None;
                h.write(&app);
            }
            publish(&app, Idle, None, |s| {
                s.restarted = outcome;
                s.checked = h.checked;
            });
            check(&app, true).await;
        });
    }
}
fn storage_reason(error: &std::io::Error) -> &'static str {
    match error.kind() {
        std::io::ErrorKind::StorageFull => "space",
        std::io::ErrorKind::PermissionDenied => "permission",
        _ => "io",
    }
}
fn reason(e: &Error) -> &'static str {
    match e {
        Error::Reqwest(e) if e.is_timeout() => "timeout",
        Error::Reqwest(_) | Error::Network(_) => "network",
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::MissingSignedVersion
        | Error::SignedVersionMismatch { .. } => "signature",
        _ => "manifest",
    }
}
async fn check(app: &AppHandle, automatic: bool) {
    let Some((target, arch, suffix)) = release_target().filter(|_| enabled()) else {
        return;
    };
    let state = app.state::<UpdateState>();
    let Ok(_action) = state.action.try_lock() else {
        return;
    };
    *state
        .candidate
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    let dir = cache::root(app).ok();
    let pending = dir.as_deref().is_some_and(cache::pending);
    publish(app, Checking, None, |s| {
        s.offer = None;
        s.pending = pending;
    });
    let result = async {
        let builder = app.updater_builder();
        // The Windows installer calls process::exit directly. Replacing the
        // plugin hook must preserve its normal Tauri cleanup.
        #[cfg(windows)]
        let builder = {
            let app = app.clone();
            builder.on_before_exit(move || {
                // ShellExecuteW can still fail after this hook. Keep the
                // window close guard active until the process actually exits.
                crate::telemetry::finish_run(&app);
                app.cleanup_before_exit();
            })
        };
        let update = builder
            .timeout(Duration::from_secs(25))
            .version_comparator(|current, release| {
                release.version > current
                    && offer::same_channel(CHANNEL, release.version.pre.is_empty())
            })
            .build()?
            .check()
            .await?;
        if let Some(u) = &update
            && (u.target != target
                || !offer::valid(&u.version, u.download_url.as_str(), arch, suffix))
        {
            return Err(Error::InvalidUpdaterFormat);
        }
        Ok(update)
    }
    .await;
    let update = match result {
        Ok(u) => u,
        Err(e) => {
            failure(app, Failed, UpdateProblem::Check, "check", reason(&e));
            return;
        }
    };
    let h = history::History::modify(app, |h| h.checked = Some(history::now()));
    let Some(mut update) = update else {
        if let Some(dir) = dir {
            cache::clear(&dir)
        }
        publish(app, Current, None, |s| {
            s.checked = h.checked;
            s.pending = false;
        });
        return;
    };
    update.timeout = Some(Duration::from_secs(900));
    let offer = UpdateOffer::new(&update);
    let notified = h.notified.contains(&offer.version);
    history::event(
        app,
        Some(&offer.version),
        "desktop_update_available",
        json!({"trigger":if automatic{"automatic"}else{"manual"}}),
    );
    let cached = if let Some(dir) = dir.filter(|_| pending) {
        let u = update.clone();
        tauri::async_runtime::spawn_blocking(move || cache::verified(&dir, &u).map(|v| v.is_some()))
            .await
            .unwrap_or(Err(()))
    } else {
        Ok(false)
    };
    let ready = cached == Ok(true);
    *state
        .candidate
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some((update, ready));
    publish(app, if ready { Ready } else { Available }, None, |s| {
        s.offer = Some(offer);
        s.checked = h.checked;
        s.pending = false;
        s.notified = notified;
    });
    if cached.is_err() {
        failure(
            app,
            Available,
            UpdateProblem::Signature,
            "cache",
            "signature",
        );
    }
}
#[tauri::command]
#[specta::specta]
pub(crate) fn desktop_update_status(app: AppHandle) -> DesktopUpdateStatus {
    if !enabled() {
        return DesktopUpdateStatus {
            status: Disabled,
            ..Default::default()
        };
    }
    app.state::<UpdateState>()
        .status
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn desktop_update_check(app: AppHandle) {
    check(&app, false).await
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum UpdateIntent {
    Notified,
    Viewed,
    Notification,
    Direct,
    Later,
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn desktop_update_intent(app: AppHandle, version: String, intent: UpdateIntent) {
    let s = desktop_update_status(app.clone());
    if !s.offer.is_some_and(|o| o.version == version) {
        return;
    }
    if !s.notified {
        history::History::modify(&app, |h| h.note(&version));
        let state = app.state::<UpdateState>();
        let mut current = state
            .status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if current.offer.as_ref().is_some_and(|o| o.version == version) {
            current.notified = true;
        }
    }
    use UpdateIntent::*;
    match intent {
        Notified => {}
        Later if matches!(s.status, Ready | Available) => history::event(
            &app,
            Some(&version),
            "desktop_update_deferred",
            json!({"reason":"later","stage":s.status}),
        ),
        Later => {}
        _ => history::event(
            &app,
            Some(&version),
            "desktop_update_viewed",
            json!({"entry":match intent{Notification=>"notification",Direct=>"direct",_=>"settings"}}),
        ),
    }
}
fn require(app: &AppHandle, revision: u32, phase: UpdatePhase) -> Result<(), String> {
    if !desktop_update_status(app.clone()).accepts(revision, phase) {
        return Err("update_changed".into());
    }
    Ok(())
}
#[tauri::command]
#[specta::specta]
pub(crate) fn desktop_update_cancel(app: AppHandle, revision: u32) -> Result<(), String> {
    let state = app.state::<UpdateState>();
    let cancel = state
        .cancel
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let s = desktop_update_status(app.clone());
    let (start, token) = cancel.as_ref().ok_or("not_downloading")?;
    if !s.accepts_cancel(*start, revision) {
        return Err("update_changed".into());
    }
    token.cancel();
    Ok(())
}
async fn cancellable<T>(token: &CancellationToken, transfer: impl Future<Output = T>) -> Option<T> {
    tokio::select! {
        biased;
        _ = token.cancelled() => None,
        result = transfer => Some(result),
    }
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn desktop_update_download(app: AppHandle, revision: u32) -> Result<(), String> {
    let state = app.state::<UpdateState>();
    let _action = state.action.try_lock().map_err(|_| "update_in_progress")?;
    require(&app, revision, Available)?;
    let (update, _) = state
        .candidate
        .lock()
        .map_err(|_| "update_changed")?
        .clone()
        .ok_or("update_changed")?;
    let token = CancellationToken::new();
    *state
        .cancel
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some((revision, token.clone()));
    history::event(
        &app,
        Some(&update.version),
        "desktop_update_download_started",
        json!({}),
    );
    phase(&app, Downloading);
    let mut received = 0u32;
    let mut reported = std::time::Instant::now();
    let transfer = update.download(
        |size, total| {
            received = received.saturating_add(u32::try_from(size).unwrap_or(u32::MAX));
            if reported.elapsed() >= Duration::from_millis(125) {
                publish(&app, Downloading, None, |s| {
                    s.received = received;
                    s.total = total.and_then(|n| u32::try_from(n).ok());
                });
                reported = std::time::Instant::now();
            }
        },
        || phase(&app, Verifying),
    );
    let result = cancellable(&token, transfer).await;
    state
        .cancel
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    let Some(result) = result.filter(|_| !token.is_cancelled()) else {
        history::event(
            &app,
            Some(&update.version),
            "desktop_update_deferred",
            json!({"stage":"download","reason":"cancel_download"}),
        );
        phase(&app, Available);
        return Ok(());
    };
    match result {
        Ok(bytes) => {
            let handle = app.clone();
            let u = update.clone();
            let stored = tauri::async_runtime::spawn_blocking(move || {
                cache::store(&cache::root(&handle)?, &u, &bytes)
            })
            .await;
            if matches!(stored, Ok(Ok(()))) {
                history::event(
                    &app,
                    Some(&update.version),
                    "desktop_update_download_completed",
                    json!({}),
                );
                phase(&app, Ready);
            } else {
                let why = stored
                    .ok()
                    .and_then(Result::err)
                    .as_ref()
                    .map_or("io", storage_reason);
                failure(&app, Available, UpdateProblem::Storage, "transfer", why);
            }
        }
        Err(e) => {
            let why = reason(&e);
            failure(
                &app,
                Available,
                if why == "signature" {
                    UpdateProblem::Signature
                } else {
                    UpdateProblem::Download
                },
                "transfer",
                why,
            );
        }
    }
    Ok(())
}
#[tauri::command]
#[specta::specta]
pub(crate) fn desktop_update_request_install(
    window: WebviewWindow,
    revision: u32,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("updates_unavailable".into());
    }
    require(window.app_handle(), revision, Ready)?;
    DesktopUpdateInstallRequested(revision)
        .emit_to(&window, "main")
        .map_err(|_| "updates_unavailable".into())
}
#[tauri::command]
#[specta::specta]
pub(crate) async fn desktop_update_install(
    window: WebviewWindow,
    revision: u32,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("updates_unavailable".into());
    }
    let app = window.app_handle();
    let state = app.state::<UpdateState>();
    let _action = state.action.try_lock().map_err(|_| "update_in_progress")?;
    require(app, revision, Ready)?;
    let (update, cached) = state
        .candidate
        .lock()
        .map_err(|_| "update_changed")?
        .clone()
        .ok_or("update_changed")?;
    let Ok(_installing) = app.state::<InstallGate>().inner().0.try_write() else {
        failure(app, Ready, UpdateProblem::Busy, "install", "other");
        return Err("update_busy".into());
    };
    match crate::desktop_window::window_close_context(app.clone()).await {
        Ok(c) if c.active_tasks == 0 => {}
        other => {
            failure(
                app,
                Ready,
                if other.is_err() {
                    UpdateProblem::Unknown
                } else {
                    UpdateProblem::Busy
                },
                "install",
                "other",
            );
            return Err("update_busy".into());
        }
    }
    phase(app, Installing);
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let dir = cache::root(&handle).map_err(|_| UpdateProblem::Storage)?;
        let bytes = cache::verified(&dir, &update)
            .ok()
            .flatten()
            .ok_or(UpdateProblem::Signature)?;
        history::prepare(&handle, &update.version).map_err(|_| UpdateProblem::Storage)?;
        history::event(
            &handle,
            Some(&update.version),
            "desktop_update_install_started",
            json!({"package_source":if cached{"cache"}else{"fresh"}}),
        );
        update.install(&bytes).map_err(|_| UpdateProblem::Install)
    })
    .await
    .unwrap_or(Err(UpdateProblem::Install));
    if let Err(p) = result {
        #[cfg(windows)]
        if matches!(p, UpdateProblem::Install) {
            crate::telemetry::resume_after_installer_failure(app);
        }
        history::abort(app);
        let (next, origin, why) = match p {
            UpdateProblem::Signature => (Available, "cache", "signature"),
            UpdateProblem::Storage => (Ready, "cache", "io"),
            _ => (Ready, "install", "installer"),
        };
        failure(app, next, p, origin, why);
        return Err("update_install_failed".into());
    }
    crate::desktop_window::restart_after_update(app)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_wins_ties_and_drops_slow_transfer() {
        let token = CancellationToken::new();
        let slow = cancellable(&token, std::future::pending::<u32>());
        let (result, ()) = tokio::join!(slow, async {
            tokio::task::yield_now().await;
            token.cancel()
        });
        assert_eq!(result, None);
        assert_eq!(cancellable(&token, async { 42 }).await, None);
        assert_eq!(
            cancellable(&CancellationToken::new(), async { 42 }).await,
            Some(42)
        );
    }

    #[test]
    fn cancel_accepts_progress_but_never_a_previous_download_of_the_same_version() {
        let mut status = DesktopUpdateStatus::default();
        status.transition(Downloading, None);
        status.transition(Downloading, None);
        assert!(status.accepts_cancel(0, 1));
        assert!(!status.accepts_cancel(0, 3));
        status.transition(Available, None);
        status.transition(Downloading, None);
        assert!(!status.accepts_cancel(3, 2));
        assert!(status.accepts_cancel(3, 4));
        status.transition(Verifying, None);
        assert!(!status.accepts_cancel(3, 4));
    }

    #[test]
    fn phase_change_invalidates_previous_action_and_progress() {
        let mut status = DesktopUpdateStatus {
            received: 20,
            total: Some(40),
            checked: Some(8.0),
            ..Default::default()
        };
        status.transition(Downloading, None);
        assert_eq!(status.received, 20);
        status.transition(Verifying, None);
        assert_eq!(
            (status.revision, status.received, status.total),
            (2, 0, None)
        );
        assert!(!status.accepts(1, Downloading));
        status.transition(Failed, Some(UpdateProblem::Check));
        assert_eq!(status.checked, Some(8.0));
    }

    #[test]
    fn operation_lock_rejects_duplicates_and_releases_on_failure() {
        let state = UpdateState::default();
        let action = state.action.try_lock().unwrap();
        assert!(state.action.try_lock().is_err());
        drop(action);
        assert!(state.action.try_lock().is_ok());
        assert_eq!(
            storage_reason(&std::io::ErrorKind::StorageFull.into()),
            "space"
        );
        assert_eq!(
            storage_reason(&std::io::ErrorKind::PermissionDenied.into()),
            "permission"
        );
        assert!(!enabled() || !cfg!(debug_assertions));
    }

    #[test]
    fn each_desktop_uses_one_update_target_and_asset() {
        assert_eq!(
            target_for("linux", "x86_64"),
            Some(("linux-x86_64", "amd64", ".AppImage"))
        );
        assert_eq!(target_for("linux", "aarch64"), None);
        assert_eq!(
            target_for("windows", "x86_64"),
            Some(("windows-x86_64", "x64", "-setup.exe"))
        );
        assert_eq!(
            target_for("macos", "aarch64"),
            Some(("darwin-aarch64", "aarch64", ".app.tar.gz"))
        );
        assert_eq!(target_for("windows", "aarch64"), None);
    }

    #[test]
    fn installation_and_task_admission_exclude_each_other() {
        let gate = InstallGate::default();
        let admission = admit(&gate).unwrap();
        assert!(gate.0.try_write().is_err());
        drop(admission);
        let install = gate.0.try_write().unwrap();
        assert!(admit(&gate).is_err());
        drop(install);
        assert!(admit(&gate).is_ok());
    }
}
