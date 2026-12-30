//! A leftover receipt proves only that normal shutdown was not observed.
//! WebView observations are in-memory and scoped to one page and consent period.
use super::super::{Inner, clear_receipt};
use super::{Category, Report, TelemetryState};
use std::{
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{Manager, webview::PageLoadEvent};

enum ProbeResult {
    Reset,
    Miss,
}

pub(in crate::telemetry) struct Receipts {
    _lock: File,
    marker: PathBuf,
}

impl Receipts {
    fn acquire(dir: &Path) -> Option<Self> {
        // Keep a stable lock file separate from the replaceable receipts. Two
        // data roots can share a log directory. A contender must touch neither.
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("host-lifecycle-v1.lock"))
            .ok()?;
        lock.try_lock().ok()?;
        Some(Self {
            _lock: lock,
            marker: dir.join("host-running-v1"),
        })
    }

    fn consume(&self, owner: Option<&str>) -> bool {
        let matches = owner.is_some_and(|owner| {
            let mut raw = Vec::new();
            matches!(
                self.marker.with_extension("cleanup-pending").try_exists(),
                Ok(false)
            ) && File::open(&self.marker)
                .and_then(|f| f.take(65).read_to_end(&mut raw))
                .is_ok()
                && raw == owner.as_bytes()
        });
        clear_receipt(&self.marker) && matches
    }

    fn replace(&self, owner: Option<&str>) {
        if clear_receipt(&self.marker)
            && let Some(owner) = owner
            && let Ok(mut file) = File::create_new(&self.marker)
        {
            // A short write cannot match the exact 64-byte scope on recovery.
            if let Err(error) = file.write_all(owner.as_bytes()) {
                tracing::warn!(event = "run_marker_write_failed", kind = ?error.kind());
            }
        }
    }
}

#[derive(Default)]
pub(in crate::telemetry) struct Lifecycle {
    running: bool,
    loaded: bool,
    reported: bool,
    generation: u64,
    misses: u8,
}

impl Lifecycle {
    fn reset(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.misses = 0;
    }

    fn page_load(&mut self, event: PageLoadEvent) {
        self.reset();
        self.loaded = matches!(event, PageLoadEvent::Finished);
        self.reported = false;
    }

    fn observing(&self) -> bool {
        self.running && self.loaded && !self.reported
    }

    #[cfg(any(target_os = "macos", test))]
    fn terminated(&mut self) -> Option<Report> {
        if !self.observing() {
            return None;
        }
        self.reported = true;
        Some(Report::failure(
            "webview_interrupted",
            "renderer",
            "process_terminated",
        ))
    }

    fn probe_result(&mut self, generation: u64, result: ProbeResult) -> Option<Report> {
        if !self.observing() || generation != self.generation {
            return None;
        }
        if matches!(result, ProbeResult::Reset) {
            self.misses = 0;
            return None;
        }
        self.misses += 1;
        if self.misses < 3 {
            return None;
        }
        // Bound pending native callbacks even when a renderer never responds.
        self.reported = true;
        Some(Report::warning(
            "webview_interrupted",
            "renderer",
            "probe_unanswered",
        ))
    }
}

impl TelemetryState {
    fn authorized(&self, inner: &Inner) -> bool {
        !self.disabled_by_env && self.config.is_some() && inner.permits(Category::ErrorReport)
    }

    pub(super) fn receipt_owner(&self, inner: &Inner) -> Option<String> {
        if !self.authorized(inner) {
            return None;
        }
        let id = inner.install_id.as_deref()?;
        let epoch = inner.error_epoch.as_deref().unwrap_or_default();
        Some(self.config.as_ref()?.owner(&format!("{id}\0{epoch}")))
    }

    pub(in crate::telemetry) fn recover_lifecycle(&mut self, dir: &Path) {
        let Some(receipts) = Receipts::acquire(dir) else {
            return;
        };
        let owner = self
            .inner
            .lock()
            .ok()
            .and_then(|inner| self.receipt_owner(&inner));
        let interrupted = receipts.consume(owner.as_deref());
        self.receipts = Some(receipts);
        if !self.recover_panics(dir) && interrupted {
            self.report(Report::warning(
                "app_exit_unconfirmed",
                "startup",
                "unclean_shutdown",
            ));
        }
    }

    pub(in crate::telemetry) fn sync_lifecycle(&self, inner: &mut Inner) {
        inner.lifecycle.reset();
        if inner.lifecycle.running
            && let Some(receipts) = &self.receipts
        {
            receipts.replace(self.receipt_owner(inner).as_deref());
        }
    }

    pub(in crate::telemetry) fn start_run(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.lifecycle.running = true;
            self.sync_lifecycle(&mut inner);
        }
    }

    fn finish_run(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.lifecycle.running = false;
            if let Some(receipts) = &self.receipts {
                receipts.replace(None);
            }
        }
    }

    // Check the generation and enqueue under the same lock as consent changes.
    fn observe(&self, update: impl FnOnce(&mut Lifecycle) -> Option<Report>) {
        if let Ok(mut inner) = self.inner.lock()
            && self.authorized(&inner)
            && let Some(report) = update(&mut inner.lifecycle)
        {
            inner.outbox.push(report);
            self.diagnostics_ready.notify_one();
        }
    }
}

