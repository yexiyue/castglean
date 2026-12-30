//! Routes Rig effects to the app's accounting and transactional tool receipts.
use crate::ai::{
    RunFailure,
    dispatch::{ECS_CALL, EcsCall},
    hook::{Hook, Policy},
};
use crate::llm::{RequestAccounting, WIRE_ACCOUNTING, WireAccounting};
use futures_util::future::BoxFuture;
use rig_core::{
    completion::{CompletionRequest, CompletionResponse, UnsupportedOption},
    effect::{Answered, EffectId, EffectKind, HandlerDescriptor, HandlerKey, family},
    error::{ErrorKind, ErrorReport, ProviderError},
    serve::{AfterServe, BeforeServe, Dispatch, ErasedHandler, Intercept, Reply, Serve},
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    future::{Future, poll_fn},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};
use tokio::{runtime::Handle, sync::Semaphore};

const MAX_MODEL_REQUESTS: usize = 4;

tokio::task_local! {
    pub(super) static MODEL_SLOTS: Arc<Semaphore>;
}

type ToolReply = Result<Answered, ErrorReport>;
type ToolCallResult = Result<Option<(Answered, bool)>, RunFailure>;

trait Accounting: Send + Sync {
    fn model_started<'a>(
        &'a self,
        request: &'a CompletionRequest,
    ) -> BoxFuture<'a, Result<Option<RequestAccounting>, RunFailure>>;
    fn model_finished<'a>(
        &'a self,
        response: &'a CompletionResponse,
    ) -> BoxFuture<'a, Result<(), RunFailure>>;
    fn tool_started<'a>(
        &'a self,
        id: &'a str,
        name: &'a str,
        args: &'a Value,
    ) -> BoxFuture<'a, ToolCallResult>;
    fn tool_finished<'a>(
        &'a self,
        id: &'a str,
        name: &'a str,
        args: &'a Value,
        result: &'a ToolReply,
    ) -> BoxFuture<'a, Result<bool, RunFailure>>;
}

impl<P: Policy> Accounting for Hook<P> {
    fn model_started<'a>(
        &'a self,
        request: &'a CompletionRequest,
    ) -> BoxFuture<'a, Result<Option<RequestAccounting>, RunFailure>> {
        Box::pin(self.ecs_model_started(request))
    }

    fn model_finished<'a>(
        &'a self,
        response: &'a CompletionResponse,
    ) -> BoxFuture<'a, Result<(), RunFailure>> {
        Box::pin(self.ecs_model_finished(response))
    }

    fn tool_started<'a>(
        &'a self,
        id: &'a str,
        name: &'a str,
        args: &'a Value,
    ) -> BoxFuture<'a, ToolCallResult> {
        Box::pin(self.ecs_tool_started(id, name, args))
    }

    fn tool_finished<'a>(
        &'a self,
        id: &'a str,
        name: &'a str,
        args: &'a Value,
        result: &'a ToolReply,
    ) -> BoxFuture<'a, Result<bool, RunFailure>> {
        Box::pin(self.ecs_tool_finished(id, name, args, result))
    }
}

#[derive(Clone)]
pub(super) struct HostEffects {
    shared: Arc<EffectState>,
}

struct EffectState {
    streaming: Streaming,
    #[cfg(test)]
    experiment: Option<Arc<crate::ai::efficiency::Experiment>>,
    #[cfg(test)]
    probes: Mutex<HashMap<EffectId, crate::ai::efficiency::Probe>>,
    runtime: Handle,
    accounting: Box<dyn Accounting>,
    serial_tools: tokio::sync::Mutex<()>,
    identities: Mutex<HashMap<EffectId, EcsCall>>,
    child_models: Mutex<HashSet<EffectId>>,
    error: Mutex<Option<RunFailure>>,
    overflow: AtomicBool,
    terminal: AtomicBool,
    requests: AtomicUsize,
    max_requests: usize,
    model_slots: Arc<Semaphore>,
}

#[derive(Clone, Copy)]
pub(crate) enum Streaming {
    Enabled,
    Disabled,
}

