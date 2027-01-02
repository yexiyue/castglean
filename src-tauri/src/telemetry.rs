//! PostHog host telemetry (product analytics + sanitized error reports).
//!
//! Strict privacy boundaries:
//! - New installs start enabled unless disabled by environment. Respect saved preferences.
//! - Withdrawing consent immediately clears queued events for that category.
//! - Never transmits user text, book/chapter titles, audio, credentials, or local paths.
//! - Network delivery is asynchronous. Only the first launch has a durable retry record.

pub(crate) mod cloning;
mod device;
pub(crate) use device::memory_band;
mod diagnostics;
pub(crate) mod inference;
use diagnostics::lifecycle;
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) use diagnostics::report_cuda;
pub(crate) use diagnostics::{
    Failure, FrontendFault, HostLayer, report_audio, report_startup, report_update,
};
#[cfg(target_os = "macos")]
pub(crate) use lifecycle::webview_terminated;
pub(crate) use lifecycle::{finish_run, page_load};
mod launch;

use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rig_reqwest::reqwest;
use serde_json::{Map, Value, json};
use tauri::Manager;
use tokio::sync::Notify;

use crate::app_state::{AppState, TelemetryPreferences};

const DEFAULT_POSTHOG_HOST: &str = "https://us.i.posthog.com";
const MAX_QUEUE_LEN: usize = 64;
const HTTP_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Category {
    Analytics,
    ErrorReport,
}

#[derive(Debug, Clone)]
struct QueuedEvent {
    occurred_at: u64,
    event: &'static str,
    properties: Map<String, Value>,
}

#[derive(Debug, Clone)]
struct PostHogConfig {
    api_key: String,
    host: String,
}

impl PostHogConfig {
    fn capture_url(&self) -> String {
        format!("{}/capture/", self.host)
    }

    fn owner(&self, id: &str) -> String {
        use sha2::{Digest, Sha256};
        let scope = [id, app_channel(), &self.capture_url(), &self.api_key].join("\0");
        format!("{:x}", Sha256::digest(scope))
    }
}

#[derive(Default)]
struct Inner {
    analytics_enabled: bool,
    error_reporting_enabled: bool,
    internal_install: bool,
    error_epoch: Option<String>,
    install_id: Option<String>,
    queue: VecDeque<QueuedEvent>,
    analytics_revoked: tokio_util::sync::CancellationToken,
    outbox: diagnostics::Outbox,
    lifecycle: lifecycle::Lifecycle,
}

impl Inner {
    fn permits(&self, category: Category) -> bool {
        self.install_id
            .as_ref()
            .is_some_and(|id| !id.trim().is_empty())
            && match category {
                Category::Analytics => self.analytics_enabled,
                Category::ErrorReport => self.error_reporting_enabled,
            }
    }
}

pub(crate) struct TelemetryState {
    disabled_by_env: bool,
    internal_by_env: bool,
    config: Option<PostHogConfig>,
    inner: Mutex<Inner>,
    notify: Notify,
    diagnostics_ready: Notify,
    launch: launch::Delivery,
    panic_path: Option<std::path::PathBuf>,
    receipts: Option<lifecycle::Receipts>,
}

fn enabled_flag(raw: &str) -> bool {
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

fn env_flag(name: &str) -> bool {
    std::env::var(name).is_ok_and(|raw| enabled_flag(&raw))
}

pub(crate) fn is_disabled_by_env() -> bool {
    env_flag("TALETWILL_TELEMETRY_DISABLED")
}

/// Process-wide for CI and scripted acceptance. Never persisted into preferences.
pub(crate) fn is_internal_by_env() -> bool {
    env_flag("TALETWILL_ANALYTICS_INTERNAL")
}

fn valid_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if parsed.query().is_some() || parsed.fragment().is_some() || parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    Some(trimmed.to_owned())
}

