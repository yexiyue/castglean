//! Desktop-owned worker process. Staging is deleted only after child teardown.
use super::cuda::diagnostics::Fault;
use anyhow::{Context, ensure};
use std::{path::Path, process::Stdio, time::Duration};
use talechime::Pcm;
use talechime::isolated::{
    self, Channel, ChannelError, Command, Failure, ModelKey, Outcome, Synthesis,
};
use tokio::{
    io::BufReader,
    process::{Child, ChildStdin, ChildStdout},
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(360);

pub(crate) async fn load_isolated(
    device: super::InferenceDevice,
    app: &tauri::AppHandle,
    registry: &talechime::Registry,
    voices: &Path,
    backend: &str,
    model: &str,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
) -> anyhow::Result<GpuSession> {
    match device {
        super::InferenceDevice::Cuda => {
            super::cuda::load(app, registry, voices, backend, model, cancel).await
        }
        super::InferenceDevice::Rocm => {
            super::rocm::load(app, registry, voices, backend, model, cancel).await
        }
        _ => anyhow::bail!("expected isolated device"),
    }
}

pub(super) enum Adapter<'a> {
    Cuda(&'a str),
    Rocm(usize),
}

pub(crate) struct GpuClient {
    probe_timeout: Duration,
    child: Option<Child>,
    channel: Channel<ChildStdin, BufReader<ChildStdout>>,
    scratch: Option<tempfile::TempDir>,
}

fn checked(outcome: Outcome, stage: &'static str) -> anyhow::Result<Outcome> {
    let Outcome::Failed { reason } = outcome else {
        return Ok(outcome);
    };
    let reason = match reason {
        Failure::RegistryFailed => "registry_failed",
        Failure::DeviceUnavailable => "device_unavailable",
        Failure::ModelUnavailable => "model_unavailable",
        Failure::UnexpectedCommand => "unexpected_command",
        Failure::InstallationFailed => "installation_failed",
        Failure::SynthesisFailed => "synthesis_failed",
        Failure::InvalidPcm => "invalid_pcm",
        Failure::AudioLimit => "audio_limit",
    };
    anyhow::bail!(Fault::new(stage, reason))
}

/// Capabilities belong to the loaded model and change when a reference is installed.
pub(crate) struct GpuSession {
    client: GpuClient,
    pub(super) capabilities: talechime::Capabilities,
    pub(super) library: talechime::VoiceLibrary,
    pub(crate) readback: bool,
}

impl GpuSession {
    pub(crate) async fn close(mut self) -> anyhow::Result<()> {
        self.client.close().await
    }

    pub(super) async fn synthesize(
        &mut self,
        unit: Synthesis,
        cancel: &mut tokio::sync::watch::Receiver<bool>,
    ) -> anyhow::Result<Pcm> {
        let (_, outcome) = self
            .client
            .exchange(Command::Synthesize { unit }, super::cancelled(cancel))
            .await?;
        let Outcome::Audio {
            sample_rate,
            samples,
            ..
        } = outcome
        else {
            anyhow::bail!(Fault::new("synthesis", "unexpected_reply"));
        };
        Ok(Pcm {
            sample_rate,
            channels: 1,
            samples,
        })
    }

    pub(crate) async fn install(
        &mut self,
        candidate: &talechime::VoiceCandidate,
        cancel: &mut tokio::sync::watch::Receiver<bool>,
    ) -> anyhow::Result<String> {
        let command = isolated::stage_candidate(self.client.scratch_path()?, candidate)
            .context(Fault::new("synthesis", "reference_staging_failed"))?;
        let (_, outcome) = self
            .client
            .exchange(command, super::cancelled(cancel))
            .await?;
        let Outcome::Installed {
            voice,
            capabilities,
        } = outcome
        else {
            anyhow::bail!(Fault::new("synthesis", "unexpected_reply"));
        };
        ensure!(
            capabilities.backend == self.capabilities.backend
                && capabilities.model == self.capabilities.model
                && voice == format!("custom:{}", candidate.asset().id())
                && capabilities.voices.contains(&voice),
            Fault::new("synthesis", "identity_mismatch")
        );
        self.capabilities = *capabilities;
        Ok(voice)
    }
}

impl GpuClient {
    fn scratch_path(&self) -> anyhow::Result<&Path> {
        self.scratch
            .as_ref()
            .map(|dir| dir.path())
            .context(Fault::new("worker", "closed"))
    }

    /// The caller supplies authenticated installation paths. The worker receives no credentials.
    pub(crate) fn start(
        binary: &Path,
        runtime: &[std::path::PathBuf],
        scratch: &Path,
        gpu: &str,
    ) -> anyhow::Result<Self> {
        Self::spawn(
            std::process::Command::new(binary.canonicalize()?),
            runtime,
            scratch,
            Adapter::Cuda(gpu),
        )
    }

    pub(super) fn spawn(
        mut command: std::process::Command,
        runtime: &[std::path::PathBuf],
        scratch: &Path,
        gpu: Adapter,
    ) -> anyhow::Result<Self> {
        #[cfg(target_os = "macos")]
        let _ = runtime;
        let scratch = isolated::create_scratch(scratch)?;
        command.env_clear();
        match gpu {
            Adapter::Cuda(uuid) => command.env("CUDA_VISIBLE_DEVICES", uuid),
            Adapter::Rocm(index) => command.env("TALECHIME_ROCM_DEVICE", index.to_string()),
        };
        command
            .arg(scratch.path())
            .current_dir(scratch.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let windows =
                std::env::var_os("SystemRoot").context("Windows system root unavailable")?;
            if matches!(gpu, Adapter::Rocm(_)) {
                let sdk = runtime
                    .first()
                    .and_then(|bin| bin.parent())
                    .context("missing private HIP directory")?;
                command
                    .env("ROCM_PATH", sdk)
                    .env("CANDLE_ROCM_GEMM", "rocblas");
            }
            let system = Path::new(&windows).join("System32");
            let dll_search = std::env::join_paths(runtime.iter().chain([&system]))?;
            command
                .env("SystemRoot", windows)
                .env("PATH", dll_search)
                .env("TEMP", scratch.path())
                .env("TMP", scratch.path())
                .creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        #[cfg(target_os = "linux")]
        {
            // Use the host CUDA installation, never an inherited AppImage or user library path.
            command
                .env("LD_LIBRARY_PATH", std::env::join_paths(runtime)?)
                .env("TMPDIR", scratch.path())
                .env("HOME", scratch.path());
        }
        let mut command = tokio::process::Command::from(command);
        let mut child = command.kill_on_drop(true).spawn()?;
        let input = child.stdin.take().context("GPU worker stdin missing")?;
        let output = child.stdout.take().context("GPU worker stdout missing")?;
        Ok(Self {
            // Candle allows 45 seconds for the ROCm worker’s nested rocBLAS check.
            probe_timeout: Duration::from_secs(match gpu {
                Adapter::Rocm(_) => 60,
                Adapter::Cuda(_) => 20,
            }),
            child: Some(child),
            channel: Channel::new(input, BufReader::new(output)),
            scratch: Some(scratch),
        })
    }

    pub(crate) async fn request(&mut self, command: Command) -> anyhow::Result<Outcome> {
        let (_, outcome) = self.exchange(command, std::future::pending()).await?;
        Ok(outcome)
    }

    async fn exchange(
        &mut self,
        command: Command,
        cancel: impl Future<Output = ()>,
    ) -> anyhow::Result<(u32, Outcome)> {
        const CLOSED: Fault = Fault::new("worker", "closed");
        const REQUEST: Fault = Fault::new("worker", "invalid_request");
        const REPLY: Fault = Fault::new("worker", "invalid_reply");
        const IDENTITY: Fault = Fault::new("worker", "identity_mismatch");
        const PIPE: Fault = Fault::new("worker", "pipe_failed");
        const TIMEOUT: Fault = Fault::new("worker", "timeout");
        let stage = match command {
            Command::Probe => "probe",
            Command::Load { .. } => "load",
            Command::Install { .. } | Command::Synthesize { .. } => "synthesis",
            Command::Shutdown => "shutdown",
        };
        let child = self.child.as_mut().context(CLOSED)?;
        let deadline = match command {
            Command::Probe => self.probe_timeout,
            Command::Shutdown => Duration::from_secs(20),
            _ => REQUEST_TIMEOUT,
        };
        // The timeout covers the header and the entire audio payload. A partial
        // transfer invalidates the channel and requires child teardown.
        let result = tokio::select! {
            biased;
            _ = cancel => {
                self.terminate().await?;
                anyhow::bail!("cancelled");
            }
            result = tokio::time::timeout(deadline, self.channel.exchange(command)) => result,
        };
        let mut error = match result {
            Ok(Ok((id, outcome))) => return Ok((id, checked(outcome, stage)?)),
            Ok(Err(error)) => {
                let fault = match error {
                    ChannelError::Request => REQUEST,
                    ChannelError::Response => REPLY,
                    ChannelError::Identity => IDENTITY,
                    ChannelError::Pipe(_) => PIPE,
                };
                anyhow::Error::new(error).context(fault)
            }
            Err(error) => anyhow::Error::new(error).context(TIMEOUT),
        };
        // EOF can precede process exit. Never report the status of our own kill.
        if Fault::classify(&error) == PIPE
            && let Ok(Ok(status)) =
                tokio::time::timeout(Duration::from_millis(100), child.wait()).await
        {
            error = error.context(Fault {
                exit_code: status.code(),
                ..Fault::new("worker", "exited")
            });
        }
        if let Err(error) = self.terminate().await {
            tracing::warn!(
                event = "gpu_worker_termination_failed",
                os_error_code = error.raw_os_error()
            );
        }
        Err(error)
    }

    pub(crate) async fn load(
        mut self,
        key: ModelKey,
        hub_cache: std::path::PathBuf,
        voices: &Path,
        readback: bool,
        cancel: &mut tokio::sync::watch::Receiver<bool>,
    ) -> anyhow::Result<GpuSession> {
        let library = talechime::VoiceLibrary::open(voices)?;
        let expected = (key.backend.clone(), key.model.clone());
        let command = Command::Load {
            key,
            hub_cache,
            readback,
        };
        let result = self.exchange(command, super::cancelled(cancel)).await;
        match result {
            Ok((
                _,
                Outcome::Loaded {
                    capabilities,
                    readback,
                },
            )) if capabilities.backend == expected.0
                && capabilities.model.as_ref() == Some(&expected.1) =>
            {
                Ok(GpuSession {
                    client: self,
                    capabilities: *capabilities,
                    readback,
                    library,
                })
            }
            other => {
                self.terminate().await?;
                other?;
                anyhow::bail!(Fault::new("load", "unexpected_reply"))
            }
        }
    }

    pub(crate) async fn close(&mut self) -> anyhow::Result<()> {
        if self.child.is_none() {
            return Ok(());
        }
        let reply = self.request(Command::Shutdown).await;
        if let Some(child) = &mut self.child
            && matches!(reply, Ok(Outcome::Closed))
            && let Ok(status) = tokio::time::timeout(Duration::from_secs(2), child.wait()).await
        {
            let status = status.context(Fault::new("shutdown", "wait_failed"))?;
            self.child.take();
            if let Some(dir) = self.scratch.take() {
                dir.close()?;
            }
            ensure!(
                status.success(),
                Fault {
                    exit_code: status.code(),
                    ..Fault::new("shutdown", "exited")
                }
            );
            return Ok(());
        }
        self.terminate().await?;
        match reply? {
            Outcome::Closed => anyhow::bail!(Fault::new("shutdown", "timeout")),
            _ => anyhow::bail!(Fault::new("shutdown", "unexpected_reply")),
        }
    }

    pub(crate) async fn terminate(&mut self) -> std::io::Result<()> {
        if let Some(child) = &mut self.child {
            if child.try_wait()?.is_none() {
                child.kill().await?;
            }
            self.child.take();
        }
        if let Some(dir) = self.scratch.take() {
            dir.close()?;
        }
        Ok(())
    }
}

impl Drop for GpuClient {
    fn drop(&mut self) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        if let Err(error) = child.start_kill() {
            tracing::debug!(event = "gpu_worker_kill_failed", kind = ?error.kind());
        }
        let scratch = self.scratch.take();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move {
                if child.wait().await.is_ok() {
                    drop(scratch);
                } else if let Some(scratch) = scratch {
                    let _ = scratch.keep();
                }
            });
        } else if let Some(scratch) = scratch {
            let _ = scratch.keep();
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    fn test_key() -> ModelKey {
        ModelKey {
            backend: "test".into(),
            model: "private".into(),
            revision: "test".into(),
            text_revision: "test".into(),
        }
    }

    // Exercise real pipes and process reaping without creating executable files in temp.
    fn fixture(dir: &Path, response: &str) -> anyhow::Result<GpuClient> {
        let mut command = std::process::Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(format!("read -r request\n{response}"));
        GpuClient::spawn(command, &[], dir, Adapter::Cuda("GPU-test"))
    }

    #[tokio::test]
    async fn remote_render_keeps_the_model_and_original_pcm_rate() -> anyhow::Result<()> {
        use crate::engine::{RenderEngine, SynthVoice, SynthesisMode};
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let hub_cache = root.join("hub");
        let registry = talechime::Registry::with_storage_paths(
            root.join("data"),
            root.join("cache"),
            &talechime::DownloadConfig {
                cache_dir: hub_cache.clone(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let caps = registry
            .catalog()?
            .into_iter()
            .find(|c| c.backend == "kokoro")
            .context("Kokoro catalog")?;
        let model = caps.model.clone().context("Kokoro model")?;
        let version = isolated::VERSION;
        let replies = [
            serde_json::json!({"status":"loaded","capabilities":caps,"readback":false}),
            serde_json::json!({"status":"audio","count":1,"sample_rate":24000}),
            serde_json::json!({"status":"closed"}),
        ];
        for (index, outcome) in replies.into_iter().enumerate() {
            let id = index + 1;
            let reply = serde_json::json!({"version":version,"id":id,"outcome":outcome});
            let mut data = format!("{reply}\n").into_bytes();
            if id == 2 {
                data.extend(0.25f32.to_le_bytes());
            }
            std::fs::write(root.join(format!("reply-{id}")), data)?;
        }
        let client = fixture(
            root,
            "/bin/cat ../reply-1\nread -r unit\nprintf '%s' \"$unit\" > ../request\n/bin/cat ../reply-2\nread -r close\n/bin/cat ../reply-3",
        )?;
        let key = ModelKey::resolve(&registry, "kokoro", &model)?;
        let (_tx, mut cancel) = tokio::sync::watch::channel(false);
        let mut session = client
            .load(key, hub_cache, &root.join("voices"), false, &mut cancel)
            .await?;
        let pcm = SynthVoice::Direct("zf_001".into())
            .synthesize(
                &mut RenderEngine::Isolated(&mut session),
                "测试。",
                None,
                Default::default(),
                SynthesisMode::Planned,
                &mut cancel,
            )
            .await?;
        session.close().await?;
        let request: serde_json::Value =
            serde_json::from_slice(&std::fs::read(root.join("request"))?)?;
        assert_eq!(request["command"]["unit"]["voice"], "zf_001");
        assert_eq!(request["command"]["unit"]["planned"], true);
        assert_eq!(pcm.sample_rate, 24_000);
        assert_eq!(pcm.samples, [0.25]);
        Ok(())
    }

    #[tokio::test]
    async fn cancelling_partial_pcm_discards_the_entire_channel() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let header = serde_json::json!({"version":isolated::VERSION, "id":1, "outcome":{"status":"audio","sample_rate":24000,"count":2048}});
        let mut client = fixture(
            dir.path(),
            &format!("echo '{header}'\nprintf 'abcd'\n> started\nread -r next"),
        )?;
        let scratch = client.scratch_path()?.to_owned();
        let cancel = async {
            while !scratch.join("started").exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        let command = Command::Synthesize {
            unit: Synthesis::new("test", "voice", None, false, Default::default()),
        };
        let result =
            tokio::time::timeout(Duration::from_secs(5), client.exchange(command, cancel)).await?;
        assert_eq!(result.err().unwrap().to_string(), "cancelled");
        assert!(client.child.is_none());
        assert!(!scratch.exists());
        Ok(())
    }

    #[tokio::test]
    async fn cancelled_load_reaps_worker_before_returning() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let client = fixture(dir.path(), "> started\nread -r next")?;
        let scratch = client.scratch.as_ref().unwrap().path().to_owned();
        let (tx, mut cancel) = tokio::sync::watch::channel(false);
        let stop = async {
            while !scratch.join("started").exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            tx.send(true).unwrap();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(
                client.load(
                    test_key(),
                    dir.path().into(),
                    dir.path(),
                    false,
                    &mut cancel
                ),
                stop
            )
        })
        .await?;
        assert_eq!(result.err().unwrap().to_string(), "cancelled");
        assert!(!scratch.exists());
        Ok(())
    }

    #[tokio::test]
    async fn worker_failures_retain_command_and_protocol_reason() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        for (command, stage, reason) in [
            (
                Command::Load {
                    key: test_key(),
                    readback: false,
                    hub_cache: dir.path().into(),
                },
                "load",
                "model_unavailable",
            ),
            (
                Command::Synthesize {
                    unit: Synthesis::new("private", "private", None, false, Default::default()),
                },
                "synthesis",
                "invalid_pcm",
            ),
            (
                Command::Install {
                    id: "private".into(),
                    digest: "private".into(),
                },
                "synthesis",
                "installation_failed",
            ),
            (Command::Probe, "probe", "device_unavailable"),
        ] {
            let reply = serde_json::json!({"version":isolated::VERSION,"id":1,"outcome":{"status":"failed","reason":reason}});
            let mut client = fixture(dir.path(), &format!("echo '{reply}'"))?;
            let Err(error) = client.request(command).await else {
                anyhow::bail!("unexpected success")
            };
            assert_eq!(Fault::classify(&error), Fault::new(stage, reason));
            assert!(!error.to_string().contains("private"));
            client.terminate().await?;
        }
        Ok(())
    }

    #[tokio::test]
    async fn shutdown_waits_for_exit_and_cleans_scratch() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let reply =
            serde_json::json!({"version":isolated::VERSION,"id":1,"outcome":{"status":"closed"}});
        for code in [0, 23] {
            let mut client = fixture(dir.path(), &format!("echo '{reply}'\nexit {code}"))?;
            let scratch = client.scratch.as_ref().unwrap().path().to_owned();
            let result = client.close().await;
            if code == 0 {
                result?;
            } else {
                assert_eq!(Fault::classify(&result.unwrap_err()).exit_code, Some(code));
            }
            assert!(!scratch.exists());
        }
        Ok(())
    }

    #[tokio::test]
    async fn worker_exit_is_distinct_from_a_malformed_reply() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        for (script, reason, code) in [
            ("exit 23", "exited", Some(23)),
            ("echo private-output", "invalid_reply", None),
        ] {
            let mut client = fixture(dir.path(), script)?;
            let Err(error) = client.request(Command::Probe).await else {
                anyhow::bail!("unexpected successful probe");
            };
            assert_eq!(
                Fault::classify(&error),
                Fault {
                    exit_code: code,
                    ..Fault::new("worker", reason)
                }
            );
            assert!(!error.to_string().contains("private-output"));
        }
        Ok(())
    }
}
