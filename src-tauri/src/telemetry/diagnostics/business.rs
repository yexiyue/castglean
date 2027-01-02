//! The only inputs to named errors are domain codes. Never serialize a caller's payload.
use super::{Report, TelemetryState};
use crate::{
    ai::RunFailure,
    engine::{InferenceDevice, PrepareFailure},
    llm::{LlmError, LlmProtocol},
};
use serde_json::json;
use std::sync::Arc;
use tauri::Manager;

pub(crate) enum Failure<'a> {
    Assistant(RunFailure),
    Analysis(RunFailure),
    Llm(LlmProtocol, LlmError),
    Model {
        backend: &'a str,
        endpoint: Option<&'a str>,
        error: PrepareFailure,
        /// Set when this failure followed an automatic switch away from a rate-limited
        /// mirror; `endpoint` is then the source that was actually tried last.
        fallback_from: Option<&'static str>,
    },
    Load(&'a str, InferenceDevice, &'a anyhow::Error),
    Synthesis(&'a str, InferenceDevice, &'a anyhow::Error),
    Audition(&'a str, InferenceDevice, &'static str, &'a str),
    Panic(u32),
}

impl Failure<'_> {
    pub(crate) fn capture(self, app: &tauri::AppHandle) {
        if let Some(state) = app.try_state::<Arc<TelemetryState>>() {
            state.capture(self);
        }
    }

    pub(super) fn project(self) -> Option<Report> {
        let mut report = match self {
            Self::Assistant(RunFailure::Cancelled)
            | Self::Analysis(RunFailure::Cancelled)
            | Self::Llm(_, LlmError::Cancelled) => return None,
            Self::Assistant(code) | Self::Analysis(code) => {
                let kind = if matches!(self, Self::Analysis(_)) {
                    "chapter_analysis_failed"
                } else {
                    "assistant_run_failed"
                };
                Report::failure(kind, "host", &code.key())
            }
            Self::Llm(protocol, error) => {
                let mut report = Report::failure("llm_request_failed", "host", &error.to_string());
                report
                    .fields
                    .insert("provider_kind".into(), json!(protocol));
                report
            }
            Self::Model {
                backend,
                endpoint,
                error,
                fallback_from,
            } => {
                let mut report = Report::failure(
                    "model_prepare_failed",
                    "host",
                    &format!("{error:?}").to_ascii_lowercase(),
                );
                report.backend(backend);
                report.fields.insert(
                    "endpoint_type".into(),
                    json!(crate::telemetry::endpoint_type(endpoint)),
                );
                if let Some(from) = fallback_from {
                    report.fields.insert("fallback_from".into(), json!(from));
                }
                report
            }
            Self::Load(backend, device, error) | Self::Synthesis(backend, device, error) => {
                let loading = matches!(self, Self::Load(..));
                let kind = if loading {
                    "engine_load_failed"
                } else {
                    "synthesis_failed"
                };
                let mut report = Report::engine(kind, error)?;
                report.backend(backend);
                report
                    .fields
                    .insert("device".into(), json!(device.as_str()));
                report
            }
            Self::Audition(backend, device, stage, message) => {
                let reason = match classify_synth_error(message) {
                    "cancelled" => return None,
                    "synthesis_error" if stage == "load" => "load_error",
                    "synthesis_error" if stage == "reference" => "reference_error",
                    "synthesis_error" if stage == "store" => "storage_error",
                    other => other,
                };
                let mut report = Report::failure("voice_audition_failed", stage, reason);
                report.backend(backend);
                report
                    .fields
                    .insert("device".into(), json!(device.as_str()));
                report
            }
            Self::Panic(line) => {
                let mut report = Report::failure("app_panic_recovered", "host", "panic");
                report.fields.insert("code_line".into(), line.into());
                report
            }
        };
        report.signal = super::Signal::NamedError;
        Some(report)
    }
}

impl Report {
    fn backend(&mut self, backend: &str) {
        if crate::telemetry::known_backend(backend) {
            self.fields.insert("backend".into(), json!(backend));
        }
    }

    fn engine(kind: &'static str, error: &anyhow::Error) -> Option<Self> {
        #[cfg(any(windows, target_os = "linux", test))]
        if let Some(fault) = error.downcast_ref::<crate::engine::cuda::Fault>() {
            let mut report = Self::failure(kind, fault.stage, fault.reason);
            if let Some(code) = fault.exit_code {
                report.fields.insert("worker_exit_code".into(), code.into());
            }
            if let Some(code) = error
                .downcast_ref::<std::io::Error>()
                .and_then(std::io::Error::raw_os_error)
            {
                report.fields.insert("os_error_code".into(), code.into());
            }
            return Some(report);
        }
        let reason = match classify_synth_error(&error.to_string()) {
            "cancelled" => return None,
            "synthesis_error" if kind == "engine_load_failed" => "load_error",
            reason => reason,
        };
        Some(Self::failure(kind, "host", reason))
    }
}

fn classify_synth_error(raw: &str) -> &'static str {
    let lower = raw.to_ascii_lowercase();
    if matches!(lower.trim(), "cancelled" | "canceled" | "request_cancelled") {
        "cancelled"
    } else if lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|s| s == "oom")
        || lower.contains("out of memory")
        || lower.contains("cannot allocate memory")
    {
        "out_of_memory"
    } else if lower.contains("timeout") || lower.contains("timed out") {
        "timeout"
    } else if ["cuda", "metal", "gpu", "rocm", "vulkan", "hiperror"]
        .iter()
        .any(|key| lower.contains(key))
    {
        "device_error"
    } else if lower.contains("no model loaded") || lower.contains("missing") {
        "model_unavailable"
    } else {
        "synthesis_error"
    }
}
