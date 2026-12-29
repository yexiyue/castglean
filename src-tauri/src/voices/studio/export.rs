//! Multi-format export for studio audition and reference WAV audio.
use flacenc::bitsink::ByteSink;
use flacenc::component::BitRepr;
use flacenc::error::Verify;
use serde::{Deserialize, Serialize};
use std::io::{Cursor, Write};
use std::num::{NonZeroU8, NonZeroU32};
use std::path::PathBuf;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tempfile::NamedTempFile;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub(crate) enum VoiceAudioFormat {
    Wav,
    Mp3,
    Flac,
    Ogg,
}

impl VoiceAudioFormat {
    pub(crate) const fn extension(self) -> &'static str {
        match self {
            Self::Wav => "wav",
            Self::Mp3 => "mp3",
            Self::Flac => "flac",
            Self::Ogg => "ogg",
        }
    }

    pub(crate) const fn filter_name(self) -> &'static str {
        match self {
            Self::Wav => "WAV",
            Self::Mp3 => "MP3",
            Self::Flac => "FLAC",
            Self::Ogg => "OGG Vorbis",
        }
    }
}

struct DecodedPcm {
    sample_rate: u32,
    channels: u16,
    /// Interleaved f32 samples in [-1.0, 1.0].
    samples: Vec<f32>,
}

fn decode_wav(wav_bytes: &[u8]) -> Result<DecodedPcm, String> {
    let mut reader = hound::WavReader::new(Cursor::new(wav_bytes)).map_err(|e| e.to_string())?;
    let spec = reader.spec();
    if spec.channels == 0 || spec.sample_rate == 0 {
        return Err("empty or invalid audio".into());
    }
    let frames = reader.duration() as usize;
    if frames == 0 {
        return Err("empty audio".into());
    }
    let mut samples = Vec::with_capacity(frames.saturating_mul(usize::from(spec.channels)));
    match spec.sample_format {
        hound::SampleFormat::Float => {
            for sample in reader.samples::<f32>() {
                let value = sample.map_err(|e| e.to_string())?;
                if !value.is_finite() {
                    return Err("invalid audio samples".into());
                }
                samples.push(value.clamp(-1.0, 1.0));
            }
        }
        hound::SampleFormat::Int => {
            if !(1..=32).contains(&spec.bits_per_sample) {
                return Err("unsupported PCM bit depth".into());
            }
            let scale = 2.0f32.powi(i32::from(spec.bits_per_sample) - 1);
            for sample in reader.samples::<i32>() {
                let value = sample.map_err(|e| e.to_string())?;
                samples.push((value as f32 / scale).clamp(-1.0, 1.0));
            }
        }
    }
    if samples.is_empty() {
        return Err("empty audio".into());
    }
    // Downmix >2 channels to stereo so all encoders handle it uniformly.
    if spec.channels > 2 {
        let ch = usize::from(spec.channels);
        let frame_count = samples.len() / ch;
        let mut stereo = Vec::with_capacity(frame_count * 2);
        for frame in 0..frame_count {
            let base = frame * ch;
            stereo.push(samples[base]);
            stereo.push(samples[base + 1]);
        }
        return Ok(DecodedPcm {
            sample_rate: spec.sample_rate,
            channels: 2,
            samples: stereo,
        });
    }
    Ok(DecodedPcm {
        sample_rate: spec.sample_rate,
        channels: spec.channels,
        samples,
    })
}

const MPEG_SAMPLE_RATES: [u32; 9] = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

fn nearest_mpeg_sample_rate(rate: u32) -> u32 {
    if MPEG_SAMPLE_RATES.contains(&rate) {
        return rate;
    }
    MPEG_SAMPLE_RATES
        .into_iter()
        .min_by_key(|candidate| candidate.abs_diff(rate))
        .unwrap_or(44100)
}

fn resample_linear(samples: &[f32], channels: usize, from_rate: u32, to_rate: u32) -> Vec<f32> {
    if from_rate == to_rate || samples.is_empty() || channels == 0 {
        return samples.to_vec();
    }
    let in_frames = samples.len() / channels;
    if in_frames <= 1 {
        return samples.to_vec();
    }
    let out_frames =
        ((in_frames as u64 * u64::from(to_rate)).div_ceil(u64::from(from_rate))).max(1) as usize;
    let ratio = f64::from(from_rate) / f64::from(to_rate);
    let mut out = Vec::with_capacity(out_frames * channels);
    for out_idx in 0..out_frames {
        let pos = out_idx as f64 * ratio;
        let lo = (pos.floor() as usize).min(in_frames - 1);
        let hi = (lo + 1).min(in_frames - 1);
        let frac = (pos - lo as f64) as f32;
        for ch in 0..channels {
            let a = samples[lo * channels + ch];
            let b = samples[hi * channels + ch];
            out.push(a + (b - a) * frac);
        }
    }
    out
}