pub(crate) fn finish_run(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.finish_run();
    }
}

pub(crate) fn page_load(webview: &tauri::Webview, event: PageLoadEvent) {
    if webview.label() == "main"
        && let Some(state) = webview.try_state::<Arc<TelemetryState>>()
        && let Ok(mut inner) = state.inner.lock()
    {
        inner.lifecycle.page_load(event);
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn webview_terminated(webview: &tauri::Webview) {
    if webview.label() == "main"
        && !crate::desktop_window::closing(webview.app_handle())
        && let Some(state) = webview.try_state::<Arc<TelemetryState>>()
    {
        state.observe(Lifecycle::terminated);
    }
}

pub(in crate::telemetry) fn monitor(app: &tauri::AppHandle, state: &Arc<TelemetryState>) {
    use std::time::Duration;
    use tokio::{
        sync::mpsc,
        time::{sleep, timeout},
    };

    if state.disabled_by_env || state.config.is_none() {
        return;
    }
    let app = app.clone();
    let state = Arc::clone(state);
    tauri::async_runtime::spawn(async move {
        loop {
            sleep(Duration::from_secs(15)).await;
            let Some(window) = app.get_webview_window("main") else {
                return;
            };
            let generation = {
                let Ok(inner) = state.inner.lock() else {
                    return;
                };
                if !state.authorized(&inner) || !inner.lifecycle.observing() {
                    continue;
                }
                inner.lifecycle.generation
            };
            let foreground = || {
                !crate::desktop_window::closing(&app)
                    && window.is_focused().unwrap_or(false)
                    && window.is_visible().unwrap_or(false)
                    && !window.is_minimized().unwrap_or(true)
            };
            if !foreground() {
                state.observe(|l| l.probe_result(generation, ProbeResult::Reset));
                continue;
            }
            // WebView2 and WebKitGTK lack Tauri's native termination callback.
            // Evaluate a constant only. Never inspect the document or page URL.
            let (tx, mut rx) = mpsc::channel(1);
            let sent = window.eval_with_callback("1", move |value| {
                let _ = tx.try_send(value == "1");
            });
            let responsive = sent.is_ok()
                && matches!(
                    timeout(Duration::from_secs(10), rx.recv()).await,
                    Ok(Some(true))
                );
            let result = if responsive || !foreground() {
                ProbeResult::Reset
            } else {
                ProbeResult::Miss
            };
            state.observe(|l| l.probe_result(generation, result));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{app_state::TelemetryPreferences, telemetry::PostHogConfig};
    use std::fs;

    fn prefs() -> TelemetryPreferences {
        TelemetryPreferences {
            error_reporting_enabled: true,
            install_id: Some("private-install".into()),
            ..Default::default()
        }
    }

    fn state() -> TelemetryState {
        TelemetryState::new(
            false,
            false,
            Some(PostHogConfig {
                api_key: "test-key".into(),
                host: "http://localhost".into(),
            }),
            &prefs(),
        )
    }

    fn launch(dir: &Path) -> TelemetryState {
        let mut state = state();
        state.recover_lifecycle(dir);
        state.start_run();
        state
    }

    #[test]
    fn reauthorization_rejects_leftover_receipts_even_when_cleanup_failed() {
        let dir = tempfile::tempdir().unwrap();
        let old = launch(dir.path());
        old.save_panic(33);
        drop(old);
        let mut next = state();
        next.sync(&TelemetryPreferences {
            error_epoch: Some("new-consent".into()),
            ..prefs()
        });
        next.recover_lifecycle(dir.path());
        assert!(next.next_report().is_none());
        next.save_panic(44);
        next.recover_panics(dir.path());
        assert_eq!(next.next_report().unwrap().0.fields["code_line"], 44);
    }

    #[test]
    fn interruption_is_a_single_warning_and_clean_exit_leaves_no_receipt() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("host-running-v1");
        let first = launch(dir.path());
        assert!(first.next_report().is_none());
        let contents = fs::read(&marker).unwrap();
        assert_eq!(contents.len(), 64);
        assert!(contents.iter().all(u8::is_ascii_hexdigit));
        drop(first); // OS releases the lock without an Exit event.
        let second = launch(dir.path());
        let (report, _, _) = second.next_report().unwrap();
        assert_eq!(report.kind, "app_exit_unconfirmed");
        assert!(!report.is_error() && report.fields.is_empty());
        assert!(second.next_report().is_none());
        second.finish_run();
        second.sync(&TelemetryPreferences::default());
        second.sync(&prefs());
        assert!(!marker.exists());
        drop(second);
        assert!(launch(dir.path()).next_report().is_none());
    }

    #[test]
    fn failed_installer_rearms_the_current_run_under_current_consent() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("host-running-v1");
        let active = launch(dir.path());
        active.finish_run();
        assert!(!marker.exists());
        active.start_run();
        assert!(marker.exists());
        active.finish_run();
        active.sync(&TelemetryPreferences::default());
        active.start_run();
        assert!(!marker.exists());
    }

    #[test]
    fn another_window_owner_cannot_consume_or_erase_live_receipts() {
        let dir = tempfile::tempdir().unwrap();
        let first = launch(dir.path());
        first.save_panic(19);
        let second = launch(dir.path());
        assert!(second.receipts.is_none());
        assert!(second.next_report().is_none());
        second.sync(&TelemetryPreferences::default());
        second.finish_run();
        assert!(dir.path().join("host-running-v1").exists());
        drop(first);
        let recovered = launch(dir.path());
        let (report, _, _) = recovered.next_report().unwrap();
        assert!(report.is_error());
        assert_eq!(report.kind, "app_panic_recovered");
        assert_eq!(report.fields["code_line"], 19);
        assert!(recovered.next_report().is_none());
    }

    #[test]
    fn no_replay_after_revocation_identity_destination_or_configuration_changes() {
        for case in 0..5 {
            let dir = tempfile::tempdir().unwrap();
            drop(launch(dir.path()));
            let mut next = state();
            match case {
                0 => next.sync(&TelemetryPreferences {
                    error_reporting_enabled: false,
                    ..prefs()
                }),
                1 => next.sync(&TelemetryPreferences {
                    install_id: Some("other".into()),
                    ..prefs()
                }),
                2 => next.config.as_mut().unwrap().host.push_str("/other"),
                3 => next.config = None,
                _ => next.disabled_by_env = true,
            }
            next.recover_lifecycle(dir.path());
            assert!(next.next_report().is_none());
            drop(next);
            assert!(launch(dir.path()).next_report().is_none());
        }
    }

    #[test]
    fn revocation_clears_both_receipts_and_regrant_only_arms_the_current_run() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("host-running-v1");
        let active = launch(dir.path());
        active.save_panic(17);
        active.sync(&TelemetryPreferences {
            error_reporting_enabled: false,
            ..prefs()
        });
        assert!(!marker.exists() && !dir.path().join("panic-pending-v1").exists());
        active.sync(&prefs());
        assert!(marker.exists());
        assert!(active.next_report().is_none());
        active.finish_run();
        drop(active);
        assert!(launch(dir.path()).next_report().is_none());
    }

    #[test]
    fn failed_storage_cleanup_pending_and_invalid_markers_are_not_evidence() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("host-running-v1");
        drop(launch(dir.path()));
        assert!(launch(&marker).receipts.is_none());
        fs::write(marker.with_extension("cleanup-pending"), b"true").unwrap();
        assert!(launch(dir.path()).next_report().is_none());
        let mut raw = fs::read(&marker).unwrap();
        raw.push(0);
        fs::write(&marker, raw).unwrap();
        assert!(launch(dir.path()).next_report().is_none());
    }

    #[test]
    fn refresh_and_exit_are_silent_and_native_termination_is_deduplicated() {
        let mut page = Lifecycle {
            running: true,
            ..Default::default()
        };
        page.page_load(PageLoadEvent::Finished);
        page.page_load(PageLoadEvent::Started);
        assert!(page.terminated().is_none());
        page.page_load(PageLoadEvent::Finished);
        let failure = page.terminated().unwrap();
        assert!(failure.is_error() && failure.reason == "process_terminated");
        assert!(page.terminated().is_none());
        page.page_load(PageLoadEvent::Finished);
        page.running = false;
        assert!(page.terminated().is_none());
    }

    #[test]
    fn only_consecutive_foreground_misses_on_one_page_and_consent_warn_once() {
        let state = state();
        state.start_run();
        let loaded = || {
            let mut inner = state.inner.lock().unwrap();
            inner.lifecycle.page_load(PageLoadEvent::Started);
            inner.lifecycle.page_load(PageLoadEvent::Finished);
            inner.lifecycle.generation
        };
        let miss =
            |generation| state.observe(|page| page.probe_result(generation, ProbeResult::Miss));
        let old = loaded();
        miss(old);
        miss(old);
        let refreshed = loaded();
        miss(old);
        miss(refreshed);
        miss(refreshed);
        assert!(state.next_report().is_none());
        state.sync(&TelemetryPreferences {
            error_reporting_enabled: false,
            ..prefs()
        });
        state.sync(&prefs());
        miss(refreshed);
        let current = state.inner.lock().unwrap().lifecycle.generation;
        miss(current);
        miss(current);
        state.observe(|page| page.probe_result(current, ProbeResult::Reset));
        miss(current);
        miss(current);
        assert!(state.next_report().is_none());
        miss(current);
        miss(current);
        let (report, _, _) = state.next_report().unwrap();
        assert!(!report.is_error() && report.reason == "probe_unanswered");
        assert!(state.next_report().is_none());
    }
}
