//! Request/reply boundary between Tauri and the dedicated engine thread.
use super::{ModelGate, ModelUse, PrepareOutcome, engine_loop};
use crate::engine::{asr, config, dialogue, preparation};
use tauri::Manager;
use tokio::sync::{mpsc, oneshot};

type Removal = Box<
    dyn FnOnce(Result<tauri::AppHandle, String>) -> std::pin::Pin<Box<dyn Future<Output = ()>>>
        + Send,
>;

pub(super) enum Message {
    Work(ModelUse, Box<EngineRequest>),
    Remove(Removal),
}

/// Losing the receiver cannot undo a completed operation or justify a retry.
pub(super) fn respond<T>(reply: oneshot::Sender<Result<T, String>>, result: Result<T, String>) {
    if let Err(outcome) = reply.send(result) {
        tracing::debug!(
            event = "engine_receiver_closed",
            succeeded = outcome.is_ok()
        );
    }
}

/// IPC → 引擎线程的请求。
pub(super) enum EngineRequest {
    Studio(Box<crate::voices::studio::StudioJob>),
    /// 章节顺序合成；与试听共用推理闸门。
    ChapterAudio {
        run_id: String,
    },
    Plan {
        backend: String,
        model: Option<String>,
        reply: oneshot::Sender<Result<preparation::ModelPreparationPlan, String>>,
    },
    Prepare {
        backend: String,
        model: Option<String>,
        fingerprint: String,
        reply: oneshot::Sender<Result<PrepareOutcome, String>>,
    },
    UpdateSettings {
        settings: config::EngineSettingsChange,
        operation_id: String,
        reply: oneshot::Sender<Result<config::EngineSettingsView, String>>,
    },
    GetSettings {
        reply: oneshot::Sender<Result<config::EngineSettingsView, String>>,
    },
    ClearApplicationCache {
        reply: oneshot::Sender<Result<u32, String>>,
    },
    Verify {
        backend: String,
        model: Option<String>,
        reply: oneshot::Sender<Result<(), String>>,
    },
    Stop {
        action: StopAction,
        backend: String,
        model: String,
        reply: oneshot::Sender<Result<bool, String>>,
    },
    Dialogue {
        job: dialogue::Job,
        reply: oneshot::Sender<Result<Vec<f32>, String>>,
    },
    TranscribeAudio {
        model: asr::Model,
        wav: Vec<u8>,
        reply: oneshot::Sender<Result<asr::Recognition, String>>,
    },
}

#[derive(Clone)]
pub(crate) struct EngineThread {
    tx: mpsc::Sender<Message>,
    gate: ModelGate,
}

fn disconnected<T>(_: T) -> String {
    tracing::error!(name: "host.engine_thread_unavailable", "engine thread unavailable");
    "engine thread unavailable".into()
}

fn dropped_request(_: oneshot::error::RecvError) -> String {
    tracing::error!(name: "host.engine_request_dropped", "engine thread dropped request");
    "engine thread dropped request".into()
}

impl EngineThread {
    /// 启动引擎线程，以宿主运行时驱动本线程的 LocalSet。
    /// 所有 `Rc` 引擎对象只在该线程内存在。
    pub(crate) fn start(app: tauri::AppHandle) -> std::io::Result<Self> {
        let gate = app.state::<crate::engine::EngineState>().model_gate.clone();
        let (tx, rx) = mpsc::channel(16);
        std::thread::Builder::new()
            .name("taletwill-engine".into())
            .spawn(move || engine_loop(app, rx))?;
        Ok(Self { tx, gate })
    }

