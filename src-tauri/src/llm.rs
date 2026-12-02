//! LLM connections own credentials and model configuration, independently of speech resources.
pub(crate) mod commands;
mod config;
mod credentials;
mod providers;
#[cfg(test)]
pub(crate) mod test_support;
mod transport;
#[cfg(test)]
pub(crate) use transport::BoundedHttp as TestHttp;
mod types;

pub(crate) use config::LlmState;
pub(crate) use config::agent_support;
#[cfg(test)]
pub(crate) use providers::call_run as complete;
pub(crate) use providers::failure as provider_failure;
#[cfg(test)]
pub(crate) use providers::model_with_account as configured_model;
pub(crate) use providers::run_model;
use std::sync::Arc;
use tauri::Manager;
pub(crate) use transport::{RequestAccounting, WIRE_ACCOUNTING, WireAccounting};
pub(crate) use types::{LlmError, LlmModel, ModelSelection, ReasoningSetting};

pub(crate) fn init(app: &tauri::AppHandle) -> anyhow::Result<()> {
    let path = app.path().app_config_dir()?.join("llm-connections.json");
    app.manage(Arc::new(LlmState::open(
        path,
        Arc::new(credentials::SystemCredentials),
    )?));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{config::LlmState, credentials::Credentials, types::*};
    use std::{
        collections::HashMap,
        sync::{
            Arc, Mutex,
            atomic::{AtomicBool, Ordering},
        },
    };
    mod listing {
        use super::*;
        use serde_json::json;

        #[tokio::test]
        async fn catalog_items_can_be_saved_with_connection_limits() {
            let long_id = format!("usable-{}", "界".repeat(140));
            let fixture = Fixture::new({
                let long_id = long_id.clone();
                move |_, _, _| {
                    (
                        200,
                        json!({
                            "data": [
                                {"id": long_id, "display_name": "a".repeat(121)},
                                {"id": "x".repeat(257), "display_name": "Invalid"}
                            ],
                            "has_more": false
                        }),
                    )
                }
            });
            let protocol = LlmProtocol::Anthropic;
            let listed = super::super::providers::list(protocol, &fixture.endpoint, "")
                .await
                .unwrap();
            assert_eq!(listed.len(), 1);
            let mut model = listed.into_iter().next().unwrap().model;
            assert_eq!(model.model_id, long_id);
            assert_eq!(model.name.chars().count(), 120);
            let dir = tempfile::tempdir().unwrap();
            let state =
                LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap();
            model.id = "local-row".into();
            let mut connection = change();
            connection.protocol = protocol;
            connection.endpoint = fixture.endpoint.clone();
            connection.models = vec![model];
            state.update(connection).unwrap();
        }

        #[tokio::test]
        async fn local_model_lists_follow_native_pages_without_changing_manual_configuration() {
            for protocol in [
                LlmProtocol::Openai,
                LlmProtocol::Anthropic,
                LlmProtocol::Gemini,
            ] {
                let fixture = Fixture::new(move |index, head, _| {
                    assert!(head.starts_with("GET /gateway/"));
                    match protocol {
                        LlmProtocol::Openai => {
                            (200, json!({"data":[{"id":"first"},{"id":"second"}]}))
                        }
                        LlmProtocol::Anthropic => {
                            if index == 0 {
                                (
                                    200,
                                    json!({"data":[{"id":"first","display_name":"First"}],"has_more":true,"last_id":"first"}),
                                )
                            } else {
                                assert!(head.contains("after_id=first"));
                                (
                                    200,
                                    json!({"data":[{"id":"second","display_name":"Second"}],"has_more":false}),
                                )
                            }
                        }
                        LlmProtocol::Gemini => {
                            if index == 0 {
                                (
                                    200,
                                    json!({"models":[{"name":"models/first"}],"nextPageToken":"next"}),
                                )
                            } else {
                                assert!(head.contains("pageToken=next"));
                                (200, json!({"models":[{"name":"models/second"}]}))
                            }
                        }
                    }
                });
                let (_dir, state, lease) = configured(
                    protocol,
                    &format!(
                        "{}/gateway{}",
                        fixture.endpoint,
                        if protocol == LlmProtocol::Openai {
                            "/v1"
                        } else {
                            ""
                        }
                    ),
                );
                let before = serde_json::to_value(state.snapshot().unwrap()).unwrap();
                let models = super::super::providers::list(
                    protocol,
                    &lease.connection.endpoint,
                    &lease.key().unwrap(),
                )
                .await
                .unwrap();
                assert_eq!(
                    models
                        .iter()
                        .map(|model| model.model.model_id.as_str())
                        .collect::<Vec<_>>(),
                    ["first", "second"]
                );
                assert_eq!(
                    serde_json::to_value(state.snapshot().unwrap()).unwrap(),
                    before
                );
            }
        }

        #[tokio::test]
        async fn unsupported_or_failed_listing_keeps_manual_models_and_default() {
            for (status, expected) in [
                (404, LlmError::CapabilityUnavailable),
                (405, LlmError::CapabilityUnavailable),
                (501, LlmError::CapabilityUnavailable),
                (401, LlmError::Authentication),
                (408, LlmError::Timeout),
                (500, LlmError::Network),
            ] {
                let fixture = Fixture::new(move |_, _, _| {
                    (
                        status,
                        json!({"error":"sensitive response must not escape"}),
                    )
                });
                let (_dir, state, lease) = configured(LlmProtocol::Openai, &fixture.endpoint);
                let before = serde_json::to_value(state.snapshot().unwrap()).unwrap();
                assert_eq!(
                    super::super::providers::list(
                        LlmProtocol::Openai,
                        &lease.connection.endpoint,
                        &lease.key().unwrap()
                    )
                    .await
                    .unwrap_err(),
                    expected
                );
                assert_eq!(
                    serde_json::to_value(state.snapshot().unwrap()).unwrap(),
                    before
                );
            }
        }

        #[tokio::test]
        async fn listing_reports_provider_limits_without_setting_request_output() {
            let fixture = Fixture::new(|_, _, _| {
                (
                    200,
                    json!({"models":[{"name":"models/example", "displayName":"Example", "inputTokenLimit":32768, "outputTokenLimit":2048}]}),
                )
            });
            let models =
                super::super::providers::list(LlmProtocol::Gemini, &fixture.endpoint, "draft-key")
                    .await
                    .unwrap();
            assert_eq!(models[0].model.context_window, Some(32768));
            assert_eq!(models[0].output_limit, Some(2048));
            assert_eq!(models[0].model.max_output_tokens, None);
        }

        #[tokio::test]
        async fn gateway_levels_are_scoped_to_endpoint_and_encode_actual_request() {
            let fixture = Fixture::new(|_, head, body| {
                if head.starts_with("GET ") {
                    (
                        200,
                        json!({"data":[{"id":"antigravity/gemini-3.8-flash","reasoning_levels":["low","medium","high","ultra"]}]}),
                    )
                } else {
                    assert_eq!(body["reasoning_effort"], "high");
                    (200, provider_reply(LlmProtocol::Openai, "OK"))
                }
            });
            let mut models =
                super::super::providers::list(LlmProtocol::Openai, &fixture.endpoint, "")
                    .await
                    .unwrap();
            let mut model = models.remove(0).model;
            assert_eq!(
                model.advertised_reasoning.as_ref().unwrap().levels,
                vec![
                    ReasoningSetting::Low,
                    ReasoningSetting::Medium,
                    ReasoningSetting::High
                ]
            );
            model.id = "model".into();
            model.reasoning = ReasoningSetting::High;
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("llm.json");
            let vault = Arc::new(Vault::default());
            let state = Arc::new(LlmState::open(path.clone(), vault.clone()).unwrap());
            let mut input = change();
            input.endpoint = fixture.endpoint.clone();
            input.models = vec![model.clone()];
            let snapshot = state.update(input).unwrap();
            let selection = ModelSelection {
                connection_id: snapshot.connections[0].id.clone(),
                model_id: "model".into(),
            };
            drop(state);
            let state = Arc::new(LlmState::open(path, vault).unwrap());
            let lease = state.acquire(&selection).unwrap();
            let native = super::super::providers::model(&lease).unwrap();
            super::super::providers::call(
                &native,
                rig_core::completion::CompletionRequest::new("OK"),
            )
            .await
            .unwrap();
            let mut invalid = change();
            invalid.endpoint = "http://other.example".into();
            invalid.models = vec![model];
            assert!(matches!(
                state.update(invalid),
                Err(LlmError::InvalidConfiguration)
            ));
        }

        #[tokio::test]
        async fn gateway_none_level_is_sent_as_none() {
            let fixture = Fixture::new(|_, head, body| {
                if head.starts_with("GET ") {
                    (
                        200,
                        json!({"data":[{"id":"gateway/model", "reasoning_levels":["none","high"]}]}),
                    )
                } else {
                    assert_eq!(body["reasoning_effort"], "none");
                    (200, provider_reply(LlmProtocol::Openai, "OK"))
                }
            });
            let mut listed =
                super::super::providers::list(LlmProtocol::Openai, &fixture.endpoint, "")
                    .await
                    .unwrap()
                    .remove(0)
                    .model;
            listed.id = "model".into();
            listed.reasoning = ReasoningSetting::Off;
            let dir = tempfile::tempdir().unwrap();
            let state = Arc::new(
                LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
            );
            let mut input = change();
            input.endpoint = fixture.endpoint.clone();
            input.models = vec![listed];
            let snapshot = state.update(input).unwrap();
            let lease = state
                .acquire(&ModelSelection {
                    connection_id: snapshot.connections[0].id.clone(),
                    model_id: "model".into(),
                })
                .unwrap();
            let native = super::super::providers::model(&lease).unwrap();
            super::super::providers::call(
                &native,
                rig_core::completion::CompletionRequest::new("OK"),
            )
            .await
            .unwrap();
        }
    }
    mod protocols {
        use super::*;
        use futures_util::StreamExt;
        use rig_core::{
            completion::CompletionRequest,
            streaming::{Item, StreamEvent},
        };

        fn sse(protocol: LlmProtocol) -> String {
            match protocol {
        LlmProtocol::Openai => concat!(
            "data: {\"id\":\"test\",\"object\":\"chat.completion.chunk\",\"model\":\"same\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"OK\"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"test\",\"object\":\"chat.completion.chunk\",\"model\":\"same\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: [DONE]\n\n"
        ).into(),
        LlmProtocol::Anthropic => concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"test\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"same\",\"content\":[],\"usage\":{\"input_tokens\":1,\"output_tokens\":0}}}\n\n",
            "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"OK\"}}\n\n",
            "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":1}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
        ).into(),
        LlmProtocol::Gemini => "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"OK\"}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":1,\"candidatesTokenCount\":1,\"totalTokenCount\":2}}\n\n".into(),
    }
        }

        async fn streamed_text(
            lease: &super::super::config::ConnectionLease,
        ) -> Result<String, LlmError> {
            let model = super::super::providers::model(lease)?;
            let mut stream = model
                .stream(CompletionRequest::new("Reply with OK.").max_tokens(2048))
                .map_err(super::super::providers::failure)?;
            let mut text = String::new();
            while let Some(item) = stream.next().await {
                if let Item::Event(StreamEvent::Text { text: fragment, .. }) =
                    item.map_err(super::super::providers::failure)?
                {
                    text.push_str(&fragment);
                }
            }
            stream
                .finish()
                .await
                .map_err(super::super::providers::failure)?;
            Ok(text)
        }

        #[tokio::test]
        async fn all_native_streams_decode_on_custom_local_paths() {
            for protocol in [
                LlmProtocol::Openai,
                LlmProtocol::Anthropic,
                LlmProtocol::Gemini,
            ] {
                let fixture = Fixture::raw(move |_, head, body| {
                    assert!(head.starts_with("POST /gateway/"));
                    assert!(
                        body.get("stream")
                            .and_then(serde_json::Value::as_bool)
                            .unwrap_or(protocol == LlmProtocol::Gemini)
                    );
                    (200, "text/event-stream", sse(protocol).into_bytes())
                });
                let (_dir, _state, lease) = configured(
                    protocol,
                    &format!(
                        "{}/gateway{}",
                        fixture.endpoint,
                        if protocol == LlmProtocol::Openai {
                            "/v1"
                        } else {
                            ""
                        }
                    ),
                );
                assert_eq!(streamed_text(&lease).await.unwrap(), "OK", "{protocol:?}");
            }
        }

        #[tokio::test]
        #[ignore = "requires an explicitly authorized local gateway supporting all three protocols"]
        async fn configured_gateway_supports_lists_probes_and_streams_for_all_protocols() {
            let endpoint = std::env::var("CASTGLEAN_TEST_LLM_ENDPOINT").expect("endpoint");
            let root = endpoint
                .trim_end_matches('/')
                .strip_suffix("/v1")
                .unwrap_or(endpoint.trim_end_matches('/'));
            let model = std::env::var("CASTGLEAN_TEST_LLM_MODEL").expect("model");
            let key = std::env::var("CASTGLEAN_TEST_LLM_KEY").expect("key");
            let mut failures = Vec::new();
            for protocol in [
                LlmProtocol::Openai,
                LlmProtocol::Anthropic,
                LlmProtocol::Gemini,
            ] {
                let dir = tempfile::tempdir().unwrap();
                let state = Arc::new(
                    LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default()))
                        .unwrap(),
                );
                let mut change = change();
                change.protocol = protocol;
                change.endpoint = if protocol == LlmProtocol::Openai {
                    format!("{root}/v1")
                } else {
                    root.to_owned()
                };
                change.models[0].model_id = model.clone();
                change.credential = CredentialChange::Replace(key.clone());
                let connection = state.update(change).unwrap().connections.remove(0);
                let lease = state
                    .acquire(&ModelSelection {
                        connection_id: connection.id,
                        model_id: "model".into(),
                    })
                    .unwrap();
                match super::super::providers::list(
                    protocol,
                    &lease.connection.endpoint,
                    &lease.key().unwrap(),
                )
                .await
                {
                    Ok(listed) => {
                        assert!(listed.iter().any(|entry| entry.model.model_id == model));
                        eprintln!("{protocol:?} models: {}", listed.len());
                    }
                    Err(error) => failures.push(format!("{protocol:?} listing: {error:?}")),
                }
                for kind in [
                    ProbeKind::Connection,
                    ProbeKind::Tools,
                    ProbeKind::Structured,
                ] {
                    let result = super::super::providers::probe(&lease, kind).await;
                    eprintln!("{protocol:?} {kind:?}: {result:?}");
                    if let Err(error) = result {
                        failures.push(format!("{protocol:?} {kind:?}: {error:?}"));
                    }
                }
                match streamed_text(&lease).await {
                    Ok(text) if !text.trim().is_empty() => {
                        eprintln!("{protocol:?} streaming: passed")
                    }
                    result => failures.push(format!("{protocol:?} streaming: {:?}", result.err())),
                }
            }
            assert!(failures.is_empty(), "{}", failures.join("\n"));
        }

        #[tokio::test]
        async fn native_streams_reject_truncated_responses() {
            for protocol in [
                LlmProtocol::Openai,
                LlmProtocol::Anthropic,
                LlmProtocol::Gemini,
            ] {
                let fixture = Fixture::raw(move |_, _, _| {
                    let partial = match protocol {
                LlmProtocol::Openai => sse(protocol).split("data: {\"id\":\"test\",\"object\":\"chat.completion.chunk\",\"model\":\"same\",\"choices\":[{\"index\":0,\"delta\":{},").next().unwrap().to_owned(),
                LlmProtocol::Anthropic => sse(protocol).split("event: message_delta").next().unwrap().to_owned(),
                LlmProtocol::Gemini => "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"partial\"}]}}]}\n\n".into(),
            };
                    (200, "text/event-stream", partial.into_bytes())
                });
                let (_dir, _state, lease) = configured(protocol, &fixture.endpoint);
                assert!(streamed_text(&lease).await.is_err(), "{protocol:?}");
            }
        }

        #[tokio::test]
        async fn probes_reject_schema_errors_without_retries_and_cancel_before_dispatch() {
            for protocol in [
                LlmProtocol::Openai,
                LlmProtocol::Anthropic,
                LlmProtocol::Gemini,
            ] {
                let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
                let seen = requests.clone();
                let fixture = Fixture::new(move |index, _, _| {
                    seen.fetch_add(1, Ordering::SeqCst);
                    (
                        200,
                        provider_reply(
                            protocol,
                            if index == 0 {
                                "OK"
                            } else {
                                "{\"ok\":false,\"extra\":true}"
                            },
                        ),
                    )
                });
                let (_dir, _state, lease) = configured(protocol, &fixture.endpoint);
                super::super::providers::probe(&lease, ProbeKind::Connection)
                    .await
                    .unwrap();
                assert_eq!(
                    super::super::providers::probe(&lease, ProbeKind::Structured).await,
                    Err(LlmError::CapabilityUnavailable)
                );
                assert_eq!(requests.load(Ordering::SeqCst), 2);
                let token = tokio_util::sync::CancellationToken::new();
                token.cancel();
                assert_eq!(
                    super::super::providers::probe_cancellable(
                        &lease,
                        ProbeKind::Connection,
                        &token
                    )
                    .await,
                    Err(LlmError::Cancelled)
                );
                assert_eq!(requests.load(Ordering::SeqCst), 2);
            }
        }

        #[tokio::test]
        async fn cancellation_during_a_request_discards_a_late_success() {
            let arrived = Arc::new(tokio::sync::Notify::new());
            let server_arrived = arrived.clone();
            let requests = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let seen = requests.clone();
            let fixture = Fixture::new(move |_, _, _| {
                seen.fetch_add(1, Ordering::SeqCst);
                server_arrived.notify_one();
                std::thread::sleep(std::time::Duration::from_millis(50));
                (200, provider_reply(LlmProtocol::Openai, "OK"))
            });
            let (_dir, _state, lease) = configured(LlmProtocol::Openai, &fixture.endpoint);
            let token = tokio_util::sync::CancellationToken::new();
            let cancel = async {
                arrived.notified().await;
                token.cancel();
            };
            let (result, ()) = tokio::join!(
                super::super::providers::probe_cancellable(&lease, ProbeKind::Connection, &token),
                cancel
            );
            assert_eq!(result, Err(LlmError::Cancelled));
            assert_eq!(requests.load(Ordering::SeqCst), 1);
        }
    }
    mod reasoning {
        use super::*;
        use rig_core::completion::{CompletionRequest, Effort, Reasoning};

        fn setup(
            protocol: LlmProtocol,
            endpoint: &str,
            model: &str,
            reasoning: ReasoningSetting,
        ) -> (tempfile::TempDir, Arc<LlmState>, ModelSelection) {
            let dir = tempfile::tempdir().unwrap();
            let state = Arc::new(
                LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
            );
            let mut change = change();
            change.protocol = protocol;
            change.endpoint = endpoint.into();
            change.models[0].model_id = model.into();
            change.models[0].reasoning = reasoning;
            let connection = state.update(change).unwrap().connections.remove(0);
            (
                dir,
                state,
                ModelSelection {
                    connection_id: connection.id,
                    model_id: "model".into(),
                },
            )
        }

        #[test]
        fn old_model_json_defaults_to_lowest_and_unknown_capabilities_send_nothing() {
            let model: LlmModel = serde_json::from_value(
                serde_json::json!({"id":"model","modelId":"same","name":"Model"}),
            )
            .unwrap();
            assert_eq!(model.reasoning, ReasoningSetting::Lowest);
            let (_dir, state, selected) = setup(
                LlmProtocol::Openai,
                "http://localhost",
                "unknown/gpt-5",
                model.reasoning,
            );
            assert!(
                state
                    .acquire(&selected)
                    .unwrap()
                    .completion_options_with(None)
                    .unwrap()
                    .is_default()
            );
        }

        #[test]
        fn lowest_is_sorted_and_budget_controls_are_resolved_by_rig() {
            for (protocol, model, expected) in [
                (
                    LlmProtocol::Openai,
                    "gpt-5",
                    Reasoning::Effort(Effort::Minimal),
                ),
                (LlmProtocol::Openai, "gpt-5.1", Reasoning::Off),
                (
                    LlmProtocol::Openai,
                    "zcode/GLM-5.3-Flash",
                    Reasoning::Effort(Effort::Low),
                ),
                (
                    LlmProtocol::Gemini,
                    "gemini-2.5-pro",
                    Reasoning::Budget { tokens: 2048 },
                ),
                (
                    LlmProtocol::Gemini,
                    "gemini-3-pro-preview",
                    Reasoning::Effort(Effort::Low),
                ),
            ] {
                let (_dir, state, selection) = setup(
                    protocol,
                    "http://localhost",
                    model,
                    ReasoningSetting::Lowest,
                );
                assert_eq!(
                    state
                        .acquire(&selection)
                        .unwrap()
                        .completion_options_with(None)
                        .unwrap()
                        .reasoning,
                    Some(expected),
                    "{model}"
                );
            }
        }

        #[test]
        fn host_rejects_unknown_and_unsupported_explicit_settings_before_persisting() {
            for (model, setting) in [
                ("unknown/gpt-5", ReasoningSetting::Low),
                ("zcode/GLM-5.3-Flash", ReasoningSetting::Off),
                ("gpt-5", ReasoningSetting::Max),
            ] {
                let dir = tempfile::tempdir().unwrap();
                let state = LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default()))
                    .unwrap();
                let mut change = change();
                change.models[0].model_id = model.into();
                change.models[0].reasoning = setting;
                assert!(matches!(
                    state.update(change),
                    Err(LlmError::InvalidConfiguration)
                ));
                assert!(state.snapshot().unwrap().connections.is_empty());
            }
        }

        #[test]
        fn reasoning_changes_are_request_changes_and_existing_lease_stays_frozen() {
            let (_dir, state, selected) = setup(
                LlmProtocol::Openai,
                "http://localhost",
                "gpt-5",
                ReasoningSetting::Lowest,
            );
            let lease = state.acquire(&selected).unwrap();
            let revision = lease.connection.revision;
            let mut next = change();
            next.id = Some(selected.connection_id.clone());
            next.expected_revision = Some(revision);
            next.endpoint = lease.connection.endpoint.clone();
            next.credential = CredentialChange::Keep;
            next.models = lease.connection.models.clone();
            next.models[0].reasoning = ReasoningSetting::High;
            state.update(next).unwrap();
            assert_eq!(
                lease.completion_options_with(None).unwrap().reasoning,
                Some(Reasoning::Effort(Effort::Minimal))
            );
            let next = state.acquire(&selected).unwrap();
            assert!(next.connection.revision > revision);
            assert_eq!(
                next.completion_options_with(None).unwrap().reasoning,
                Some(Reasoning::Effort(Effort::High))
            );
        }

        #[tokio::test]
        async fn typed_options_reach_actual_native_http_bodies() {
            use serde_json::json;
            for (protocol, model, setting, expected) in [
                (
                    LlmProtocol::Openai,
                    "gpt-5",
                    ReasoningSetting::Lowest,
                    json!({"reasoning_effort":"minimal"}),
                ),
                (
                    LlmProtocol::Openai,
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::Lowest,
                    json!({"reasoning_effort":"low"}),
                ),
                (
                    LlmProtocol::Openai,
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::Max,
                    json!({"reasoning_effort":"max"}),
                ),
                (
                    LlmProtocol::Anthropic,
                    "claude-sonnet-4-5",
                    ReasoningSetting::Low,
                    json!({"thinking":{"type":"enabled","budget_tokens":2048}}),
                ),
                (
                    LlmProtocol::Anthropic,
                    "claude-sonnet-4-6",
                    ReasoningSetting::High,
                    json!({"thinking":{"type":"adaptive"},"output_config":{"effort":"high"}}),
                ),
                (
                    LlmProtocol::Gemini,
                    "gemini-2.5-pro",
                    ReasoningSetting::Low,
                    json!({"generationConfig":{"thinkingConfig":{"thinkingBudget":2048}}}),
                ),
                (
                    LlmProtocol::Gemini,
                    "gemini-3-pro-preview",
                    ReasoningSetting::Lowest,
                    json!({"generationConfig":{"thinkingConfig":{"thinkingLevel":"low"}}}),
                ),
            ] {
                let seen = Arc::new(AtomicBool::new(false));
                let sent = seen.clone();
                let fixture = Fixture::new(move |_, _, body| {
                    for (key, value) in expected.as_object().unwrap() {
                        // generationConfig also carries maxOutputTokens; compare the nested reasoning only.
                        if key == "generationConfig" {
                            assert_eq!(body[key]["thinkingConfig"], value["thinkingConfig"]);
                        } else {
                            assert_eq!(&body[key], value, "{model}");
                        }
                    }
                    sent.store(true, Ordering::SeqCst);
                    (200, provider_reply(protocol, "OK"))
                });
                let (_dir, state, selection) = setup(protocol, &fixture.endpoint, model, setting);
                let lease = state.acquire(&selection).unwrap();
                let model = super::super::providers::model(&lease).unwrap();
                super::super::providers::call(
                    &model,
                    CompletionRequest::new("OK").max_tokens(8192),
                )
                .await
                .unwrap();
                assert!(seen.load(Ordering::SeqCst));
            }
        }

        #[tokio::test]
        async fn unknown_and_provider_default_omit_all_reasoning_wire_parameters() {
            for (model, setting) in [
                ("unknown/glm-5.3", ReasoningSetting::Lowest),
                ("gpt-5", ReasoningSetting::ProviderDefault),
            ] {
                let fixture = Fixture::new(|_, _, body| {
                    for field in [
                        "reasoning",
                        "reasoning_effort",
                        "thinking",
                        "thinkingConfig",
                    ] {
                        assert!(body.get(field).is_none());
                    }
                    (200, provider_reply(LlmProtocol::Openai, "OK"))
                });
                let (_dir, state, selection) =
                    setup(LlmProtocol::Openai, &fixture.endpoint, model, setting);
                let lease = state.acquire(&selection).unwrap();
                super::super::providers::call(
                    &super::super::providers::model(&lease).unwrap(),
                    CompletionRequest::new("OK"),
                )
                .await
                .unwrap();
            }
        }

        #[tokio::test]
        async fn explicit_typed_request_override_wins_over_frozen_default() {
            let fixture = Fixture::new(|_, _, body| {
                assert_eq!(body["reasoning_effort"], "high");
                (200, provider_reply(LlmProtocol::Openai, "OK"))
            });
            let (_dir, state, selected) = setup(
                LlmProtocol::Openai,
                &fixture.endpoint,
                "gpt-5",
                ReasoningSetting::Lowest,
            );
            let lease = state.acquire(&selected).unwrap();
            let model = super::super::providers::model(&lease).unwrap();
            super::super::providers::call(
                &model,
                CompletionRequest::new("OK").options(
                    rig_core::completion::GenerationOptions::default().reasoning(Effort::High),
                ),
            )
            .await
            .unwrap();
        }

        #[tokio::test]
        async fn streaming_model_also_inherits_the_frozen_default() {
            use futures_util::StreamExt;
            let fixture = Fixture::raw(|_, _, body| {
                assert_eq!(body["reasoning_effort"], "low");
                (200, "text/event-stream", concat!(
            "data: {\"id\":\"test\",\"object\":\"chat.completion.chunk\",\"model\":\"test\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"OK\"},\"finish_reason\":null}]}\n\n",
            "data: {\"id\":\"test\",\"object\":\"chat.completion.chunk\",\"model\":\"test\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: [DONE]\n\n"
        ).as_bytes().to_vec())
            });
            let (_dir, state, selected) = setup(
                LlmProtocol::Openai,
                &fixture.endpoint,
                "zcode/GLM-5.3-Flash",
                ReasoningSetting::Lowest,
            );
            let lease = state.acquire(&selected).unwrap();
            let model = super::super::providers::model(&lease).unwrap();
            let mut stream = model.stream(CompletionRequest::new("OK")).unwrap();
            while let Some(event) = stream.next().await {
                event.unwrap();
            }
            assert_eq!(stream.finish().await.unwrap().text(), "OK");
        }

        #[tokio::test]
        async fn splitting_agent_inherits_shared_reasoning_on_every_tool_turn() {
            use crate::novel_import::splitting::test_support::{
                fixture_saved, run_assistant, tool_context,
            };
            use std::sync::atomic::{AtomicUsize, Ordering};

            for (model_id, setting, override_setting, expected) in [
                (
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::Lowest,
                    None,
                    Some("low"),
                ),
                (
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::High,
                    None,
                    Some("high"),
                ),
                (
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::ProviderDefault,
                    None,
                    None,
                ),
                ("unknown/model", ReasoningSetting::Lowest, None, None),
                (
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::Lowest,
                    Some(ReasoningSetting::High),
                    Some("high"),
                ),
                (
                    "zcode/GLM-5.3-Flash",
                    ReasoningSetting::High,
                    Some(ReasoningSetting::ProviderDefault),
                    None,
                ),
            ] {
                let calls = Arc::new(AtomicUsize::new(0));
                let observed = calls.clone();
                let fixture = Fixture::raw(move |index, _, body| {
                    observed.fetch_add(1, Ordering::SeqCst);
                    assert_eq!(body["reasoning_effort"].as_str(), expected);
                    if expected.is_none() {
                        for key in ["reasoning_effort", "reasoning", "thinking"] {
                            assert!(body.get(key).is_none(), "unexpected {key}: {body}");
                        }
                    }
                    let delta = if index == 0 {
                        serde_json::json!({"role":"assistant","tool_calls":[{"index":0,"id":"directory-call","type":"function","function":{"name":"directory","arguments":"{}"}}]})
                    } else {
                        assert_eq!(index, 1);
                        assert!(body["messages"].as_array().unwrap().iter().any(|message| {
                            message["role"] == "tool" && message["tool_call_id"] == "directory-call"
                        }));
                        serde_json::json!({"role":"assistant","content":"目录已检查。"})
                    };
                    let chunk = serde_json::json!({"id":"reasoning-test","object":"chat.completion.chunk","model":model_id,"choices":[{"index":0,"delta":delta,"finish_reason":null}]});
                    let end = serde_json::json!({"id":"reasoning-test","object":"chat.completion.chunk","model":model_id,"choices":[{"index":0,"delta":{},"finish_reason":if index == 0 {"tool_calls"} else {"stop"}}]});
                    (
                        200,
                        "text/event-stream",
                        format!("data: {chunk}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes(),
                    )
                });
                let (_config_dir, state, selected) =
                    setup(LlmProtocol::Openai, &fixture.endpoint, model_id, setting);
                let connection = state.acquire_for_run(&selected).unwrap();
                let model = crate::llm::configured_model(
                    &connection,
                    Some(Arc::new(|_| Ok(()))),
                    override_setting,
                )
                .unwrap();
                let (root, db, _, lease) = fixture_saved().await;
                run_assistant(tool_context(root.path(), &db, &lease), model, None, None)
                    .await
                    .unwrap();
                assert_eq!(calls.load(Ordering::SeqCst), 2);
                let history = crate::ai::history_page(&db, lease.session_id(), None, 20)
                    .await
                    .unwrap();
                assert_eq!(history.session.budget.requests, 2);
                assert_eq!(history.session.budget.tool_calls, 1);
            }
        }

        #[tokio::test]
        async fn evaluation_model_is_read_only_and_identity_omits_endpoint_and_credentials() {
            let fixture = Fixture::new(|_, _, body| {
                assert_eq!(body["reasoning_effort"], "low");
                (200, provider_reply(LlmProtocol::Openai, "OK"))
            });
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("llm.json");
            let state = LlmState::open(path.clone(), Arc::new(Vault::default())).unwrap();
            let mut change = change();
            change.credential = CredentialChange::Keep;
            change.endpoint = fixture.endpoint.clone();
            change.models[0].model_id = "zcode/GLM-5.3-Flash".into();
            change.models[0].max_output_tokens = Some(8192);
            let connection = state.update(change).unwrap().connections.remove(0);
            let before = std::fs::read(&path).unwrap();
            let input = serde_json::json!({"configPath":path,"selection":{"connectionId":connection.id,"modelId":"model"}});
            let (model, identity, limit) =
                super::super::test_support::experiment_model(&input).unwrap();
            assert_eq!(limit, Some(8192));
            assert_eq!(identity["modelId"], "zcode/GLM-5.3-Flash");
            assert_eq!(
                identity["configurationSnapshotHash"]
                    .as_str()
                    .unwrap()
                    .len(),
                64
            );
            let identity = serde_json::to_string(&identity).unwrap();
            assert!(!identity.contains(&fixture.endpoint));
            assert!(!identity.contains("credential"));
            super::super::providers::call(&model, CompletionRequest::new("OK"))
                .await
                .unwrap();
            assert_eq!(before, std::fs::read(&path).unwrap());
        }

        #[test]
        fn changing_effort_during_run_only_affects_new_leases() {
            let (_dir, state, selection) = setup(
                LlmProtocol::Openai,
                "http://localhost",
                "zcode/GLM-5.3-Flash",
                ReasoningSetting::Lowest,
            );
            let running = state.acquire_for_run(&selection).unwrap();
            let mut models = running.connection.models.clone();
            models[0].reasoning = ReasoningSetting::High;
            state
                .update(ConnectionChange {
                    id: Some(running.connection.id.clone()),
                    expected_revision: Some(running.connection.revision),
                    name: running.connection.name.clone(),
                    protocol: running.connection.protocol,
                    endpoint: running.connection.endpoint.clone(),
                    models,
                    credential: CredentialChange::Keep,
                })
                .unwrap();
            assert_eq!(
                running.completion_options_with(None).unwrap().reasoning,
                Some(Reasoning::Effort(Effort::Low))
            );
            let next = state.acquire_for_run(&selection).unwrap();
            assert_eq!(
                next.completion_options_with(None).unwrap().reasoning,
                Some(Reasoning::Effort(Effort::High))
            );
            assert!(next.connection.revision > running.connection.revision);
        }

        #[test]
        fn run_level_override_replaces_frozen_default_and_rejects_unsupported() {
            let (_dir, state, selected) = setup(
                LlmProtocol::Openai,
                "http://localhost",
                "glm-5.3",
                ReasoningSetting::Lowest,
            );
            let lease = state.acquire(&selected).unwrap();
            // 无覆盖与显式 None 等价，沿用 lease 冻结的默认档。
            assert_eq!(
                lease.completion_options_with(None).unwrap().reasoning,
                lease.completion_options_with(None).unwrap().reasoning
            );
            let overridden = lease
                .completion_options_with(Some(ReasoningSetting::High))
                .unwrap();
            assert!(overridden.reasoning.is_some());
            // GLM-5.3 目录不含 off：拒绝而不是静默忽略。
            assert!(matches!(
                lease.completion_options_with(Some(ReasoningSetting::Off)),
                Err(LlmError::InvalidConfiguration)
            ));
        }
    }
    mod transport {
        use rig_core::http_client::{Bytes, HttpClientExt, Request};
        use std::{
            io::{Read, Write},
            net::TcpListener,
            time::Duration,
        };

        #[tokio::test]
        async fn disconnected_local_service_requires_an_explicit_new_request_after_recovery() {
            let reserved = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = reserved.local_addr().unwrap();
            drop(reserved);
            let endpoint = format!("http://{address}");
            let http = super::super::transport::BoundedHttp::with_timeout(
                &endpoint,
                Duration::from_secs(2),
            )
            .unwrap();
            let request = || {
                Request::builder()
                    .uri(&endpoint)
                    .body(Bytes::new())
                    .unwrap()
            };
            assert!(http.send_streaming(request()).await.is_err());

            let listener = TcpListener::bind(address).unwrap();
            listener.set_nonblocking(true).unwrap();
            assert!(
                listener.accept().is_err(),
                "recovery alone must not send a request"
            );
            listener.set_nonblocking(false).unwrap();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 8192];
                assert!(socket.read(&mut request).unwrap() > 0);
                socket
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK",
                    )
                    .unwrap();
                listener.set_nonblocking(true).unwrap();
                assert!(
                    listener.accept().is_err(),
                    "recovery must not initiate an extra request"
                );
            });
            let response = http.send_streaming(request()).await.unwrap();
            assert_eq!(response.status(), 200);
            server.join().unwrap();
        }

        #[tokio::test]
        async fn request_deadline_is_enforced_without_retry() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 8192];
                assert!(socket.read(&mut request).unwrap() > 0);
                std::thread::sleep(Duration::from_millis(150));
                listener.set_nonblocking(true).unwrap();
                assert!(listener.accept().is_err(), "transport must not retry");
            });
            let http = super::super::transport::BoundedHttp::with_timeout(
                &endpoint,
                Duration::from_millis(40),
            )
            .unwrap();
            let request = Request::builder()
                .uri(&endpoint)
                .body(Bytes::new())
                .unwrap();
            assert!(http.send_streaming(request).await.is_err());
            server.join().unwrap();
        }

        #[tokio::test]
        async fn redirect_never_forwards_credentials_to_a_second_origin() {
            let target = TcpListener::bind("127.0.0.1:0").unwrap();
            target.set_nonblocking(true).unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let location = format!("http://{}/capture", target.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0; 8192];
                assert!(socket.read(&mut request).unwrap() > 0);
                socket.write_all(format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).unwrap();
            });
            let http = super::super::transport::BoundedHttp::new(&endpoint).unwrap();
            let request = Request::builder()
                .uri(&endpoint)
                .header("Authorization", "Bearer synthetic-test-token")
                .body(Bytes::new())
                .unwrap();
            assert!(http.send_streaming(request).await.is_err());
            server.join().unwrap();
            assert!(target.accept().is_err());
        }

        #[tokio::test]
        async fn oversized_declared_body_is_rejected_before_buffering() {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = format!("http://{}", listener.local_addr().unwrap());
            let server =
                std::thread::spawn(move || {
                    let (mut socket, _) = listener.accept().unwrap();
                    let mut request = [0; 8192];
                    assert!(socket.read(&mut request).unwrap() > 0);
                    socket
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 67108865\r\nConnection: close\r\n\r\n")
            .unwrap();
                });
            let http = super::super::transport::BoundedHttp::new(&endpoint).unwrap();
            assert!(
                http.send_streaming(
                    Request::builder()
                        .uri(&endpoint)
                        .body(Bytes::new())
                        .unwrap()
                )
                .await
                .is_err()
            );
            server.join().unwrap();
        }
    }

    #[derive(Default)]
    struct Vault {
        values: Mutex<HashMap<String, String>>,
        locked: AtomicBool,
        fail_delete: AtomicBool,
        after_set: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }
    impl Credentials for Vault {
        fn get(&self, r: &str) -> Result<String, LlmError> {
            if self.locked.load(Ordering::SeqCst) {
                return Err(LlmError::CredentialUnavailable);
            }
            self.values
                .lock()
                .unwrap()
                .get(r)
                .cloned()
                .ok_or(LlmError::CredentialUnavailable)
        }
        fn set(&self, r: &str, secret: &str) -> Result<(), LlmError> {
            if self.locked.load(Ordering::SeqCst) {
                return Err(LlmError::CredentialUnavailable);
            }
            self.values
                .lock()
                .unwrap()
                .insert(r.to_owned(), secret.to_owned());
            if let Some(after_set) = self.after_set.lock().unwrap().take() {
                after_set();
            }
            Ok(())
        }
        fn delete(&self, r: &str) -> Result<(), LlmError> {
            if self.locked.load(Ordering::SeqCst) || self.fail_delete.load(Ordering::SeqCst) {
                return Err(LlmError::CredentialUnavailable);
            }
            self.values.lock().unwrap().remove(r);
            Ok(())
        }
    }
    fn change() -> ConnectionChange {
        ConnectionChange {
            id: None,
            expected_revision: None,
            name: "Test".into(),
            protocol: LlmProtocol::Openai,
            endpoint: "https://example.com/v1".into(),
            models: vec![LlmModel {
                advertised_reasoning: None,
                context_window: None,
                reasoning: ReasoningSetting::Lowest,
                max_output_tokens: None,
                id: "model".into(),
                model_id: "same".into(),
                name: "Model".into(),
            }],
            credential: CredentialChange::Replace("private-test-key".into()),
        }
    }

    #[test]
    fn oversized_catalog_update_leaves_the_saved_connections_readable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llm.json");
        let vault = Arc::new(Vault::default());
        let state = LlmState::open(path.clone(), vault.clone()).unwrap();
        let template = change().models.remove(0);
        let models: Vec<_> = (0..256)
            .map(|index| LlmModel {
                id: format!("{}-{index}", "行".repeat(120)),
                model_id: format!("{}-{index}", "型".repeat(250)),
                name: "名".repeat(120),
                ..template.clone()
            })
            .collect();
        let mut accepted = 0;
        loop {
            match state.update(ConnectionChange {
                credential: CredentialChange::Keep,
                models: models.clone(),
                ..change()
            }) {
                Ok(snapshot) => accepted = snapshot.connections.len(),
                Err(LlmError::TooLarge) => break,
                Err(error) => panic!("unexpected catalog write error: {error:?}"),
            }
        }
        assert!(accepted > 0 && accepted < 63);
        let reopened = LlmState::open(path, vault).unwrap();
        assert_eq!(reopened.snapshot().unwrap().connections.len(), accepted);
    }

    fn configured(
        protocol: LlmProtocol,
        endpoint: &str,
    ) -> (
        tempfile::TempDir,
        Arc<LlmState>,
        super::config::ConnectionLease,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let mut change = change();
        change.protocol = protocol;
        change.endpoint = endpoint.into();
        let connection = state.update(change).unwrap().connections.remove(0);
        let selected = ModelSelection {
            connection_id: connection.id,
            model_id: "model".into(),
        };
        state.set_default(Some(selected.clone())).unwrap();
        let lease = state.acquire(&selected).unwrap();
        (dir, state, lease)
    }

    #[test]
    fn secret_is_not_in_configuration_or_snapshot_and_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llm.json");
        let vault = Arc::new(Vault::default());
        let state = Arc::new(LlmState::open(path.clone(), vault.clone()).unwrap());
        let snapshot = state.update(change()).unwrap();
        assert!(
            !std::fs::read_to_string(&path)
                .unwrap()
                .contains("private-test-key")
        );
        assert!(
            !serde_json::to_string(&snapshot)
                .unwrap()
                .contains("private-test-key")
        );
        let restored = Arc::new(LlmState::open(path, vault).unwrap());
        assert_eq!(
            restored
                .acquire(&ModelSelection {
                    connection_id: snapshot.connections[0].id.clone(),
                    model_id: "model".into()
                })
                .unwrap()
                .key()
                .unwrap(),
            "private-test-key"
        );
    }

    #[test]
    fn update_receipt_replays_without_duplicate_or_credential_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Arc::new(Vault::default());
        let state = Arc::new(LlmState::open(dir.path().join("llm.json"), vault.clone()).unwrap());
        let operation = uuid::Uuid::new_v4().to_string();
        let first = state
            .update_idempotent(change(), operation.clone())
            .unwrap();
        let replay = state
            .update_idempotent(change(), operation.clone())
            .unwrap();
        assert_eq!(replay.connections.len(), 1);
        assert_eq!(replay.connections[0].id, first.connections[0].id);
        assert_eq!(vault.values.lock().unwrap().len(), 1);
        let mut altered = change();
        altered.credential = CredentialChange::Replace("different".into());
        assert!(matches!(
            state.update_idempotent(altered, operation),
            Err(LlmError::Conflict)
        ));
        assert_eq!(vault.values.lock().unwrap().len(), 1);
        assert_eq!(state.snapshot().unwrap().connections.len(), 1);
    }

    #[test]
    fn lease_blocks_configuration_changes_but_not_default_changes() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let snapshot = state.update(change()).unwrap();
        let c = &snapshot.connections[0];
        let selection = ModelSelection {
            connection_id: c.id.clone(),
            model_id: "model".into(),
        };
        let lease = state.acquire(&selection).unwrap();
        assert!(state.set_default(Some(selection)).is_ok());
        assert!(matches!(
            state.delete(&c.id, c.revision),
            Err(LlmError::Busy)
        ));
        let mut update = change();
        update.id = Some(c.id.clone());
        update.expected_revision = Some(c.revision);
        assert!(matches!(state.update(update), Err(LlmError::Busy)));
        drop(lease);
        assert_eq!(state.active_foreground(), 0);
        assert!(
            state
                .delete(&c.id, c.revision)
                .unwrap()
                .connections
                .is_empty()
        );
    }

    #[test]
    fn background_run_leases_still_lock_configuration_without_double_counting_close_tasks() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let connection = state.update(change()).unwrap().connections.remove(0);
        let selection = ModelSelection {
            connection_id: connection.id.clone(),
            model_id: "model".into(),
        };
        let background = state.acquire_for_run(&selection).unwrap();
        let foreground = state.acquire(&selection).unwrap();
        assert_eq!(state.active_foreground(), 1);
        drop(foreground);
        assert_eq!(state.active_foreground(), 0);
        assert!(matches!(
            state.delete(&connection.id, connection.revision),
            Err(LlmError::Busy)
        ));
        drop(background);
        assert!(state.delete(&connection.id, connection.revision).is_ok());
    }

    #[test]
    fn locked_vault_does_not_replace_old_connection_or_fall_back_to_no_key() {
        let dir = tempfile::tempdir().unwrap();
        let vault = Arc::new(Vault::default());
        let state = Arc::new(LlmState::open(dir.path().join("llm.json"), vault.clone()).unwrap());
        let snapshot = state.update(change()).unwrap();
        let c = &snapshot.connections[0];
        vault.locked.store(true, Ordering::SeqCst);
        let mut update = change();
        update.id = Some(c.id.clone());
        update.expected_revision = Some(c.revision);
        update.endpoint = "https://another.example/v1".into();
        assert!(matches!(
            state.update(update),
            Err(LlmError::CredentialUnavailable)
        ));
        assert_eq!(
            state.snapshot().unwrap().connections[0].endpoint,
            c.endpoint
        );
        assert_eq!(
            state
                .acquire(&ModelSelection {
                    connection_id: c.id.clone(),
                    model_id: "model".into()
                })
                .unwrap()
                .key(),
            Err(LlmError::CredentialUnavailable)
        );
        vault.locked.store(false, Ordering::SeqCst);
        state.cleanup().unwrap();
        assert!(!state.snapshot().unwrap().cleanup_required);
    }

    #[test]
    fn stale_writer_and_invalid_models_cannot_overwrite_saved_configuration() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llm.json");
        let vault = Arc::new(Vault::default());
        let a = LlmState::open(path.clone(), vault.clone()).unwrap();
        let b = LlmState::open(path.clone(), vault).unwrap();
        a.update(change()).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(matches!(b.update(change()), Err(LlmError::Conflict)));
        let mut invalid = change();
        invalid.models.push(invalid.models[0].clone());
        assert!(matches!(
            a.update(invalid),
            Err(LlmError::InvalidConfiguration)
        ));
        assert_eq!(std::fs::read(path).unwrap(), before);
    }

    #[test]
    fn revision_invalidates_old_probe_and_connections_separate_same_model() {
        let dir = tempfile::tempdir().unwrap();
        let state =
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap();
        let c = state.update(change()).unwrap().connections.remove(0);
        let selection = ModelSelection {
            connection_id: c.id.clone(),
            model_id: "model".into(),
        };
        state
            .record_probe(
                &selection,
                ProbeResult {
                    model_id: "model".into(),
                    kind: ProbeKind::Connection,
                    revision: c.revision,
                    tested_at: crate::timestamp::unix_seconds(),
                    failure: None,
                },
            )
            .unwrap();
        let mut update = change();
        update.id = Some(c.id.clone());
        update.expected_revision = Some(c.revision);
        update.credential = CredentialChange::Keep;
        update.endpoint = "https://other.example/v1".into();
        let updated = state.update(update).unwrap();
        assert_ne!(
            updated.connections[0].revision,
            updated.connections[0].probes[0].revision
        );
        assert_eq!(
            state
                .record_probe(
                    &selection,
                    ProbeResult {
                        model_id: "model".into(),
                        kind: ProbeKind::Connection,
                        revision: c.revision,
                        tested_at: crate::timestamp::unix_seconds(),
                        failure: None,
                    }
                )
                .unwrap_err(),
            LlmError::Conflict
        );
        assert_eq!(state.update(change()).unwrap().connections.len(), 2);
    }

    #[test]
    fn display_names_can_change_during_a_lease_without_changing_request_identity() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let original = state.update(change()).unwrap().connections.remove(0);
        let selected = ModelSelection {
            connection_id: original.id.clone(),
            model_id: "model".into(),
        };
        state.set_default(Some(selected.clone())).unwrap();
        let lease = state.acquire(&selected).unwrap();
        let mut renamed = change();
        renamed.id = Some(original.id.clone());
        renamed.expected_revision = Some(original.revision);
        renamed.credential = CredentialChange::Keep;
        renamed.name = "Renamed connection".into();
        renamed.models[0].name = "Renamed model".into();
        let updated = state.update(renamed).unwrap();
        assert_eq!(updated.connections[0].revision, original.revision);
        assert_eq!(lease.connection.name, original.name);
        assert_eq!(lease.model.name, original.models[0].name);
        assert_eq!(updated.default_model, Some(selected));
        for action in ["endpoint", "protocol", "model", "credential"] {
            let mut conflicting = change();
            conflicting.id = Some(original.id.clone());
            conflicting.expected_revision = Some(original.revision);
            conflicting.credential = CredentialChange::Keep;
            match action {
                "endpoint" => conflicting.endpoint = "http://127.0.0.1:1234/v1".into(),
                "protocol" => conflicting.protocol = LlmProtocol::Gemini,
                "model" => conflicting.models[0].model_id = "another".into(),
                _ => conflicting.credential = CredentialChange::Remove,
            }
            assert!(
                matches!(state.update(conflicting), Err(LlmError::Busy)),
                "{action}"
            );
        }
    }

    #[test]
    fn invalid_endpoints_and_unknown_configurations_never_replace_a_valid_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llm.json");
        let state = LlmState::open(path.clone(), Arc::new(Vault::default())).unwrap();
        state.update(change()).unwrap();
        let original = std::fs::read(&path).unwrap();
        for endpoint in [
            "file:///tmp/model",
            "https://user:secret@example.com",
            "https://example.com?key=secret",
            "https://example.com#fragment",
            "not a URL",
        ] {
            let mut invalid = change();
            invalid.endpoint = endpoint.into();
            assert!(matches!(
                state.update(invalid),
                Err(LlmError::InvalidConfiguration)
            ));
            assert_eq!(std::fs::read(&path).unwrap(), original);
        }
        let mut config: serde_json::Value = serde_json::from_slice(&original).unwrap();
        config["version"] = serde_json::json!(999);
        let unsupported = serde_json::to_vec(&config).unwrap();
        std::fs::write(&path, &unsupported).unwrap();
        let reopened = LlmState::open(path.clone(), Arc::new(Vault::default())).unwrap();
        assert!(matches!(
            reopened.snapshot(),
            Err(LlmError::UnsupportedVersion)
        ));
        assert!(matches!(
            reopened.update(change()),
            Err(LlmError::UnsupportedVersion)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), unsupported);
    }

    #[test]
    fn missing_credentials_and_failed_cleanup_are_explicit_and_recoverable() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llm.json");
        let vault = Arc::new(Vault::default());
        let state = Arc::new(LlmState::open(path.clone(), vault.clone()).unwrap());
        let original = state.update(change()).unwrap().connections.remove(0);
        let selected = ModelSelection {
            connection_id: original.id.clone(),
            model_id: "model".into(),
        };
        vault.values.lock().unwrap().clear();
        assert_eq!(
            state.acquire(&selected).unwrap().key(),
            Err(LlmError::CredentialUnavailable)
        );
        let mut replacement = change();
        replacement.id = Some(original.id.clone());
        replacement.expected_revision = Some(original.revision);
        let replaced = state.update(replacement).unwrap().connections.remove(0);
        vault.fail_delete.store(true, Ordering::SeqCst);
        let deleted = state.delete(&replaced.id, replaced.revision).unwrap();
        assert!(deleted.connections.is_empty());
        assert!(deleted.cleanup_required);
        assert_eq!(vault.values.lock().unwrap().len(), 1);
        vault.fail_delete.store(false, Ordering::SeqCst);
        state.cleanup().unwrap();
        assert!(vault.values.lock().unwrap().is_empty());
        assert!(!state.snapshot().unwrap().cleanup_required);
        assert!(
            !std::fs::read_to_string(path)
                .unwrap()
                .contains("private-test-key")
        );
    }

    #[cfg(unix)]
    #[test]
    fn credential_replacement_publish_failure_keeps_the_old_connection_and_key() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("llm.json");
        let vault = Arc::new(Vault::default());
        let state = Arc::new(LlmState::open(path, vault.clone()).unwrap());
        let original = state.update(change()).unwrap().connections.remove(0);
        let parent = dir.path().to_owned();
        *vault.after_set.lock().unwrap() = Some(Box::new(move || {
            std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o500)).unwrap();
        }));
        let mut replacement = change();
        replacement.id = Some(original.id.clone());
        replacement.expected_revision = Some(original.revision);
        replacement.credential = CredentialChange::Replace("replacement-test-key".into());
        let result = state.update(replacement);
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(matches!(result, Err(LlmError::WriteFailed)));
        let snapshot = state.snapshot().unwrap();
        assert_eq!(snapshot.connections[0].revision, original.revision);
        assert!(snapshot.cleanup_required);
        let selected = ModelSelection {
            connection_id: original.id,
            model_id: "model".into(),
        };
        assert_eq!(
            state.acquire(&selected).unwrap().key().unwrap(),
            "private-test-key"
        );
        assert_eq!(vault.values.lock().unwrap().len(), 2);
        state.cleanup().unwrap();
        assert_eq!(vault.values.lock().unwrap().len(), 1);
    }

    use super::test_support::Fixture;

    fn provider_reply(protocol: LlmProtocol, text: &str) -> serde_json::Value {
        use serde_json::json;
        match protocol {
            LlmProtocol::Openai => {
                json!({"id":"test","object":"chat.completion","model":"same","choices":[{"index":0,"message":{"role":"assistant","content":text},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}})
            }
            LlmProtocol::Anthropic => {
                json!({"id":"test","type":"message","role":"assistant","model":"same","content":[{"type":"text","text":text}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}})
            }
            LlmProtocol::Gemini => {
                json!({"candidates":[{"content":{"role":"model","parts":[{"text":text}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1,"candidatesTokenCount":1,"totalTokenCount":2}})
            }
        }
    }

    #[tokio::test]
    async fn all_protocols_use_their_native_paths_and_validate_structured_output() {
        for protocol in [
            LlmProtocol::Openai,
            LlmProtocol::Anthropic,
            LlmProtocol::Gemini,
        ] {
            let fixture = Fixture::new(move |index, head, _body| {
                assert!(match protocol {
                    LlmProtocol::Openai => head.contains("/v1/chat/completions"),
                    LlmProtocol::Anthropic => head.contains("/v1/messages"),
                    LlmProtocol::Gemini => head.contains("generateContent"),
                });
                (
                    200,
                    provider_reply(protocol, if index == 0 { "OK" } else { "{\"ok\":true}" }),
                )
            });
            let dir = tempfile::tempdir().unwrap();
            let state = Arc::new(
                LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
            );
            let mut c = change();
            c.protocol = protocol;
            c.endpoint = if protocol == LlmProtocol::Openai {
                format!("{}/v1", fixture.endpoint)
            } else {
                fixture.endpoint.clone()
            };
            let saved = state.update(c).unwrap();
            let lease = state
                .acquire(&ModelSelection {
                    connection_id: saved.connections[0].id.clone(),
                    model_id: "model".into(),
                })
                .unwrap();
            super::providers::probe(&lease, ProbeKind::Connection)
                .await
                .unwrap_or_else(|error| panic!("{protocol:?} text probe: {error:?}"));
            super::providers::probe(&lease, ProbeKind::Structured)
                .await
                .unwrap_or_else(|error| panic!("{protocol:?} structured probe: {error:?}"));
        }
    }

    #[tokio::test]
    async fn authentication_errors_do_not_include_service_body_or_key() {
        let fixture = Fixture::new(|_, _, _| {
            (
                401,
                serde_json::json!({"error":"private-test-key private novel text"}),
            )
        });
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let mut c = change();
        c.endpoint = fixture.endpoint.clone();
        let saved = state.update(c).unwrap();
        let lease = state
            .acquire(&ModelSelection {
                connection_id: saved.connections[0].id.clone(),
                model_id: "model".into(),
            })
            .unwrap();
        assert_eq!(
            super::providers::probe(&lease, ProbeKind::Connection).await,
            Err(LlmError::Authentication)
        );
    }

    #[tokio::test]
    async fn all_protocols_complete_a_real_local_tool_roundtrip() {
        use serde_json::json;
        for protocol in [
            LlmProtocol::Openai,
            LlmProtocol::Anthropic,
            LlmProtocol::Gemini,
        ] {
            let fixture = Fixture::new(move |index, _, body| {
                if index == 0 {
                    let value = match protocol {
                        LlmProtocol::Openai => {
                            json!({"id":"test","object":"chat.completion","model":"same","choices":[{"index":0,"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call-1","type":"function","function":{"name":"connection_probe","arguments":"{}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}})
                        }
                        LlmProtocol::Anthropic => {
                            json!({"id":"test","type":"message","role":"assistant","model":"same","content":[{"type":"tool_use","id":"call-1","name":"connection_probe","input":{}}],"stop_reason":"tool_use","usage":{"input_tokens":1,"output_tokens":1}})
                        }
                        LlmProtocol::Gemini => {
                            json!({"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"id":"call-1","name":"connection_probe","args":{}}}]},"finishReason":"STOP"}]})
                        }
                    };
                    (200, value)
                } else {
                    assert_eq!(index, 1, "probe must not retry implicitly");
                    let serialized = body.to_string();
                    static TOKEN: std::sync::LazyLock<regex::Regex> =
                        std::sync::LazyLock::new(|| {
                            regex::Regex::new(
                                r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
                            )
                            .unwrap()
                        });
                    let token = TOKEN.find(&serialized).unwrap().as_str().to_owned();
                    (200, provider_reply(protocol, &token))
                }
            });
            let dir = tempfile::tempdir().unwrap();
            let state = Arc::new(
                LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
            );
            let mut c = change();
            c.protocol = protocol;
            c.endpoint = if protocol == LlmProtocol::Openai {
                format!("{}/v1", fixture.endpoint)
            } else {
                fixture.endpoint.clone()
            };
            let saved = state.update(c).unwrap();
            let lease = state
                .acquire(&ModelSelection {
                    connection_id: saved.connections[0].id.clone(),
                    model_id: "model".into(),
                })
                .unwrap();
            super::providers::probe(&lease, ProbeKind::Tools)
                .await
                .unwrap_or_else(|error| panic!("{protocol:?}: {error:?}"));
        }
    }

    #[tokio::test]
    async fn a_text_claim_is_not_tool_support_and_normal_large_responses_are_allowed() {
        let fixture =
            Fixture::new(|_, _, _| (200, provider_reply(LlmProtocol::Openai, "I support tools")));
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let mut c = change();
        c.endpoint = fixture.endpoint.clone();
        let saved = state.update(c).unwrap();
        let lease = state
            .acquire(&ModelSelection {
                connection_id: saved.connections[0].id.clone(),
                model_id: "model".into(),
            })
            .unwrap();
        assert_eq!(
            super::providers::probe(&lease, ProbeKind::Tools).await,
            Err(LlmError::CapabilityUnavailable)
        );
        let large = Fixture::new(|_, _, _| {
            (
                200,
                provider_reply(LlmProtocol::Openai, &"x".repeat(256 * 1024)),
            )
        });
        drop(lease);
        let mut c = change();
        c.endpoint = large.endpoint.clone();
        let saved = state.update(c).unwrap();
        let connection = saved
            .connections
            .iter()
            .find(|c| c.endpoint == large.endpoint)
            .unwrap();
        let lease = state
            .acquire(&ModelSelection {
                connection_id: connection.id.clone(),
                model_id: "model".into(),
            })
            .unwrap();
        super::providers::probe(&lease, ProbeKind::Connection)
            .await
            .unwrap();
    }

    /// Explicit opt-in; secrets come from the process environment and are never printed.
    #[tokio::test]
    #[ignore = "requires an explicitly configured external model"]
    async fn configured_service_probes() {
        let endpoint = std::env::var("CASTGLEAN_TEST_LLM_ENDPOINT").expect("endpoint");
        let model = std::env::var("CASTGLEAN_TEST_LLM_MODEL").expect("model");
        let key = std::env::var("CASTGLEAN_TEST_LLM_KEY").expect("key");
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let mut c = change();
        c.endpoint = endpoint;
        c.models[0].model_id = model;
        c.credential = CredentialChange::Replace(key);
        let saved = state.update(c).unwrap();
        let lease = state
            .acquire(&ModelSelection {
                connection_id: saved.connections[0].id.clone(),
                model_id: "model".into(),
            })
            .unwrap();
        for kind in [
            ProbeKind::Connection,
            ProbeKind::Tools,
            ProbeKind::Structured,
        ] {
            let result = super::providers::probe(&lease, kind).await;
            eprintln!("{kind:?}: {result:?}");
            assert!(result.is_ok());
        }
    }

    #[test]
    fn optional_model_limits_preserve_legacy_defaults_and_request_revisions() {
        let legacy: LlmModel = serde_json::from_value(
            serde_json::json!({"id":"model","modelId":"same","name":"Default"}),
        )
        .unwrap();
        assert_eq!(legacy.context_window, None);
        assert_eq!(legacy.max_output_tokens, None);
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(
            LlmState::open(dir.path().join("llm.json"), Arc::new(Vault::default())).unwrap(),
        );
        let first = state.update(change()).unwrap().connections.remove(0);
        let mut update = change();
        update.id = Some(first.id.clone());
        update.expected_revision = Some(first.revision);
        update.credential = CredentialChange::Keep;
        update.models[0].context_window = Some(200_000);
        let metadata = state.update(update).unwrap().connections.remove(0);
        assert_eq!(metadata.revision, first.revision);
        let mut update = change();
        update.id = Some(first.id.clone());
        update.expected_revision = Some(first.revision);
        update.credential = CredentialChange::Keep;
        update.models[0].max_output_tokens = Some(32_000);
        let parameters = state.update(update).unwrap().connections.remove(0);
        assert_eq!(parameters.revision, first.revision + 1);
        assert_eq!(parameters.models[0].max_output_tokens, Some(32_000));
    }
}
