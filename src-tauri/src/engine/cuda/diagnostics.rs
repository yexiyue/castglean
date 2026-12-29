//! Per-attempt measurements. Only fixed codes and numeric facts cross the host boundary.
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Fault {
    pub stage: &'static str,
    pub reason: &'static str,
    pub exit_code: Option<i32>,
}

impl fmt::Display for Fault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "CUDA {}/{}", self.stage, self.reason)
    }
}

impl Fault {
    pub(crate) const fn new(stage: &'static str, reason: &'static str) -> Self {
        Self {
            stage,
            reason,
            exit_code: None,
        }
    }

    pub(crate) fn classify(error: &anyhow::Error) -> Self {
        error
            .downcast_ref::<Self>()
            .copied()
            .unwrap_or(Self::new("prepare", "unexpected"))
    }
}

#[derive(Default, serde::Serialize)]
pub(crate) struct Diagnostics {
    pub driver_major: Option<u32>,
    pub driver_minor: Option<u32>,
    pub probe_succeeded: Option<bool>,
    #[cfg(any(windows, test))]
    #[serde(flatten)]
    pub download: Option<Download>,
}

#[cfg(any(windows, test))]
#[derive(Default, serde::Serialize)]
pub(crate) struct Download {
    pub cache_hit: Option<bool>,
    pub total_bytes: u64,
    pub received_bytes: u64,
    pub reused_bytes: u64,
    pub retry_count: u32,
    pub http_status: Option<u16>,
    pub package_index: Option<usize>,
}

impl Diagnostics {
    pub(crate) fn details(
        &self,
        enabled: Option<bool>,
        elapsed: std::time::Duration,
        error: &anyhow::Error,
    ) -> serde_json::Value {
        let mut details = serde_json::json!(self);
        if let Some(code) = Fault::classify(error).exit_code {
            details["worker_exit_code"] = code.into();
        }
        if let Some(enabled) = enabled {
            details["requested_enabled"] = enabled.into();
        } else {
            details["readiness_check"] = true.into();
        }
        details["duration_ms"] = (elapsed.as_millis() as u64).into();
        if let Some(code) = error
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::raw_os_error)
        {
            details["os_error_code"] = code.into();
        }
        if let Some(fields) = details.as_object_mut() {
            fields.retain(|_, value| value.is_number() || value.is_boolean());
        }
        details
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn report_keeps_only_measured_numbers_and_flags() {
        let error = anyhow::Error::new(std::io::Error::from_raw_os_error(5))
            .context("private path, worker output or signed URL")
            .context(Fault::new("preference", "write_failed"));
        let facts = Diagnostics {
            probe_succeeded: Some(true),
            ..Default::default()
        };
        assert_eq!(
            Fault::classify(&error),
            Fault::new("preference", "write_failed")
        );
        let check = facts.details(None, std::time::Duration::ZERO, &error);
        assert_eq!(check["readiness_check"], true);
        assert!(check.get("requested_enabled").is_none());
        assert_eq!(
            facts.details(Some(true), std::time::Duration::from_millis(42), &error),
            serde_json::json!({"requested_enabled": true, "duration_ms": 42, "probe_succeeded": true, "os_error_code": 5})
        );
    }
}
