//! One bounded consumer. The queue holds identities, never audio. Cancellation
//! invalidates publication immediately; the running worker retains its permit.
use super::*;
use ListenStage::*;
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

pub(super) enum Step {
    Isolate(analytics::Consent),
    Transcribe(analytics::Consent),
}

pub(super) struct Work {
    pub clip: String,
    pub revision: u32,
    pub step: Step,
}

pub(super) fn edit_target<'a>(
    s: &Session,
    action: &'a ListenAction,
) -> Result<(usize, &'a str), String> {
    use ListenAction::*;
    let (id, rev) = match action {
        Delete { clip, revision } | Cancel { clip, revision } | Retry { clip, revision } => {
            (clip, *revision)
        }
        _ => return Err(INVALID.into()),
    };
    let index = s
        .view
        .clips
        .iter()
        .position(|c| c.matches(id, rev))
        .ok_or(EXPIRED)?;
    // Completion does not change the audio revision. A delayed cancel must
    // not turn a terminal receipt into a cancelled one.
    if matches!(action, Cancel { .. })
        && !matches!(s.view.clips[index].stage, Queued | Isolating | Transcribing)
    {
        return Err(EXPIRED.into());
    }
    Ok((index, id))
}

pub(super) fn edit(
    app: &AppHandle,
    s: &mut Session,
    action: ListenAction,
    consent: analytics::Consent,
) -> Result<(), String> {
    let (index, id) = edit_target(s, &action)?;
    s.cancel(id);
    if matches!(action, ListenAction::Delete { .. }) {
        s.view.clips.remove(index).release(app);
        return Ok(());
    }
    let clip = &mut s.view.clips[index];
    clip.revision = clip.revision.saturating_add(1);
    clip.error = None;
    if matches!(action, ListenAction::Cancel { .. }) {
        clip.stage = Cancelled;
    } else {
        s.enqueue(index, Step::Isolate(consent));
    }
    Ok(())
}

pub(super) fn dispatch(app: &AppHandle, s: &mut Session) {
    if s.active.is_some() {
        return;
    }
    let Some(work) = s.queue.pop_front() else {
        return;
    };
    let token = CancellationToken::new();
    s.active = Some((work.clip.clone(), token.clone()));
    let ticket = s.view.ticket.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<State>();
        let mut task = Task {
            app: &app,
            ticket: &ticket,
            id: &work.clip,
            revision: work.revision,
            token: &token,
        };
        let result = match state.processing_permit(&token).await {
            Some(_permit) => task.run(work.step).await,
            None => Err(EXPIRED.into()),
        };
        let _ = window::current(&app, &ticket, |s| {
            s.active = None;
            if let Some(clip) = s
                .view
                .clips
                .iter_mut()
                .find(|c| c.matches(&work.clip, task.revision))
            {
                match result {
                    Ok(()) => clip.stage = Ready,
                    Err(e) if e == "dialogue_cancelled" || token.is_cancelled() => {
                        clip.stage = Cancelled
                    }
                    Err(e) => {
                        clip.stage = Failed;
                        clip.error = Some(e)
                    }
                }
            }
            s.bump();
            Ok(())
        });
    });
}

struct Task<'a> {
    app: &'a AppHandle,
    ticket: &'a str,
    id: &'a str,
    revision: u32,
    token: &'a CancellationToken,
}

impl Task<'_> {
    fn update<T>(&self, f: impl FnOnce(&mut ListenClip) -> Result<T, String>) -> Result<T, String> {
        window::current(self.app, self.ticket, |s| {
            if self.token.is_cancelled() {
                return Err(EXPIRED.into());
            }
            let clip = s
                .view
                .clips
                .iter_mut()
                .find(|c| c.matches(self.id, self.revision))
                .ok_or(EXPIRED)?;
            let output = f(clip)?;
            s.bump();
            Ok(output)
        })
    }
    async fn run(&mut self, step: Step) -> Result<(), String> {
        let consent = match step {
            Step::Transcribe(consent) => consent,
            Step::Isolate(consent) => {
                let result = self.isolate().await;
                consent.isolation(self.app, &result, self.token.is_cancelled());
                result?;
                consent
            }
        };
        let audio = self.update(|clip| {
            clip.stage = Transcribing;
            Ok(clip.selected.audio.clone())
        })?;
        self.app
            .state::<StudioState>()
            .store
            .lock()
            .map_err(|_| BUSY)?
            .require_speech(&audio)?;
        let transcript = commands::transcribe_reference(self.app, audio, consent.0)
            .await
            .map_err(|e| {
                if e == commands::ASR_UNAVAILABLE {
                    commands::ASR_UNAVAILABLE
                } else {
                    "asr_failed"
                }
            })?;
        let text = transcript.text.trim();
        if text.is_empty() || text.len() > 16384 {
            return Err("asr_failed".into());
        }
        self.update(|clip| {
            clip.transcript = text.to_owned();
            Ok(())
        })
    }

    async fn isolate(&mut self) -> Result<(), String> {
        let original = self.update(|clip| {
            clip.stage = Isolating;
            Ok(clip.original.audio.clone())
        })?;
        let output = isolation::extract(self.app, &original, self.token).await?;
        self.revision = self.update(|clip| {
            let state = self.app.state::<StudioState>();
            let mut store = state.store.lock().map_err(|_| BUSY)?;
            let dialogue = output.stage(&mut store, &original)?;
            if let Some(previous) = clip.isolated.replace(dialogue.clone()) {
                let _ = store.release_media(&previous.audio);
            }
            clip.selected = dialogue;
            clip.selected_isolated = true;
            clip.transcript.clear();
            clip.revision = clip.revision.saturating_add(1);
            Ok(clip.revision)
        })?;
        Ok(())
    }
}
