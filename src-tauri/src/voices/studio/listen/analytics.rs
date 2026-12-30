//! Consent belongs to the initiating command, including time spent in the queue.
//! Neither a snapshot nor a later grant can create a receipt for an existing take.
use super::{BUSY, CAPACITY, EXPIRED};
use crate::telemetry;
use serde_json::{Value, json};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

pub(super) trait Sink {
    fn capture(&self, owner: &CancellationToken, event: &'static str, fields: Value);
}

impl Sink for AppHandle {
    fn capture(&self, owner: &CancellationToken, event: &'static str, fields: Value) {
        let mut fields = fields;
        fields["clone_schema"] = json!(1);
        telemetry::capture_owned(self, owner, event, fields);
    }
}

#[derive(Default)]
pub(super) struct Consent(pub(super) Option<CancellationToken>);

pub(super) struct Take {
    consent: Consent,
    microphone: bool,
    smart: bool,
    isolate: bool,
}

impl Consent {
    pub(super) fn current(app: &AppHandle) -> Self {
        Self(telemetry::analytics_epoch(app))
    }

    fn emit(&self, app: &impl Sink, event: &'static str, fields: Value) {
        if let Some(owner) = &self.0 {
            app.capture(owner, event, fields);
        }
    }

    pub(super) fn started(
        self,
        app: &impl Sink,
        microphone: bool,
        smart: bool,
        isolate: bool,
    ) -> Take {
        let take = Take {
            consent: self,
            microphone,
            smart,
            isolate,
        };
        take.consent
            .emit(app, "voice_listen_started", take.fields());
        take
    }

    pub(super) fn isolation<T>(
        &self,
        app: &impl Sink,
        result: &Result<T, String>,
        cancelled: bool,
    ) {
        let fields = isolation_result(result.as_ref().err().map(String::as_str), cancelled);
        self.emit(app, "voice_isolation_result", fields);
    }
}

impl Take {
    fn fields(&self) -> Value {
        json!({
            "source_kind": if self.microphone { "mic" } else { "system" },
            "mode": if self.smart { "smart" } else { "manual" },
            "isolate": self.isolate,
        })
    }

    pub(super) fn cancel(self, app: &impl Sink) {
        self.report(app, "cancelled", "discarded");
    }

    // Consuming the receipt makes repeated stop / discard / poll paths exclusive.
    pub(super) fn finish<T>(self, app: &impl Sink, result: &Result<T, String>) -> Consent {
        match result {
            Ok(_) => self.report(app, "success", "none"),
            Err(error) => self.report(app, "failed", capture_reason(error)),
        }
        self.consent
    }

    fn report(&self, app: &impl Sink, outcome: &'static str, reason: &'static str) {
        let mut fields = self.fields();
        fields["outcome"] = json!(outcome);
        fields["reason"] = json!(reason);
        self.consent.emit(app, "voice_listen_result", fields);
    }
}

fn capture_reason(error: &str) -> &'static str {
    match error {
        "capture_permission" => "permission",
        "capture_unsupported" => "unsupported",
        "capture_unavailable" => "unavailable",
        "capture_interrupted" => "interrupted",
        "capture_no_speech" | "listen_retake_no_speech" => "no_speech",
        "capture_silent" => "silent",
        "input_busy" | BUSY => "busy",
        CAPACITY => "capacity",
        EXPIRED => "expired",
        _ => "other",
    }
}

// The editor can process imports without a capture or recording mode.
fn isolation_result(error: Option<&str>, cancelled: bool) -> Value {
    let Some(error) = error else {
        return json!({"outcome": "success", "reason": "none"});
    };
    if cancelled || error == "dialogue_cancelled" {
        return json!({"outcome": "cancelled", "reason": "cancelled"});
    }
    let reason = match error {
        "dialogue_resource_changed" | "dialogue_resource_unavailable" => "resource",
        "dialogue_inference_failed" => "inference",
        "dialogue_invalid_input" => "invalid_input",
        "dialogue_invalid_output" => "invalid_output",
        "dialogue_silent" => "silent",
        CAPACITY => "capacity",
        EXPIRED => "expired",
        BUSY => "busy",
        _ => "other",
    };
    json!({"outcome": "failed", "reason": reason})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Events(RefCell<Vec<(&'static str, Value)>>);

    impl Sink for Events {
        fn capture(&self, owner: &CancellationToken, event: &'static str, fields: Value) {
            assert!(!owner.is_cancelled());
            self.0.borrow_mut().push((event, fields));
        }
    }

    #[test]
    fn one_take_keeps_the_start_choices_and_owner_through_isolation() {
        let events = Events::default();
        let consent = Consent(Some(CancellationToken::new()));
        let take = consent.started(&events, true, true, true);
        let consent = take.finish(&events, &Ok(7));
        consent.isolation(&events, &Ok("private audio"), false);
        assert_eq!(
            events.0.into_inner(),
            [
                (
                    "voice_listen_started",
                    json!({"source_kind":"mic","mode":"smart","isolate":true})
                ),
                (
                    "voice_listen_result",
                    json!({"source_kind":"mic","mode":"smart","isolate":true,"outcome":"success","reason":"none"})
                ),
                (
                    "voice_isolation_result",
                    json!({"outcome":"success","reason":"none"})
                ),
            ]
        );
    }

    #[test]
    fn disabled_start_cannot_acquire_consent_at_completion() {
        let events = Events::default();
        let take = Consent::default().started(&events, false, false, true);
        let consent = take.finish(&events, &Ok(()));
        consent.isolation(&events, &Ok(()), false);
        Consent::default()
            .started(&events, true, false, false)
            .cancel(&events);
        assert!(events.0.into_inner().is_empty());
    }

    #[test]
    fn discard_and_failure_are_distinct_and_opaque_errors_never_leave_the_host() {
        let events = Events::default();
        let start =
            || Consent(Some(CancellationToken::new())).started(&events, false, false, false);
        start().cancel(&events);
        start().finish(&events, &Err::<(), _>("/private/recording.wav".into()));
        let rows = events.0.into_inner();
        assert_eq!(rows.len(), 4);
        assert_eq!(
            rows[1],
            (
                "voice_listen_result",
                json!({"source_kind":"system","mode":"manual","isolate":false,"outcome":"cancelled","reason":"discarded"})
            )
        );
        assert_eq!(
            rows[3],
            (
                "voice_listen_result",
                json!({"source_kind":"system","mode":"manual","isolate":false,"outcome":"failed","reason":"other"})
            )
        );
        assert_eq!(capture_reason("capture_permission"), "permission");
        assert_eq!(capture_reason("listen_retake_no_speech"), "no_speech");
        assert_eq!(capture_reason("capture_no_speech"), "no_speech");
    }

    #[test]
    fn isolation_reports_staging_independently_of_recognition_and_late_cancellation() {
        for (error, cancelled, outcome, reason) in [
            (None, true, "success", "none"),
            (Some(EXPIRED), true, "cancelled", "cancelled"),
            (Some("dialogue_cancelled"), false, "cancelled", "cancelled"),
            (
                Some("dialogue_resource_changed"),
                false,
                "failed",
                "resource",
            ),
            (Some(CAPACITY), false, "failed", "capacity"),
            (Some("private material"), false, "failed", "other"),
        ] {
            assert_eq!(
                isolation_result(error, cancelled),
                json!({"outcome":outcome, "reason":reason})
            );
        }
    }
}
