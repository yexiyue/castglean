//! Desktop-owned worker process. Staging is deleted only after child teardown.
use super::cuda::{diagnostics::Fault, staging};
use super::cuda_protocol::{
    Command, Failure, MAX_FRAME, MAX_PCM_BYTES, Outcome, Reply, Request, VERSION,
};
use anyhow::{Context, ensure};
use std::{path::Path, process::Stdio, time::Duration};
use talechime::Pcm;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout},
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

pub(crate) struct CudaClient {
    child: Option<Child>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    scratch: Option<tempfile::TempDir>,
    last_id: u32,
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
    pub(crate) fn start(binary: &Path, runtime: &Path, scratch: &Path) -> anyhow::Result<Self> {
        #[cfg(target_os = "macos")]
        let _ = runtime;
        let binary = binary.canonicalize()?;
        let scratch = staging::create(scratch)?;
        let mut command = std::process::Command::new(binary);
        command
            .arg(scratch.path())
            .current_dir(scratch.path())
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let windows =
                std::env::var_os("SystemRoot").context("Windows system root unavailable")?;
            let system = Path::new(&windows).join("System32");
            let dll_search = std::env::join_paths([runtime.canonicalize()?, system])?;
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
                .env(
                    "LD_LIBRARY_PATH",
                    std::env::join_paths([runtime, Path::new("/usr/local/cuda/lib64")])?,
                )
                .env("TMPDIR", scratch.path())
                .env("HOME", scratch.path());
        }
        let mut command = tokio::process::Command::from(command);
        let mut child = command.kill_on_drop(true).spawn()?;
        let input = child.stdin.take().context("CUDA worker stdin missing")?;
        let output = child.stdout.take().context("CUDA worker stdout missing")?;
        Ok(Self {
            child: Some(child),
            input,
            output: BufReader::new(output),
            scratch: Some(scratch),
            last_id: 0,
        })
    }

    pub(crate) async fn request(&mut self, command: Command) -> anyhow::Result<Outcome> {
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
        let id = self.last_id.checked_add(1).context(REQUEST)?;
        let mut request = serde_json::to_vec(&Request {
            version: VERSION,
            id,
            command,
        })
        .context(REQUEST)?;
        request.push(b'\n');
        ensure!(request.len() <= MAX_FRAME, REQUEST);
        self.last_id = id;
        let result = tokio::time::timeout(REQUEST_TIMEOUT, async {
            self.input.write_all(&request).await.context(PIPE)?;
            self.input.flush().await.context(PIPE)?;
            let mut reply = Vec::new();
            (&mut self.output)
                .take((MAX_FRAME + 1) as u64)
                .read_until(b'\n', &mut reply)
                .await
                .context(PIPE)?;
            ensure!(!reply.is_empty(), PIPE);
            ensure!(reply.len() <= MAX_FRAME && reply.ends_with(b"\n"), REPLY);
            let reply: Reply = serde_json::from_slice(&reply).context(REPLY)?;
            ensure!(reply.version == VERSION && reply.id == id, IDENTITY);
            Ok(reply.outcome)
        })
        .await;
        let mut error = match result {
            Ok(Ok(outcome)) => return checked(outcome, stage),
            Ok(Err(error)) => error,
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

    pub(crate) async fn synthesize(
        &mut self,
        text: String,
        voice: String,
        planned: bool,
    ) -> anyhow::Result<Pcm> {
        let outcome = self
            .request(Command::Synthesize {
                text,
                voice,
                planned,
            })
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
        let id = self.last_id;
        tokio::task::spawn_blocking(move || staging::take_pcm(&scratch, id, MAX_PCM_BYTES))
            .await
            .context(Fault::new("synthesis", "audio_task_failed"))?
            .context(Fault::new("synthesis", "invalid_audio"))
    }

    pub(crate) async fn terminate(&mut self) -> std::io::Result<()> {
        if let Some(child) = &mut self.child {
            if child.try_wait()?.is_none() {
                child.kill().await?;
            }
            self.child.take();
        }
        self.scratch.take();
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
    async fn worker_failures_retain_command_and_protocol_reason() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let binary = dir.path().join("worker");
        for (command, stage, reason) in [
            (
                Command::Load {
                    model: "private".into(),
                    hub_cache: dir.path().into(),
                },
                "load",
                "model_unavailable",
            ),
            (
                Command::Synthesize {
                    text: "private".into(),
                    voice: "private".into(),
                    planned: false,
                },
                "synthesis",
                "output_failed",
            ),
            (Command::Probe, "probe", "device_unavailable"),
        ] {
            let reply = serde_json::json!({"version":VERSION,"id":1,"outcome":{"status":"failed","reason":reason}});
            std::fs::write(
                &binary,
                format!("#!/bin/sh\nread -r request\necho '{reply}'\n"),
            )?;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700))?;
            let mut client = CudaClient::start(&binary, dir.path(), dir.path())?;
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
    async fn worker_exit_is_distinct_from_a_malformed_reply() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let binary = dir.path().join("worker");
        for (script, reason, code) in [
            ("exit 23", "exited", Some(23)),
            ("echo private-output", "invalid_reply", None),
        ] {
            std::fs::write(&binary, format!("#!/bin/sh\nread -r request\n{script}\n"))?;
            std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700))?;
            let mut client = CudaClient::start(&binary, dir.path(), dir.path())?;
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
