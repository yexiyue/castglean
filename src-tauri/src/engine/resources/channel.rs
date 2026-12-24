//! Request/reply boundary between Tauri and the dedicated engine thread.
use super::{PrepareOutcome, engine_loop};
use crate::engine::{config, preparation};
use tokio::sync::{mpsc, oneshot};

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
    TranscribeAudio {
        wav: Vec<u8>,
        reply: oneshot::Sender<Result<super::super::AsrTranscript, String>>,
    },
}

#[derive(Clone)]
pub(crate) struct EngineThread {
    tx: mpsc::Sender<EngineRequest>,
}

impl EngineThread {
    /// 启动引擎线程，以宿主运行时驱动本线程的 LocalSet。
    /// 所有 `Rc` 引擎对象只在该线程内存在。
    pub(crate) fn start(app: tauri::AppHandle) -> std::io::Result<Self> {
        let (tx, rx) = mpsc::channel(16);
        std::thread::Builder::new()
            .name("castglean-engine".into())
            .spawn(move || engine_loop(app, rx))?;
        Ok(Self { tx })
    }

    async fn request<T>(
        &self,
        build: impl FnOnce(oneshot::Sender<T>) -> EngineRequest,
    ) -> Result<T, String> {
        let (reply, done) = oneshot::channel();
        self.tx
            .send(build(reply))
            .await
            .map_err(|_| "engine thread unavailable".to_string())?;
        done.await
            .map_err(|_| "engine thread dropped request".to_string())
    }

    pub(crate) async fn studio(&self, job: crate::voices::studio::StudioJob) -> Result<(), String> {
        self.tx
            .send(EngineRequest::Studio(Box::new(job)))
            .await
            .map_err(|_| "engine thread unavailable".into())
    }
    pub(crate) async fn chapter_audio(&self, run_id: String) -> Result<(), String> {
        self.tx
            .send(EngineRequest::ChapterAudio { run_id })
            .await
            .map_err(|_| "engine thread unavailable".into())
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

    pub(crate) async fn transcribe_audio(
        &self,
        wav: Vec<u8>,
    ) -> Result<super::super::AsrTranscript, String> {
        self.request(|reply| EngineRequest::TranscribeAudio { wav, reply })
            .await?
    }
}

pub(super) enum StopAction {
    Pause,
    Cancel,
}
