//! One bounded, local capture per host. The audio callback never waits for the UI.
use super::{StagedReferenceAudio, StudioState};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use std::{
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::Manager;

const MAX_SECONDS: usize = 60;
const EXPIRED: &str = "recording_expired";

fn recording_bytes(limit: usize) -> usize {
    // Standard PCM WAV header plus mono i16 samples from editing::encode.
    44 + limit * size_of::<i16>()
}

#[derive(Default)]
pub(crate) struct Recorder(Mutex<Option<Session>>);

impl Recorder {
    pub(crate) fn busy(&self) -> bool {
        self.0.try_lock().map_or(true, |slot| slot.is_some())
    }
}

struct Session {
    id: String,
    reservation: Arc<()>,
    samples: Arc<Mutex<Samples>>,
    failed: Arc<AtomicBool>,
    rate: u32,
    last_seen: Instant,
    stream: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}
struct Samples {
    pcm: Vec<i16>,
    limit: usize,
    paused: bool,
    peak: f32,
}
impl Samples {
    fn push<T: SizedSample>(&mut self, input: &[T], channels: usize)
    where
        f32: FromSample<T>,
    {
        if self.paused {
            return;
        }
        for frame in input
            .chunks_exact(channels)
            .take(self.limit - self.pcm.len())
        {
            let value = frame.iter().map(|&s| f32::from_sample_(s)).sum::<f32>() / channels as f32;
            self.peak = self.peak.max(value.abs().min(1.0));
            self.pcm
                .push((value.clamp(-1.0, 1.0) * 32767.0).round() as i16);
        }
    }
}

#[derive(serde::Serialize, specta::Type)]
pub(crate) struct RecordingStatus {
    seconds: f64,
    peak: f32,
    paused: bool,
    finished: bool,
    interrupted: bool,
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn voice_input_devices() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        Ok(cpal::default_host()
            .input_devices()
            .map_err(|_| "input_unavailable")?
            .filter_map(|d| d.name().ok())
            .take(64)
            .collect())
    })
    .await
    .map_err(|_| "input_unavailable")?
}

// CoreAudio streams are thread-affine. Only sample buffers and a stop signal cross the boundary.
fn start(app: tauri::AppHandle, device_name: Option<String>) -> Result<Session, String> {
    let (started, ready) = std::sync::mpsc::sync_channel(1);
    let (stop, stopped) = std::sync::mpsc::channel();
    // A stalled device must not hold capacity past the startup timeout.
    let reservation = Arc::new(());
    let owner = Arc::downgrade(&reservation);
    let worker = std::thread::Builder::new()
        .name("voice-input".into())
        .spawn(move || match open_input(app, device_name, owner) {
            Ok((mut session, stream)) => {
                session.stream = Some(stop);
                if started.send(Ok(session)).is_ok() {
                    let _ = stopped.recv();
                }
                drop(stream);
            }
            Err(error) => {
                let _ = started.send(Err(error));
            }
        })
        .map_err(|_| "input_start_failed")?;
    let mut session = ready
        .recv_timeout(Duration::from_secs(45))
        .map_err(|_| "input_start_failed")??;
    session.thread = Some(worker);
    Ok(session)
}

