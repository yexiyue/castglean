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
        // names can include source paths. Never inspect the event fields.
        let kind = meta.name().strip_prefix("host.").unwrap_or(kind);
        let mut report = if error {
            Report::failure(kind, module, "tracing")
        } else {
            Report::warning(kind, module, "tracing")
        };
        report
            .fields
            .insert("code_line".into(), meta.line().unwrap_or_default().into());
        state.report(report);
    }
}
