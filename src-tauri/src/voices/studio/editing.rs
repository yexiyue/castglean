//! Reference editing uses source frames, never rounded display timestamps.
use super::{StagedReferenceAudio, StudioState};
use std::io::Cursor;
use tauri::Manager;

const INVALID: &str = "invalid_reference";

pub(super) fn encode(
    rate: u32,
    channels: u16,
    samples: impl Iterator<Item = i16>,
) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let spec = hound::WavSpec {
        channels,
        sample_rate: rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut out = hound::WavWriter::new(Cursor::new(&mut bytes), spec).map_err(|_| INVALID)?;
    for value in samples {
        out.write_sample(value).map_err(|_| INVALID)?;
    }
    out.finalize().map_err(|_| INVALID)?;
    Ok(bytes)
}

struct Clip {
    rate: u32,
    channels: u16,
    pcm: Vec<f32>,
}
impl Clip {
    fn load(bytes: &[u8]) -> Result<Self, String> {
        super::reference::wav_duration(bytes)?;
        let mut source = hound::WavReader::new(Cursor::new(bytes)).map_err(|_| INVALID)?;
        let spec = source.spec();
        let pcm = match spec.sample_format {
            hound::SampleFormat::Float => source.samples::<f32>().collect::<Result<Vec<_>, _>>(),
            hound::SampleFormat::Int => {
                let scale = 2.0f32.powi(i32::from(spec.bits_per_sample) - 1);
                source
                    .samples::<i32>()
                    .map(|v| v.map(|s| s as f32 / scale))
                    .collect::<Result<Vec<_>, _>>()
            }
        }
        .map_err(|_| INVALID)?;
        Ok(Self {
            rate: spec.sample_rate,
            channels: spec.channels,
            pcm,
        })
    }

    fn inspect(&self) -> ClipReport {
        let channels = usize::from(self.channels);
        let frames = self.pcm.len() / channels;
        let block = (self.rate as usize / 50).max(1);
        let mut levels = Vec::new();
        let mut overloaded = Vec::new();
        let mut clipped = false;
        let mut peak = 0.0f32;
        for chunk in self.pcm.chunks(block * channels) {
            let mut energy = 0.0f64;
            let mut over = false;
            for &s in chunk {
                over |= s.abs() >= 0.999;
                peak = peak.max(s.abs());
                energy += f64::from(s).powi(2);
            }
            overloaded.push(over);
            clipped |= over;
            levels.push((energy / chunk.len() as f64).sqrt() as f32);
        }
        let mut sorted = levels.clone();
        sorted.sort_unstable_by(f32::total_cmp);
        let floor = sorted[sorted.len() / 10];
        let high = sorted[sorted.len() * 9 / 10];
        let threshold = (high * 0.05).max(0.002);
        let active = |v: &f32| *v >= threshold;
        let first = levels.iter().position(active).unwrap_or(0);
        let end = levels
            .iter()
            .rposition(active)
            .map_or(levels.len(), |v| v + 1);
        let active_frames: usize = levels
            .iter()
            .enumerate()
            .filter(|(_, v)| active(v))
            .map(|(idx, _)| block.min(frames - idx * block))
            .sum();
        let range = |a: usize, b: usize| {
            [
                (a.saturating_sub(5) * block) as u32,
                ((b + 5) * block).min(frames) as u32,
            ]
        };
        ClipReport {
            frames: frames as u32,
            rate: self.rate,
            trim: range(first, end),
            suggestions: recommended_windows(&levels, &overloaded, threshold, block, self.rate)
                .into_iter()
                .map(|(start, stop)| range(start, stop))
                .filter(|r| *r != [0, frames as u32])
                .collect(),
            active_frames: active_frames as u32,
            clipped,
            quiet: peak < 0.05,
            noisy: if high > 0.01 && levels.len() >= 50 && floor > 0.0 {
                Some(floor > high * 0.25)
            } else {
                None
            },
        }
    }

