//! Shared model operations for narration. Planning and voice selection stay in the host.
use super::PcmBudget;
use talechime::{Capabilities, Engine, Pcm, SynthesisOptions, VoiceCandidate, VoiceLibrary};
use tokio::sync::watch;

pub(crate) enum RenderEngine<'a> {
    Local(&'a Engine),
    #[cfg(any(windows, target_os = "linux", test))]
    Isolated(&'a mut super::gpu_client::GpuSession),
}

pub(super) struct Request<'a> {
    pub text: &'a str,
    pub voice: &'a str,
    pub style: Option<String>,
    pub options: SynthesisOptions,
    pub planned: bool,
    pub budget: PcmBudget,
}

impl RenderEngine<'_> {
    pub(crate) fn capabilities(&self) -> anyhow::Result<Capabilities> {
        match self {
            Self::Local(engine) => Ok(engine.capabilities()?),
            #[cfg(any(windows, target_os = "linux", test))]
            Self::Isolated(session) => Ok(session.capabilities.clone()),
        }
    }

    pub(crate) fn library(&self) -> anyhow::Result<&VoiceLibrary> {
        match self {
            Self::Local(engine) => engine
                .voices()
                .map(|s| s.library())
                .ok_or_else(|| anyhow::anyhow!("missing voice library")),
            #[cfg(any(windows, target_os = "linux", test))]
            Self::Isolated(session) => Ok(&session.library),
        }
    }

    pub(crate) async fn install(
        &mut self,
        candidate: &VoiceCandidate,
        cancel: &mut watch::Receiver<bool>,
    ) -> anyhow::Result<String> {
        if *cancel.borrow() {
            anyhow::bail!("cancelled");
        }
        match self {
            Self::Local(engine) => Ok(engine.install_candidate(candidate).await?),
            #[cfg(any(windows, target_os = "linux", test))]
            Self::Isolated(session) => session.install(candidate, cancel).await,
        }
    }

    pub(super) async fn render(
        &mut self,
        request: Request<'_>,
        cancel: &mut watch::Receiver<bool>,
    ) -> anyhow::Result<Pcm> {
        let Request {
            text,
            voice,
            style,
            options,
            planned,
            budget,
        } = request;
        match self {
            Self::Local(engine) => {
                let stream = if planned {
                    engine
                        .synthesize_unit_with_options(text, voice, style, options)
                        .await
                } else {
                    engine
                        .synthesize_with_options(text, voice, style, options)
                        .await
                }?;
                budget
                    .collect(stream, cancel)
                    .await
                    .map_err(anyhow::Error::msg)
            }
            #[cfg(any(windows, target_os = "linux", test))]
            Self::Isolated(session) => {
                let unit =
                    talechime::isolated::Synthesis::new(text, voice, style, planned, options);
                let pcm = session.synthesize(unit, cancel).await?;
                budget
                    .check(pcm.samples.len(), pcm.sample_rate, pcm.channels)
                    .map_err(anyhow::Error::msg)?;
                if !pcm.samples.is_empty() {
                    crate::telemetry::inference::pcm_ready();
                }
                Ok(pcm)
            }
        }
    }
}