fn encode_mp3(pcm: &DecodedPcm) -> Result<Vec<u8>, String> {
    let target_rate = nearest_mpeg_sample_rate(pcm.sample_rate);
    let resampled;
    let samples = if target_rate == pcm.sample_rate {
        pcm.samples.as_slice()
    } else {
        resampled = resample_linear(
            &pcm.samples,
            usize::from(pcm.channels),
            pcm.sample_rate,
            target_rate,
        );
        resampled.as_slice()
    };
    let bitrate_kbps = if target_rate >= 32000 { 192 } else { 128 };
    let mut encoder = rusty_mp3::Mp3Encoder::new(rusty_mp3::Mp3EncoderConfig {
        bitrate_kbps,
        vbr_quality: None,
    });
    encoder
        .push_pcm_f32(samples, pcm.channels, target_rate)
        .map_err(|e| format!("mp3 encode failed: {e}"))?;
    encoder.finish();
    let mut output = Vec::new();
    loop {
        match encoder.next_packet() {
            Ok(packet) => output.extend_from_slice(&packet),
            Err(rusty_mp3::Error::Eof) => break,
            Err(rusty_mp3::Error::Again) => break,
            Err(e) => return Err(format!("mp3 drain failed: {e}")),
        }
    }
    if output.is_empty() {
        return Err("mp3 encode produced empty output".into());
    }
    Ok(output)
}

fn encode_flac(pcm: &DecodedPcm) -> Result<Vec<u8>, String> {
    let i32_samples: Vec<i32> = pcm
        .samples
        .iter()
        .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0).round() as i32)
        .collect();
    let config = flacenc::config::Encoder::default()
        .into_verified()
        .map_err(|(_, e)| format!("flac config error: {e}"))?;
    let source = flacenc::source::MemSource::from_samples(
        &i32_samples,
        usize::from(pcm.channels),
        16,
        pcm.sample_rate as usize,
    );
    let mut stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
        .map_err(|e| format!("flac encode failed: {e}"))?;
    stream
        .stream_info_mut()
        .set_block_sizes(config.block_size, config.block_size)
        .map_err(|e| format!("flac streaminfo error: {e}"))?;
    let mut sink = ByteSink::new();
    stream
        .write(&mut sink)
        .map_err(|e| format!("flac write failed: {e}"))?;
    Ok(sink.into_inner())
}

fn encode_ogg(pcm: &DecodedPcm) -> Result<Vec<u8>, String> {
    let rate = NonZeroU32::new(pcm.sample_rate).ok_or("invalid sample rate")?;
    let channels = NonZeroU8::new(pcm.channels as u8).ok_or("invalid channels")?;
    let mut encoder = vorbis_enc::EncoderBuilder::new(rate, channels, Vec::new())
        .bitrate_management_strategy(vorbis_enc::BitrateManagementStrategy::QualityVbr {
            target_quality: 0.6,
        })
        .build()
        .map_err(|e| format!("ogg encoder init failed: {e}"))?;
    let ch = usize::from(pcm.channels);
    let total_frames = pcm.samples.len() / ch;
    const CHUNK_FRAMES: usize = 4096;
    let mut offset = 0;
    while offset < total_frames {
        let len = CHUNK_FRAMES.min(total_frames - offset);
        let mut planes: Vec<Vec<f32>> = vec![Vec::with_capacity(len); ch];
        for frame in offset..offset + len {
            let base = frame * ch;
            for (c, plane) in planes.iter_mut().enumerate() {
                plane.push(pcm.samples[base + c]);
            }
        }
        let slices: Vec<&[f32]> = planes.iter().map(Vec::as_slice).collect();
        encoder
            .encode_audio_block(&slices)
            .map_err(|e| format!("ogg encode failed: {e}"))?;
        offset += len;
    }
    encoder
        .finish()
        .map_err(|e| format!("ogg finish failed: {e}"))
}

pub(crate) fn encode(wav_bytes: &[u8], format: VoiceAudioFormat) -> Result<Vec<u8>, String> {
    let pcm = decode_wav(wav_bytes)?;
    match format {
        VoiceAudioFormat::Wav => Ok(wav_bytes.to_vec()),
        VoiceAudioFormat::Mp3 => encode_mp3(&pcm),
        VoiceAudioFormat::Flac => encode_flac(&pcm),
        VoiceAudioFormat::Ogg => encode_ogg(&pcm),
    }
}

pub(crate) fn sanitize_file_stem(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    let stem: String = trimmed.chars().take(64).collect();
    let stem = stem.trim().trim_matches('.');
    if stem.is_empty() {
        "audition".to_owned()
    } else {
        stem.to_owned()
    }
}