fn resolve_config(key: &str, host: &str) -> Option<PostHogConfig> {
    // The desktop binary and WebView must use the same release configuration.
    // Never take a personal token or an endpoint override from the parent shell.
    let key = key.trim();
    let token = key.strip_prefix("phc_")?;
    if token.is_empty()
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    let host = if host.trim().is_empty() {
        DEFAULT_POSTHOG_HOST.to_owned()
    } else {
        valid_host(host)?
    };
    Some(PostHogConfig {
        api_key: key.into(),
        host,
    })
}

fn app_channel() -> &'static str {
    match option_env!("TALETWILL_UPDATE_CHANNEL") {
        Some("candidate") => "candidate",
        Some("stable") => "stable",
        _ => {
            if env!("CARGO_PKG_VERSION").contains("-rc.") {
                "candidate"
            } else {
                "stable"
            }
        }
    }
}

/// A missing effective endpoint means no source was selected. Automatic
/// tasks register the official URL explicitly if it wins the probe.
pub(crate) fn endpoint_type(endpoint: Option<&str>) -> &'static str {
    match endpoint {
        None => "unselected",
        Some(url) => match crate::download_sources::known_source_id(Some(url)) {
            Some("official") => "official",
            Some(_) => "mirror",
            None => "custom",
        },
    }
}

pub(crate) fn chapter_count_bucket(count: usize) -> &'static str {
    match count {
        0 => "0",
        1..=10 => "1-10",
        11..=50 => "11-50",
        _ => "51+",
    }
}

pub(crate) fn char_bucket(chars: usize) -> &'static str {
    match chars {
        0..=50 => "1-50",
        51..=200 => "51-200",
        201..=500 => "201-500",
        _ => "501+",
    }
}

impl TelemetryState {
    fn new(
        disabled_by_env: bool,
        internal_by_env: bool,
        config: Option<PostHogConfig>,
        prefs: &TelemetryPreferences,
    ) -> Self {
        Self {
            disabled_by_env,
            internal_by_env,
            config,
            inner: Mutex::new(Inner {
                analytics_enabled: prefs.analytics_enabled,
                error_reporting_enabled: prefs.error_reporting_enabled,
                internal_install: prefs.internal_install,
                error_epoch: prefs.error_epoch.clone(),
                install_id: prefs.install_id.clone(),
                ..Inner::default()
            }),
            notify: Notify::new(),
            diagnostics_ready: Notify::new(),
            launch: launch::Delivery::default(),
            panic_path: None,
            receipts: None,
        }
    }

    /// Effective value on every event: the saved preference or the process flag.
    /// Tagging never changes whether, or where, anything is sent.
    pub(crate) fn is_internal(&self) -> bool {
        self.internal_by_env || self.inner.lock().is_ok_and(|inner| inner.internal_install)
    }

    pub(crate) fn sync(&self, prefs: &TelemetryPreferences) {
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        let changed = inner.install_id != prefs.install_id;
        let error_consent_changed = changed
            || inner.error_epoch != prefs.error_epoch
            || inner.error_reporting_enabled != prefs.error_reporting_enabled;
        if !prefs.analytics_enabled || changed {
            inner.queue.clear();
            std::mem::take(&mut inner.analytics_revoked).cancel();
        }
        if !prefs.error_reporting_enabled || error_consent_changed {
            inner.outbox.revoke();
            self.clear_panics();
        }
        inner.install_id.clone_from(&prefs.install_id);
        inner.analytics_enabled = prefs.analytics_enabled;
        inner.error_reporting_enabled = prefs.error_reporting_enabled;
        inner.internal_install = prefs.internal_install;
        inner.error_epoch.clone_from(&prefs.error_epoch);
        if error_consent_changed {
            self.sync_lifecycle(&mut inner);
        }
        drop(inner);
        if !prefs.analytics_enabled || changed {
            self.launch.revoke();
        }
    }

    pub(crate) fn capture_analytics(&self, event: &'static str, properties: Value) {
        self.enqueue_at(event, properties, now_ms(), |_| true);
    }

