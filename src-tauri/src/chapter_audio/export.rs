//! Frozen composition export, independent of synthesis and source files.
use super::{ChapterAudioError, ChapterAudioState, arrangement, playback, store};
use crate::database::entity::chapter_audio_run as run;
use sea_orm::{DatabaseConnection, TransactionTrait};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChapterExportView {
    pub id: String,
    pub run_id: String,
    pub revision: u32,
    pub status: String,
    pub completed: u32,
    pub total: u32,
    pub progress: Option<f64>,
    pub duration_ms: Option<f64>,
    pub filename: String,
}
struct Job {
    project_id: String,
    view: ChapterExportView,
    cancel: Arc<AtomicBool>,
    target: PathBuf,
}
#[derive(Default)]
pub(crate) struct ExportState(Mutex<HashMap<String, Job>>);
impl ExportState {
    pub(super) fn active_for(&self, project_id: &str) -> bool {
        self.0.lock().map_or(true, |jobs| {
            jobs.values()
                .any(|job| job.project_id == project_id && job.view.status == "running")
        })
    }
    pub(crate) fn active_count(&self) -> Result<u32, ChapterAudioError> {
        self.0
            .lock()
            .map_err(|_| ChapterAudioError::ReadFailed)
            .map(|jobs| {
                jobs.values()
                    .filter(|job| job.view.status == "running")
                    .count() as u32
            })
    }

    pub(crate) fn view(&self, id: &str) -> Result<ChapterExportView, ChapterAudioError> {
        self.0
            .lock()
            .map_err(|_| ChapterAudioError::ReadFailed)?
            .get(id)
            .map(|j| j.view.clone())
            .ok_or(ChapterAudioError::NotFound)
    }
    pub(crate) fn output_path(&self, id: &str) -> Result<PathBuf, ChapterAudioError> {
        let jobs = self.0.lock().map_err(|_| ChapterAudioError::ReadFailed)?;
        let job = jobs.get(id).ok_or(ChapterAudioError::NotFound)?;
        if job.view.status != "succeeded" {
            return Err(ChapterAudioError::Conflict);
        }
        Ok(job.target.clone())
    }

    pub(crate) fn cancel(&self, id: &str) -> Result<(), ChapterAudioError> {
        let jobs = self.0.lock().map_err(|_| ChapterAudioError::ReadFailed)?;
        jobs.get(id)
            .ok_or(ChapterAudioError::NotFound)?
            .cancel
            .store(true, Ordering::Relaxed);
        Ok(())
    }
    fn update(&self, id: &str, update: impl FnOnce(&mut ChapterExportView)) {
        if let Ok(mut jobs) = self.0.lock()
            && let Some(job) = jobs.get_mut(id)
        {
            update(&mut job.view);
        }
    }
}