fn write_atomic(target: &PathBuf, bytes: &[u8]) -> Result<(), String> {
    let parent = target.parent().ok_or("invalid export destination")?;
    let mut temp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    temp.write_all(bytes)
        .and_then(|()| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    temp.persist(target).map_err(|e| e.error.to_string())?;
    Ok(())
}

pub(crate) fn export_with_dialog(
    app: &tauri::AppHandle,
    wav_bytes: &[u8],
    suggested_name: &str,
    format: VoiceAudioFormat,
) -> Result<Option<String>, String> {
    let ext = format.extension();
    let default_file_name = format!("{}.{ext}", sanitize_file_stem(suggested_name));
    let Some(file) = app
        .dialog()
        .file()
        .add_filter(format.filter_name(), &[ext])
        .set_file_name(&default_file_name)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let mut target = file.into_path().map_err(|_| "invalid export path")?;
    if target.extension().is_none() {
        target.set_extension(ext);
    }
    if !target
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    {
        return Err(format!("export file extension must be .{ext}"));
    }
    let parent = target
        .parent()
        .ok_or("invalid export destination")?
        .canonicalize()
        .map_err(|_| "write_failed")?;
    if let Ok(data_dir) = crate::storage::data(app).canonicalize()
        && parent.starts_with(data_dir)
    {
        return Err("cannot export inside application data directory".into());
    }
    let file_name = target
        .file_name()
        .ok_or("invalid export filename")?
        .to_string_lossy()
        .into_owned();
    let destination = parent.join(&file_name);
    if destination.exists() {
        let mut dialog = app
            .dialog()
            .message(format!(
                "替换已有文件「{file_name}」？ / Replace existing file \"{file_name}\"?"
            ))
            .title("TaleTwill")
            .buttons(MessageDialogButtons::OkCancel);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        if !dialog.blocking_show() {
            return Ok(None);
        }
    }
    let encoded = encode(wav_bytes, format).map_err(|_| "encode_failed")?;
    write_atomic(&destination, &encoded).map_err(|_| "write_failed")?;
    Ok(Some(file_name))
}

#[cfg(test)]
mod tests {
    use super::*;
    use symphonia::core::codecs::DecoderOptions;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    fn sine_wav(sample_rate: u32, channels: u16, duration_secs: f32) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut buf,
            hound::WavSpec {
                channels,
                sample_rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        let frames = (sample_rate as f32 * duration_secs) as usize;
        for i in 0..frames {
            let t = i as f32 / sample_rate as f32;
            let sample = ((2.0 * std::f32::consts::PI * 440.0 * t).sin() * 16000.0) as i16;
            for _ in 0..channels {
                writer.write_sample(sample).unwrap();
            }
        }
        writer.finalize().unwrap();
        buf.into_inner()
    }

    fn verify_decodable(bytes: Vec<u8>, ext: &str) -> (u32, usize) {
        let mss = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
        let mut hint = Hint::new();
        hint.with_extension(ext);
        let probed = symphonia::default::get_probe()
            .format(
                &hint,
                mss,
                &FormatOptions::default(),
                &MetadataOptions::default(),
            )
            .unwrap_or_else(|e| panic!("probe {ext} failed: {e}"));
        let mut format = probed.format;
        let track = format.default_track().expect("default track");
        let sample_rate = track.codec_params.sample_rate.expect("sample rate");
        let mut decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
            .unwrap_or_else(|e| panic!("decoder {ext} failed: {e}"));
        let mut decoded_frames = 0usize;
        while let Ok(packet) = format.next_packet() {
            if let Ok(decoded) = decoder.decode(&packet) {
                decoded_frames += decoded.frames();
            }
        }
        assert!(decoded_frames > 0, "{ext} decoded zero frames");
        (sample_rate, decoded_frames)
    }

    #[test]
    fn encodes_all_supported_formats_from_24khz_mono_wav() {
        let wav = sine_wav(24000, 1, 0.5);
        for format in [
            VoiceAudioFormat::Wav,
            VoiceAudioFormat::Mp3,
            VoiceAudioFormat::Flac,
            VoiceAudioFormat::Ogg,
        ] {
            let encoded = encode(&wav, format).unwrap_or_else(|e| panic!("{format:?}: {e}"));
            let (rate, frames) = verify_decodable(encoded, format.extension());
            assert_eq!(rate, 24000, "{format:?} sample rate");
            assert!(
                frames >= 10000,
                "{format:?} decoded too few frames: {frames}"
            );
        }
    }

    #[test]
    fn mp3_resamples_non_mpeg_sample_rates() {
        let wav = sine_wav(20000, 2, 0.4);
        let encoded = encode(&wav, VoiceAudioFormat::Mp3).unwrap();
        let (rate, frames) = verify_decodable(encoded, "mp3");
        assert_eq!(rate, 22050);
        assert!(frames >= 6000);
    }

    #[test]
    fn sanitizes_suggested_file_stems() {
        assert_eq!(
            sanitize_file_stem("Qwen3 1.7B / 克隆:音色"),
            "Qwen3 1.7B _ 克隆_音色"
        );
        assert_eq!(sanitize_file_stem("   ...  "), "audition");
    }
}