    fn enqueue_at(
        &self,
        event: &'static str,
        properties: Value,
        occurred_at: u64,
        valid: impl FnOnce(&Inner) -> bool,
    ) {
        if self.disabled_by_env || self.config.is_none() {
            return;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        // Admission and enqueue must be atomic with respect to consent changes.
        if !inner.permits(Category::Analytics) || !valid(&inner) {
            return;
        }
        if inner.queue.len() >= MAX_QUEUE_LEN {
            // Keep the first committed clip in order, and let import confirmation
            // displace a later per-unit sample if a long chapter fills the queue.
            if event != "project_imported" {
                return;
            }
            let Some(index) = inner
                .queue
                .iter()
                .rposition(|item| item.event == "synthesis_completed")
            else {
                return;
            };
            inner.queue.remove(index);
        }
        let map = match properties {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        inner.queue.push_back(QueuedEvent {
            occurred_at,
            event,
            properties: map,
        });
        drop(inner);
        self.notify.notify_one();
    }

    fn pop_next(&self) -> Option<(QueuedEvent, String, tokio_util::sync::CancellationToken)> {
        let mut inner = self.inner.lock().ok()?;
        Some((
            inner.queue.pop_front()?,
            inner.install_id.clone()?,
            inner.analytics_revoked.clone(),
        ))
    }
}

// Caller holds the per-file lock. If removal fails, remember the revocation
// across restarts even when consent is granted again before the next launch.
fn clear_receipt(path: &Path) -> bool {
    fn remove(path: &Path) -> bool {
        match std::fs::remove_file(path) {
            Ok(()) => true,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => true,
            Err(err) => {
                tracing::warn!(event = "telemetry_cleanup_failed", kind = ?err.kind());
                false
            }
        }
    }
    let marker = path.with_extension("cleanup-pending");
    if !remove(path) {
        if crate::atomic_json::save(&marker, &true, None).is_err() {
            tracing::warn!(event = "telemetry_cleanup_marker_failed");
        }
        return false;
    }
    remove(&marker)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn build_payload(api_key: &str, distinct_id: &str, item: QueuedEvent, internal: bool) -> Value {
    let mut props = item.properties;
    props.insert("app_version".into(), json!(env!("CARGO_PKG_VERSION")));
    props.insert("channel".into(), json!(app_channel()));
    props.insert("is_internal".into(), json!(internal));
    props.insert("os".into(), json!(std::env::consts::OS));
    props.insert("arch".into(), json!(std::env::consts::ARCH));
    props.insert("analytics_schema".into(), json!(2));
    props.entry("source").or_insert_with(|| json!("rust_host"));
    props.insert("surface".into(), json!("desktop"));

    let mut payload = json!({
        "api_key": api_key,
        "event": item.event,
        "distinct_id": distinct_id,
        "properties": Value::Object(props),
    });
    if let Some(time) = chrono::DateTime::from_timestamp_millis(item.occurred_at as i64) {
        payload["timestamp"] = json!(time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    }
    payload
}

fn http_client() -> Result<reqwest::Client, reqwest::Error> {
    let builder = reqwest::Client::builder();
    #[cfg(test)]
    let builder = builder.no_proxy();
    builder
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

fn spawn_worker(state: Arc<TelemetryState>) {
    let Some(config) = state.config.clone() else {
        return;
    };
    if state.disabled_by_env {
        return;
    }
    let Ok(client) = http_client() else {
        return;
    };

    tauri::async_runtime::spawn(diagnostics::run(state.clone(), client.clone()));
    tauri::async_runtime::spawn(async move {
        loop {
            while let Some((item, distinct_id, revoked)) = state.pop_next() {
                let payload =
                    build_payload(&config.api_key, &distinct_id, item, state.is_internal());
                tokio::select! {
                    biased;
                    () = revoked.cancelled() => {},
                    _ = client.post(config.capture_url()).json(&payload).send() => {},
                }
            }
            state.notify.notified().await;
        }
    });
}

pub(crate) fn init(app: &tauri::AppHandle) {
    let profile = app.try_state::<Arc<AppState>>();
    let prefs = match &profile {
        Some(state) => state.snapshot_telemetry().ok(),
        // A fatal startup error may precede data ownership. Only consult an existing
        // profile. No profile creation, receipt consumption or other disk writes.
        None => app
            .path()
            .app_config_dir()
            .ok()
            .and_then(|root| AppState::saved_telemetry(&root.join("app-state.json"))),
    }
    .unwrap_or_default();
    let disabled_by_env = is_disabled_by_env();
    // Native development windows can use the same project token as releases.
    let config = if cfg!(debug_assertions) {
        None
    } else {
        resolve_config(
            option_env!("VITE_PUBLIC_POSTHOG_KEY").unwrap_or_default(),
            option_env!("VITE_PUBLIC_POSTHOG_HOST").unwrap_or_default(),
        )
    };
    let mut state = TelemetryState::new(disabled_by_env, is_internal_by_env(), config, &prefs);
    if profile.is_some() && !cfg!(debug_assertions) {
        state.launch = launch::Delivery::new(app.path().app_config_dir().ok());
        if !prefs.analytics_enabled || prefs.install_id.is_none() {
            state.launch.revoke();
        }
        if let Ok(dir) = app.path().app_log_dir() {
            state.recover_lifecycle(&dir);
        }
    }
    let state = Arc::new(state);
    if let Some(layer) = app.try_state::<HostLayer>() {
        layer.bind(&state);
    }
    spawn_worker(state.clone());
    if profile.is_some() {
        cloning::Service::install(app, state.clone(), &prefs);
    }
    app.manage(state);
}

pub(crate) fn analytics_identity(app: &tauri::AppHandle) -> Option<String> {
    let state = app.try_state::<Arc<TelemetryState>>()?;
    if state.disabled_by_env || state.config.is_none() {
        return None;
    }
    let inner = state.inner.lock().ok()?;
    if !inner.permits(Category::Analytics) {
        return None;
    }
    inner.install_id.clone()
}

/// Task-local permission. Revocation cancels this token even if the same
/// installation later opts in again. No installation ID enters a draft.
pub(crate) fn analytics_epoch(
    app: &tauri::AppHandle,
) -> Option<tokio_util::sync::CancellationToken> {
    let state = app.try_state::<Arc<TelemetryState>>()?;
    let inner = state.inner.lock().ok()?;
    (!state.disabled_by_env && state.config.is_some() && inner.permits(Category::Analytics))
        .then(|| inner.analytics_revoked.clone())
}

pub(crate) fn capture_owned(
    app: &tauri::AppHandle,
    epoch: &tokio_util::sync::CancellationToken,
    event: &'static str,
    fields: Value,
) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.enqueue_at(event, fields, now_ms(), |_| !epoch.is_cancelled());
    }
}

pub(crate) fn capture_update(
    app: &tauri::AppHandle,
    owner: &str,
    event: &'static str,
    fields: Value,
    at: u64,
) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.enqueue_at(event, fields, at, |inner| {
            inner.install_id.as_deref() == Some(owner)
        });
    }
}

pub(crate) fn set_internal_install(app: &tauri::AppHandle, value: bool) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>()
        && let Ok(mut inner) = state.inner.lock()
    {
        inner.internal_install = value;
    }
}

