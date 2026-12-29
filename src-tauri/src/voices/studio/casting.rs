//! Capture an approved Studio result before releasing its transient job.
use super::*;
use std::path::Path;
mod files;
pub(crate) use files::{active_normalized_audio, load_audio, load_normalized_audio, save};
use files::{capture, comparison_samples};
use tauri::Manager;
use tokio_util::sync::CancellationToken;

pub(crate) async fn generate(
    app: &tauri::AppHandle,
    id: &str,
    request: StudioRequest,
    path: &Path,
    cancel: &CancellationToken,
) -> Result<Option<super::super::LibraryVoice>, String> {
    let job_id = commands::submit_job(app.clone(), id.to_owned(), request).await?;
    let state = app.state::<StudioState>();
    let mut cancelled = false;
    let job = loop {
        let job = state
            .tasks
            .lock()
            .map_err(|_| "studio unavailable")?
            .get(job_id)
            .ok_or("unknown job")?;
        if job.state.terminal() {
            break job;
        }
        if !cancelled && cancel.is_cancelled() {
            cancelled = true;
            if let Ok(mut tasks) = state.tasks.lock() {
                let _ = tasks.cancel(job_id);
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(75)).await;
    };
    let result = if job.state == JobState::Succeeded && !cancel.is_cancelled() {
        let capture_app = app.clone();
        let snapshot = job.clone();
        let path = path.to_path_buf();
        tauri::async_runtime::spawn_blocking(move || {
            capture(&capture_app.state::<StudioState>(), &snapshot, &path)
        })
        .await
        .map_err(|error| error.to_string())
        .and_then(|result| result)
        .inspect_err(
            |_| tracing::error!(name: "host.audition_capture_failed", "audition capture failed"),
        )
    } else {
        Err("casting audition did not complete".into())
    };
    if let Some(id) = &job.candidate
        && !state
            .store
            .lock()
            .is_ok_and(|mut store| store.discard(id).is_ok())
    {
        tracing::warn!(job_id, "studio candidate cleanup failed");
    }
    if !state
        .tasks
        .lock()
        .is_ok_and(|mut tasks| commands::dismiss_job(&state, &mut tasks, job_id).is_ok())
    {
        tracing::warn!(job_id, "studio job cleanup failed");
    }
    result
}

pub(crate) async fn comparison_ready(path: std::path::PathBuf) -> bool {
    tauri::async_runtime::spawn_blocking(move || comparison_samples(&path).is_ok())
        .await
        .unwrap_or(false)
}

#[tokio::test]
async fn comparison_rejects_missing_corrupt_and_truncated_samples() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("clip.wav");
    assert!(!comparison_ready(path.clone()).await);
    std::fs::write(&path, b"not audio").unwrap();
    assert!(!comparison_ready(path.clone()).await);
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 24000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(&path, spec).unwrap();
    writer.write_sample(123_i16).unwrap();
    writer.finalize().unwrap();
    assert!(comparison_ready(path.clone()).await);
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(45)
        .unwrap();
    assert!(!comparison_ready(path).await);
}
