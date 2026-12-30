//! Main-window auditions use normal public jobs. The staged reference belongs
//! to the editor until final creation, even after a successful audition.
use super::*;

#[tauri::command]
#[specta::specta]
pub(crate) async fn preview_voice_reference(
    app: tauri::AppHandle,
    audio: String,
    transcript: String,
    confirmed: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StudioState>();
        create(&state.store, &audio, &transcript, confirmed)
    })
    .await
    .map_err(|_| "preview_failed")?
}

fn create(
    store: &std::sync::Mutex<store::Store>,
    audio: &str,
    transcript: &str,
    confirmed: bool,
) -> Result<String, String> {
    if !confirmed || transcript.trim().is_empty() || transcript.len() > 16_384 {
        return Err("invalid_reference".into());
    }
    let bytes = {
        let store = store.lock().map_err(|_| BUSY)?;
        store.input(audio).map_err(|_| EXPIRED)?;
        store.require_speech(audio)?;
        store.read_media_bytes(audio).map_err(|_| EXPIRED)?
    };
    editing::validate_reference(&bytes)?;
    let candidate = talechime::VoiceCandidate::new(
        &format!("review-{}", session::id()),
        "TaleTwill",
        bytes,
        transcript,
        None,
        talechime::VoiceSource::Imported,
    )
    .map_err(|_| "preview_failed")?;
    store
        .lock()
        .map_err(|_| BUSY)?
        .add_preview(audio, candidate)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use store::{Input, Provenance, Store};

    #[test]
    fn preview_needs_consent_and_a_live_staged_reference() {
        let dir = tempfile::tempdir().unwrap();
        let store = Mutex::new(Store::new(dir.path().into()).unwrap());
        let wav = editing::encode(
            16000,
            1,
            (0..16000).map(|i| if i % 32 < 16 { 4096 } else { -4096 }),
        )
        .unwrap();
        let audio = store
            .lock()
            .unwrap()
            .stage(
                &wav,
                Provenance {
                    input: Input::File,
                    processed: false,
                },
            )
            .unwrap();
        assert!(create(&store, &audio, "转写", false).is_err());
        assert!(create(&store, &audio, " ", true).is_err());
        assert!(create(&store, &audio, &"a".repeat(16_385), true).is_err());
        let generated = store.lock().unwrap().audio(&wav, None).unwrap();
        assert!(create(&store, &generated, "转写", true).is_err());
        assert!(store.lock().unwrap().candidates().is_empty());
        let id = create(&store, &audio, "转写", true).unwrap();
        let mut live = store.lock().unwrap();
        assert_eq!(live.reference(&id).unwrap().wav(), wav.as_slice());
        assert!(live.input(&audio).is_ok());
        assert!(live.provenance(&id).is_none());
        let library = talechime::VoiceLibrary::open(dir.path().join("library")).unwrap();
        assert!(live.save(&id, &library).is_err());
        assert!(library.list().unwrap().is_empty());
        live.discard(&id).unwrap();
        assert!(live.input(&audio).is_ok());
        live.release_media(&audio).unwrap();
        drop(live);
        assert!(create(&store, &audio, "转写", true).is_err());
    }
}