    /// Do not call back into the inbox. Await all filesystem work before returning.
    pub(crate) async fn with_model_removal<T, F, Fut>(&self, operation: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(tauri::AppHandle) -> Fut + Send + 'static,
        Fut: Future<Output = Result<T, String>> + 'static,
    {
        let exclusive = self.gate.remove()?;
        let (reply, done) = oneshot::channel();
        self.tx
            .send(Message::Remove(Box::new(move |admission| {
                Box::pin(async move {
                    let result = match admission {
                        Ok(app) => operation(app).await,
                        Err(error) => Err(error),
                    };
                    drop(exclusive);
                    respond(reply, result);
                })
            })))
            .await
            .map_err(disconnected)?;
        done.await.map_err(dropped_request)?
    }

    async fn send(&self, request: EngineRequest) -> Result<(), String> {
        self.tx
            .send(Message::Work(self.gate.enter()?, Box::new(request)))
            .await
            .map_err(disconnected)
    }

    async fn request<T>(
        &self,
        build: impl FnOnce(oneshot::Sender<T>) -> EngineRequest,
    ) -> Result<T, String> {
        let (reply, done) = oneshot::channel();
        self.send(build(reply)).await?;
        done.await.map_err(dropped_request)
    }

    pub(crate) async fn studio(&self, job: crate::voices::studio::StudioJob) -> Result<(), String> {
        self.send(EngineRequest::Studio(Box::new(job))).await
    }
    pub(crate) async fn chapter_audio(&self, run_id: String) -> Result<(), String> {
        self.send(EngineRequest::ChapterAudio { run_id }).await
    }
    pub(crate) async fn prepare(
        &self,
        backend: String,
        model: Option<String>,
        fingerprint: String,
    ) -> Result<PrepareOutcome, String> {
        self.request(|reply| EngineRequest::Prepare {
            backend,
            model,
            fingerprint,
            reply,
        })
        .await?
    }

    pub(crate) async fn plan(
        &self,
        backend: String,
        model: Option<String>,
    ) -> Result<preparation::ModelPreparationPlan, String> {
        self.request(|reply| EngineRequest::Plan {
            backend,
            model,
            reply,
        })
        .await?
    }

    pub(crate) async fn update_settings(
        &self,
        settings: config::EngineSettingsChange,
        operation_id: String,
    ) -> Result<config::EngineSettingsView, String> {
        self.request(|reply| EngineRequest::UpdateSettings {
            settings,
            operation_id,
            reply,
        })
        .await?
    }

    pub(crate) async fn get_settings(&self) -> Result<config::EngineSettingsView, String> {
        self.request(|reply| EngineRequest::GetSettings { reply })
            .await?
    }

    pub(crate) async fn clear_application_cache(&self) -> Result<u32, String> {
        self.request(|reply| EngineRequest::ClearApplicationCache { reply })
            .await?
    }

    pub(crate) async fn verify(
        &self,
        backend: String,
        model: Option<String>,
    ) -> Result<(), String> {
        self.request(|reply| EngineRequest::Verify {
            backend,
            model,
            reply,
        })
        .await?
    }

    pub(crate) async fn pause(&self, backend: String, model: String) -> Result<bool, String> {
        self.request(|reply| EngineRequest::Stop {
            action: StopAction::Pause,
            backend,
            model,
            reply,
        })
        .await?
    }
    pub(crate) async fn cancel(&self, backend: String, model: String) -> Result<bool, String> {
        self.request(|reply| EngineRequest::Stop {
            action: StopAction::Cancel,
            backend,
            model,
            reply,
        })
        .await?
    }

    pub(in crate::engine) async fn dialogue(&self, job: dialogue::Job) -> Result<Vec<f32>, String> {
        self.request(|reply| EngineRequest::Dialogue { job, reply })
            .await
            .map_err(|_| "dialogue_inference_failed".to_owned())?
    }

    pub(crate) async fn transcribe_audio(
        &self,
        model: asr::Model,
        wav: Vec<u8>,
    ) -> Result<asr::Recognition, String> {
        self.request(|reply| EngineRequest::TranscribeAudio { model, wav, reply })
            .await?
    }
}

pub(super) enum StopAction {
    Pause,
    Cancel,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn abandoned_replies_do_not_release_inbox_leases() {
        let (tx, mut rx) = mpsc::channel(1);
        let engine = EngineThread {
            tx,
            gate: ModelGate::default(),
        };
        let (reply, receiver) = oneshot::channel();
        drop(receiver);
        engine
            .send(EngineRequest::TranscribeAudio {
                model: asr::Model::Qwen,
                wav: vec![],
                reply,
            })
            .await
            .unwrap();
        assert!(
            engine
                .with_model_removal(|_| async { Ok(()) })
                .await
                .is_err()
        );
        drop(rx.recv().await.unwrap());

        let caller = engine.clone();
        let task = tokio::spawn(async move {
            caller
                .with_model_removal::<(), _, _>(|_| async { panic!("busy removal ran") })
                .await
        });
        let Message::Remove(operation) = rx.recv().await.unwrap() else {
            panic!("missing removal")
        };
        task.abort();
        let _ = task.await;
        assert!(engine.gate.enter().is_err());
        operation(Err(super::super::gate::BUSY.into())).await;
        assert!(engine.gate.enter().is_ok());
    }
}
