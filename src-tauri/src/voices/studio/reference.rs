//! Session receipts for the native reference selector.
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;

pub(super) fn read_audio_as_wav(
    path: &std::path::Path,
    limit_error: &str,
) -> Result<Vec<u8>, String> {
    read_bounded(path, limit_error, MAX_BYTES, None).map(|(bytes, _)| bytes)
}

pub(super) const MAX_BYTES: usize = 25 * 1024 * 1024;
const MAX_SECONDS: u64 = 600;
const HEADER: usize = 44;
const BLOCK: usize = 64 * 1024;
use std::sync::atomic::{AtomicBool, Ordering};

struct Limits<'a> {
    bytes: usize,
    cancel: Option<&'a AtomicBool>,
}
impl Limits<'_> {
    fn check(&self) -> Result<(), String> {
        if self.cancel.is_some_and(|c| c.load(Ordering::Acquire)) {
            return Err("cancelled".into());
        }
        Ok(())
    }
    fn frames(&self, rate: u32, channels: usize, frames: u64) -> Result<(), String> {
        if rate == 0 || !(1..=8).contains(&channels) {
            return Err("invalid audio configuration".into());
        }
        let samples = frames.saturating_mul(channels as u64);
        if (self.cancel.is_some() && frames > MAX_SECONDS * u64::from(rate))
            || samples > (self.bytes.saturating_sub(HEADER) / 2) as u64
        {
            return Err("decoded reference exceeds budget".into());
        }
        Ok(())
    }
}

pub(super) fn read_bounded(
    path: &std::path::Path,
    limit_error: &str,
    remaining: usize,
    cancel: Option<&AtomicBool>,
) -> Result<(Vec<u8>, usize), String> {
    let limits = Limits {
        bytes: remaining.min(MAX_BYTES),
        cancel,
    };
    limits.check()?;
    let file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut input = file.take(limits.bytes as u64 + 1);
    let mut buffer = vec![0; BLOCK];
    let mut bytes = Vec::new();
    loop {
        limits.check()?;
        let read = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if read == 0 {
            break;
        }
        if bytes.len() + read > limits.bytes {
            return Err(limit_error.to_owned());
        }
        bytes.extend_from_slice(&buffer[..read]);
    }
    let input_len = bytes.len();
    let wav = if let Ok(reader) = hound::WavReader::new(std::io::Cursor::new(&bytes)) {
        if cancel.is_some() {
            let spec = reader.spec();
            limits.frames(
                spec.sample_rate,
                spec.channels.into(),
                reader.duration().into(),
            )?;
        }
        bytes
    } else {
        decode_to_wav(path, bytes, &limits)?
    };
    Ok((wav, input_len))
}

fn decode_to_wav(
    path: &std::path::Path,
    bytes: Vec<u8>,
    limits: &Limits<'_>,
) -> Result<Vec<u8>, String> {
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::DecoderOptions;
    use symphonia::core::errors::Error as SymphoniaError;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mss = MediaSourceStream::new(Box::new(std::io::Cursor::new(bytes)), Default::default());
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("unsupported audio format: {e}"))?;
    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or_else(|| "no audio track found".to_owned())?;
    let track_id = track.id;
    let params = &track.codec_params;
    if let (Some(rate), Some(layout)) = (params.sample_rate, params.channels) {
        limits.frames(rate, layout.count(), params.n_frames.unwrap_or(0))?;
        if let Some(packet) = params.max_frames_per_packet {
            limits.frames(rate, layout.count(), packet)?;
        }
    }
    limits.check()?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("unsupported audio codec: {e}"))?;

    let mut pcm_samples: Vec<i16> = Vec::new();
    let mut hound_spec: Option<hound::WavSpec> = None;
    let mut sample_buf: Option<SampleBuffer<i16>> = None;
    loop {
        limits.check()?;
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(err))
                if err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(SymphoniaError::ResetRequired) => return Err("audio format changed".into()),
            Err(err) => return Err(format!("failed to read audio packet: {err}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => return Err("damaged audio".into()),
            Err(err) => return Err(format!("failed to decode audio: {err}")),
        };
        let spec = *decoded.spec();
        if spec.rate == 0
            || spec.channels.count() == 0
            || spec.channels.count() > 8
            || hound_spec.is_some_and(|previous| {
                previous.sample_rate != spec.rate
                    || usize::from(previous.channels) != spec.channels.count()
            })
        {
            return Err("unsupported audio configuration".into());
        }
        if hound_spec.is_none() {
            let channels = u16::try_from(spec.channels.count())
                .map_err(|_| "unsupported channel count".to_owned())?;
            hound_spec = Some(hound::WavSpec {
                channels,
                sample_rate: spec.rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            });
        }
        let needed_frames = decoded.capacity();
        let channels = spec.channels.count();
        limits.frames(spec.rate, channels, needed_frames as u64)?;
        limits.frames(
            spec.rate,
            channels,
            (pcm_samples.len() / channels + decoded.frames()) as u64,
        )?;
        let needed_samples = needed_frames * channels;
        let buf = match sample_buf.as_mut() {
            Some(buf) if buf.capacity() >= needed_samples => buf,
            _ => sample_buf.insert(SampleBuffer::<i16>::new(needed_frames as u64, spec)),
        };
        buf.copy_interleaved_ref(decoded);
        pcm_samples.extend_from_slice(buf.samples());
    }
    let Some(spec) = hound_spec else {
        return Err("empty audio".to_owned());
    };
    if pcm_samples.is_empty() {
        return Err("empty audio".to_owned());
    }
    let mut output = Vec::new();
    let mut writer = hound::WavWriter::new(std::io::Cursor::new(&mut output), spec)
        .map_err(|e| e.to_string())?;
    for (index, sample) in pcm_samples.into_iter().enumerate() {
        if index.is_multiple_of(BLOCK) {
            limits.check()?;
        }
        writer.write_sample(sample).map_err(|e| e.to_string())?;
    }
    writer.finalize().map_err(|e| e.to_string())?;
    Ok(output)
}

