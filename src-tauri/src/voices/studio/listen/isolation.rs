//! Offline dialogue extraction shared by the capture queue and the main editor.
//! Publish only while the original is retained and the caller still owns the edit.
use super::super::StagedReferenceAudio;
use super::*;
use crate::engine;
use std::sync::Arc;
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

const BAD_INPUT: &str = "dialogue_invalid_input";

#[tauri::command]
#[specta::specta]
pub(crate) async fn isolate_voice_reference(
    app: AppHandle,
    audio: String,
) -> Result<StagedReferenceAudio, String> {
    let consent = analytics::Consent::current(&app);
    let result = isolate_in_editor(&app, audio).await;
    consent.isolation(&app, &result, false);
    result
}

async fn isolate_in_editor(app: &AppHandle, audio: String) -> Result<StagedReferenceAudio, String> {
    let state = app.state::<State>();
    let _permit = state.processing.lock().await;
    let result = extract(app, &audio, &CancellationToken::new()).await;
    engine::release_dialogue(app).await;
    let output = result?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<StudioState>();
        let mut store = state.store.lock().map_err(|_| BUSY)?;
        output.stage(&mut store, &audio)
    })
    .await
    .map_err(|_| INVALID)?
}

pub(super) struct Output {
    reservation: Arc<()>,
    wav: Vec<u8>,
    duration: f64,
}

impl Output {
    pub(super) fn stage(
        self,
        store: &mut store::Store,
        original: &str,
    ) -> Result<StagedReferenceAudio, String> {
        let mut provenance = store.input(original).map_err(|_| EXPIRED)?;
        provenance.processed = true;
        drop(self.reservation);
        let audio = store.stage(&self.wav, provenance).map_err(|_| CAPACITY)?;
        Ok(StagedReferenceAudio {
            audio,
            file_name: "Dialogue.wav".into(),
            duration: self.duration,
        })
    }
}

pub(super) async fn extract(
    app: &AppHandle,
    audio: &str,
    token: &CancellationToken,
) -> Result<Output, String> {
    let handle = app.clone();
    let source = audio.to_owned();
    let (samples, rate, reservation) = tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<StudioState>();
        let bytes = {
            let store = state.store.lock().map_err(|_| BUSY)?;
            store.input(&source).map_err(|_| EXPIRED)?;
            store.read_media_bytes(&source).map_err(|_| EXPIRED)?
        };
        let (samples, rate) = decode(bytes)?;
        // Output is always mono PCM16. Imported 8-bit and multichannel files
        // need different reservations from their source byte counts.
        let reservation = state
            .store
            .lock()
            .map_err(|_| BUSY)?
            .reserve_isolation(&source, 44 + samples.len() * 2)
            .map_err(|e| match e.as_str() {
                EXPIRED | BUSY => e,
                _ => CAPACITY.into(),
            })?;
        Ok::<_, String>((samples, rate, reservation))
    })
    .await
    .map_err(|_| INVALID)??;
    let frames = samples.len();
    let output = engine::isolate_dialogue(app, samples, rate, token.clone()).await?;
    if token.is_cancelled() {
        return Err(EXPIRED.into());
    }
    let wav = tauri::async_runtime::spawn_blocking(move || encode(output, rate, frames))
        .await
        .map_err(|_| INVALID)??;
    Ok(Output {
        reservation,
        wav,
        duration: frames as f64 / f64::from(rate),
    })
}