pub(crate) fn sync_from_app(app: &tauri::AppHandle, prefs: &TelemetryPreferences) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        let previous = analytics_identity(app);
        if let Some(service) = app.try_state::<cloning::Service>() {
            service.sync(&state, prefs);
        } else {
            state.sync(prefs);
        }
        if !prefs.analytics_enabled || previous != analytics_identity(app) {
            crate::desktop_updates::reset_analytics(app);
        }
    }
}

pub(crate) fn known_backend(backend: &str) -> bool {
    matches!(
        backend,
        "kokoro"
            | "moss"
            | "indextts"
            | "qwen"
            | "cosyvoice3"
            | "voxcpm"
            | "omnivoice"
            | "emotion"
            | "asr"
            | "wetts"
            | "dialogue"
    )
}

pub(crate) fn capture_analytics(app: &tauri::AppHandle, event: &'static str, properties: Value) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.capture_analytics(event, properties);
    }
}

fn report_device(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<Arc<TelemetryState>>() else {
        return;
    };
    if state.disabled_by_env
        || state.config.is_none()
        || !state
            .inner
            .lock()
            .is_ok_and(|inner| inner.permits(Category::Analytics))
    {
        return;
    }
    let state = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        state.capture_analytics("device_profiled", device::properties().await);
    });
}

