//! Logging starts before application preferences are available. Bind once after initialization.
use super::{Report, TelemetryState};
use std::sync::{Arc, OnceLock, Weak};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::{Layer, layer::Context};

#[derive(Clone, Default)]
pub(crate) struct HostLayer(Arc<OnceLock<Weak<TelemetryState>>>);

impl HostLayer {
    pub(crate) fn save_panic(&self, line: u32) {
        if let Some(state) = self.0.get().and_then(Weak::upgrade) {
            state.save_panic(line);
        }
    }

    pub(crate) fn bind(&self, state: &Arc<TelemetryState>) {
        let _ = self.0.set(Arc::downgrade(state));
    }
}

impl<S: Subscriber> Layer<S> for HostLayer {
    fn on_event(&self, event: &Event<'_>, _: Context<'_, S>) {
        let meta = event.metadata();
        if *meta.level() > Level::WARN || matches!(meta.target(), "frontend" | "panic" | "reported")
        {
            return;
        }
        let Some(module) = meta.module_path() else {
            return;
        };
        if (module != env!("CARGO_CRATE_NAME")
            && !module.starts_with(concat!(env!("CARGO_CRATE_NAME"), "::")))
            || module.starts_with(concat!(env!("CARGO_CRATE_NAME"), "::telemetry"))
        {
            return;
        }
        let Some(state) = self.0.get().and_then(Weak::upgrade) else {
            return;
        };
        let error = *meta.level() == Level::ERROR;
        let kind = if error {
            "rust_host_error"
        } else {
            "rust_host_warning"
        };
        // Only explicit host.* metadata names are classifications. Default event
        // names can include source paths. Only the transport schema below accepts field values.
        let kind = meta.name().strip_prefix("host.").unwrap_or(kind);
        let mut report = if error {
            Report::failure(kind, module, "tracing")
        } else {
            Report::warning(kind, module, "tracing")
        };
        report
            .fields
            .insert("code_line".into(), meta.line().unwrap_or_default().into());
        if module == concat!(env!("CARGO_CRATE_NAME"), "::llm::transport")
            && kind == "llm_transport_failed"
        {
            event.record(&mut TransportFields(&mut report));
        }
        state.report(report);
    }
}

struct TransportFields<'a>(&'a mut Report);
impl tracing::field::Visit for TransportFields<'_> {
    fn record_debug(&mut self, _: &tracing::field::Field, _: &dyn std::fmt::Debug) {}
    fn record_u64(&mut self, field: &tracing::field::Field, value: u64) {
        let key = match field.name() {
            "status" if (100..=599).contains(&value) => "http_status",
            "duration_ms" if value <= 3_600_000 => "duration_ms",
            "retry_count" if value <= 1 => "retry_count",
            "input_kib_bucket" if value.is_power_of_two() && value <= 65536 => "input_kib_bucket",
            _ => return,
        };
        self.0.fields.insert(key.into(), value.into());
    }
    fn record_bool(&mut self, field: &tracing::field::Field, value: bool) {
        if field.name() == "retrying" {
            self.0.fields.insert("retrying".into(), value.into());
        }
    }
    fn record_str(&mut self, field: &tracing::field::Field, value: &str) {
        if field.name() == "reason"
            && matches!(
                value,
                "headers_failed" | "http_status" | "body_limit" | "body_failed"
            )
        {
            self.0.reason = value.into();
        }
    }
}
