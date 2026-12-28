//! PostHog host telemetry (product analytics + sanitized error reports).
//!
//! Strict privacy boundaries:
//! - New installs start enabled unless disabled by environment. Respect saved preferences.
//! - Withdrawing consent immediately clears queued events for that category.
//! - Never transmits user text, book/chapter titles, audio, credentials, or local paths.
//! - Network delivery is asynchronous. Only the first launch has a durable retry record.

pub(crate) mod cloning;
mod device;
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
const REPORTED_PANIC_MARKER: &str = "last_panic.reported.v2.txt";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Category {
    Analytics,
    ErrorReport,
}

#[derive(Debug, Clone)]
struct QueuedEvent {
    occurred_at: u64,
    category: Category,
    event: &'static str,
    properties: Map<String, Value>,
}

#[derive(Debug, Clone)]
struct PostHogConfig {
    api_key: String,
    capture_url: String,
}

#[derive(Debug, Default)]
struct Inner {
    analytics_enabled: bool,
    error_reporting_enabled: bool,
    install_id: Option<String>,
    queue: VecDeque<QueuedEvent>,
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
    config: Option<PostHogConfig>,
    inner: Mutex<Inner>,
    notify: Notify,
    launch: launch::Delivery,
}

pub(crate) fn is_disabled_by_env() -> bool {
    std::env::var("TALETWILL_TELEMETRY_DISABLED")
        .ok()
        .is_some_and(|raw| {
            matches!(
                raw.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
}

fn valid_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    if parsed.host_str().is_none() || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    Some(trimmed.to_owned())
}

fn resolve_config() -> Option<PostHogConfig> {
    let api_key = std::env::var("VITE_PUBLIC_POSTHOG_KEY")
        .ok()
        .or_else(|| std::env::var("POSTHOG_API_KEY").ok())
        .or_else(|| option_env!("VITE_PUBLIC_POSTHOG_KEY").map(str::to_owned))
        .or_else(|| option_env!("POSTHOG_API_KEY").map(str::to_owned))
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())?;

    let raw_host = std::env::var("VITE_PUBLIC_POSTHOG_HOST")
        .ok()
        .or_else(|| std::env::var("POSTHOG_HOST").ok())
        .or_else(|| option_env!("VITE_PUBLIC_POSTHOG_HOST").map(str::to_owned))
        .or_else(|| option_env!("POSTHOG_HOST").map(str::to_owned))
        .unwrap_or_else(|| DEFAULT_POSTHOG_HOST.to_owned());

    let host = valid_host(&raw_host)?;
    Some(PostHogConfig {
        api_key,
        capture_url: format!("{host}/capture/"),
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

pub(crate) fn endpoint_type(endpoint: Option<&str>) -> &'static str {
    match endpoint.map(str::trim).filter(|value| !value.is_empty()) {
        None => "official",
        Some(value) if value.contains("huggingface.co") => "official",
        Some(value) if value.contains("hf-mirror.com") => "mirror",
        Some(_) => "custom",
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

pub(crate) fn classify_synth_error(raw: &str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("cancel") {
        "cancelled"
    } else if lower.contains("oom") || lower.contains("out of memory") || lower.contains("memory") {
        "out_of_memory"
    } else if lower.contains("timeout") || lower.contains("timed out") {
        "timeout"
    } else if lower.contains("cuda") || lower.contains("metal") || lower.contains("gpu") {
        "device_error"
    } else if lower.contains("no model loaded") || lower.contains("missing") {
        "model_unavailable"
    } else {
        "synthesis_error"
    }
}

impl TelemetryState {
    fn new(
        disabled_by_env: bool,
        config: Option<PostHogConfig>,
        prefs: &TelemetryPreferences,
    ) -> Self {
        Self {
            disabled_by_env,
            config,
            inner: Mutex::new(Inner {
                analytics_enabled: prefs.analytics_enabled,
                error_reporting_enabled: prefs.error_reporting_enabled,
                install_id: prefs.install_id.clone(),
                queue: VecDeque::new(),
            }),
            notify: Notify::new(),
            launch: launch::Delivery::default(),
        }
    }

    pub(crate) fn sync(&self, prefs: &TelemetryPreferences) {
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        if !prefs.analytics_enabled || inner.install_id != prefs.install_id {
            self.launch.revoke();
        }
        if inner.install_id != prefs.install_id {
            inner.queue.clear();
            inner.install_id.clone_from(&prefs.install_id);
        }
        inner.analytics_enabled = prefs.analytics_enabled;
        inner.error_reporting_enabled = prefs.error_reporting_enabled;
        inner.queue.retain(|item| match item.category {
            Category::Analytics => prefs.analytics_enabled,
            Category::ErrorReport => prefs.error_reporting_enabled,
        });
    }

    pub(crate) fn capture_analytics(&self, event: &'static str, properties: Value) {
        self.enqueue(Category::Analytics, event, properties);
    }

    pub(crate) fn capture_error(&self, event: &'static str, properties: Value) {
        self.enqueue(Category::ErrorReport, event, properties);
    }

    fn enqueue(&self, category: Category, event: &'static str, properties: Value) {
        self.enqueue_at(category, event, properties, None, None);
    }
    fn enqueue_at(
        &self,
        category: Category,
        event: &'static str,
        properties: Value,
        receipt: Option<(u64, Option<&std::sync::atomic::AtomicBool>)>,
        owner: Option<&str>,
    ) {
        if self.disabled_by_env || self.config.is_none() {
            return;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        if !inner.permits(category)
            || owner.is_some_and(|id| inner.install_id.as_deref() != Some(id))
            || receipt
                .and_then(|(_, live)| live)
                .is_some_and(|live| !live.load(std::sync::atomic::Ordering::Acquire))
        {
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
            occurred_at: receipt.map_or_else(now_ms, |(at, _)| at),
            category,
            event,
            properties: map,
        });
        drop(inner);
        self.notify.notify_one();
    }

    fn pop_next(&self) -> Option<(QueuedEvent, String)> {
        let mut inner = self.inner.lock().ok()?;
        // sync() prunes withdrawn categories and clears the queue on identity change.
        Some((inner.queue.pop_front()?, inner.install_id.clone()?))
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

fn build_payload(api_key: &str, distinct_id: &str, item: QueuedEvent) -> Value {
    let mut props = item.properties;
    props.insert("app_version".into(), json!(env!("CARGO_PKG_VERSION")));
    props.insert("channel".into(), json!(app_channel()));
    props.insert("os".into(), json!(std::env::consts::OS));
    props.insert("arch".into(), json!(std::env::consts::ARCH));
    props.insert("analytics_schema".into(), json!(2));
    props.insert("source".into(), json!("rust_host"));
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

    tauri::async_runtime::spawn(async move {
        loop {
            while let Some((item, distinct_id)) = state.pop_next() {
                let payload = build_payload(&config.api_key, &distinct_id, item);
                let _ = client.post(&config.capture_url).json(&payload).send().await;
            }
            state.notify.notified().await;
        }
    });
}

pub(crate) fn init(app: &tauri::AppHandle) {
    let prefs = app
        .try_state::<Arc<AppState>>()
        .and_then(|state| state.snapshot_telemetry().ok())
        .unwrap_or_default();
    let disabled_by_env = is_disabled_by_env();
    // Native development windows can use the same project token as releases.
    let config = if cfg!(debug_assertions) {
        None
    } else {
        resolve_config()
    };
    let mut state = TelemetryState::new(disabled_by_env, config, &prefs);
    if !cfg!(debug_assertions) {
        state.launch = launch::Delivery::new(app.path().app_config_dir().ok());
        if !prefs.analytics_enabled || prefs.install_id.is_none() {
            state.launch.revoke();
        }
    }
    let state = Arc::new(state);
    spawn_worker(state.clone());
    cloning::Service::install(app, state.clone(), &prefs);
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

pub(crate) fn capture_update(
    app: &tauri::AppHandle,
    owner: &str,
    event: &'static str,
    fields: Value,
    at: u64,
) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.enqueue_at(
            Category::Analytics,
            event,
            fields,
            Some((at, None)),
            Some(owner),
        );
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

pub(crate) fn capture_analytics(app: &tauri::AppHandle, event: &'static str, properties: Value) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.capture_analytics(event, properties);
    }
}

pub(crate) fn capture_error(app: &tauri::AppHandle, event: &'static str, properties: Value) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.capture_error(event, properties);
    }
}

/// Checks `last_panic.v2.txt` against our reported marker and returns a sanitized
/// panic record only once per distinct crash.
fn take_unreported_panic(log_dir: &Path) -> Option<String> {
    let panic_path = log_dir.join(crate::logging::LAST_PANIC);
    let raw = std::fs::read_to_string(&panic_path).ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let marker_path = log_dir.join(REPORTED_PANIC_MARKER);
    if let Ok(prev) = std::fs::read_to_string(&marker_path)
        && prev.trim() == trimmed
    {
        return None;
    }
    let _ = std::fs::write(&marker_path, trimmed);
    Some(trimmed.chars().take(120).collect())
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

pub(crate) fn on_startup_complete(app: &tauri::AppHandle, cold_start_ms: u64) {
    let first = app.state::<Arc<AppState>>().first_launch;
    let telemetry = app.state::<Arc<TelemetryState>>();
    if let Some(owner) = analytics_identity(app)
        && let Some(config) = &telemetry.config
        && let Some(pending) = telemetry
            .launch
            .prepare(config, &owner, first, cold_start_ms)
    {
        let state = telemetry.inner().clone();
        tauri::async_runtime::spawn(async move {
            if let Some(config) = &state.config {
                state.launch.deliver(config, &owner, pending).await;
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
    if let Ok(log_dir) = app.path().app_log_dir()
        && let Some(state) = app.try_state::<Arc<TelemetryState>>()
    {
        let should_report_errors = state
            .inner
            .lock()
            .map(|inner| inner.permits(Category::ErrorReport))
            .unwrap_or(false);
        if should_report_errors && let Some(panic_location) = take_unreported_panic(&log_dir) {
            state.capture_error(
                "app_panic_recovered",
                json!({ "panic_location": panic_location }),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enabled_prefs() -> TelemetryPreferences {
        TelemetryPreferences {
            analytics_enabled: true,
            error_reporting_enabled: true,
            prompted: true,
            install_id: Some("inst_test1234".into()),
        }
    }

    fn dummy_config() -> PostHogConfig {
        PostHogConfig {
            api_key: "phc_test".into(),
            capture_url: "https://us.i.posthog.com/capture/".into(),
        }
    }

    #[test]
    fn withdrawal_clears_only_revoked_category() {
        let state = TelemetryState::new(false, Some(dummy_config()), &enabled_prefs());
        state.capture_analytics("app_launched", json!({}));
        state.capture_error("synthesis_failed", json!({ "error_code": "timeout" }));
        assert_eq!(state.inner.lock().unwrap().queue.len(), 2);

        state.sync(&TelemetryPreferences {
            analytics_enabled: false,
            error_reporting_enabled: true,
            prompted: true,
            install_id: Some("inst_test1234".into()),
        });
        let queued = state.inner.lock().unwrap();
        assert_eq!(queued.queue.len(), 1);
        assert_eq!(queued.queue[0].event, "synthesis_failed");
    }

    #[test]
    fn installation_change_cannot_relabel_pending_events() {
        let mut prefs = enabled_prefs();
        let state = TelemetryState::new(false, Some(dummy_config()), &prefs);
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
            Some(dummy_config()),
            &TelemetryPreferences::default(),
        );
        off.capture_analytics("app_launched", json!({}));
        off.capture_error("app_panic_recovered", json!({}));
        assert!(off.inner.lock().unwrap().queue.is_empty());

        let env_disabled = TelemetryState::new(true, Some(dummy_config()), &enabled_prefs());
        env_disabled.capture_analytics("app_launched", json!({}));
        assert!(env_disabled.inner.lock().unwrap().queue.is_empty());
    }

    #[test]
    fn update_queue_bounds_timestamp_and_identity() {
        let prefs = enabled_prefs();
        let state = TelemetryState::new(false, Some(dummy_config()), &prefs);
        let send = |id| {
            state.enqueue_at(
                Category::Analytics,
                "desktop_update_available",
                json!({}),
                Some((1234, None)),
                Some(id),
            )
        };
        send("old");
        assert!(state.pop_next().is_none());
        for _ in 0..=MAX_QUEUE_LEN {
            send(prefs.install_id.as_deref().unwrap());
        }
        assert_eq!(state.inner.lock().unwrap().queue.len(), MAX_QUEUE_LEN);
        let (item, id) = state.pop_next().unwrap();
        assert_eq!(
            build_payload("test", &id, item)["timestamp"],
            "1970-01-01T00:00:01.234Z"
        );
        state.sync(&TelemetryPreferences::default());
        assert!(state.pop_next().is_none());
    }

    #[test]
    fn import_keeps_its_occurrence_time_even_in_a_full_synthesis_queue() {
        let state = TelemetryState::new(false, Some(dummy_config()), &enabled_prefs());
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
        assert!(build_payload("test", "test", item)["timestamp"].is_string());
    }

    #[test]
    fn endpoint_type_redacts_custom_hosts() {
        assert_eq!(endpoint_type(None), "official");
        assert_eq!(endpoint_type(Some("https://huggingface.co")), "official");
        assert_eq!(endpoint_type(Some("https://hf-mirror.com")), "mirror");
        assert_eq!(
            endpoint_type(Some("https://private.corp.internal/hf")),
            "custom"
        );
    }

    #[test]
    fn panic_marker_reports_each_crash_once() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(crate::logging::LAST_PANIC),
            "panic (payload omitted), line 42",
        )
        .unwrap();
        assert_eq!(
            take_unreported_panic(dir.path()).as_deref(),
            Some("panic (payload omitted), line 42")
        );
        assert_eq!(take_unreported_panic(dir.path()), None);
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
}