    fn selection_peaks(&self, start: u32, end: u32) -> Result<Vec<f32>, String> {
        let n = usize::from(self.channels);
        if start >= end || end as usize > self.pcm.len() / n {
            return Err(INVALID.into());
        }
        let count = (end - start) as usize;
        let bins = count.min(1024);
        let mut peaks = vec![0.0f32; bins];
        for (index, frame) in self.pcm[start as usize * n..end as usize * n]
            .chunks_exact(n)
            .enumerate()
        {
            let bin = index * bins / count;
            for &v in frame {
                peaks[bin] = peaks[bin].max(v.abs().min(1.0));
            }
        }
        Ok(peaks)
    }
    fn render(&self, edit: ClipEdit) -> Result<Vec<u8>, String> {
        let n = usize::from(self.channels);
        let from = edit.start as usize * n;
        let to = edit.end as usize * n;
        if from >= to || to > self.pcm.len() || to - from > (25 * 1024 * 1024 - 44) / 2 {
            return Err(INVALID.into());
        }
        let samples = &self.pcm[from..to];
        let mut mean = vec![0.0f64; n];
        if edit.remove_dc {
            for (i, &v) in samples.iter().enumerate() {
                mean[i % n] += f64::from(v);
            }
            for v in &mut mean {
                *v /= (samples.len() / n) as f64;
            }
        }
        let centered = || {
            samples
                .iter()
                .enumerate()
                .map(|(i, &v)| f64::from(v) - mean[i % n])
        };
        let peak = centered().map(f64::abs).fold(0.0, f64::max);
        if peak < 1e-6 {
            return Err("silent_reference".into());
        }
        let gain = if edit.normalize {
            let rms = (centered().map(|s| s * s).sum::<f64>() / samples.len() as f64).sqrt();
            (0.1 / rms).min(0.95 / peak).min(10.0)
        } else {
            1.0
        };
        encode(
            self.rate,
            self.channels,
            centered().map(|s| (s * gain * 32768.0).round() as i16),
        )
    }
}