fn fingerprint(path: &Path) -> std::io::Result<Option<(u64, std::time::SystemTime)>> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_file() && !m.file_type().is_symlink() => Ok(Some((m.len(), m.modified()?))),
        Ok(_) => Err(std::io::Error::other("target must be a regular file")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Streams and validates every PCM sample before atomic publication.
pub(super) fn write(
    inputs: &[PathBuf],
    target: &Path,
    expected: Option<(u64, std::time::SystemTime)>,
    cancel: &AtomicBool,
    progress: impl FnMut(u32, f64),
) -> Result<f64, ChapterAudioError> {
    write_file(
        inputs,
        target,
        expected,
        &|| cancel.load(Ordering::Relaxed),
        progress,
    )
}

pub(super) fn materialize(
    inputs: &[PathBuf],
    target: &Path,
    cancelled: impl Fn() -> bool,
) -> Result<f64, ChapterAudioError> {
    let expected = fingerprint(target).map_err(|_| ChapterAudioError::WriteFailed)?;
    write_file(inputs, target, expected, &cancelled, |_, _| {})
}

fn write_file(
    inputs: &[PathBuf],
    target: &Path,
    expected: Option<(u64, std::time::SystemTime)>,
    cancelled: &impl Fn() -> bool,
    progress: impl FnMut(u32, f64),
) -> Result<f64, ChapterAudioError> {
    let parent = target.parent().ok_or(ChapterAudioError::InvalidData)?;
    let temp =
        tempfile::NamedTempFile::new_in(parent).map_err(|_| ChapterAudioError::WriteFailed)?;
    // Buffer PCM samples before they reach the filesystem; hound writes samples individually.
    let sink = std::io::BufWriter::new(temp.as_file());
    let duration = compose(inputs, sink, cancelled, progress)?;
    temp.as_file()
        .sync_all()
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    if cancelled() {
        return Err(ChapterAudioError::Busy);
    }
    if fingerprint(target).map_err(|_| ChapterAudioError::WriteFailed)? != expected {
        return Err(ChapterAudioError::Conflict);
    }
    if expected.is_some() {
        temp.persist(target)
            .map_err(|_| ChapterAudioError::WriteFailed)?;
    } else {
        temp.persist_noclobber(target)
            .map_err(|_| ChapterAudioError::WriteFailed)?;
    }
    Ok(duration)
}

pub(super) fn read_spec(path: &Path) -> Result<(hound::WavSpec, f64), ChapterAudioError> {
    use std::io::Seek;
    let mut file = std::fs::File::open(path).map_err(|_| ChapterAudioError::ReadFailed)?;
    let length = file
        .metadata()
        .map_err(|_| ChapterAudioError::ReadFailed)?
        .len();
    let reader = hound::WavReader::new(&mut file).map_err(|_| ChapterAudioError::ReadFailed)?;
    let spec = reader.spec();
    if spec.bits_per_sample != 16
        || spec.sample_format != hound::SampleFormat::Int
        || !matches!(spec.channels, 1 | 2)
        || spec.sample_rate == 0
        || reader.len() == 0
        || !reader.len().is_multiple_of(u32::from(spec.channels))
    {
        return Err(ChapterAudioError::InvalidData);
    }
    let payload_bytes = u64::from(reader.len()) * 2;
    let duration = f64::from(reader.duration()) / f64::from(spec.sample_rate);
    let data_offset = file
        .stream_position()
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    if payload_bytes > length.saturating_sub(data_offset) {
        return Err(ChapterAudioError::InvalidData);
    }
    Ok((spec, duration))
}

fn compose<W: std::io::Write + std::io::Seek>(
    inputs: &[PathBuf],
    sink: W,
    cancelled: &impl Fn() -> bool,
    mut progress: impl FnMut(u32, f64),
) -> Result<f64, ChapterAudioError> {
    let mut specs = inputs.iter().map(|path| {
        if cancelled() {
            return Err(ChapterAudioError::Busy);
        }
        read_spec(path)
    });
    let (first, mut total_seconds) = specs.next().ok_or(ChapterAudioError::InvalidData)??;
    let mut output = first;
    let mut mixed = false;
    for input in specs {
        let (spec, seconds) = input?;
        mixed |= spec != first;
        output.channels = output.channels.max(spec.channels);
        total_seconds += seconds;
    }
    if mixed {
        output.sample_rate = 48_000;
    }
    let total_frames = (total_seconds * f64::from(output.sample_rate))
        .round()
        .max(1.0);
    let mut report =
        |completed, frames: u64| progress(completed, (frames as f64 / total_frames).min(1.0));
    report(0, 0);
    let mut writer =
        hound::WavWriter::new(sink, output).map_err(|_| ChapterAudioError::WriteFailed)?;
    let mut frames = 0u64;
    let mut exact_frames = 0.0;
    for (index, input) in inputs.iter().enumerate() {
        if cancelled() {
            return Err(ChapterAudioError::Busy);
        }
        let mut reader =
            hound::WavReader::open(input).map_err(|_| ChapterAudioError::ReadFailed)?;
        let source = reader.spec();
        let source_frames = u64::from(reader.duration());
        let exact_start = exact_frames;
        exact_frames +=
            source_frames as f64 * f64::from(output.sample_rate) / f64::from(source.sample_rate);
        let end = exact_frames.round() as u64;
        if source == output && end - frames == source_frames {
            let declared = reader.len();
            let mut count = 0;
            for sample in reader.samples::<i16>() {
                if count % 8192 == 0 {
                    if cancelled() {
                        return Err(ChapterAudioError::Busy);
                    }
                    report(
                        index as u32,
                        frames + u64::from(count / u32::from(output.channels)),
                    );
                }
                writer
                    .write_sample(sample.map_err(|_| ChapterAudioError::ReadFailed)?)
                    .map_err(|_| ChapterAudioError::WriteFailed)?;
                count += 1;
            }
            if count != declared {
                return Err(ChapterAudioError::InvalidData);
            }
        } else {
            convert_unit(
                &mut reader,
                output,
                frames..end,
                exact_start,
                cancelled,
                &mut writer,
                |frame| report(index as u32, frame),
            )?;
        }
        frames = end;
        report(index as u32 + 1, frames);
    }
    writer
        .finalize()
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    Ok(frames as f64 / f64::from(output.sample_rate) * 1000.0)
}

fn convert_unit<R: std::io::Read, W: std::io::Write + std::io::Seek>(
    reader: &mut hound::WavReader<R>,
    output: hound::WavSpec,
    frames: std::ops::Range<u64>,
    exact_start: f64,
    cancelled: &impl Fn() -> bool,
    writer: &mut hound::WavWriter<W>,
    mut report: impl FnMut(u64),
) -> Result<(), ChapterAudioError> {
    let source = reader.spec();
    let source_frames = reader.duration() as usize;
    let channels = usize::from(source.channels);
    let mut decoded = reader.samples::<i16>();
    let mut next_frame = || -> Result<[i16; 2], ChapterAudioError> {
        let mut sample = || {
            decoded
                .next()
                .ok_or(ChapterAudioError::InvalidData)?
                .map_err(|_| ChapterAudioError::ReadFailed)
        };
        let left = sample()?;
        let right = if channels == 2 { sample()? } else { left };
        Ok([left, right])
    };
    // Linear interpolation with two native frames of lookahead. Round cumulative
    // output positions so per-unit fractional samples cannot accumulate as drift.
    let mut left = next_frame()?;
    let mut right = if source_frames > 1 {
        next_frame()?
    } else {
        left
    };
    let mut offset = 0;
    let ratio = f64::from(source.sample_rate) / f64::from(output.sample_rate);
    for frame in frames {
        if frame % 4096 == 0 {
            if cancelled() {
                return Err(ChapterAudioError::Busy);
            }
            report(frame);
        }
        let position =
            ((frame as f64 - exact_start) * ratio).clamp(0.0, (source_frames - 1) as f64);
        let start = position as usize;
        while offset < start {
            offset += 1;
            left = right;
            if offset + 1 < source_frames {
                right = next_frame()?;
            }
        }
        let fraction = position - start as f64;
        for channel in 0..usize::from(output.channels) {
            let a = f64::from(left[channel]);
            let b = f64::from(right[channel]);
            writer
                .write_sample((a + (b - a) * fraction).round() as i16)
                .map_err(|_| ChapterAudioError::WriteFailed)?;
        }
    }
    // Validate unread samples too, including the last native frame when downsampling.
    for sample in decoded {
        sample.map_err(|_| ChapterAudioError::ReadFailed)?;
    }
    Ok(())
}

/// 只有当前采用版本可以导出；历史版本与待采用版本须先采用，采用前不写出文件。
pub(crate) fn require_adopted(row: &run::Model) -> Result<(), ChapterAudioError> {
    if row.status == "succeeded"
        && row.adoption == super::types::ChapterAudioAdoption::Adopted.as_str()
    {
        return Ok(());
    }
    Err(ChapterAudioError::Conflict)
}

/// The native picker can stay open while another operation changes the book.
/// Check the recording and its pause revision in one snapshot before admission.
pub(super) async fn confirm_selection(
    db: &DatabaseConnection,
    selected: &run::Model,
    pause_revision: u32,
) -> Result<(), ChapterAudioError> {
    let tx = db
        .begin()
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    let current = store::find(&tx, &selected.id).await?;
    require_adopted(&current)?;
    if current.project_id != selected.project_id || current.revision != selected.revision {
        return Err(ChapterAudioError::Conflict);
    }
    let arrangement = arrangement::read(&tx, &current).await?;
    if arrangement.stale || arrangement.revision != pause_revision {
        return Err(ChapterAudioError::Conflict);
    }
    tx.commit().await.map_err(|_| ChapterAudioError::ReadFailed)
}

pub(crate) fn start(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
) -> Result<Option<ChapterExportView>, ChapterAudioError> {
    let db = app.state::<DatabaseConnection>();
    let state = app.state::<ChapterAudioState>();
    let row = tauri::async_runtime::block_on(store::find(&*db, &run_id))?;
    if row.project_id != project_id {
        return Err(ChapterAudioError::NotFound);
    }
    require_adopted(&row)?;
    if !tauri::async_runtime::block_on(arrangement::valid(&*db, &row))? {
        return Err(ChapterAudioError::Conflict);
    }
    crate::project::source_asset_text(
        &store::sources_root(&crate::storage::data(&app)),
        &row.source_sha256,
    )
    .map_err(|_| ChapterAudioError::ReadFailed)?;
    let plan = tauri::async_runtime::block_on(playback::prepare(
        &db,
        &state,
        &project_id,
        &run_id,
        0,
        false,
    ))?;
    if plan.gap_index.is_some() || plan.entries.is_empty() {
        return Err(ChapterAudioError::InvalidData);
    }
    let inputs = plan
        .entries
        .iter()
        .map(|e| {
            state
                .media_path(&e.media_id)
                .ok_or(ChapterAudioError::ReadFailed)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("WAV", &["wav"])
        .set_file_name("chapter.wav")
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let mut target = file
        .into_path()
        .map_err(|_| ChapterAudioError::InvalidData)?;
    if target.extension().is_none() {
        target.set_extension("wav");
    }
    if !target
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("wav"))
    {
        return Err(ChapterAudioError::InvalidData);
    }
    let parent = target
        .parent()
        .ok_or(ChapterAudioError::InvalidData)?
        .canonicalize()
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    if parent.starts_with(
        crate::storage::data(&app)
            .canonicalize()
            .map_err(|_| ChapterAudioError::ReadFailed)?,
    ) {
        return Err(ChapterAudioError::InvalidData);
    }
    let filename = target.file_name().ok_or(ChapterAudioError::InvalidData)?;
    let destination = parent.join(filename);
    let filename = filename.to_string_lossy().into_owned();
    target = destination;
    let before = fingerprint(&target).map_err(|_| ChapterAudioError::WriteFailed)?;
    if before.is_some()
        && !app
            .dialog()
            .message("替换已有 WAV 文件？ / Replace the existing WAV file?")
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
    {
        return Ok(None);
    }
    let _admission = state.starting.blocking_lock();
    tauri::async_runtime::block_on(confirm_selection(&db, &row, plan.revision))?;
    let view = ChapterExportView {
        id: uuid::Uuid::new_v4().to_string(),
        run_id,
        revision: plan.revision,
        status: "running".into(),
        completed: 0,
        total: inputs.len() as u32,
        progress: None,
        duration_ms: None,
        filename,
    };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let exports = app.state::<ExportState>();
        let mut jobs = exports
            .0
            .lock()
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        if jobs.values().any(|j| j.view.status == "running") {
            return Err(ChapterAudioError::Busy);
        }
        if jobs.len() >= 32 {
            jobs.retain(|_, j| j.view.status == "running");
        }
        jobs.insert(
            view.id.clone(),
            Job {
                project_id,
                view: view.clone(),
                cancel: cancel.clone(),
                target: target.clone(),
            },
        );
    }
    drop(_admission);
    let id = view.id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let exports = app.state::<ExportState>();
        let outcome = write(&inputs, &target, before, &cancel, |completed, progress| {
            exports.update(&id, |view| {
                view.completed = completed;
                view.progress = Some(progress);
            });
        });
        let cancelled = cancel.load(Ordering::Relaxed);
        exports.update(&id, |v| match outcome {
            Ok(ms) => {
                v.status = "succeeded".into();
                v.progress = Some(1.0);
                v.duration_ms = Some(ms);
            }
            Err(_) if cancelled => v.status = "cancelled".into(),
            Err(_) => v.status = "failed".into(),
        });
        if outcome.is_ok() {
            crate::telemetry::capture_analytics(
                &app,
                "chapter_exported",
                serde_json::json!({ "format": "wav" }),
            );
        } else if !cancelled {
            tracing::error!(name: "host.chapter_export_failed", event = "chapter_export_failed");
        }
    });
    Ok(Some(view))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn export_path_requires_a_successful_job() {
        let exports = ExportState::default();
        let id = "export";
        let target = PathBuf::from("/chosen/chapter.wav");
        assert_eq!(exports.output_path(id), Err(ChapterAudioError::NotFound));
        exports.0.lock().unwrap().insert(
            id.into(),
            Job {
                project_id: "p".into(),
                view: ChapterExportView {
                    id: id.into(),
                    run_id: "run".into(),
                    revision: 0,
                    status: "running".into(),
                    completed: 0,
                    total: 1,
                    progress: None,
                    duration_ms: None,
                    filename: "chapter.wav".into(),
                },
                cancel: Arc::new(AtomicBool::new(false)),
                target: target.clone(),
            },
        );
        assert_eq!(exports.output_path(id), Err(ChapterAudioError::Conflict));
        exports.update(id, |view| view.status = "cancelled".into());
        assert_eq!(exports.output_path(id), Err(ChapterAudioError::Conflict));
        exports.update(id, |view| view.status = "succeeded".into());
        assert_eq!(exports.output_path(id).unwrap(), target);
    }

    fn wav(path: &Path, rate: u32, sample: i16) {
        let mut w = hound::WavWriter::create(
            path,
            hound::WavSpec {
                channels: 1,
                sample_rate: rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..rate / 10 {
            w.write_sample(sample).unwrap();
        }
        w.finalize().unwrap();
    }
    #[test]
    fn read_spec_rejects_truncated_pcm_payload() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("truncated.wav");
        wav(&input, 24_000, 1);
        assert!(read_spec(&input).is_ok());
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(&input)
            .unwrap();
        file.set_len(file.metadata().unwrap().len() - 2).unwrap();
        assert_eq!(read_spec(&input), Err(ChapterAudioError::InvalidData));
    }

    #[test]
    fn export_reports_progress_before_the_first_clip_finishes() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.wav");
        let b = dir.path().join("b.wav");
        for (index, rates) in [[96_000, 96_000], [24_000, 22_050]].into_iter().enumerate() {
            wav(&a, rates[0], 1);
            wav(&b, rates[1], 2);
            let mut seen = Vec::new();
            write(
                &[a.clone(), b.clone()],
                &dir.path().join(format!("out-{index}.wav")),
                None,
                &AtomicBool::new(false),
                |completed, fraction| seen.push((completed, fraction)),
            )
            .unwrap();
            assert!(
                seen.iter()
                    .any(|(completed, fraction)| *completed == 0 && *fraction > 0.0)
            );
            assert!(seen.windows(2).all(|pair| pair[0].1 <= pair[1].1));
            assert_eq!(seen.last().copied(), Some((2, 1.0)));
        }
    }

    #[test]
    fn export_is_ordered_and_failure_keeps_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.wav");
        let b = dir.path().join("b.wav");
        let out = dir.path().join("out.wav");
        wav(&a, 24000, 1);
        wav(&b, 24000, 2);
        assert_eq!(
            write(
                &[a.clone(), b.clone()],
                &out,
                None,
                &AtomicBool::new(false),
                |_, _| {}
            )
            .unwrap(),
            200.0
        );
        let bytes = std::fs::read(&out).unwrap();
        std::fs::write(&b, b"invalid WAV").unwrap();
        assert!(
            write(
                &[a.clone(), b],
                &out,
                fingerprint(&out).unwrap(),
                &AtomicBool::new(false),
                |_, _| {}
            )
            .is_err()
        );
        assert_eq!(std::fs::read(&out).unwrap(), bytes);
        assert!(
            write(
                &[a],
                &out,
                fingerprint(&out).unwrap(),
                &AtomicBool::new(true),
                |_, _| {}
            )
            .is_err()
        );
        assert_eq!(std::fs::read(&out).unwrap(), bytes);
    }
}

