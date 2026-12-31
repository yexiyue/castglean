use super::super::{PostHogConfig, http_client};
use super::*;
use crate::{
    ai::RunFailure,
    app_state::TelemetryPreferences,
    engine::{InferenceDevice, PrepareFailure, cuda::Fault},
    llm::{LlmError, LlmProtocol},
};
use opentelemetry_proto::tonic::{
    collector::logs::v1::ExportLogsServiceRequest, common::v1::any_value::Value as Attr,
};
use prost::Message;
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::timeout,
};
use tracing_subscriber::prelude::*;

fn prefs() -> TelemetryPreferences {
    TelemetryPreferences {
        analytics_enabled: false,
        internal_install: false,
        error_reporting_enabled: true,
        prompted: true,
        error_epoch: None,
        install_id: Some("installation-a".into()),
    }
}

fn config() -> PostHogConfig {
    PostHogConfig {
        api_key: "loopback-only".into(),
        host: "http://127.0.0.1:1".into(),
    }
}

#[test]
fn isolation_and_revocation_cover_buffered_and_dequeued_reports() {
    let mut settings = prefs();
    let state = TelemetryState::new(false, false, Some(config()), &settings);
    let submit = || state.capture(Failure::Assistant(RunFailure::Timeout));
    submit();
    let (_, owner, epoch) = state.next_report().unwrap();
    assert_eq!(owner, "installation-a");
    submit();
    settings.analytics_enabled = true;
    state.sync(&settings);
    assert!(!epoch.is_cancelled());
    settings.install_id = Some("installation-b".into());
    state.sync(&settings);
    assert!(epoch.is_cancelled() && state.next_report().is_none());
    submit();
    let (_, owner, epoch) = state.next_report().unwrap();
    assert_eq!(owner, "installation-b");
    submit();
    settings.error_reporting_enabled = false;
    state.sync(&settings);
    submit();
    assert!(epoch.is_cancelled() && state.next_report().is_none());
    state.capture_analytics("cuda_preference_result", json!({"success":false}));
    assert_eq!(state.pop_next().unwrap().0.event, "cuda_preference_result");
    for off in [
        TelemetryState::new(true, false, Some(config()), &prefs()),
        TelemetryState::new(false, false, None, &prefs()),
    ] {
        off.capture(Failure::Assistant(RunFailure::Timeout));
        assert!(off.next_report().is_none());
    }
}

#[test]
fn tracing_never_reads_private_fields_and_skips_duplicates() {
    let state = Arc::new(TelemetryState::new(false, false, Some(config()), &prefs()));
    let layer = HostLayer::default();
    layer.bind(&state);
    let sub = tracing_subscriber::registry().with(layer);
    tracing::subscriber::with_default(sub, || {
        crate::logging::exercise_host_layer();
        tracing::error!("transport itself");
    });
    let (warning, _, _) = state.next_report().unwrap();
    assert!(!warning.is_error());
    let (error, _, _) = state.next_report().unwrap();
    assert!(error.is_error());
    assert_eq!(error.kind, "example_failed");
    assert!(error.stage.ends_with("::logging"));
    assert!(error.fields["code_line"].is_number());
    assert!(
        !Value::Object(error.attributes())
            .to_string()
            .contains("SECRET")
    );
    assert!(state.next_report().is_none());
}

#[test]
fn transport_projection_only_accepts_the_named_bounded_schema() {
    let state = Arc::new(TelemetryState::new(false, false, Some(config()), &prefs()));
    let layer = HostLayer::default();
    layer.bind(&state);
    tracing::subscriber::with_default(
        tracing_subscriber::registry().with(layer),
        crate::llm::exercise_projection,
    );
    let (report, _, _) = state.next_report().unwrap();
    assert_eq!(report.kind, "llm_transport_failed");
    assert_eq!(report.reason, "http_status");
    assert_eq!(report.fields["http_status"], 429);
    assert_eq!(report.fields["retry_count"], 1);
    assert_eq!(report.fields["input_kib_bucket"], 16);
    assert_eq!(report.fields["retrying"], false);
    for key in ["bytes", "host", "http_request_id"] {
        assert!(!report.fields.contains_key(key));
    }
    assert!(
        !serde_json::Value::Object(report.attributes())
            .to_string()
            .contains("SECRET")
    );
}

