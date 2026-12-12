//! Synchronous publication of completed PCM units and reusable silence.
use super::{ChapterAudioError, ChapterAudioState};
use std::path::{Path, PathBuf};
use talechime::Pcm;

fn temporary(path: &Path) -> PathBuf {
    path.with_extension("wav.tmp")
}

/// 完整写入并同步后才以目标名发布，半写文件不获得产物名。
pub(super) fn write_wav(path: &Path, pcm: &Pcm) -> Result<f64, String> {
    let spec = hound::WavSpec {
        channels: pcm.channels,
        sample_rate: pcm.sample_rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let staged = temporary(path);
    let mut writer = hound::WavWriter::create(&staged, spec).map_err(|e| e.to_string())?;
    for sample in &pcm.samples {
        writer
            .write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
            .map_err(|e| e.to_string())?;
    }
    writer.finalize().map_err(|e| e.to_string())?;
    publish(&staged, path)?;
    Ok(pcm.samples.len() as f64 / f64::from(pcm.channels) / f64::from(pcm.sample_rate) * 1000.0)
}

fn publish(staged: &Path, path: &Path) -> Result<(), String> {
    // Windows FlushFileBuffers requires a handle opened for writing.
    std::fs::OpenOptions::new()
        .write(true)
        .open(staged)
        .and_then(|file| file.sync_all())
        .and_then(|()| std::fs::rename(staged, path))
        .map_err(|e| e.to_string())
}

pub(super) fn silence(
    state: &ChapterAudioState,
    run_id: &str,
    ms: u32,
    spec: hound::WavSpec,
) -> Result<(String, f64), ChapterAudioError> {
    let frames = (f64::from(ms) * f64::from(spec.sample_rate) / 1000.0).round() as u64;
    let key = format!(
        "silence:{run_id}:{}:{}:{frames}",
        spec.sample_rate, spec.channels
    );
    let id = crate::project::hash(key.as_bytes())[..32].to_owned();
    let path = state.run_dir(run_id).join(format!("silence-{id}.wav"));
    if !path.exists() {
        std::fs::create_dir_all(state.run_dir(run_id))
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        let file = tempfile::NamedTempFile::new_in(state.run_dir(run_id))
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        let mut wav = hound::WavWriter::new(file.as_file(), spec)
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        for _ in 0..frames * u64::from(spec.channels) {
            wav.write_sample(0i16)
                .map_err(|_| ChapterAudioError::WriteFailed)?;
        }
        wav.finalize().map_err(|_| ChapterAudioError::WriteFailed)?;
        file.as_file()
            .sync_all()
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        if let Err(e) = file.persist_noclobber(&path)
            && e.error.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(ChapterAudioError::WriteFailed);
        }
    }
    if !state.publish_media(&id, path) {
        return Err(ChapterAudioError::ReadFailed);
    }
    Ok((id, frames as f64 / f64::from(spec.sample_rate) * 1000.0))
}