#[cfg(test)]
mod faults {
    use super::*;
    use std::io::{Cursor, Seek, SeekFrom, Write};
    struct FullDisk(Cursor<Vec<u8>>);
    impl Write for FullDisk {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if self.0.position() > 80 {
                return Err(std::io::Error::from_raw_os_error(28));
            }
            self.0.write(bytes)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    impl Seek for FullDisk {
        fn seek(&mut self, from: SeekFrom) -> std::io::Result<u64> {
            self.0.seek(from)
        }
    }
    #[test]
    fn full_disk_corruption_and_target_change_fail_without_publish() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source.wav");
        let target = root.path().join("target.wav");
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut w = hound::WavWriter::create(&source, spec).unwrap();
        for _ in 0..100 {
            w.write_sample(1i16).unwrap();
        }
        w.finalize().unwrap();
        assert_eq!(
            compose(
                std::slice::from_ref(&source),
                FullDisk(Cursor::new(vec![])),
                &|| false,
                |_, _| {}
            )
            .unwrap_err(),
            ChapterAudioError::WriteFailed
        );
        std::fs::write(&target, b"original").unwrap();
        let before = fingerprint(&target).unwrap();
        let result = write(
            std::slice::from_ref(&source),
            &target,
            before,
            &AtomicBool::new(false),
            |_, _| {
                std::fs::write(&target, b"changed by another process").unwrap();
            },
        );
        assert_eq!(result.unwrap_err(), ChapterAudioError::Conflict);
        assert_eq!(
            std::fs::read(&target).unwrap(),
            b"changed by another process"
        );
        std::fs::write(&source, b"corrupt").unwrap();
        assert!(
            write(
                &[source],
                &target,
                fingerprint(&target).unwrap(),
                &AtomicBool::new(false),
                |_, _| {}
            )
            .is_err()
        );
        assert_eq!(
            std::fs::read(&target).unwrap(),
            b"changed by another process"
        );
    }
}

