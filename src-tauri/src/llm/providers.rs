//! Rig is the provider boundary. Callers receive normalized data and safe failure categories.
use super::{config::ConnectionLease, types::*};
use rig_core::{
    DynModel,
    completion::{CompletionRequest, CompletionResponse, ToolDefinition},
    message::{Message, ToolChoice},
    operation::Completion,
    providers::{anthropic::AnthropicConfig, gemini::GeminiConfig, openai::OpenAIConfig},
};
use serde_json::json;
mod defaults;
use std::time::Duration;

pub(crate) fn failure(error: rig_core::error::ProviderError) -> LlmError {
    let report = error.report();
    match report.http_status {
        Some(401 | 403) => LlmError::Authentication,
        Some(404) => LlmError::ModelNotFound,
        Some(400 | 405 | 422) => LlmError::CapabilityUnavailable,
        Some(408 | 504) => LlmError::Timeout,
        Some(429 | 500..=599) => LlmError::Network,
        _ => match report.kind {
            rig_core::error::ErrorKind::Timeout => LlmError::Timeout,
            rig_core::error::ErrorKind::Http => LlmError::Network,
            _ => LlmError::InvalidResponse,
        },
    }
}

fn listing_failure(error: rig_core::error::ProviderError) -> LlmError {
    if matches!(error.report().http_status, Some(404 | 405 | 501)) {
        LlmError::CapabilityUnavailable
    } else {
        failure(error)
    }
}

fn http(endpoint: &str) -> Result<super::transport::BoundedHttp, LlmError> {
    super::transport::BoundedHttp::new(endpoint)
}

pub(crate) fn model(lease: &ConnectionLease) -> Result<DynModel<Completion>, LlmError> {
    model_with_account(lease, None, None)
}
pub(crate) fn run_model(
    lease: ConnectionLease,
    reasoning: Option<ReasoningSetting>,
) -> Result<DynModel<Completion>, LlmError> {
    let lease = std::sync::Arc::new(lease);
    let transport = super::transport::BoundedHttp::leased(lease.clone())?;
    build_model(&lease, transport, reasoning)
}

pub(crate) fn model_with_account(
    lease: &ConnectionLease,
    account: Option<super::transport::RequestAccounting>,
    reasoning: Option<ReasoningSetting>,
) -> Result<DynModel<Completion>, LlmError> {
    let transport = match account {
        Some(account) => super::transport::BoundedHttp::for_run(&lease.connection.endpoint)?
            .with_account(account),
        None => http(&lease.connection.endpoint)?,
    };
    build_model(lease, transport, reasoning)
}

fn build_model(
    lease: &ConnectionLease,
    transport: super::transport::BoundedHttp,
    reasoning: Option<ReasoningSetting>,
) -> Result<DynModel<Completion>, LlmError> {
    let key = lease.key()?;
    let endpoint = &lease.connection.endpoint;
    let id = &lease.model.model_id;
    let options = lease.completion_options_with(reasoning)?;
    Ok(match lease.connection.protocol {
        LlmProtocol::Openai => {
            let native = OpenAIConfig::new(key)
                .with_base_url(endpoint)
                .connect(transport.clone())
                .chat(id);
            rig_core::Model::new(
                defaults::Defaults {
                    wire: native.wire,
                    options,
                },
                transport,
            )
            .erase()
        }
        LlmProtocol::Anthropic => {
            let native = AnthropicConfig::new(key)
                .with_base_url(endpoint)
                .connect(transport.clone())
                .completion(id);
            rig_core::Model::new(
                defaults::Defaults {
                    wire: native.wire,
                    options,
                },
                transport,
            )
            .erase()
        }
        LlmProtocol::Gemini => {
            let native = GeminiConfig::new(key)
                .with_base_url(endpoint)
                .connect(transport.clone())
                .completion(id);
            rig_core::Model::new(
                defaults::Defaults {
                    wire: native.wire,
                    options,
                },
                transport,
            )
            .erase()
        }
    })
}

