//! Desktop-owned worker process. Staging is deleted only after child teardown.
use super::cuda::diagnostics::Fault;
use crate::chapter_audio::WorkerUnit;
use anyhow::{Context, ensure};
use std::{path::Path, process::Stdio, time::Duration};
use talechime::Pcm;
use talechime::isolated::{self, Channel, ChannelError, Failure, MAX_PCM_BYTES, Outcome};
use tokio::{
    io::BufReader,
    process::{Child, ChildStdin, ChildStdout},
};

type Command = talechime::isolated::Command<WorkerUnit>;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(360);

pub(crate) struct CudaClient {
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
        Failure::SynthesisFailed => "synthesis_failed",
        Failure::OutputFailed => "output_failed",
    };
    anyhow::bail!(Fault::new(stage, reason))
}

impl CudaClient {
    /// The caller supplies authenticated installation paths. The worker receives no credentials.
    pub(crate) fn start(
        binary: &Path,
        runtime: &[std::path::PathBuf],
        scratch: &Path,
        gpu: &str,
    ) -> anyhow::Result<Self> {
        #[cfg(target_os = "macos")]
        let _ = runtime;
        let binary = binary.canonicalize()?;
        let scratch = isolated::create_scratch(scratch)?;
        let mut command = std::process::Command::new(binary);
        command
            .arg(scratch.path())
            .current_dir(scratch.path())
            .env_clear()
            .env("CUDA_VISIBLE_DEVICES", gpu)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let windows =
                std::env::var_os("SystemRoot").context("Windows system root unavailable")?;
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
        let input = child.stdin.take().context("CUDA worker stdin missing")?;
        let output = child.stdout.take().context("CUDA worker stdout missing")?;
        Ok(Self {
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
            Command::Synthesize { .. } => "synthesis",
            Command::Shutdown => "shutdown",
        };
        let child = self.child.as_mut().context(CLOSED)?;
        let deadline = if matches!(command, Command::Probe | Command::Shutdown) {
            Duration::from_secs(20)
        } else {
            REQUEST_TIMEOUT
        };
        // Only interrupt pipe I/O. Startup, reaping and blocking PCM reads own
        // the scratch directory and must finish before the chapter releases it.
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
                event = "cuda_worker_termination_failed",
                os_error_code = error.raw_os_error()
            );
        }
        Err(error)
    }

    pub(crate) async fn load(
        mut self,
        command: Command,
        cancel: &mut tokio::sync::watch::Receiver<bool>,
    ) -> anyhow::Result<Self> {
        let result = self.exchange(command, super::cancelled(cancel)).await;
        if matches!(result, Ok((_, Outcome::Loaded))) {
            return Ok(self);
        }
        self.terminate().await?;
        result?;
        anyhow::bail!(Fault::new("load", "unexpected_reply"))
    }

    pub(crate) async fn synthesize(
        &mut self,
        unit: WorkerUnit,
        cancel: &mut tokio::sync::watch::Receiver<bool>,
    ) -> anyhow::Result<Pcm> {
        let (id, outcome) = self
            .exchange(Command::Synthesize { unit }, super::cancelled(cancel))
            .await?;
        ensure!(
            matches!(outcome, Outcome::Audio),
            Fault::new("synthesis", "unexpected_reply")
        );
        let scratch = self
            .scratch
            .as_ref()
            .context(Fault::new("worker", "closed"))?;
        let scratch = scratch.path().to_owned();
        tokio::task::spawn_blocking(move || isolated::take_pcm(&scratch, id, MAX_PCM_BYTES))
            .await
            .context(Fault::new("synthesis", "audio_task_failed"))?
            .context(Fault::new("synthesis", "invalid_audio"))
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

impl Drop for CudaClient {
    fn drop(&mut self) {
        let Some(mut child) = self.child.take() else {
            return;
        };
        if let Err(error) = child.start_kill() {
            tracing::debug!(event = "cuda_worker_kill_failed", kind = ?error.kind());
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
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn cancelled_load_reaps_worker_before_returning() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let binary = dir.path().join("worker");
        std::fs::write(
            &binary,
            "#!/bin/sh\nread -r request\n> started\nread -r next\n",
        )?;
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700))?;
        let client = CudaClient::start(&binary, &[], dir.path(), "GPU-test")?;
        let scratch = client.scratch.as_ref().unwrap().path().to_owned();
        let (tx, mut cancel) = tokio::sync::watch::channel(false);
        let command = Command::Load {
            backend: "test".into(),
            model: "test".into(),
            hub_cache: dir.path().into(),
            voices: dir.path().into(),
        };
        let stop = async {
            while !scratch.join("started").exists() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            tx.send(true).unwrap();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(client.load(command, &mut cancel), stop)
        })
        .await?;
        assert_eq!(result.err().unwrap().to_string(), "cancelled");
        assert!(!scratch.exists());
        Ok(())
    }

    #[tokio::test]
    async fn worker_failures_retain_command_and_protocol_reason() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let binary = dir.path().join("worker");
        for (command, stage, reason) in [
            (
                Command::Load {
                    backend: "test".into(),
                    voices: dir.path().into(),
                    model: "private".into(),
                    hub_cache: dir.path().into(),
                },
                "load",
                "model_unavailable",
            ),
            (
                Command::Synthesize {
                    unit: WorkerUnit {
                        text: "private".into(),
                        voice: "private".into(),
                        continuous: false,
                        style: None,
                        reference: None,
                    },
                },
                "synthesis",
                "output_failed",
            ),
            (Command::Probe, "probe", "device_unavailable"),
        ] {
            let reply = serde_json::json!({"version":isolated::VERSION,"id":1,"outcome":{"status":"failed","reason":reason}});
            std::fs::write(
                &binary,
                format!("#!/bin/sh\nread -r request\necho '{reply}'\n"),
            )?;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700))?;
            let mut client =
                CudaClient::start(&binary, &[dir.path().to_owned()], dir.path(), "GPU-test")?;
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
        let binary = dir.path().join("worker");
        let reply =
            serde_json::json!({"version":isolated::VERSION,"id":1,"outcome":{"status":"closed"}});
        for code in [0, 23] {
            std::fs::write(
                &binary,
                format!("#!/bin/sh\nread -r request\necho '{reply}'\nexit {code}\n"),
            )?;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700))?;
            let mut client =
                CudaClient::start(&binary, &[dir.path().to_owned()], dir.path(), "GPU-test")?;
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
        let binary = dir.path().join("worker");
        for (script, reason, code) in [
            ("exit 23", "exited", Some(23)),
            ("echo private-output", "invalid_reply", None),
        ] {
            std::fs::write(&binary, format!("#!/bin/sh\nread -r request\n{script}\n"))?;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700))?;
            let mut client =
                CudaClient::start(&binary, &[dir.path().to_owned()], dir.path(), "GPU-test")?;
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