#[cfg(test)]
mod composition_tests {
    use super::*;
    #[test]
    fn paused_export_uses_the_playback_pcm_and_preserves_order() {
        let root = tempfile::tempdir().unwrap();
        let state = ChapterAudioState::new(root.path().join("audio"));
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 22050,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut inputs = vec![];
        for (name, sample) in [("a.wav", 100i16), ("b.wav", -100i16)] {
            let path = root.path().join(name);
            let mut w = hound::WavWriter::create(&path, spec).unwrap();
            for _ in 0..2205 {
                w.write_sample(sample).unwrap();
            }
            w.finalize().unwrap();
            inputs.push(path);
        }
        let (silence, ms) = playback::silence(&state, "run", 810, spec).unwrap();
        inputs.insert(1, state.media_path(&silence).unwrap());
        let target = root.path().join("out.wav");
        let duration = write(&inputs, &target, None, &AtomicBool::new(false), |_, _| {}).unwrap();
        assert!((duration - (200.0 + ms)).abs() < 0.001);
        let samples = hound::WavReader::open(&target)
            .unwrap()
            .samples::<i16>()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(samples[..2205].iter().all(|s| *s == 100));
        assert!(samples[2205..samples.len() - 2205].iter().all(|s| *s == 0));
        assert!(samples[samples.len() - 2205..].iter().all(|s| *s == -100));
        let non_directory = root.path().join("file");
        std::fs::write(&non_directory, b"not a directory").unwrap();
        assert!(
            write(
                &inputs,
                &non_directory.join("out.wav"),
                None,
                &AtomicBool::new(false),
                |_, _| {}
            )
            .is_err()
        );
    }
}