pub(crate) async fn call(
    model: &DynModel<Completion>,
    request: CompletionRequest,
) -> Result<CompletionResponse, LlmError> {
    call_with_deadline(model, request, Duration::from_secs(120)).await
}

#[cfg(test)]
pub(crate) async fn call_run(
    model: &DynModel<Completion>,
    request: CompletionRequest,
) -> Result<CompletionResponse, LlmError> {
    call_with_deadline(model, request, Duration::from_secs(600)).await
}

async fn call_with_deadline(
    model: &DynModel<Completion>,
    request: CompletionRequest,
    deadline: Duration,
) -> Result<CompletionResponse, LlmError> {
    if serde_json::to_vec(&request)
        .map_err(|_| LlmError::InvalidConfiguration)?
        .len()
        > 64 * 1024 * 1024
    {
        return Err(LlmError::TooLarge);
    }
    let response = tokio::time::timeout(deadline, model.call(request))
        .await
        .map_err(|_| LlmError::Timeout)?
        .map_err(failure)?;
    if serde_json::to_vec(&response)
        .map_err(|_| LlmError::InvalidResponse)?
        .len()
        > 64 * 1024 * 1024
    {
        return Err(LlmError::TooLarge);
    }
    #[cfg(test)]
    super::test_support::public_diagnostic(
        "normalized-response",
        format!("{response:?}").as_bytes(),
    );
    if response.error.is_some()
        || response.aborted.is_some()
        || response
            .finish_reason()
            .is_some_and(|r| r.truncated_output())
    {
        return Err(LlmError::InvalidResponse);
    }
    Ok(response)
}

pub(crate) async fn list(
    protocol: LlmProtocol,
    endpoint: &str,
    key: &str,
) -> Result<Vec<ListedModel>, LlmError> {
    let pages = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let result = tokio::time::timeout(Duration::from_secs(30), async {
        match protocol {
            LlmProtocol::Openai => OpenAIConfig::new(key)
                .with_base_url(endpoint)
                .connect(http(endpoint)?.capture_listing(pages.clone()))
                .list_models()
                .await
                .map_err(listing_failure),
            LlmProtocol::Anthropic => AnthropicConfig::new(key)
                .with_base_url(endpoint)
                .connect(http(endpoint)?.capture_listing(pages.clone()))
                .list_models()
                .await
                .map_err(listing_failure),
            LlmProtocol::Gemini => GeminiConfig::new(key)
                .with_base_url(endpoint)
                .connect(http(endpoint)?.capture_listing(pages.clone()))
                .list_models()
                .await
                .map_err(listing_failure),
        }
    })
    .await
    .map_err(|_| LlmError::Timeout)??;
    if result.len() > 4096 {
        return Err(LlmError::TooLarge);
    }
    let advertised = pages.lock().map_err(|_| LlmError::ReadFailed)?;
    Ok(result
        .data
        .into_iter()
        .filter(|model| super::config::valid_text(&model.id, super::config::MAX_MODEL_ID_CHARS))
        .map(|m| ListedModel {
            output_limit: m.max_output_tokens.filter(|v| *v > 0),
            model: LlmModel {
                advertised_reasoning: if protocol == LlmProtocol::Openai {
                    advertised
                        .iter()
                        .flat_map(|page| {
                            page.get("data")
                                .and_then(|data| data.as_array())
                                .into_iter()
                                .flatten()
                        })
                        .find(|entry| {
                            entry.get("id").and_then(|id| id.as_str()) == Some(m.id.as_str())
                        })
                        .and_then(|entry| entry.get("reasoning_levels"))
                        .and_then(|levels| levels.as_array())
                        .map(|levels| AdvertisedReasoning {
                            endpoint: endpoint.to_owned(),
                            protocol,
                            model_id: m.id.clone(),
                            levels: levels
                                .iter()
                                .filter_map(|value| match value.as_str()? {
                                    "none" => Some(ReasoningSetting::Off),
                                    "minimal" => Some(ReasoningSetting::Minimal),
                                    "low" => Some(ReasoningSetting::Low),
                                    "medium" => Some(ReasoningSetting::Medium),
                                    "high" => Some(ReasoningSetting::High),
                                    "xhigh" => Some(ReasoningSetting::Xhigh),
                                    "max" => Some(ReasoningSetting::Max),
                                    _ => None,
                                })
                                .fold(Vec::new(), |mut result, level| {
                                    if !result.contains(&level) {
                                        result.push(level);
                                    }
                                    result
                                }),
                        })
                } else {
                    None
                },
                context_window: m.context_length.filter(|v| *v > 0),
                reasoning: ReasoningSetting::Lowest,
                max_output_tokens: None,
                name: m
                    .name
                    .filter(|name| {
                        super::config::valid_text(name, super::config::MAX_MODEL_NAME_CHARS)
                    })
                    .unwrap_or_else(|| {
                        m.id.trim()
                            .chars()
                            .take(super::config::MAX_MODEL_NAME_CHARS)
                            .collect()
                    }),
                model_id: m.id.clone(),
                id: m.id,
            },
        })
        .collect())
}

