//! Lock order: batch, studio tasks, store. Never hold a batch guard across await.
use super::super::{StagedReferenceAudio, batch};
use super::*;
use processing::{Step, Work};
use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

const MAX_WAV: usize = 48_000 * 60 * 2 + 44;
pub(super) fn id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

#[derive(Default)]
pub(crate) struct State {
    pub(super) slot: Mutex<Option<Session>>,
    pub(super) opening: tokio::sync::Mutex<()>,
    pub(super) processing: tokio::sync::Mutex<()>,
}

impl State {
    // Only waiting is interruptible. Running work owns the slot until it exits.
    pub(super) async fn processing_permit(
        &self,
        cancel: &CancellationToken,
    ) -> Option<tokio::sync::MutexGuard<'_, ()>> {
        tokio::select! {
            biased;
            () = cancel.cancelled() => None,
            permit = self.processing.lock() => Some(permit),
        }
    }

    pub(crate) fn busy(&self) -> bool {
        capture::busy()
            || self.slot.lock().map_or(true, |slot| {
                slot.as_ref().is_some_and(|s| {
                    matches!(s.view.owner, ListenOwner::Listen | ListenOwner::Returning)
                })
            })
    }
}

struct Recording {
    device: capture::Capture,
    analytics: analytics::Take,
    warmup: CancellationToken,
    input: store::Input,
    reservation: Arc<()>,
    replace: Option<String>,
    isolate: bool,
    discard: bool,
    interrupted: bool,
    start: Instant,
    stopping: Option<Instant>,
}

impl Recording {
    fn stop(&mut self, view: &mut ListenCapture, discard: bool) {
        // A discard racing the automatic stop still owns this unfrozen take.
        self.discard |= discard;
        if self.stopping.is_none() {
            self.warmup.cancel();
            self.device.stop();
            self.stopping = Some(Instant::now());
            view.stopping = true;
        }
    }
}

pub(super) struct Session {
    pub view: ListenSnapshot,
    pub sources: Vec<String>,
    pub seen: Instant,
    pub connected: bool,
    recording: Option<Recording>,
    leases: HashSet<(String, String)>,
    pub queue: VecDeque<Work>,
    pub active: Option<(String, CancellationToken)>,
}

impl ListenClip {
    pub(super) fn audios(&self) -> impl Iterator<Item = &str> {
        [
            Some(&self.original),
            self.isolated.as_ref(),
            Some(&self.selected),
        ]
        .into_iter()
        .flatten()
        .map(|a| a.audio.as_str())
    }
    pub(super) fn matches(&self, id: &str, revision: u32) -> bool {
        self.id == id && self.revision == revision
    }
    pub(super) fn release(&self, app: &AppHandle) {
        if let Ok(mut store) = app.state::<StudioState>().store.lock() {
            for audio in self.audios() {
                let _ = store.release_media(audio);
            }
        }
    }
}