fn open_input(
    app: tauri::AppHandle,
    device_name: Option<String>,
    owner: Weak<()>,
) -> Result<(Session, cpal::Stream), String> {
    let host = cpal::default_host();
    let device = match device_name {
        Some(name) => host
            .input_devices()
            .map_err(|_| "input_unavailable")?
            .find(|d| d.name().is_ok_and(|n| n == name)),
        None => host.default_input_device(),
    }
    .ok_or("input_unavailable")?;
    let cfg = device
        .default_input_config()
        .map_err(|_| "input_unavailable")?;
    let rate = cfg.sample_rate().0;
    let channels = usize::from(cfg.channels());
    if !(8000..=192000).contains(&rate) || !(1..=32).contains(&channels) {
        return Err("input_unsupported".into());
    }
    let limit = rate as usize * MAX_SECONDS;
    app.state::<StudioState>()
        .store
        .lock()
        .map_err(|_| EXPIRED)?
        .reserve_recording(owner.clone(), recording_bytes(limit))?;
    let samples = Arc::new(Mutex::new(Samples {
        pcm: Vec::with_capacity(limit),
        limit,
        paused: false,
        peak: 0.0,
    }));
    let failed = Arc::new(AtomicBool::new(false));
    let data = samples.clone();
    let error = failed.clone();
    let on_error = move |_| error.store(true, Ordering::Release);
    macro_rules! input {
        ($t:ty) => {
            device.build_input_stream(
                &cfg.clone().into(),
                move |frame: &[$t], _| {
                    if let Ok(mut destination) = data.try_lock() {
                        destination.push(frame, channels);
                    }
                },
                on_error,
                None,
            )
        };
    }
    let stream = match cfg.sample_format() {
        SampleFormat::F32 => input!(f32),
        SampleFormat::I16 => input!(i16),
        SampleFormat::I32 => input!(i32),
        SampleFormat::U16 => input!(u16),
        _ => return Err("input_unsupported".into()),
    }
    .map_err(|_| "input_start_failed")?;
    if owner.strong_count() == 0 {
        return Err(EXPIRED.into());
    }
    stream.play().map_err(|_| "input_start_failed")?;
    Ok((
        Session {
            id: uuid::Uuid::new_v4().to_string(),
            reservation: owner.upgrade().ok_or(EXPIRED)?,
            rate,
            samples,
            failed,
            last_seen: Instant::now(),
            stream: None,
            thread: None,
        },
        stream,
    ))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn start_voice_recording(
    app: tauri::AppHandle,
    device: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<crate::desktop_updates::InstallGate>();
        let _admission = crate::desktop_updates::admit(&gate).map_err(|_| "input_busy")?;
        let state = app.state::<Recorder>();
        let mut slot = state.0.try_lock().map_err(|_| "input_busy")?;
        if slot.is_some() {
            return Err("input_busy".into());
        }
        let session = start(app.clone(), device)?;
        let id = session.id.clone();
        *slot = Some(session);
        let watchdog = app.clone();
        let key = id.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let recorder = watchdog.state::<Recorder>();
                let Ok(mut slot) = recorder.0.lock() else {
                    break;
                };
                let Some(current) = slot.as_mut().filter(|s| s.id == key) else {
                    break;
                };
                if current.last_seen.elapsed() > Duration::from_secs(8) {
                    slot.take();
                    break;
                }
                if current.failed.load(Ordering::Acquire)
                    || current.samples.lock().is_ok_and(|s| s.pcm.len() == s.limit)
                {
                    current.stream.take();
                }
            }
        });
        Ok(id)
    })
    .await
    .map_err(|_| EXPIRED)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn voice_recording_status(
    state: tauri::State<'_, Recorder>,
    id: String,
    pause: Option<bool>,
) -> Result<RecordingStatus, String> {
    let mut slot = state.0.lock().map_err(|_| EXPIRED)?;
    let session = slot.as_mut().filter(|s| s.id == id).ok_or(EXPIRED)?;
    session.last_seen = Instant::now();
    let mut data = session.samples.lock().map_err(|_| EXPIRED)?;
    if let Some(paused) = pause {
        data.paused = paused;
    }
    let interrupted = session.failed.load(Ordering::Acquire);
    Ok(RecordingStatus {
        seconds: data.pcm.len() as f64 / f64::from(session.rate),
        peak: std::mem::take(&mut data.peak),
        paused: data.paused,
        finished: data.pcm.len() == data.limit || interrupted,
        interrupted,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn end_voice_recording(
    app: tauri::AppHandle,
    id: String,
    keep: bool,
) -> Result<Option<StagedReferenceAudio>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let gate = app.state::<crate::desktop_updates::InstallGate>();
        let _admission = crate::desktop_updates::admit(&gate).map_err(|_| "input_busy")?;
        let state = app.state::<Recorder>();
        let mut session = {
            let mut slot = state.0.lock().map_err(|_| EXPIRED)?;
            if slot.as_ref().is_none_or(|s| s.id != id) {
                return Err(EXPIRED.into());
            }
            slot.take().ok_or(EXPIRED)?
        };
        session.stream.take();
        if let Some(worker) = session.thread.take() {
            let _ = worker.join();
        }
        if !keep {
            return Ok(None);
        }
        let data = session.samples.lock().map_err(|_| EXPIRED)?;
        if !data.pcm.iter().any(|x| x.unsigned_abs() > 8) {
            return Err("input_silent".into());
        }
        let wav = super::editing::encode(session.rate, 1, data.pcm.iter().copied())?;
        let duration = super::reference::wav_duration(&wav)?;
        let audio = app
            .state::<StudioState>()
            .store
            .lock()
            .map_err(|_| EXPIRED)?
            .stage_recording(session.reservation, &wav)?;
        Ok(Some(StagedReferenceAudio {
            audio,
            file_name: "Microphone.wav".into(),
            duration,
        }))
    })
    .await
    .map_err(|_| EXPIRED)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reservation_covers_full_mono_wav_including_header() {
        let limit = 8000 * MAX_SECONDS;
        let wav = super::super::editing::encode(8000, 1, std::iter::repeat_n(100, limit)).unwrap();
        assert_eq!(wav.len(), recording_bytes(limit));
        assert_eq!(super::super::reference::wav_duration(&wav).unwrap(), 60.0);
    }

    #[test]
    fn downmix_pause_resume_and_limit() {
        let mut data = Samples {
            pcm: Vec::new(),
            limit: 3,
            paused: false,
            peak: 0.0,
        };
        data.push(&[1.0f32, 0.0, -1.0, 1.0], 2);
        data.paused = true;
        data.push(&[1.0f32], 1);
        data.paused = false;
        data.push(&[-1.0f32, 1.0], 1);
        assert_eq!(data.pcm, [16384, 0, -32767]);
        assert_eq!(data.peak, 1.0);
    }
}