pub(super) async fn probe_cancellable(
    lease: &ConnectionLease,
    kind: ProbeKind,
    token: &tokio_util::sync::CancellationToken,
) -> Result<(), LlmError> {
    tokio::select! {
        biased;
        () = token.cancelled() => Err(LlmError::Cancelled),
        result = probe(lease, kind) => result,
    }
}

pub(super) async fn probe(lease: &ConnectionLease, kind: ProbeKind) -> Result<(), LlmError> {
    let model = model(lease)?;
    match kind {
        ProbeKind::Connection => {
            let response = call(
                &model,
                CompletionRequest::new("Reply with OK.").max_tokens(2048),
            )
            .await?;
            if response.text().trim().is_empty() {
                return Err(LlmError::InvalidResponse);
            }
        }
        ProbeKind::Structured => {
            let schema = schemars::Schema::try_from(json!({"type":"object","properties":{"ok":{"type":"boolean","const":true}},"required":["ok"],"additionalProperties":false}))
                .map_err(|_| LlmError::InvalidConfiguration)?;
            let response = call(
                &model,
                CompletionRequest::new(
                    "Return only the JSON object {\"ok\":true}. Do not use Markdown fences or explanations.",
                )
                    .max_tokens(2048)
                    .output_schema(schema),
            )
            .await?;
            let value: serde_json::Value = serde_json::from_str(&response.text())
                .map_err(|_| LlmError::CapabilityUnavailable)?;
            if value != json!({"ok":true}) {
                return Err(LlmError::CapabilityUnavailable);
            }
        }
        ProbeKind::Tools => {
            let name = rig_core::message::ToolName::new("connection_probe")
                .map_err(|_| LlmError::InvalidConfiguration)?;
            let tool = ToolDefinition::new(
                name.clone(),
                "Return a locally generated verification token. Call exactly once.",
                json!({"type":"object","properties":{},"additionalProperties":false}),
            );
            let response = call(
                &model,
                CompletionRequest::new(
                    "Call connection_probe once, then reply with the exact token it returns.",
                )
                .max_tokens(2048)
                .tool(tool)
                .tool_choice(ToolChoice::Required),
            )
            .await?;
            let calls: Vec<_> = response.tool_calls().collect();
            if calls.len() != 1
                || calls[0].function.name != name
                || !calls[0].function.arguments.is_empty()
            {
                return Err(LlmError::CapabilityUnavailable);
            }
            let token = uuid::Uuid::new_v4().to_string();
            let result = Message::User {
                content: vec![rig_core::message::UserContent::ToolResult(
                    rig_core::message::ToolResult {
                        call: calls[0].id.clone(),
                        name,
                        is_error: false,
                        content: vec![rig_core::message::ToolResultContent::text(&token)],
                    },
                )],
            };
            let followup = CompletionRequest::new(result)
                .message(Message::user(
                    "Call connection_probe once, then repeat its token.",
                ))
                .message(response.message().ok_or(LlmError::InvalidResponse)?)
                .max_tokens(2048);
            if !call(&model, followup).await?.text().contains(&token) {
                return Err(LlmError::CapabilityUnavailable);
            }
        }
    }
    Ok(())
}