impl Session {
    pub fn new(capacity: u32) -> Self {
        Self {
            view: ListenSnapshot {
                ticket: id(),
                sequence: 1,
                owner: ListenOwner::Listen,
                capacity: capacity.clamp(1, batch::MAX_FILES as u32),
                clips: vec![],
                source: None,
                capture: None,
                error: None,
            },
            sources: vec![],
            seen: Instant::now(),
            connected: false,
            recording: None,
            leases: HashSet::new(),
            queue: VecDeque::new(),
            active: None,
        }
    }
    pub fn snapshot(&self, label: &str) -> ListenSnapshot {
        let mut view = self.view.clone();
        if label == MAIN {
            view.source = None;
            if view.owner != ListenOwner::Main {
                view.clips.clear();
            }
        }
        view
    }
    pub fn accept(&mut self) -> Result<(), String> {
        if self.view.owner == ListenOwner::Main {
            return Ok(());
        }
        if self.view.owner != ListenOwner::Pending {
            return Err(BUSY.into());
        }
        self.view.owner = ListenOwner::Main;
        Ok(())
    }
    pub fn bump(&mut self) {
        self.view.sequence = self.view.sequence.saturating_add(1)
    }
    pub fn require_audio(&self, audio: &str) -> Result<(), String> {
        if self.view.owner == ListenOwner::Listen
            && self
                .view
                .clips
                .iter()
                .any(|c| c.audios().any(|a| a == audio))
        {
            Ok(())
        } else {
            Err(EXPIRED.into())
        }
    }
    pub fn lease(
        &mut self,
        app: &AppHandle,
        audio: String,
        playing: bool,
        lease: String,
    ) -> Result<(), String> {
        let key = (audio, lease);
        if playing {
            self.require_audio(&key.0)?;
            if self.recording.is_some() || self.leases.len() >= 16 {
                return Err(BUSY.into());
            }
        } else if !self.leases.contains(&key) {
            return Ok(());
        }
        app.state::<StudioState>()
            .store
            .lock()
            .map_err(|_| BUSY)?
            .playback_lease(&key.0, playing, key.1.clone())
            .map_err(|_| EXPIRED)?;
        if playing {
            self.leases.insert(key);
        } else {
            self.leases.remove(&key);
        }
        Ok(())
    }
    fn revoke(&mut self, app: &AppHandle) {
        if let Ok(mut store) = app.state::<StudioState>().store.lock() {
            for (audio, lease) in self.leases.drain() {
                let _ = store.playback_lease(&audio, false, lease);
            }
        }
    }
    pub fn can_start(&self, source: &str, replace: Option<&str>) -> Result<(), String> {
        if self.view.owner != ListenOwner::Listen || self.view.capture.is_some() {
            return Err(BUSY.into());
        }
        if !self.leases.is_empty() {
            return Err("listen_playing".into());
        }
        if !self.sources.iter().any(|s| s == source) {
            return Err("capture_unavailable".into());
        }
        if let Some(old) = replace {
            if !self.view.clips.iter().any(|c| c.id == old) {
                return Err(EXPIRED.into());
            }
        } else if self.view.clips.len() >= self.view.capacity as usize {
            return Err(CAPACITY.into());
        }
        Ok(())
    }
    pub fn start(
        &mut self,
        app: &AppHandle,
        source: String,
        smart: bool,
        isolate: bool,
        replace: Option<String>,
        consent: analytics::Consent,
    ) -> Result<Option<CancellationToken>, String> {
        self.can_start(&source, replace.as_deref())?;
        let gate = app.state::<crate::desktop_updates::InstallGate>();
        let _permit = crate::desktop_updates::admit(&gate).map_err(|_| BUSY)?;
        let reservation = Arc::new(());
        {
            let studio = app.state::<StudioState>();
            let mut store = studio.store.lock().map_err(|_| BUSY)?;
            if store.media.values().any(|m| !m.leases.is_empty()) {
                return Err("listen_playing".into());
            }
            store
                .reserve_recording(Arc::downgrade(&reservation), MAX_WAV)
                .map_err(|e| {
                    if e == "input_busy" {
                        "input_busy"
                    } else {
                        CAPACITY
                    }
                })?;
        }
        let device = capture::start(&source, smart).map_err(window::capture_error)?;
        let input = capture_input(&source);
        self.view.source = Some(source);
        self.view.capture = Some(ListenCapture {
            id: id(),
            waiting: smart,
            stopping: false,
            peak: 0.,
            ms: 0,
        });
        self.view.error = None;
        let warmup = CancellationToken::new();
        self.recording = Some(Recording {
            analytics: consent.started(app, input == store::Input::Mic, smart, isolate),
            warmup: warmup.clone(),
            device,
            input,
            reservation,
            replace,
            isolate,
            discard: false,
            interrupted: false,
            start: Instant::now(),
            stopping: None,
        });
        Ok((isolate && self.active.is_none()).then_some(warmup))
    }
    pub fn stop(&mut self, expected: &str, discard: bool) -> Result<(), String> {
        let view = self
            .view
            .capture
            .as_mut()
            .filter(|c| c.id == expected)
            .ok_or(EXPIRED)?;
        self.recording.as_mut().ok_or(EXPIRED)?.stop(view, discard);
        Ok(())
    }
    pub fn manual(&self, expected: &str) -> Result<(), String> {
        self.view
            .capture
            .as_ref()
            .filter(|c| c.id == expected && c.waiting && !c.stopping)
            .ok_or(EXPIRED)?;
        self.recording.as_ref().ok_or(EXPIRED)?.device.manual();
        Ok(())
    }
    pub fn finish(&mut self, app: &AppHandle, interrupted: bool) {
        if self.view.owner != ListenOwner::Listen {
            return;
        }
        self.view.owner = ListenOwner::Returning;
        if let (Some(recording), Some(view)) = (&mut self.recording, &mut self.view.capture) {
            recording.interrupted = interrupted && recording.stopping.is_none();
            recording.stop(view, false);
        }
        self.revoke(app);
        self.bump();
    }
    pub fn discard(&mut self, app: &AppHandle) {
        if let Some(recording) = self.recording.take() {
            recording.warmup.cancel();
            recording.analytics.cancel(app);
        }
        self.view.capture = None;
        self.revoke(app);
        if let Some((_, token)) = &self.active {
            token.cancel()
        }
        self.queue.clear();
        if self.view.owner != ListenOwner::Main {
            for c in &self.view.clips {
                c.release(app)
            }
        }
        self.view.clips.clear();
        self.view.owner = ListenOwner::Closed;
        self.bump();
    }
    pub fn cancel(&mut self, clip: &str) {
        self.queue.retain(|w| w.clip != clip);
        if let Some((id, token)) = &self.active
            && id == clip
        {
            token.cancel()
        }
    }
    pub fn enqueue(&mut self, index: usize, step: Step) {
        let c = &mut self.view.clips[index];
        c.stage = ListenStage::Queued;
        c.error = None;
        self.queue.push_back(Work {
            clip: c.id.clone(),
            revision: c.revision,
            step,
        });
    }
    pub fn poll_capture(&mut self, app: &AppHandle) {
        let (Some(r), Some(meter)) = (&mut self.recording, &mut self.view.capture) else {
            return;
        };
        let (waiting, peak, ms) = r.device.meter();
        meter.waiting = waiting;
        meter.peak = if peak.is_finite() {
            peak.clamp(0., 1.)
        } else {
            0.
        };
        meter.ms = ms.min(60_000);
        if r.stopping.is_none() && (ms >= 60_000 || r.start.elapsed() > Duration::from_secs(95)) {
            r.stop(meter, false);
        }
        let result = r.device.try_finish().or_else(|| {
            r.stopping
                .filter(|t| t.elapsed() > Duration::from_secs(5))
                .map(|_| Err("capture_interrupted".into()))
        });
        let Some(result) = result else { return };
        let Some(r) = self.recording.take() else {
            return;
        };
        self.view.capture = None;
        r.warmup.cancel();
        let limited = r.device.limited();
        drop(r.device);
        if r.discard {
            r.analytics.cancel(app);
            return;
        }
        let result =
            result
                .map_err(window::capture_error)
                .and_then(|(samples, rate, interrupted)| {
                    let audio = freeze(
                        app,
                        r.reservation,
                        samples,
                        rate,
                        r.input,
                        r.replace.is_some(),
                    )?;
                    let clip = ListenClip {
                        source_kind: if r.input == store::Input::Mic {
                            "mic"
                        } else {
                            "system"
                        }
                        .into(),
                        id: id(),
                        revision: 1,
                        original: audio.clone(),
                        selected: audio,
                        isolated: None,
                        selected_isolated: false,
                        interrupted: interrupted || r.interrupted,
                        limited,
                        stage: ListenStage::Queued,
                        error: None,
                        transcript: String::new(),
                    };
                    let index = if let Some(old) = r.replace {
                        let Some(index) = self.view.clips.iter().position(|c| c.id == old) else {
                            clip.release(app);
                            return Err(EXPIRED.into());
                        };
                        self.cancel(&old);
                        std::mem::replace(&mut self.view.clips[index], clip).release(app);
                        index
                    } else {
                        self.view.clips.push(clip);
                        self.view.clips.len() - 1
                    };
                    Ok(index)
                });
        let consent = r.analytics.finish(app, &result);
        if let Ok(index) = result {
            self.enqueue(
                index,
                if r.isolate {
                    Step::Isolate(consent)
                } else {
                    Step::Transcribe(consent)
                },
            );
        }
        self.view.error = result.err();
    }
}

