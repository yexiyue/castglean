//! One consent epoch per dispatch. Destinations fail independently.
use super::super::{PostHogConfig, QueuedEvent, build_payload};
use super::{Report, TelemetryState, otlp};
use rig_reqwest::reqwest;
use serde_json::{Map, Value, json};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

// Local only. Do not print request URLs, response bodies, tokens or error strings.
async fn post(sink: &'static str, request: reqwest::RequestBuilder) {
    match request.send().await {
        Ok(response) if response.status().is_success() => {}
        Ok(response) => tracing::warn!(
            event = "diagnostic_rejected",
            sink,
            status = response.status().as_u16()
        ),
        Err(error) => tracing::warn!(
            event = "diagnostic_unreachable",
            sink,
            timeout = error.is_timeout()
        ),
    }
}

impl Report {
    fn exception(
        &self,
        config: &PostHogConfig,
        owner: &str,
        internal: bool,
        mut fields: Map<String, Value>,
    ) -> Value {
        // JS exceptions already carry a validated stack with release chunk IDs.
        if !fields.contains_key("$exception_list") {
            let line = fields.get("code_line").and_then(Value::as_u64).unwrap_or(0);
            let fingerprint = format!(
                "taletwill:{}:{}:{}:{line}",
                self.kind, self.stage, self.reason
            );
            let mut exception = json!({
                "type": self.kind, "value": format!("{} / {}", self.stage, self.reason),
                "mechanism": {"handled": self.kind != "app_panic_recovered", "type": "rust", "synthetic": true}
            });
            if self.reason == "tracing" && line > 0 {
                exception["stacktrace"] = json!({"type":"raw", "frames":[{
                    "platform":"custom", "lang":"rust", "function":self.stage, "lineno":line, "in_app":true
                }]});
            }
            fields.insert("$exception_list".into(), json!([exception]));
            fields.insert("$exception_fingerprint".into(), json!(fingerprint));
        }
        fields.insert("$process_person_profile".into(), json!(false));
        fields.insert("$exception_level".into(), json!("error"));
        fields.insert("$app_namespace".into(), json!("taletwill"));
        fields.insert("$app_version".into(), json!(env!("CARGO_PKG_VERSION")));
        build_payload(
            &config.api_key,
            owner,
            QueuedEvent {
                occurred_at: self.at,
                event: "$exception",
                properties: fields,
            },
            internal,
        )
    }

    pub(super) async fn send(
        &self,
        client: &reqwest::Client,
        config: &PostHogConfig,
        owner: &str,
        internal: bool,
    ) {
        let mut fields = self.attributes();
        fields.insert("is_internal".into(), json!(internal));
        let log = client
            .post(format!("{}/i/v1/logs", config.host))
            .bearer_auth(&config.api_key)
            .header("Content-Type", "application/x-protobuf")
            .body(otlp::encode(self, &fields));
        let capture = |body: Value| client.post(config.capture_url()).json(&body);
        // All requests for one occurrence share the same identity and cancellation token.
        let named = async {
            if self.signal == super::Signal::NamedError {
                let mut properties = fields.clone();
                properties.insert("error_code".into(), json!(self.reason));
                let event = QueuedEvent {
                    occurred_at: self.at,
                    event: self.kind,
                    properties,
                };
                post(
                    "named",
                    capture(build_payload(&config.api_key, owner, event, internal)),
                )
                .await;
            }
        };
        let exception = async {
            if self.is_error() {
                post(
                    "exception",
                    capture(self.exception(config, owner, internal, fields.clone())),
                )
                .await;
            }
        };
        tokio::join!(post("logs", log), exception, named);
    }
}

impl TelemetryState {
    pub(in crate::telemetry) fn next_report(&self) -> Option<(Report, String, CancellationToken)> {
        let mut inner = self.inner.lock().ok()?;
        let report = inner.outbox.pending.pop_front()?;
        Some((
            report,
            inner.install_id.clone()?,
            inner.outbox.revoked.clone(),
        ))
    }
}

pub(in crate::telemetry) async fn run(state: Arc<TelemetryState>, client: reqwest::Client) {
    let Some(config) = &state.config else {
        return;
    };
    loop {
        while let Some((report, owner, revoked)) = state.next_report() {
            let internal = state.is_internal();
            tokio::select! {
                biased;
                () = revoked.cancelled() => {},
                () = report.send(&client, config, &owner, internal) => {},
            }
        }
        state.diagnostics_ready.notified().await;
    }
}