#[cfg(windows)]
pub(crate) fn resume_after_installer_failure(app: &tauri::AppHandle) {
    app.state::<Arc<TelemetryState>>().start_run();
}

pub(crate) fn on_startup_complete(app: &tauri::AppHandle, cold_start_ms: u64) {
    let first = app.state::<Arc<AppState>>().first_launch;
    let telemetry = app.state::<Arc<TelemetryState>>();
    telemetry.start_run();
    if cfg!(any(windows, target_os = "linux")) {
        lifecycle::monitor(app, &telemetry);
    }
    if let Some(owner) = analytics_identity(app)
        && let Some(config) = &telemetry.config
        && let Some(pending) = telemetry
            .launch
            .prepare(config, &owner, first, cold_start_ms)
    {
        let state = telemetry.inner().clone();
        tauri::async_runtime::spawn(async move {
            if let Some(config) = &state.config {
                state
                    .launch
                    .deliver(config, &owner, pending, || state.is_internal())
                    .await;
            }
        });
    }
    if !first {
        telemetry.capture_analytics(
            "app_launched",
            json!({
                "cold_start_ms": cold_start_ms, "first_launch": false,
            }),
        );
    }
    report_device(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enabled_prefs() -> TelemetryPreferences {
        TelemetryPreferences {
            analytics_enabled: true,
            error_reporting_enabled: true,
            internal_install: false,
            prompted: true,
            error_epoch: None,
            install_id: Some("inst_test1234".into()),
        }
    }

    fn dummy_config() -> PostHogConfig {
        PostHogConfig {
            api_key: "phc_test".into(),
            host: DEFAULT_POSTHOG_HOST.into(),
        }
    }

    #[test]
    fn withdrawal_clears_only_revoked_category() {
        let state = TelemetryState::new(false, false, Some(dummy_config()), &enabled_prefs());
        state.capture_analytics("app_launched", json!({}));
        state.capture(Failure::Assistant(crate::ai::RunFailure::Timeout));
        let (_, _, epoch) = state.pop_next().unwrap();
        state.capture_analytics("app_launched", json!({}));

        state.sync(&TelemetryPreferences {
            analytics_enabled: false,
            internal_install: false,
            error_reporting_enabled: true,
            prompted: true,
            error_epoch: None,
            install_id: Some("inst_test1234".into()),
        });
        assert!(epoch.is_cancelled() && state.pop_next().is_none());
        assert!(state.next_report().is_some());
    }

    #[test]
    fn installation_change_cannot_relabel_pending_events() {
        let mut prefs = enabled_prefs();
        let state = TelemetryState::new(false, false, Some(dummy_config()), &prefs);
        state.capture_analytics("app_launched", json!({}));
        prefs.install_id = Some("another".into());
        state.sync(&prefs);
        assert!(state.pop_next().is_none());
        prefs.install_id = Some(" ".into());
        state.sync(&prefs);
        state.capture_analytics("app_launched", json!({}));
        assert!(state.pop_next().is_none());
    }

    #[test]
    fn disabled_or_unconsented_never_enqueues() {
        let off = TelemetryState::new(
            false,
            false,
            Some(dummy_config()),
            &TelemetryPreferences::default(),
        );
        off.capture_analytics("app_launched", json!({}));
        off.capture(Failure::Assistant(crate::ai::RunFailure::Timeout));
        assert!(off.next_report().is_none());
        assert!(off.inner.lock().unwrap().queue.is_empty());

        let env_disabled = TelemetryState::new(true, false, Some(dummy_config()), &enabled_prefs());
        env_disabled.capture_analytics("app_launched", json!({}));
        assert!(env_disabled.inner.lock().unwrap().queue.is_empty());
    }

    #[test]
    fn reconsent_does_not_revive_an_inflight_task() {
        let mut prefs = enabled_prefs();
        let state = TelemetryState::new(false, false, Some(dummy_config()), &prefs);
        let epoch = state.inner.lock().unwrap().analytics_revoked.clone();
        prefs.analytics_enabled = false;
        state.sync(&prefs);
        prefs.analytics_enabled = true;
        state.sync(&prefs);
        state.enqueue_at("voice_listen_result", json!({}), now_ms(), |_| {
            !epoch.is_cancelled()
        });
        assert!(state.pop_next().is_none());
        state.capture_analytics("voice_listen_started", json!({}));
        assert!(state.pop_next().is_some());
    }

    #[test]
    fn update_queue_bounds_timestamp_and_identity() {
        let prefs = enabled_prefs();
        let state = TelemetryState::new(false, false, Some(dummy_config()), &prefs);
        let send = |id| {
            state.enqueue_at("desktop_update_available", json!({}), 1234, |inner| {
                inner.install_id.as_deref() == Some(id)
            })
        };
        send("old");
        assert!(state.pop_next().is_none());
        for _ in 0..=MAX_QUEUE_LEN {
            send(prefs.install_id.as_deref().unwrap());
        }
        assert_eq!(state.inner.lock().unwrap().queue.len(), MAX_QUEUE_LEN);
        let (item, id, _) = state.pop_next().unwrap();
        assert_eq!(
            build_payload("test", &id, item, false)["timestamp"],
            "1970-01-01T00:00:01.234Z"
        );
        state.sync(&TelemetryPreferences::default());
        assert!(state.pop_next().is_none());
    }

    #[test]
    fn import_keeps_its_occurrence_time_even_in_a_full_synthesis_queue() {
        let state = TelemetryState::new(false, false, Some(dummy_config()), &enabled_prefs());
        for _ in 0..MAX_QUEUE_LEN {
            state.capture_analytics("synthesis_completed", json!({}));
        }
        let start = now_ms();
        state.capture_analytics("project_imported", json!({}));
        let end = now_ms();
        let mut queue = state.inner.lock().unwrap();
        assert_eq!(queue.queue.len(), MAX_QUEUE_LEN);
        let item = queue.queue.pop_back().unwrap();
        assert_eq!(item.event, "project_imported");
        assert!((start..=end).contains(&item.occurred_at));
        assert!(build_payload("test", "test", item, false)["timestamp"].is_string());
    }

    #[test]
    fn endpoint_type_redacts_custom_hosts() {
        assert_eq!(endpoint_type(None), "unselected");
        assert_eq!(endpoint_type(Some("https://huggingface.co")), "official");
        assert_eq!(endpoint_type(Some("https://hf-mirror.com")), "mirror");
        assert_eq!(
            endpoint_type(Some("https://huggingface.co.example.net")),
            "custom"
        );
        assert_eq!(
            endpoint_type(Some("https://private.corp.internal/hf")),
            "custom"
        );
    }

    #[test]
    fn release_configuration_requires_a_public_key_and_secure_ingest() {
        for key in ["", "phx_private", "phc_", "phc_invalid/key"] {
            assert!(resolve_config(key, "").is_none());
        }
        assert_eq!(
            resolve_config(" phc_test ", " ").unwrap().host,
            DEFAULT_POSTHOG_HOST
        );
        for host in [
            "http://example.org",
            "https://user@example.org",
            "https://example.org/?token",
            "https://example.org/#test",
        ] {
            assert!(resolve_config("phc_test", host).is_none());
        }
    }

    #[test]
    fn buckets_and_host_validation() {
        assert_eq!(chapter_count_bucket(0), "0");
        assert_eq!(chapter_count_bucket(5), "1-10");
        assert_eq!(chapter_count_bucket(30), "11-50");
        assert_eq!(chapter_count_bucket(120), "51+");
        assert_eq!(char_bucket(20), "1-50");
        assert_eq!(char_bucket(120), "51-200");
        assert_eq!(char_bucket(400), "201-500");
        assert_eq!(char_bucket(900), "501+");
        assert_eq!(
            valid_host("https://us.i.posthog.com/").as_deref(),
            Some("https://us.i.posthog.com")
        );
        assert!(valid_host("https://user:pass@us.i.posthog.com").is_none());
        assert!(valid_host("javascript:alert(1)").is_none());
    }

    fn queued(event: &'static str) -> QueuedEvent {
        QueuedEvent {
            occurred_at: 1_000,
            event,
            properties: Default::default(),
        }
    }

    #[test]
    fn payload_carries_the_internal_flag_without_touching_identity() {
        let flagged = build_payload("test", "inst_a", queued("app_launched"), true);
        assert_eq!(flagged["properties"]["is_internal"], json!(true));
        let ordinary = build_payload("test", "inst_a", queued("app_launched"), false);
        assert_eq!(ordinary["properties"]["is_internal"], json!(false));
        // The flag is additive: identity, version and channel stay identical.
        for key in ["app_version", "channel", "os", "arch", "analytics_schema"] {
            assert_eq!(flagged["properties"][key], ordinary["properties"][key]);
        }
        assert_eq!(flagged["distinct_id"], ordinary["distinct_id"]);
    }

    #[test]
    fn internal_marking_comes_from_preference_or_process_flag() {
        let by_env = TelemetryState::new(false, true, Some(dummy_config()), &enabled_prefs());
        assert!(by_env.is_internal());

        let saved = TelemetryPreferences {
            internal_install: true,
            ..enabled_prefs()
        };
        let by_prefs = TelemetryState::new(false, false, Some(dummy_config()), &saved);
        assert!(by_prefs.is_internal());
        by_prefs.sync(&enabled_prefs());
        assert!(!by_prefs.is_internal());
        // The process flag wins even after the preference is turned off.
        by_env.sync(&enabled_prefs());
        assert!(by_env.is_internal());
    }

    #[test]
    fn toggling_internal_marking_keeps_consent_queue_and_identity() {
        let state = TelemetryState::new(false, false, Some(dummy_config()), &enabled_prefs());
        state.capture_analytics("project_imported", json!({}));
        assert_eq!(state.inner.lock().unwrap().queue.len(), 1);

        let flagged = TelemetryPreferences {
            internal_install: true,
            ..enabled_prefs()
        };
        state.sync(&flagged);
        let inner = state.inner.lock().unwrap();
        assert!(inner.internal_install && inner.analytics_enabled);
        assert_eq!(inner.queue.len(), 1, "tagging must not clear queued events");
        assert_eq!(inner.install_id.as_deref(), Some("inst_test1234"));
        assert!(!inner.analytics_revoked.is_cancelled());
        drop(inner);
        let (item, id, _) = state.pop_next().unwrap();
        assert_eq!(
            build_payload("test", &id, item, state.is_internal())["properties"]["is_internal"],
            json!(true)
        );
    }

    #[test]
    fn internal_env_flag_accepts_documented_truthy_values() {
        for raw in ["1", "true", "YES", " On "] {
            assert!(enabled_flag(raw));
        }
        for raw in ["", "0", "false", "off", "no"] {
            assert!(!enabled_flag(raw));
        }
    }
}