// Acoustic candidates only. A pause separates possible takes, it cannot
// establish a speaker change. Use prefix sums so long recordings stay linear.
fn recommended_windows(
    levels: &[f32],
    overloaded: &[bool],
    threshold: f32,
    block: usize,
    rate: u32,
) -> Vec<(usize, usize)> {
    let blocks = |ms: usize| (rate as usize * ms).div_ceil(block * 1000);
    let width = blocks(12_000);
    let minimum = blocks(1_500);
    let gap = blocks(600);
    let mut runs = Vec::new();
    let mut start = None;
    let mut last = 0;
    let mut prefix = vec![(0usize, 0usize)];
    for (i, &v) in levels.iter().enumerate() {
        let (audible, clipped) = prefix[i];
        let active = v >= threshold;
        prefix.push((
            audible + usize::from(active),
            clipped + usize::from(overloaded[i]),
        ));
        if active {
            if let Some(first) = start
                && i - last >= gap
            {
                runs.push((first, last));
                start = None;
            }
            start.get_or_insert(i);
            last = i + 1;
        }
    }
    if let Some(first) = start {
        runs.push((first, last));
    }
    let mut selected: Vec<(usize, usize)> = Vec::new();
    // At most three passes. Penalize clipped frames and cuts through loud
    // signal. A 100 ms margin is added on each side by the caller.
    for _ in 0..3 {
        let mut best = None;
        for &(first, stop) in &runs {
            let len = width.min(stop - first);
            if len < minimum {
                continue;
            }
            for a in first..=stop - len {
                let b = a + len;
                if selected.iter().any(|&(s, e)| a < e + 10 && b + 10 > s) {
                    continue;
                }
                let active = prefix[b].0 - prefix[a].0;
                let clipped = prefix[b].1 - prefix[a].1;
                if active < minimum || 2 * active < len || 5 * clipped > len {
                    continue;
                }
                let cut = usize::from(a > first && levels[a] >= threshold)
                    + usize::from(b < stop && levels[b - 1] >= threshold);
                let score = active as i64 * 4
                    - clipped as i64 * 16
                    - (len - active) as i64
                    - cut as i64 * 20;
                if score > 0 && best.is_none_or(|(value, _, _)| score > value) {
                    best = Some((score, a, b));
                }
            }
        }
        let Some((_, a, b)) = best else {
            break;
        };
        selected.push((a, b));
    }
    selected
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct ClipReport {
    frames: u32,
    rate: u32,
    trim: [u32; 2],
    suggestions: Vec<[u32; 2]>,
    active_frames: u32,
    clipped: bool,
    quiet: bool,
    noisy: Option<bool>,
}
#[derive(serde::Deserialize, specta::Type)]
pub(crate) struct ClipEdit {
    start: u32,
    end: u32,
    normalize: bool,
    remove_dc: bool,
}

// System captures and their edits are always mono PCM16. Detect once per
// immutable handle so inspection, confirmation and final creation agree.
pub(super) fn system_speech(wav: &[u8]) -> bool {
    let Ok(mut reader) = hound::WavReader::new(Cursor::new(wav)) else {
        return false;
    };
    let spec = reader.spec();
    if spec.channels != 1 || spec.bits_per_sample != 16 {
        return false;
    }
    let Ok(samples) = reader.samples::<i16>().collect::<Result<Vec<_>, _>>() else {
        return false;
    };
    super::capture::has_speech(&samples, spec.sample_rate)
}

pub(super) fn validate_reference(wav: &[u8]) -> Result<(), String> {
    if Clip::load(wav)?.inspect().active_frames == 0 {
        return Err("silent_reference".into());
    }
    Ok(())
}

fn read(app: &tauri::AppHandle, audio: &str) -> Result<Clip, String> {
    let bytes = app
        .state::<StudioState>()
        .store
        .lock()
        .map_err(|_| INVALID)?
        .read_media_bytes(audio)?;
    Clip::load(&bytes)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn inspect_voice_clip(
    app: tauri::AppHandle,
    audio: String,
) -> Result<ClipReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut report = read(&app, &audio)?.inspect();
        let state = app.state::<StudioState>();
        if state
            .store
            .lock()
            .map_err(|_| INVALID)?
            .require_speech(&audio)
            .is_err()
        {
            report.active_frames = 0;
            report.suggestions.clear();
        }
        Ok(report)
    })
    .await
    .map_err(|_| INVALID)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn voice_selection_peaks(
    app: tauri::AppHandle,
    audio: String,
    start: u32,
    end: u32,
) -> Result<Vec<f32>, String> {
    tauri::async_runtime::spawn_blocking(move || read(&app, &audio)?.selection_peaks(start, end))
        .await
        .map_err(|_| INVALID)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn edit_voice_clip(
    app: tauri::AppHandle,
    audio: String,
    edit: ClipEdit,
) -> Result<StagedReferenceAudio, String> {
    tauri::async_runtime::spawn_blocking(move || render_clip(&app, &audio, edit))
        .await
        .map_err(|_| INVALID)?
}

pub(super) fn render_clip(
    app: &tauri::AppHandle,
    audio: &str,
    edit: ClipEdit,
) -> Result<StagedReferenceAudio, String> {
    let wav = read(app, audio)?.render(edit)?;
    validate_reference(&wav)?;
    let duration = super::reference::wav_duration(&wav)?;
    let state = app.state::<StudioState>();
    let mut store = state.store.lock().map_err(|_| INVALID)?;
    if !store.media.contains_key(audio) {
        return Err("reference_expired".into());
    }
    let mut provenance = store.input(audio)?;
    provenance.processed = true;
    let audio = store.stage(&wav, provenance)?;
    Ok(StagedReferenceAudio {
        audio,
        duration,
        file_name: "Clip.wav".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn detail_peaks_use_only_selected_frames_and_all_channels() {
        let mut clip = Clip {
            rate: 16000,
            channels: 2,
            pcm: vec![0.0; 32000],
        };
        clip.pcm[17] = 0.75;
        clip.pcm[20] = 0.25;
        assert_eq!(clip.selection_peaks(8, 11).unwrap(), vec![0.75, 0.0, 0.25]);
        assert_eq!(clip.selection_peaks(8, 9).unwrap(), vec![0.75]);
        assert_eq!(clip.selection_peaks(0, 16000).unwrap().len(), 1024);
        assert!(clip.selection_peaks(7, 7).is_err());
        assert!(clip.selection_peaks(0, u32::MAX).is_err());
        assert_eq!(clip.inspect().noisy, None);
    }

    #[test]
    fn weak_and_uncertain_samples_are_distinct_from_silence() {
        let clip = Clip {
            rate: 16000,
            channels: 1,
            pcm: vec![0.01; 8000],
        };
        let report = clip.inspect();
        assert!(report.quiet && report.active_frames > 0);
        assert_eq!(report.noisy, None);
        assert!(
            validate_reference(
                &clip
                    .render(ClipEdit {
                        start: 0,
                        end: 8000,
                        normalize: false,
                        remove_dc: false
                    })
                    .unwrap()
            )
            .is_ok()
        );
        assert!(
            validate_reference(&encode(16000, 1, std::iter::repeat_n(0i16, 8000)).unwrap())
                .is_err()
        );
    }
    #[test]
    fn stereo_selection_uses_frames() {
        let wav = encode(16000, 2, [10, 20, 30, 40, 50, 60].into_iter()).unwrap();
        let clip = Clip::load(&wav).unwrap();
        let edit = |start, end| ClipEdit {
            start,
            end,
            normalize: false,
            remove_dc: false,
        };
        let out = clip.render(edit(1, 3)).unwrap();
        let mut reader = hound::WavReader::new(Cursor::new(out)).unwrap();
        assert_eq!(
            reader
                .samples::<i16>()
                .map(Result::unwrap)
                .collect::<Vec<_>>(),
            [30, 40, 50, 60]
        );
        assert!(clip.render(edit(2, 2)).is_err());
        assert!(clip.render(edit(0, 4)).is_err());
        assert_eq!(clip.inspect().frames, 3);
    }
    #[test]
    fn silence_padding_clipping_and_normalization() {
        let mut clip = Clip {
            rate: 1000,
            channels: 1,
            pcm: vec![0.0; 2000],
        };
        assert_eq!(clip.inspect().active_frames, 0);
        let edit = || ClipEdit {
            start: 0,
            end: 2000,
            normalize: true,
            remove_dc: true,
        };
        assert!(clip.render(edit()).is_err());
        clip.pcm[500..1500].fill(0.02);
        assert!(clip.inspect().quiet);
        clip.pcm[600] = 1.0;
        let report = clip.inspect();
        assert_eq!(report.trim, [400, 1600]);
        assert_eq!(report.active_frames, 1000);
        assert!(report.clipped);
        let output = Clip::load(&clip.render(edit()).unwrap()).unwrap();
        assert!(output.pcm.iter().all(|v| v.abs() <= 0.951));
        assert!(output.pcm.iter().sum::<f32>().abs() < 0.05);
    }

    #[test]
    fn recommendation_cutoffs_use_20_ms_frames() {
        let run = |levels: &[f32], clipped: usize| {
            let flags: Vec<_> = (0..levels.len()).map(|i| i < clipped).collect();
            recommended_windows(levels, &flags, 0.002, 320, 16_000)
        };
        assert!(run(&[0.1; 74], 0).is_empty());
        assert_eq!(run(&[0.1; 75], 0), [(0, 75)]);
        assert_eq!(run(&[0.1; 100], 20), [(0, 100)]);
        assert!(run(&[0.1; 100], 21).is_empty());
        let mut levels = [0.1; 230];
        levels[100..129].fill(0.);
        assert_eq!(run(&levels, 0), [(0, 230)]);
        levels[129] = 0.;
        assert_eq!(run(&levels, 0), [(0, 100), (130, 230)]);
    }

    #[test]
    fn recommendations_preserve_edges_rank_clean_takes_and_reject_unreliable_signal() {
        let mut clip = Clip {
            rate: 16000,
            channels: 1,
            pcm: vec![0.; 16_000 * 22],
        };
        let frames = |s: usize| s * 16000;
        assert!(clip.inspect().suggestions.is_empty());
        clip.pcm[frames(1)..frames(2)].fill(0.1);
        assert!(clip.inspect().suggestions.is_empty());
        clip.pcm[frames(3)..frames(7)].fill(0.1);
        clip.pcm[frames(8)..frames(12)].fill(1.0);
        clip.pcm[frames(13)..frames(18)].fill(0.08);
        clip.pcm[frames(19)..frames(22)].fill(0.08);
        let report = clip.inspect();
        assert_eq!(
            report.suggestions,
            vec![[206400, 289600], [46400, 113600], [302400, 352000]]
        );
        assert_eq!(report.trim, [14400, 352000]);
        // Retain the full original and never offer several overlapping views of it.
        clip.pcm.fill(0.12);
        let windows = clip.inspect().suggestions;
        assert_eq!(windows.len(), 1);
        assert!(windows[0][1] <= 195200);
        clip.pcm.truncate(16000 * 3);
        assert!(clip.inspect().suggestions.is_empty());
    }
}