pub(super) fn capture_input(source: &str) -> store::Input {
    if capture::is_microphone(source) {
        store::Input::Mic
    } else {
        store::Input::System
    }
}

fn freeze(
    app: &AppHandle,
    reservation: Arc<()>,
    samples: Vec<i16>,
    rate: u32,
    input: store::Input,
    replacing: bool,
) -> Result<StagedReferenceAudio, String> {
    if !(8000..=48000).contains(&rate) || samples.is_empty() || samples.len() > rate as usize * 60 {
        return Err("capture_interrupted".into());
    }
    let duration = samples.len() as f64 / f64::from(rate);
    let wav = editing::encode(rate, 1, samples.into_iter()).map_err(|_| INVALID)?;
    editing::validate_reference(&wav).map_err(|_| "capture_silent")?;
    let state = app.state::<StudioState>();
    let mut store = state.store.lock().map_err(|_| BUSY)?;
    let audio = stage_take(&mut store, reservation, &wav, input, replacing)?;
    Ok(StagedReferenceAudio {
        audio,
        duration,
        file_name: if input == store::Input::Mic {
            "Microphone.wav"
        } else {
            "System.wav"
        }
        .into(),
    })
}

pub(super) fn stage_take(
    store: &mut store::Store,
    reservation: Arc<()>,
    wav: &[u8],
    input: store::Input,
    replacing: bool,
) -> Result<String, String> {
    let audio = store
        .stage_recording(reservation, wav, input)
        .map_err(|_| CAPACITY)?;
    // Reject an unusable retake before retiring the old audio or its job.
    if replacing && store.require_speech(&audio).is_err() {
        let _ = store.release_media(&audio);
        return Err("listen_retake_no_speech".into());
    }
    Ok(audio)
}