#[test]
fn warnings_do_not_crowd_out_errors_and_unknown_values_are_discarded() {
    let state = TelemetryState::new(false, false, Some(config()), &prefs());
    state.capture(Failure::Model {
        backend: "SECRET",
        endpoint: Some("https://SECRET"),
        error: PrepareFailure::Network,
        fallback_from: None,
    });
    assert!(state.pop_next().is_none());
    for _ in 0..CAPACITY * 2 {
        state.report(Report::warning("rust_host_warning", "host", "tracing"));
    }
    state.capture(Failure::Llm(LlmProtocol::Openai, LlmError::Network));
    let (first, _, _) = state.next_report().unwrap();
    assert!(
        !Value::Object(first.attributes())
            .to_string()
            .contains("SECRET")
    );
    assert_eq!(first.reason, "network");
    assert_eq!(first.fields["endpoint_type"], "custom");
    let pending = std::iter::from_fn(|| state.next_report()).collect::<Vec<_>>();
    assert_eq!(pending.len(), CAPACITY - 1);
    assert_eq!(pending.last().unwrap().0.reason, "network_failed");
}

async fn receive(listener: &TcpListener) -> anyhow::Result<(String, Vec<u8>)> {
    let (socket, _) = listener.accept().await?;
    let mut stream = BufReader::new(socket);
    let mut headers = String::new();
    let mut len = 0;
    loop {
        let mut line = String::new();
        assert_ne!(stream.read_line(&mut line).await?, 0);
        if line == "\r\n" {
            break;
        }
        if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length: ") {
            len = n.trim().parse()?;
        }
        headers.push_str(&line.to_ascii_lowercase());
    }
    let mut body = vec![0; len];
    stream.read_exact(&mut body).await?;
    // An unavailable sink must not cause recursion or block the other request.
    stream
        .get_mut()
        .write_all(b"HTTP/1.1 503 Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        .await?;
    Ok((headers, body))
}

