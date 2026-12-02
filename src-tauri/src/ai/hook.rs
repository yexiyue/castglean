//! Shared Rig bookkeeping. Policies own redaction, domain checkpoints and stop decisions.
use super::{AiError, RunFailure, dispatch::ToolDispatch, failure::valid_response, output::Output};
use rig_core::completion::{CompletionRequest, Usage};
use serde_json::Value;
use std::future::Future;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub(crate) struct Hook<P> {
    pub policy: P,
    facts: Option<(Output, ToolDispatch)>,
    token: CancellationToken,
}

pub(crate) struct ToolOutcome<'a> {
    pub name: &'a str,
    #[cfg(test)]
    pub args: &'a Value,
    pub value: &'a Value,
    pub failed: bool,
    pub transport_failed: bool,
}

pub(crate) trait Policy: Send + Sync {
    fn terminal(&self) -> bool {
        false
    }

    fn count_request(&self) -> bool {
        true
    }

    fn storage_failure(&self, _: AiError) -> RunFailure {
        RunFailure::StorageFailed
    }

    fn tool_name<'a>(&self, name: &'a str) -> Option<&'a str> {
        Some(name)
    }

    fn tool_input(&self, input: &Value) -> Value {
        input.clone()
    }

    fn before_request(
        &self,
        _: &CompletionRequest,
        _: &[u8],
    ) -> impl Future<Output = Result<Option<crate::llm::RequestAccounting>, RunFailure>> + Send
    {
        async { Ok(None) }
    }

    fn dispatched(&self, _: bool) -> impl Future<Output = Result<(), RunFailure>> + Send {
        async { Ok(()) }
    }

    fn completion(&self, _: Usage, _: bool) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn tool_result(&self, outcome: &ToolOutcome<'_>) -> impl Future<Output = (Value, bool)> + Send {
        async { (outcome.value.clone(), outcome.failed) }
    }

    fn recorded(
        &self,
        _: Option<&ToolOutcome<'_>>,
    ) -> impl Future<Output = Result<Option<&'static str>, RunFailure>> + Send {
        async { Ok(None) }
    }
}

impl<P: Policy> Hook<P> {
    pub(super) async fn ecs_model_started(
        &self,
        request: &CompletionRequest,
    ) -> Result<Option<crate::llm::RequestAccounting>, RunFailure> {
        if self.token.is_cancelled() {
            return Err(RunFailure::Cancelled);
        }
        let mut account = None;
        if self.policy.count_request() {
            let bytes = serde_json::to_vec(request).map_err(|_| RunFailure::InvalidResponse)?;
            account = self.policy.before_request(request, &bytes).await?;
            if let Some((output, _)) = &self.facts {
                let bytes = bytes
                    .len()
                    .try_into()
                    .map_err(|_| RunFailure::BudgetExhausted)?;
                let request = output
                    .reserve_request(bytes)
                    .await
                    .map_err(|e| self.policy.storage_failure(e))?;
                account = Some(output.wire_accounting(Some(request), self.token.clone()));
            }
        } else if let Some((output, _)) = &self.facts {
            // Casting reserves its frozen input once at task entry.
            account = Some(output.wire_accounting(None, self.token.clone()));
        }
        self.policy.dispatched(false).await?;
        Ok(account)
    }

    pub(super) async fn ecs_model_finished(
        &self,
        response: &rig_core::completion::CompletionResponse,
    ) -> Result<(), RunFailure> {
        if let Some((output, _)) = &self.facts {
            output
                .usage(&response.usage)
                .await
                .map_err(|e| self.policy.storage_failure(e))?;
        }
        let invalid = !valid_response(response);
        self.policy.completion(response.usage, invalid).await;
        self.policy.recorded(None).await?;
        if invalid {
            Err(RunFailure::InvalidResponse)
        } else {
            Ok(())
        }
    }

    pub(super) async fn ecs_tool_started(
        &self,
        id: &str,
        name: &str,
        args: &Value,
    ) -> Result<Option<(rig_core::effect::Answered, bool)>, RunFailure> {
        use rig_core::{
            effect::Answered,
            tool::{ToolExecutionError, ToolOutput, ToolResult},
        };
        if self.token.is_cancelled() {
            return Err(RunFailure::Cancelled);
        }
        if let Some(name) = self.policy.tool_name(name)
            && let Some((output, dispatch)) = &self.facts
        {
            let message = output
                .id()
                .await
                .map_err(|e| self.policy.storage_failure(e))?;
            if let Some((saved, failed)) = dispatch
                .begin_or_replay(&message, id, name, self.policy.tool_input(args))
                .await
                .map_err(|e| self.policy.storage_failure(e))?
            {
                let outcome = ToolOutcome {
                    name,
                    #[cfg(test)]
                    args,
                    value: &saved,
                    failed,
                    transport_failed: false,
                };
                let terminal =
                    self.policy.recorded(Some(&outcome)).await?.is_some() || self.policy.terminal();
                let output = ToolOutput::json(saved);
                let result = if failed {
                    ToolResult::failed(
                        ToolExecutionError::refused("tool_failed").with_model_output(output),
                    )
                } else {
                    ToolResult::success(output)
                };
                return Ok(Some((Answered::ToolResult { result }, terminal)));
            }
        }
        self.policy.dispatched(true).await?;
        Ok(None)
    }

    pub(super) async fn ecs_tool_finished(
        &self,
        id: &str,
        name: &str,
        args: &Value,
        result: &Result<rig_core::effect::Answered, rig_core::error::ErrorReport>,
    ) -> Result<bool, RunFailure> {
        let Some(name) = self.policy.tool_name(name) else {
            return Ok(self.policy.terminal());
        };
        let tool = match result {
            Ok(rig_core::effect::Answered::ToolResult { result }) => Some(result),
            _ => None,
        };
        let transport_failed = tool.is_none_or(|result| result.is_error());
        let value = tool
            .and_then(|result| result.output().as_json())
            .unwrap_or(&Value::Null);
        let outcome = ToolOutcome {
            name,
            #[cfg(test)]
            args,
            value,
            failed: transport_failed || value["ok"] == false,
            transport_failed,
        };
        let (value, failed) = self.policy.tool_result(&outcome).await;
        if let Some((_, dispatch)) = &self.facts {
            dispatch
                .complete(id, name, &self.policy.tool_input(args), value, failed)
                .await
                .map_err(|e| self.policy.storage_failure(e))?;
        }
        let recorded = self.policy.recorded(Some(&outcome)).await?;
        Ok(recorded.is_some() || self.policy.terminal())
    }

    pub(crate) fn new(
        policy: P,
        facts: Option<(Output, ToolDispatch)>,
        token: CancellationToken,
    ) -> Self {
        Self {
            policy,
            facts,
            token,
        }
    }
}