fn decode(bytes: Vec<u8>) -> Result<(Vec<f32>, u32), String> {
    let mut reader = hound::WavReader::new(std::io::Cursor::new(bytes)).map_err(|_| BAD_INPUT)?;
    let spec = reader.spec();
    if !(1..=8).contains(&spec.channels)
        || !(8_000..=192_000).contains(&spec.sample_rate)
        || !(1..=32).contains(&spec.bits_per_sample)
        || !(1..=spec.sample_rate * 60).contains(&reader.duration())
    {
        return Err(BAD_INPUT.into());
    }
    let frames = reader.duration() as usize;
    let channels = usize::from(spec.channels);
    let mut mono = Vec::with_capacity(frames);
    let mut sum = 0.;
    let mut push = |index: usize, value: f32| -> Result<(), String> {
        if !value.is_finite() {
            return Err(BAD_INPUT.into());
        }
        sum += value.clamp(-1., 1.);
        if (index + 1).is_multiple_of(channels) {
            mono.push(sum / channels as f32);
            sum = 0.;
        }
        Ok(())
    };
    match spec.sample_format {
        hound::SampleFormat::Float => {
            for (i, sample) in reader.samples::<f32>().enumerate() {
                push(i, sample.map_err(|_| BAD_INPUT)?)?;
            }
        }
        hound::SampleFormat::Int => {
            let scale = 2.0f32.powi(i32::from(spec.bits_per_sample) - 1);
            for (i, sample) in reader.samples::<i32>().enumerate() {
                push(i, sample.map_err(|_| BAD_INPUT)? as f32 / scale)?;
            }
        }
    }
    if mono.len() != frames {
        return Err(BAD_INPUT.into());
    }
    Ok((mono, spec.sample_rate))
}

fn encode(output: Vec<f32>, rate: u32, frames: usize) -> Result<Vec<u8>, String> {
    if frames == 0 || output.len() != frames || output.iter().any(|s| !s.is_finite()) {
        return Err("dialogue_invalid_output".into());
    }
    let wav = editing::encode(
        rate,
        1,
        output.into_iter().map(|s| (s * 32768.).round() as i16),
    )?;
    editing::validate_reference(&wav).map_err(|_| "dialogue_silent")?;
    Ok(wav)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_silent_nonfinite_and_unaligned_output_and_keeps_timing() {
        assert_eq!(
            encode(vec![0.; 1600], 16000, 1600).unwrap_err(),
            "dialogue_silent"
        );
        assert_eq!(
            encode(vec![f32::NAN], 16000, 1).unwrap_err(),
            "dialogue_invalid_output"
        );
        assert_eq!(
            encode(vec![0.5; 3], 16000, 4).unwrap_err(),
            "dialogue_invalid_output"
        );
        let mut samples = vec![0.5; 1600];
        samples[500] = 2.;
        let (actual, rate) = decode(encode(samples, 16000, 1600).unwrap()).unwrap();
        assert_eq!((rate, actual.len()), (16000, 1600));
        assert_eq!(actual[499], 0.5);
        assert!(actual[500] > 0.999);
    }

    #[test]
    fn stereo_downmix_preserves_frame_count_and_timebase() {
        let wav = editing::encode(
            44_100,
            2,
            [16384, 0, -8192, -16384, 8192, -8192].into_iter(),
        )
        .unwrap();
        let (samples, rate) = decode(wav).unwrap();
        assert_eq!(rate, 44_100);
        assert_eq!(samples, [0.25, -0.375, 0.]);
        let overlong = editing::encode(8000, 1, std::iter::repeat_n(1, 480_001)).unwrap();
        assert_eq!(decode(overlong).unwrap_err(), BAD_INPUT);
    }

    #[test]
    fn published_dialogue_preserves_input_and_expired_sources_cannot_publish() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = store::Store::new(dir.path().into()).unwrap();
        let wav = editing::encode(16_000, 1, std::iter::repeat_n(1000, 1600)).unwrap();
        for input in [store::Input::File, store::Input::Mic, store::Input::System] {
            let source = store
                .stage(
                    &wav,
                    store::Provenance {
                        input,
                        processed: false,
                    },
                )
                .unwrap();
            let pending = |store: &mut store::Store| Output {
                reservation: store.reserve_isolation(&source, wav.len()).unwrap(),
                duration: 0.1,
                wav: wav.clone(),
            };
            let result = pending(&mut store).stage(&mut store, &source).unwrap();
            assert_eq!(
                store.input(&result.audio).unwrap(),
                store::Provenance {
                    input,
                    processed: true
                }
            );
            assert!(!store.input(&source).unwrap().processed);
            store.release_media(&result.audio).unwrap();
            let stale = pending(&mut store);
            store.release_media(&source).unwrap();
            assert_eq!(
                stale.stage(&mut store, &source).err().as_deref(),
                Some(EXPIRED)
            );
            assert!(store.media.is_empty());
        }
    }
}