#[tokio::test]
async fn loopback_correlates_exception_and_protobuf_and_only_logs_warnings() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = PostHogConfig {
        host: format!("http://{}", listener.local_addr().unwrap()),
        ..config()
    };
    let state = Arc::new(TelemetryState::new(false, false, Some(config), &prefs()));
    let worker = tokio::spawn(run(state.clone(), http_client().unwrap()));
    state.report(cuda(
        "worker",
        "exited",
        json!({
            "duration_ms":321,"driver_minor":2,"probe_succeeded":false,"worker_exit_code":-1,
            "driver_major":"SECRET","url":"SECRET","unapproved":12
        }),
    ));
    state.report(Report::warning("rust_host_warning", "host", "tracing"));
    let mut capture = Value::Null;
    let mut logs = Vec::new();
    timeout(Duration::from_secs(4), async {
        for _ in 0..3 {
            let (headers, body) = receive(&listener).await.unwrap();
            assert!(!String::from_utf8_lossy(&body).contains("SECRET"));
            if headers.starts_with("post /capture/ ") {
                capture = serde_json::from_slice(&body).unwrap();
            } else {
                assert!(headers.starts_with("post /i/v1/logs "));
                assert!(headers.contains("authorization: bearer loopback-only"));
                assert!(headers.contains("content-type: application/x-protobuf"));
                let msg = ExportLogsServiceRequest::decode(&body[..]).unwrap();
                logs.push(msg.resource_logs[0].scope_logs[0].log_records[0].clone());
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(capture["event"], "$exception");
    assert_eq!(capture["distinct_id"], "installation-a");
    let props = &capture["properties"];
    assert_eq!(
        props["$exception_list"][0]["type"],
        "cuda_runtime_prepare_failed"
    );
    assert_eq!(
        props["$exception_fingerprint"],
        "taletwill:cuda_runtime_prepare_failed:worker:exited:0"
    );
    assert_eq!(props["worker_exit_code"], -1);
    assert_eq!(props["probe_succeeded"], false);
    assert!(props.get("unapproved").is_none());
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[0].severity_text, "ERROR");
    assert_eq!(logs[1].severity_text, "WARN");
    let attr = |key: &str| {
        logs[0]
            .attributes
            .iter()
            .find(|a| a.key == key)
            .unwrap()
            .value
            .clone()
            .unwrap()
            .value
            .unwrap()
    };
    assert_eq!(
        attr("report_id"),
        Attr::StringValue(props["report_id"].as_str().unwrap().into())
    );
    assert_eq!(attr("driver_minor"), Attr::IntValue(2));
    assert_eq!(attr("probe_succeeded"), Attr::BoolValue(false));
    assert!(
        timeout(Duration::from_millis(100), listener.accept())
            .await
            .is_err()
    );
    worker.abort();
}

#[test]
fn panic_recovery_is_once_per_occurrence_and_bound_to_consent_and_identity() {
    let dir = tempfile::tempdir().unwrap();
    let mut state = TelemetryState::new(false, false, Some(config()), &prefs());
    state.recover_panics(dir.path());
    state.save_panic(42);
    state.save_panic(42);
    state.recover_panics(dir.path());
    state.recover_panics(dir.path());
    for _ in 0..2 {
        let (report, _, _) = state.next_report().unwrap();
        assert_eq!(report.fields["code_line"], 42);
    }
    assert!(state.next_report().is_none());
    state.save_panic(42);
    let mut other = TelemetryState::new(
        false,
        false,
        Some(config()),
        &TelemetryPreferences {
            install_id: Some("other".into()),
            ..prefs()
        },
    );
    other.recover_panics(dir.path());
    assert!(other.next_report().is_none());
    state.save_panic(42);
    state.sync(&TelemetryPreferences {
        error_reporting_enabled: false,
        ..prefs()
    });
    state.save_panic(42);
    state.sync(&prefs());
    state.recover_panics(dir.path());
    assert!(state.next_report().is_none());
}

#[test]
fn diagnostics_survive_synthesis_backpressure_and_ignore_cancellation() {
    let state = TelemetryState::new(
        false,
        false,
        Some(config()),
        &TelemetryPreferences {
            analytics_enabled: true,
            ..prefs()
        },
    );
    for _ in 0..super::super::MAX_QUEUE_LEN {
        state.capture_analytics("synthesis_completed", json!({}));
    }
    state.capture(Failure::Synthesis(
        "kokoro",
        InferenceDevice::Cuda,
        &anyhow::anyhow!("cancelled"),
    ));
    state.capture(Failure::Llm(LlmProtocol::Gemini, LlmError::Cancelled));
    state.capture(Failure::Analysis(RunFailure::Cancelled));
    state.capture(Failure::Assistant(RunFailure::Cancelled));
    state.capture(Failure::Synthesis(
        "kokoro",
        InferenceDevice::Cuda,
        &anyhow::anyhow!("CUDA SECRET"),
    ));
    let (report, _, _) = state.next_report().unwrap();
    assert_eq!(report.kind, "synthesis_failed");
    assert_eq!(report.fields["device"], "cuda");
    assert_eq!(report.reason, "device_error");
    assert!(state.next_report().is_none());
}

#[tokio::test]
async fn named_error_log_and_exception_share_one_classified_failure() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = PostHogConfig {
        host: format!("http://{}", listener.local_addr().unwrap()),
        ..config()
    };
    let state = Arc::new(TelemetryState::new(false, false, Some(config), &prefs()));
    let worker = tokio::spawn(run(state.clone(), http_client().unwrap()));
    let error = anyhow::anyhow!("SECRET").context(Fault {
        exit_code: Some(-1073741515),
        ..Fault::new("worker", "exited")
    });
    state.capture(Failure::Load("kokoro", InferenceDevice::Cuda, &error));
    let mut events = Vec::new();
    let mut ids = std::collections::HashSet::new();
    for _ in 0..3 {
        let (headers, body) = timeout(Duration::from_secs(3), receive(&listener))
            .await
            .unwrap()
            .unwrap();
        assert!(!String::from_utf8_lossy(&body).contains("SECRET"));
        if headers.starts_with("post /capture/ ") {
            let payload: Value = serde_json::from_slice(&body).unwrap();
            let props = &payload["properties"];
            assert_eq!(props["worker_exit_code"], -1073741515);
            assert_eq!(props["stage"], "worker");
            assert_eq!(props["reason"], "exited");
            if payload["event"] == "engine_load_failed" {
                assert_eq!(props["error_code"], "exited");
            }
            events.push(payload["event"].as_str().unwrap().to_owned());
            ids.insert(props["report_id"].as_str().unwrap().to_owned());
        } else {
            let msg = ExportLogsServiceRequest::decode(&body[..]).unwrap();
            let attrs = &msg.resource_logs[0].scope_logs[0].log_records[0].attributes;
            let id = attrs.iter().find(|a| a.key == "report_id").unwrap();
            let Some(Attr::StringValue(id)) = &id.value.as_ref().unwrap().value else {
                panic!()
            };
            ids.insert(id.clone());
        }
    }
    events.sort();
    assert_eq!(events, ["$exception", "engine_load_failed"]);
    assert_eq!(ids.len(), 1);
    assert!(state.pop_next().is_none());
    worker.abort();
}

#[test]
fn panic_receipts_are_bounded_nonblocking_and_tolerate_an_unwritable_directory() {
    let dir = tempfile::tempdir().unwrap();
    let mut state = TelemetryState::new(false, false, Some(config()), &prefs());
    state.recover_panics(dir.path());
    {
        let _busy = state.inner.lock().unwrap();
        state.save_panic(99);
    }
    std::thread::scope(|scope| {
        for n in 1..=12 {
            let state = &state;
            scope.spawn(move || state.save_panic(n));
        }
    });
    for _ in 0..12 {
        state.save_panic(42);
    }
    state.recover_panics(dir.path());
    let recovered: Vec<_> = std::iter::from_fn(|| state.next_report()).collect();
    assert_eq!(recovered.len(), 8);
    assert!(
        recovered
            .iter()
            .all(|(r, _, _)| r.fields["code_line"] != 99)
    );
    let file = dir.path().join("not-a-directory");
    std::fs::write(&file, b"unchanged").unwrap();
    state.recover_panics(&file);
    state.save_panic(1);
    state.recover_panics(&file);
    assert!(state.next_report().is_none());
    assert_eq!(std::fs::read(file).unwrap(), b"unchanged");
}

#[test]
fn named_terminal_failures_have_distinct_codes_and_exclude_raw_messages() {
    let fault = anyhow::anyhow!("SECRET").context(Fault::new("synthesis", "output_failed"));
    for (failure, kind, reason) in [
        (
            Failure::Assistant(RunFailure::Timeout),
            "assistant_run_failed",
            "timeout",
        ),
        (
            Failure::Analysis(RunFailure::StorageFailed),
            "chapter_analysis_failed",
            "storage_failed",
        ),
        (
            Failure::Synthesis("kokoro", InferenceDevice::Cuda, &fault),
            "synthesis_failed",
            "output_failed",
        ),
        (
            Failure::Model {
                backend: "kokoro",
                endpoint: None,
                error: PrepareFailure::Disk,
                fallback_from: None,
            },
            "model_prepare_failed",
            "disk",
        ),
    ] {
        let report = failure.project().unwrap();
        assert!(report.signal == Signal::NamedError);
        assert_eq!(report.kind, kind);
        assert_eq!(report.reason, reason);
        assert!(
            !Value::Object(report.attributes())
                .to_string()
                .contains("SECRET")
        );
    }
}

#[test]
fn model_failure_names_the_source_actually_tried_and_whence_it_fell_back() {
    let unselected = Failure::Model {
        backend: "kokoro",
        endpoint: None,
        error: PrepareFailure::Network,
        fallback_from: None,
    }
    .project()
    .unwrap();
    assert_eq!(unselected.fields["endpoint_type"], json!("unselected"));
    let report = Failure::Model {
        backend: "kokoro",
        endpoint: Some("https://huggingface.co"),
        error: PrepareFailure::Network,
        fallback_from: Some("mirror"),
    }
    .project()
    .unwrap();
    let fields = report.attributes();
    assert_eq!(fields.get("endpoint_type"), Some(&json!("official")));
    assert_eq!(fields.get("fallback_from"), Some(&json!("mirror")));
    assert_eq!(report.reason, "network");

    // Without a switch there is no key at all, so existing groupings stay unchanged.
    let plain = Failure::Model {
        backend: "kokoro",
        endpoint: Some("https://hf-mirror.com"),
        error: PrepareFailure::RateLimited,
        fallback_from: None,
    }
    .project()
    .unwrap();
    let fields = plain.attributes();
    assert_eq!(fields.get("endpoint_type"), Some(&json!("mirror")));
    assert!(!fields.contains_key("fallback_from"));
    assert_eq!(plain.reason, "ratelimited");
}

#[test]
fn playback_reports_once_per_load_across_protocol_retries_and_webview() {
    let state = TelemetryState::new(false, false, Some(config()), &prefs());
    let id = Uuid::new_v4();
    let failed = |id: Uuid| {
        let fault: FrontendFault = serde_json::from_value(json!({
            "kind":"webview", "category":"playback_error", "error_type":"Error",
            "route":"/", "frames":[], "playback_id":id.to_string()
        }))
        .unwrap();
        fault.record(&state);
    };
    let protocol = || {
        state.report_once(
            Report::failure("audio_protocol_failed", "audio", "read_failed"),
            Some(id),
        )
    };
    protocol();
    assert_eq!(state.next_report().unwrap().0.kind, "audio_protocol_failed");
    protocol();
    failed(id);
    assert!(state.next_report().is_none());
    let retry = Uuid::new_v4();
    failed(retry);
    let report = state.next_report().unwrap().0;
    assert_eq!(report.kind, "frontend_error");
    assert!(
        !json!(report.attributes())
            .to_string()
            .contains(&retry.to_string())
    );
    state.sync(&TelemetryPreferences::default());
    state.sync(&prefs());
    failed(id);
    assert!(state.next_report().is_some());
}

#[test]
fn paths_containing_cancel_or_room_do_not_suppress_or_reclassify_engine_failures() {
    let failure = anyhow::anyhow!("cannot open /private/cancel/bedroom.wav");
    let report = Failure::Synthesis("kokoro", InferenceDevice::Cuda, &failure)
        .project()
        .unwrap();
    assert_eq!(report.reason, "synthesis_error");
    assert!(!json!(report.attributes()).to_string().contains("private"));
}

#[test]
fn ipc_validates_registered_names_and_finite_reasons_before_local_logging() {
    let state = TelemetryState::new(false, false, Some(config()), &prefs());
    let (_guard, bytes) = crate::logging::capture();
    for command in [
        "SECRET/path",
        "frontend_log",
        "local_project_import",
        "chapter-audio-update",
    ] {
        let fault: FrontendFault = serde_json::from_value(json!({
            "kind":"ipc", "command": command, "reason":"storage"
        }))
        .unwrap();
        fault.record(&state);
    }
    let output = String::from_utf8(bytes.lock().unwrap().clone()).unwrap();
    assert!(output.contains("local_project_import"));
    assert!(!output.contains("SECRET"));
    let (report, _, _) = state.next_report().unwrap();
    assert_eq!(report.kind, "ipc_failed");
    assert_eq!(report.stage, "local_project_import");
    assert_eq!(report.reason, "storage");
    let (subscription, _, _) = state.next_report().unwrap();
    assert_eq!(subscription.kind, "subscription_failed");
    assert_eq!(subscription.stage, "chapter-audio-update");
    assert!(state.next_report().is_none());
    for value in [
        json!({"kind":"ipc","command":"local_project_import","reason":"SECRET"}),
        json!({"kind":"ipc","command":"local_project_import","reason":"storage","message":"SECRET"}),
    ] {
        assert!(serde_json::from_value::<FrontendFault>(value).is_err());
    }
}

#[tokio::test]
async fn webview_delivers_one_correlated_pair_and_preserves_only_bundle_frames() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = PostHogConfig {
        host: format!("http://{}", listener.local_addr().unwrap()),
        ..config()
    };
    let state = Arc::new(TelemetryState::new(
        false,
        false,
        Some(config.clone()),
        &prefs(),
    ));
    let chunk = Uuid::new_v4().to_string();
    let fault = || {
        serde_json::from_value::<FrontendFault>(json!({
        "kind":"webview","category":"route_error","error_type":"TypeError","route":"/project/SECRET",
        "stack":"<app>:2:3\nSECRET","frames":[
            {"filename":"/SECRET/file.js","lineno":4,"colno":5,"chunk_id":"SECRET"},
            {"filename":"SECRET.js","lineno":4,"colno":5,"chunk_id":chunk}
        ]
    })).unwrap()
    };
    fault().record(&state);
    let (report, owner, _) = state.next_report().unwrap();
    assert!(state.next_report().is_none());
    let worker = tokio::spawn(async move {
        report
            .send(&http_client().unwrap(), &config, &owner, true)
            .await;
    });
    let mut log_id = None;
    let mut capture_id = None;
    for _ in 0..2 {
        let (headers, body) = timeout(Duration::from_secs(4), receive(&listener))
            .await
            .unwrap()
            .unwrap();
        assert!(!String::from_utf8_lossy(&body).contains("SECRET"));
        if headers.starts_with("post /capture/ ") {
            let payload: Value = serde_json::from_slice(&body).unwrap();
            let props = &payload["properties"];
            assert_eq!(payload["event"], "$exception");
            assert_eq!(props["is_internal"], true);
            assert_eq!(props["source"], "web_frontend");
            assert_eq!(props["$process_person_profile"], false);
            assert!(props.get("$exception_fingerprint").is_none());
            let exception = &props["$exception_list"][0];
            assert_eq!(exception["type"], "TypeError");
            assert_eq!(exception["mechanism"]["handled"], true);
            let frames = exception["stacktrace"]["frames"].as_array().unwrap();
            assert_eq!(frames.len(), 1);
            assert_eq!(frames[0]["chunk_id"], chunk);
            assert_eq!(frames[0]["filename"], "bundle.js");
            capture_id = props["report_id"].as_str().map(str::to_owned);
        } else {
            let msg = ExportLogsServiceRequest::decode(&body[..]).unwrap();
            let record = &msg.resource_logs[0].scope_logs[0].log_records[0];
            assert_eq!(record.severity_text, "ERROR");
            assert!(
                record
                    .attributes
                    .iter()
                    .any(|attr| attr.key == "is_internal"
                        && attr.value.as_ref().unwrap().value == Some(Attr::BoolValue(true)))
            );
            for attr in &record.attributes {
                if attr.key == "report_id"
                    && let Some(Attr::StringValue(id)) = &attr.value.as_ref().unwrap().value
                {
                    log_id = Some(id.clone());
                }
            }
        }
    }
    timeout(Duration::from_secs(2), worker)
        .await
        .unwrap()
        .unwrap();
    assert!(capture_id.is_some());
    assert_eq!(capture_id, log_id);
    state.sync(&TelemetryPreferences {
        error_reporting_enabled: false,
        ..prefs()
    });
    fault().record(&state);
    assert!(state.next_report().is_none());
}

#[test]
fn audition_diagnostics_expose_only_backend_device_and_phase() {
    let report = Failure::Audition(
        "omnivoice",
        InferenceDevice::Cuda,
        "reference",
        "private sample path",
    )
    .project()
    .unwrap();
    let fields = report.attributes();
    assert_eq!(fields["fault"], "voice_audition_failed");
    assert_eq!(fields["stage"], "reference");
    assert_eq!(fields["device"], "cuda");
    assert_eq!(fields["backend"], "omnivoice");
    assert!(!serde_json::to_string(&fields).unwrap().contains("private"));
    assert!(
        Failure::Audition("omnivoice", InferenceDevice::Cuda, "load", "cancelled")
            .project()
            .is_none()
    );
}