impl HostEffects {
    pub(super) fn new<P: Policy + 'static>(
        hook: Hook<P>,
        max_requests: usize,
        streaming: Streaming,
    ) -> Self {
        Self {
            shared: Arc::new(EffectState {
                streaming,
                #[cfg(test)]
                experiment: crate::ai::efficiency::CURRENT.try_with(Arc::clone).ok(),
                #[cfg(test)]
                probes: Default::default(),
                runtime: Handle::current(),
                accounting: Box::new(hook),
                serial_tools: Default::default(),
                identities: Default::default(),
                child_models: Default::default(),
                error: Default::default(),
                overflow: Default::default(),
                terminal: Default::default(),
                requests: Default::default(),
                max_requests,
                model_slots: MODEL_SLOTS
                    .try_with(Arc::clone)
                    .unwrap_or_else(|_| Arc::new(Semaphore::new(MAX_MODEL_REQUESTS))),
            }),
        }
    }

    pub(super) fn identify(&self, identities: HashMap<EffectId, EcsCall>) {
        if let Ok(mut saved) = self.shared.identities.lock() {
            saved.extend(identities);
        }
    }

    pub(super) fn identify_child_model(&self, id: EffectId) {
        if let Ok(mut models) = self.shared.child_models.lock() {
            models.insert(id);
        }
    }

    pub(super) fn fail(&self, reason: RunFailure) {
        if let Ok(mut error) = self.shared.error.lock() {
            error.get_or_insert(reason);
        }
    }

    pub(super) fn failure(&self) -> Option<RunFailure> {
        self.shared
            .error
            .lock()
            .map_or(Some(RunFailure::StorageFailed), |error| *error)
    }

    pub(super) fn terminal_model_failure(&self) -> RunFailure {
        if self.shared.overflow.load(Ordering::Acquire) {
            RunFailure::ContextOverflow
        } else {
            RunFailure::InvalidResponse
        }
    }

    pub(super) fn finished(&self) -> bool {
        self.shared.terminal.load(Ordering::Acquire)
    }

    fn report(&self, failure: RunFailure) -> ErrorReport {
        self.fail(failure);
        ErrorReport::new(ErrorKind::Internal, "TaleTwill could not finish the effect")
            .with_retryable(false)
    }

    async fn on_runtime<F: Future>(&self, future: F) -> F::Output {
        let mut future = std::pin::pin!(future);
        poll_fn(|cx| {
            let _runtime = self.shared.runtime.enter();
            future.as_mut().poll(cx)
        })
        .await
    }

    pub(super) fn model(&self, handler: ErasedHandler) -> ErasedHandler {
        ErasedHandler::new(HostModel {
            handler,
            effects: self.clone(),
        })
        .layered(self.clone())
    }

    pub(super) fn tool(&self, handler: ErasedHandler) -> ErasedHandler {
        ErasedHandler::new(HostTool {
            handler,
            effects: self.clone(),
        })
    }
}

impl Intercept for HostEffects {
    fn name(&self) -> String {
        "taletwill".into()
    }

    async fn before(&self, _id: EffectId, kind: &EffectKind) -> BeforeServe {
        let EffectKind::Completion {
            request: _request, ..
        } = kind
        else {
            return BeforeServe::Proceed;
        };
        if self.finished() {
            return BeforeServe::deny("The domain task is complete");
        }
        if self.shared.requests.fetch_add(1, Ordering::Relaxed) >= self.shared.max_requests {
            return BeforeServe::Deny(self.report(RunFailure::BudgetExhausted));
        }
        #[cfg(test)]
        if let Some(experiment) = &self.shared.experiment {
            let probe = experiment.hook("assistant");
            if let Err(error) = self.on_runtime(probe.started(_request)).await {
                return BeforeServe::Deny(self.report(error));
            }
            self.shared.probes.lock().unwrap().insert(_id, probe);
        }
        BeforeServe::Proceed
    }

    async fn after(&self, _id: EffectId, _kind: &EffectKind, result: &ToolReply) -> AfterServe {
        #[cfg(test)]
        {
            let probe = self.shared.probes.lock().unwrap().remove(&_id);
            if let Some(probe) = probe {
                let completion = match result {
                    Ok(Answered::Completion(response)) => Some(response.as_ref()),
                    _ => None,
                };
                if let Err(error) = self.on_runtime(probe.completed(completion)).await {
                    return AfterServe::Replace(Err(self.report(error)));
                }
            }
        }
        let child = self
            .shared
            .child_models
            .lock()
            .is_ok_and(|mut models| models.remove(&_id));
        // Rig can compact and recover. Classify overflow only if this turn ultimately fails.
        if !child && (result.is_err() || matches!(result, Ok(Answered::Completion(_)))) {
            self.shared.overflow.store(
                matches!(result,Err(report) if report.is_context_overflow()),
                Ordering::Release,
            );
        }
        match result {
            Ok(Answered::Completion(response)) => {
                if let Err(failure) = self
                    .on_runtime(self.shared.accounting.model_finished(response))
                    .await
                {
                    if child && failure == RunFailure::InvalidResponse {
                        return AfterServe::Replace(Err(ErrorReport::new(
                            ErrorKind::Response,
                            "The delegated model response was incomplete",
                        )
                        .with_retryable(false)));
                    }
                    return AfterServe::Replace(Err(self.report(failure)));
                }
            }
            Err(report) if !child && !report.is_context_overflow() => {
                self.fail(crate::ai::failure::provider(crate::llm::provider_failure(
                    ProviderError::Relayed(Box::new(report.clone())),
                )));
            }
            _ => {}
        }
        AfterServe::Keep
    }
}