pub(super) fn wav_duration(wav: &[u8]) -> Result<f64, String> {
    import_duration(wav, &AtomicBool::new(false))
}

pub(super) fn import_duration(wav: &[u8], cancel: &AtomicBool) -> Result<f64, String> {
    let reader = hound::WavReader::new(std::io::Cursor::new(wav)).map_err(|e| e.to_string())?;
    let spec = reader.spec();
    if spec.sample_rate == 0 || spec.channels == 0 {
        return Err("invalid wav header".into());
    }
    let frames = reader.duration();
    if frames == 0 {
        return Err("empty audio".into());
    }
    let duration = f64::from(frames) / f64::from(spec.sample_rate);
    if duration > MAX_SECONDS as f64 || spec.channels > 8 {
        return Err("reference exceeds recording limits".into());
    }
    super::waveform::extract_while(std::io::Cursor::new(wav), || cancel.load(Ordering::Acquire))?;
    Ok(duration)
}

type Receipt = Result<String, String>;

#[derive(Default)]
pub(super) struct ReferenceReceipts {
    entries: HashMap<String, ([u8; 32], Receipt)>,
}

impl ReferenceReceipts {
    pub fn execute(
        &mut self,
        key: String,
        audio: &str,
        name: &str,
        description: &str,
        transcript: &str,
        create: impl FnOnce() -> Receipt,
    ) -> Receipt {
        if key.is_empty() || key.len() > 128 {
            return Err("invalid reference request identity".into());
        }
        let mut hash = Sha256::new();
        hash.update((audio.len() as u64).to_be_bytes());
        hash.update(audio.as_bytes());
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update((description.len() as u64).to_be_bytes());
        hash.update(description.as_bytes());
        hash.update((transcript.len() as u64).to_be_bytes());
        hash.update(transcript.as_bytes());
        let fingerprint: [u8; 32] = hash.finalize().into();
        if let Some((old_fingerprint, result)) = self.entries.get(&key) {
            return if *old_fingerprint == fingerprint {
                result.clone()
            } else {
                Err("reference request identity reused with different parameters".into())
            };
        }
        if self.entries.len() >= 4096 {
            return Err("session reference identity limit reached; restart the application".into());
        }
        let result = create();
        self.entries.insert(key, (fingerprint, result.clone()));
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn successful_candidate_is_replayed_even_after_discard() {
        let root = tempfile::tempdir().unwrap();
        let mut store = super::super::store::Store::new(root.path().to_owned()).unwrap();
        let mut receipts = ReferenceReceipts::default();
        let first = receipts
            .execute("one".into(), "audio-1", "name", "desc", "text", || {
                store
                    .add(super::super::store::tests::candidate("reference-one"))
                    .map(|view| view.id)
            })
            .unwrap();
        store.discard(&first).unwrap();
        let replay = receipts
            .execute("one".into(), "audio-1", "name", "desc", "text", || {
                panic!("candidate recreated")
            })
            .unwrap();
        assert_eq!(replay, first);
        assert!(store.candidates().is_empty());
    }
    #[test]
    fn errors_and_mismatched_parameters_are_rejected_without_reexecuting() {
        let mut receipts = ReferenceReceipts::default();
        assert_eq!(
            receipts
                .execute("a".into(), "audio-1", "name", "desc", "text", || Ok(
                    "cand-1".into()
                ))
                .unwrap(),
            "cand-1"
        );
        assert_eq!(
            receipts
                .execute("a".into(), "audio-1", "name", "desc", "text", || panic!(
                    "replayed"
                ))
                .unwrap(),
            "cand-1"
        );
        assert!(
            receipts
                .execute("a".into(), "audio-2", "name", "desc", "text", || panic!(
                    "replayed"
                ))
                .is_err()
        );
        assert!(
            receipts
                .execute("a".into(), "audio-1", "other", "desc", "text", || panic!(
                    "replayed"
                ))
                .is_err()
        );
        assert!(
            receipts
                .execute("a".into(), "audio-1", "name", "other-desc", "text", || {
                    panic!("replayed")
                })
                .is_err()
        );
        assert_eq!(
            receipts
                .execute("b".into(), "audio-1", "name", "desc", "text", || Err(
                    "invalid wav".into()
                ))
                .unwrap_err(),
            "invalid wav"
        );
        assert_eq!(
            receipts
                .execute("b".into(), "audio-1", "name", "desc", "text", || panic!(
                    "replayed"
                ))
                .unwrap_err(),
            "invalid wav"
        );
    }

    #[test]
    fn limit_rejects_new_identities_without_evicting_receipts() {
        let mut receipts = ReferenceReceipts::default();
        for index in 0..4096 {
            receipts
                .execute(index.to_string(), "audio", "name", "desc", "text", || {
                    Ok(format!("cand-{index}"))
                })
                .unwrap();
        }
        assert!(
            receipts
                .execute("new".into(), "audio", "name", "desc", "text", || panic!(
                    "over limit"
                ))
                .is_err()
        );
        assert_eq!(
            receipts
                .execute("0".into(), "audio", "name", "desc", "text", || panic!(
                    "evicted"
                ))
                .unwrap(),
            "cand-0"
        );
    }
}
