//! Desktop-owned worker process. Staging is deleted only after child teardown.
use super::cuda::staging;
use super::cuda_protocol::{Command, MAX_FRAME, MAX_PCM_BYTES, Outcome, Reply, Request, VERSION};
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

impl CudaClient {
    /// The caller supplies authenticated installation paths. The worker receives no credentials.
    pub(crate) fn start(binary: &Path, runtime: &Path, scratch: &Path) -> anyhow::Result<Self> {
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
        ensure!(self.child.is_some(), "CUDA worker is closed");
        let id = self
            .last_id
            .checked_add(1)
            .context("request IDs exhausted")?;
        let mut request = serde_json::to_vec(&Request {
            version: VERSION,
            id,
            command,
        })?;
        request.push(b'\n');
        ensure!(
            request.len() <= MAX_FRAME,
            "CUDA request exceeds frame budget"
        );
        self.last_id = id;
        let result = tokio::time::timeout(REQUEST_TIMEOUT, async {
            self.input.write_all(&request).await?;
            self.input.flush().await?;
            let mut reply = Vec::new();
            (&mut self.output)
                .take((MAX_FRAME + 1) as u64)
                .read_until(b'\n', &mut reply)
                .await?;
            ensure!(
                reply.len() <= MAX_FRAME && reply.ends_with(b"\n"),
                "invalid CUDA reply"
            );
            let reply: Reply = serde_json::from_slice(&reply)?;
            ensure!(
                reply.version == VERSION && reply.id == id,
                "CUDA reply identity mismatch"
            );
            Ok(reply.outcome)
        })
        .await;
        match result {
            Ok(Ok(outcome)) => Ok(outcome),
            failure => {
                if let Err(error) = self.terminate().await {
                    tracing::warn!(event = "cuda_worker_termination_failed", %error);
                }
                failure.context("CUDA worker timed out")?
            }
        }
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
        ensure!(matches!(outcome, Outcome::Audio), "CUDA synthesis failed");
        let scratch = self.scratch.as_ref().context("CUDA worker is closed")?;
        let scratch = scratch.path().to_owned();
        let id = self.last_id;
        tokio::task::spawn_blocking(move || staging::take_pcm(&scratch, id, MAX_PCM_BYTES)).await?
    }

    pub(crate) async fn terminate(&mut self) -> anyhow::Result<()> {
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