// Rig polls effects on Bevy's IO pool. Reqwest and provider streams need the
// application's reactor on every poll, including while reading response chunks.
struct HostModel {
    handler: ErasedHandler,
    effects: HostEffects,
}

impl Serve for HostModel {
    type Family = family::Dynamic;

    fn descriptor(&self) -> HandlerDescriptor {
        self.handler.descriptor()
    }

    fn key(&self) -> HandlerKey {
        self.handler.key().clone()
    }

    fn check(&self, kind: &EffectKind) -> Vec<UnsupportedOption> {
        self.handler.check(kind)
    }

    async fn serve(&self, kind: EffectKind, dispatch: Dispatch) -> Reply {
        let Ok(permit) = self
            .effects
            .shared
            .model_slots
            .clone()
            .acquire_owned()
            .await
        else {
            return Reply::Outcome(Err(self.effects.report(RunFailure::Cancelled)));
        };
        let mut kind = kind;
        let account = if let EffectKind::Completion { request, stream } = &mut kind {
            *stream &= matches!(self.effects.shared.streaming, Streaming::Enabled);
            match self
                .effects
                .on_runtime(self.effects.shared.accounting.model_started(request))
                .await
            {
                Ok(account) => account,
                Err(error) => return Reply::Outcome(Err(self.effects.report(error))),
            }
        } else {
            None
        };
        let account = WireAccounting(account);
        let reply = self
            .effects
            .on_runtime(WIRE_ACCOUNTING.scope(account.clone(), self.handler.handle(kind, dispatch)))
            .await;
        match reply {
            Reply::Stream(mut stream) => {
                let runtime = self.effects.shared.runtime.clone();
                Reply::Stream(Box::pin(futures_util::stream::poll_fn(move |cx| {
                    let _permit = &permit;
                    let _runtime = runtime.enter();
                    WIRE_ACCOUNTING.sync_scope(account.clone(), || stream.as_mut().poll_next(cx))
                })))
            }
            outcome => outcome,
        }
    }
}

struct HostTool {
    handler: ErasedHandler,
    effects: HostEffects,
}

impl Serve for HostTool {
    type Family = family::Dynamic;

    fn descriptor(&self) -> HandlerDescriptor {
        self.handler.descriptor()
    }

    fn key(&self) -> HandlerKey {
        self.handler.key().clone()
    }

    async fn serve(&self, kind: EffectKind, dispatch: Dispatch) -> Reply {
        Reply::Outcome(self.effects.on_runtime(self.execute(kind, dispatch)).await)
    }
}

impl HostTool {
    #[expect(
        clippy::result_large_err,
        reason = "Rig handlers return their ErrorReport by value"
    )]
    async fn execute(&self, kind: EffectKind, dispatch: Dispatch) -> ToolReply {
        let EffectKind::ToolCall { name, args } = &kind else {
            return Err(self.effects.report(RunFailure::ToolFailed));
        };
        let name = name.clone();
        let args = serde_json::from_str::<Value>(args).unwrap_or(Value::Null);
        let call = self
            .effects
            .shared
            .identities
            .lock()
            .ok()
            .and_then(|mut ids| ids.remove(&dispatch.id()))
            .ok_or_else(|| self.effects.report(RunFailure::StorageFailed))?;
        let _serial = if call.delegated && name == "analyze_chapter" {
            None
        } else {
            Some(self.effects.shared.serial_tools.lock().await)
        };
        let id = call.position.clone();
        let outcome = async {
            if self.effects.finished() {
                return Err(
                    ErrorReport::new(ErrorKind::Denied, "The domain task is complete")
                        .with_retryable(false),
                );
            }
            if let Some((saved, terminal)) = self
                .effects
                .shared
                .accounting
                .tool_started(&id, &name, &args)
                .await
                .map_err(|failure| self.effects.report(failure))?
            {
                if terminal {
                    self.effects.shared.terminal.store(true, Ordering::Release);
                }
                return Ok(saved);
            }
            let reply = self
                .handler
                .handle(kind, dispatch)
                .await
                .into_outcome()
                .await;
            let terminal = self
                .effects
                .shared
                .accounting
                .tool_finished(&id, &name, &args, &reply)
                .await
                .map_err(|failure| self.effects.report(failure))?;
            #[cfg(test)]
            if std::env::var_os("TALETWILL_CRASH_FIXTURE_ENABLED").is_some() {
                std::process::exit(77);
            }
            if terminal {
                self.effects.shared.terminal.store(true, Ordering::Release);
            }
            reply
        };
        MODEL_SLOTS
            .scope(
                self.effects.shared.model_slots.clone(),
                ECS_CALL.scope(call, outcome),
            )
            .await
    }
}
