//! Only fixed classifications and explicitly approved measurements cross this boundary.
//! The local file sink is independent. Never format an error or a tracing field here.
mod business;
mod delivery;
mod frontend;
mod layer;
pub(super) mod lifecycle;
mod otlp;
mod panic;
#[cfg(test)]
mod tests;

pub(crate) use business::Failure;
pub(crate) use frontend::FrontendFault;
pub(crate) use layer::HostLayer;

use super::{Category, TelemetryState, now_ms};
use serde_json::{Map, Value, json};
use std::{collections::VecDeque, sync::Arc};
use tauri::Manager;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const CAPACITY: usize = 32;

#[derive(Default)]
pub(super) struct Outbox {
    pending: VecDeque<Report>,
    // Local correlation only. One source load can produce multiple Range
    // failures and a WebView error after the first report was already sent.
    failed_playbacks: VecDeque<Uuid>,
    revoked: CancellationToken,
}

impl Outbox {
    pub(super) fn revoke(&mut self) {
        self.pending.clear();
        self.failed_playbacks.clear();
        std::mem::take(&mut self.revoked).cancel();
    }

    fn push(&mut self, report: Report) {
        if self.pending.len() == CAPACITY {
            // Low-priority warnings must not evict errors.
            if !report.is_error() {
                return;
            }
            let index = self.pending.iter().position(|r| !r.is_error()).unwrap_or(0);
            self.pending.remove(index);
        }
        self.pending.push_back(report);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Signal {
    Warning,
    Error,
    NamedError,
}

pub(super) struct Report {
    signal: Signal,
    kind: &'static str,
    stage: &'static str,
    reason: String,
    at: u64,
    fields: Map<String, Value>,
}

impl Report {
    fn failure(kind: &'static str, stage: &'static str, reason: &str) -> Self {
        Self {
            signal: Signal::Error,
            kind,
            stage,
            reason: reason.to_owned(),
            at: now_ms(),
            fields: Map::new(),
        }
    }

    fn warning(kind: &'static str, stage: &'static str, reason: &str) -> Self {
        Self {
            signal: Signal::Warning,
            ..Self::failure(kind, stage, reason)
        }
    }

    fn is_error(&self) -> bool {
        self.signal != Signal::Warning
    }

    fn attributes(&self) -> Map<String, Value> {
        let mut fields = self.fields.clone();
        fields.insert("report_id".into(), json!(Uuid::new_v4().to_string()));
        fields.insert("fault".into(), json!(self.kind));
        fields.insert("stage".into(), json!(self.stage));
        fields.insert("reason".into(), json!(self.reason));
        fields
    }
}

impl TelemetryState {
    pub(super) fn capture(&self, failure: Failure<'_>) {
        if let Some(report) = failure.project() {
            self.report(report);
        }
    }

    fn report(&self, report: Report) {
        self.report_once(report, None);
    }

    fn report_once(&self, report: Report, playback: Option<Uuid>) {
        if self.disabled_by_env || self.config.is_none() {
            return;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return;
        };
        if !inner.permits(Category::ErrorReport) {
            return;
        }
        if let Some(id) = playback {
            let recent = &mut inner.outbox.failed_playbacks;
            if recent.contains(&id) {
                return;
            }
            if recent.len() == CAPACITY {
                recent.pop_front();
            }
            recent.push_back(id);
        }
        inner.outbox.push(report);
        drop(inner);
        self.diagnostics_ready.notify_one();
    }
}

pub(crate) fn report_startup(app: &tauri::AppHandle, stage: &'static str) {
    if app.try_state::<Arc<TelemetryState>>().is_none() {
        super::init(app);
    }
    app.state::<Arc<TelemetryState>>().report(Report::failure(
        "startup_failed",
        stage,
        "initialization_failed",
    ));
}

pub(crate) fn report_audio(app: &tauri::AppHandle, playback: Option<Uuid>, status: u16) {
    tracing::error!(target: "reported", event = "audio_protocol_failed", status);
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        let mut report = Report::failure("audio_protocol_failed", "audio", "read_failed");
        report.fields.insert("http_status".into(), status.into());
        state.report_once(report, playback);
    }
}

pub(crate) fn report_update(app: &tauri::AppHandle, stage: &'static str, reason: &'static str) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.report(Report::failure("desktop_update_failed", stage, reason));
    }
}

#[cfg(any(windows, target_os = "linux", test))]
fn cuda(stage: &'static str, reason: &'static str, details: Value) -> Report {
    let mut report = Report::failure("cuda_runtime_prepare_failed", stage, reason);
    for key in [
        "duration_ms",
        "requested_enabled",
        "readiness_check",
        "driver_major",
        "driver_minor",
        "cache_hit",
        "total_bytes",
        "received_bytes",
        "reused_bytes",
        "retry_count",
        "http_status",
        "probe_succeeded",
        "worker_exit_code",
        "os_error_code",
        "package_index",
    ] {
        let value = &details[key];
        if value.is_boolean() || value.is_i64() || value.is_u64() {
            report.fields.insert(key.into(), value.clone());
        }
    }
    report
}

#[cfg(any(windows, target_os = "linux"))]
pub(crate) fn report_cuda(
    app: &tauri::AppHandle,
    stage: &'static str,
    reason: &'static str,
    details: Value,
) {
    if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
        state.report(cuda(stage, reason, details));
    }
}

pub(super) use delivery::run;
