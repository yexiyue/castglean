//! Task-scoped product analytics. Diagnostic reports have their own permission.
use super::{ResourceState, TransferSource};
use crate::{
    engine::progress::{PLATFORMS, TransferSummary},
    telemetry,
};
use serde_json::{Value, json};
use std::{cell::Cell, rc::Rc, time::Instant};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Default)]
pub(super) struct DownloadObservation {
    epoch: Option<CancellationToken>,
    strategy: &'static str,
    started: Option<Instant>,
    summary: Rc<Cell<TransferSummary>>,
}

impl DownloadObservation {
    pub(super) fn start(
        app: &AppHandle,
        epoch: Option<CancellationToken>,
        strategy: &'static str,
        continued: bool,
        backend: &str,
        model: &str,
    ) -> Self {
        let this = Self {
            epoch,
            strategy,
            started: Some(Instant::now()),
            ..Self::default()
        };
        this.capture(
            app,
            "model_prepare_started",
            json!({"backend": backend, "model": model, "continued": continued}),
        );
        this
    }

    pub(super) fn merge(&self, next: TransferSummary) {
        let mut all = self.summary.get();
        all.resumed |= next.resumed;
        all.platform_handoff |= next.platform_handoff;
        for (used, current) in all.platforms.iter_mut().zip(next.platforms) {
            *used |= current;
        }
        self.summary.set(all);
    }

    fn capture(&self, app: &AppHandle, event: &'static str, mut properties: Value) {
        if let Some(epoch) = &self.epoch {
            properties["strategy"] = json!(self.strategy);
            telemetry::capture_owned(app, epoch, event, properties);
        }
    }
}

impl TransferSource {
    pub(super) fn record_fallback(&self, app: &AppHandle, from: &'static str) {
        let to = crate::download_sources::known_source_id(self.endpoint.as_deref());
        tracing::warn!(name: "host.download_rate_limit_fallback", from, to, "switching source after rate limit");
        self.observation.capture(
            app,
            "model_download_fallback",
            json!({"fallback_from":from, "fallback_to":to}),
        );
    }

    pub(super) fn result_fields(&self, backend: &str, model: &str, duration_ms: u64) -> Value {
        let summary = self.observation.summary.get();
        let platforms: Vec<_> = PLATFORMS
            .into_iter()
            .zip(summary.platforms)
            .filter_map(|(name, used)| used.then_some(name))
            .collect();
        let mut fields = json!({
            "backend": backend,
            "model": model,
            "endpoint_type": telemetry::endpoint_type(self.endpoint.as_deref()),
            "duration_ms": duration_ms,
            "resumed": summary.resumed,
            "platform_handoff": summary.platform_handoff,
            "platforms": platforms,
        });
        if let Some(from) = self.fallback_from {
            fields["fallback_from"] = json!(from);
        }
        fields
    }

    pub(super) fn record_result(
        &self,
        app: &AppHandle,
        backend: &str,
        model: &str,
        state: &ResourceState,
    ) {
        let Some(started) = self.observation.started else {
            return;
        };
        let mut fields = self.result_fields(backend, model, started.elapsed().as_millis() as u64);
        let event = if matches!(state, ResourceState::Ready) {
            "model_prepare_completed"
        } else {
            fields["outcome"] = json!(match state {
                ResourceState::Failed { .. } => "failed",
                ResourceState::Paused { .. } => "paused",
                _ => "cancelled",
            });
            "model_prepare_stopped"
        };
        self.observation.capture(app, event, fields);
    }
}
