use super::super::StagedReferenceAudio;
use super::*;

fn clip(id: &str) -> ListenClip {
    let audio = StagedReferenceAudio {
        audio: id.into(),
        file_name: "System.wav".into(),
        duration: 2.,
    };
    ListenClip {
        id: id.into(),
        revision: 1,
        source_kind: "system".into(),
        original: audio.clone(),
        isolated: None,
        selected: audio,
        selected_isolated: false,
        interrupted: false,
        limited: false,
        stage: ListenStage::Ready,
        error: None,
        transcript: "checked".into(),
    }
}

#[test]
fn command_boundary_excludes_project_files_and_other_studio_jobs() {
    for name in [
        "open_listen",
        "app_state_snapshot",
        "listen_fake",
        "listen_inspect",
        "listen_models",
        "listen_asr_plan",
        "transcription_preference",
        "listen_recommend",
        "isolate_voice_reference",
        "preview_voice_reference",
        "mark_clone_preview_played",
        "prepare_model",
        "pick_voice_reference_audio",
        "start_voice_job",
        "save_voice_candidate",
        "voice_audio_lease",
        "confirm_window_close",
    ] {
        assert!(!allows_command(MINI, name));
    }
    for name in [
        "listen_control",
        "listen_snapshot",
        "listen_lease",
        "listen_dialogue",
        "listen_prepare",
        "listen_cancel_prepare",
        "listen_waveform",
        "listen_sources",
    ] {
        assert!(allows_command(MINI, name));
        assert!(!allows_command("other", name));
    }
    assert!(allows_command(MAIN, "open_listen"));
}

#[test]
fn only_main_accepts_a_drained_batch_and_can_replay_the_receipt() {
    use ListenAction::*;
    use ListenOwner::*;
    for owner in [Listen, Returning, Pending, Main, Closed] {
        assert!(!window::allowed(owner, MINI, &Accept));
        assert!(!window::allowed(owner, MINI, &Release));
        assert_eq!(
            window::allowed(owner, MAIN, &Accept),
            matches!(owner, Pending | Main)
        );
        assert_eq!(window::allowed(owner, MAIN, &Release), owner == Main);
        assert_eq!(
            window::allowed(
                owner,
                MINI,
                &Delete {
                    clip: "a".into(),
                    revision: 1
                }
            ),
            owner == Listen
        );
        assert!(!window::allowed(
            owner,
            MAIN,
            &Delete {
                clip: "a".into(),
                revision: 1
            }
        ));
    }
    assert!(window::allowed(Listen, MAIN, &Finish));
    assert!(window::allowed(Listen, MINI, &Finish));
    assert!(!window::allowed(Main, MAIN, &Discard));
}

#[test]
fn admission_requires_an_advertised_source_and_rejects_late_stop() {
    let mut session = Session::new(8);
    assert!(session.can_start("unknown", None).is_err());
    session.sources.push("output".into());
    assert!(session.can_start("output", None).is_ok());
    session.view.capture = Some(ListenCapture {
        id: "new".into(),
        waiting: true,
        stopping: false,
        peak: 0.,
        ms: 0,
    });
    assert_eq!(session.can_start("output", None).unwrap_err(), BUSY);
    assert_eq!(session.stop("late", true).unwrap_err(), EXPIRED);
    assert!(!session.view.capture.unwrap().stopping);
}

#[test]
fn can_record_while_processing_and_replace_at_the_eight_clip_limit() {
    let mut session = Session::new(8);
    session.sources.push("out".into());
    session.view.clips.push(clip("0"));
    session.enqueue(0, processing::Step::Isolate(Default::default()));
    assert!(session.can_start("out", None).is_ok());
    for n in 1..8 {
        session.view.clips.push(clip(&n.to_string()));
    }
    assert_eq!(session.can_start("out", None).unwrap_err(), CAPACITY);
    assert!(session.can_start("out", Some("0")).is_ok());
    assert_eq!(session.can_start("out", Some("old")).unwrap_err(), EXPIRED);
    assert_eq!(session.view.clips[0].transcript, "checked");
    assert_eq!(session.view.clips.len(), 8);
}

#[test]
fn old_audio_and_late_recognition_lose_authority_after_retry_or_delete() {
    let mut session = Session::new(8);
    let mut row = clip("original");
    assert!(row.matches("original", 1));
    row.revision += 1;
    assert!(!row.matches("original", 1));
    session.view.clips.push(row);
    assert!(session.require_audio("original").is_ok());
    assert!(session.require_audio("../other").is_err());
    session.enqueue(0, processing::Step::Transcribe(Default::default()));
    session.cancel("original");
    session.view.clips.clear();
    assert!(session.queue.is_empty());
    assert!(session.require_audio("original").is_err());
}

#[test]
fn never_forward_native_capture_diagnostics() {
    assert_eq!(
        window::capture_error("/path/with/private-device-name".into()),
        "capture_unavailable"
    );
    assert_eq!(
        window::capture_error("capture_permission".into()),
        "capture_permission"
    );
}

#[test]
fn main_gets_status_only_until_the_editing_lease_is_transferred() {
    let mut s = Session::new(8);
    s.view.source = Some("private source".into());
    s.view.clips.push(clip("audio"));
    assert_eq!(s.snapshot(MINI).clips.len(), 1);
    for owner in [
        ListenOwner::Listen,
        ListenOwner::Returning,
        ListenOwner::Pending,
    ] {
        s.view.owner = owner;
        assert_eq!(
            s.require_audio("audio").is_ok(),
            owner == ListenOwner::Listen
        );
        assert!(s.snapshot(MAIN).clips.is_empty());
        assert!(s.snapshot(MAIN).source.is_none());
    }
    s.accept().unwrap();
    s.accept().unwrap();
    assert_eq!(s.view.owner, ListenOwner::Main);
    assert_eq!(s.require_audio("audio").unwrap_err(), EXPIRED);
    assert_eq!(s.snapshot(MAIN).clips[0].selected.audio, "audio");
    assert!(s.snapshot(MAIN).source.is_none());
}

#[test]
fn capacity_is_clamped_and_only_replacement_bypasses_the_remaining_limit() {
    assert_eq!(Session::new(0).view.capacity, 1);
    assert_eq!(Session::new(u32::MAX).view.capacity, 8);
    let mut s = Session::new(2);
    s.sources = vec!["mic:default".into(), "out".into()];
    s.view.clips.push(clip("1"));
    assert!(s.can_start("mic:default", None).is_ok());
    s.view.clips.push(clip("2"));
    assert_eq!(s.snapshot(MAIN).capacity, 2);
    assert_eq!(s.snapshot(MINI).capacity, 2);
    assert_eq!(s.can_start("out", None).unwrap_err(), CAPACITY);
    assert!(s.can_start("mic:default", Some("1")).is_ok());
    s.view.clips.pop();
    assert!(s.can_start("out", None).is_ok());
}

#[test]
fn capture_contract_excludes_editing_and_preview_state() {
    let row = serde_json::to_value(clip("take")).unwrap();
    assert_eq!(row["source_kind"], "system");
    assert_eq!(row["transcript"], "checked");
    for field in [
        "previous_text",
        "confirmed",
        "rights",
        "candidate",
        "preview",
        "played",
    ] {
        assert!(row.get(field).is_none());
    }
    for kind in ["select", "review", "transcribe", "preview", "played"] {
        assert!(
            serde_json::from_value::<ListenAction>(serde_json::json!({
                "kind":kind, "clip":"take", "revision":1
            }))
            .is_err()
        );
    }
}

#[test]
fn invalid_retake_releases_only_the_new_audio() {
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let mut store = store::Store::new(dir.path().into()).unwrap();
    let wav = editing::encode(
        16000,
        1,
        (0..1600).map(|i| if i % 32 < 16 { 4096 } else { -4096 }),
    )
    .unwrap();
    editing::validate_reference(&wav).unwrap();
    for (source, expected) in [
        ("mic:default", store::Input::Mic),
        ("out", store::Input::System),
    ] {
        let input = session::capture_input(source);
        let mut take = |replace| {
            let reservation = Arc::new(());
            store
                .reserve_recording(Arc::downgrade(&reservation), wav.len())
                .unwrap();
            session::stage_take(&mut store, reservation, &wav, input, replace)
        };
        let old = take(false).unwrap();
        assert_eq!(take(true).unwrap_err(), "listen_retake_no_speech");
        assert_eq!(store.media.len(), 1);
        assert_eq!(
            store.input(&old).unwrap(),
            store::Provenance {
                input: expected,
                processed: false
            }
        );
        store.release_media(&old).unwrap();
    }
}

#[test]
fn late_cancel_cannot_overwrite_a_terminal_receipt() {
    use ListenStage::*;
    let mut s = Session::new(1);
    s.view.clips.push(clip("a"));
    let cancel = ListenAction::Cancel {
        clip: "a".into(),
        revision: 1,
    };
    for stage in [Queued, Isolating, Transcribing] {
        s.view.clips[0].stage = stage;
        assert_eq!(processing::edit_target(&s, &cancel).unwrap(), (0, "a"));
    }
    for stage in [Ready, Failed, Cancelled] {
        s.view.clips[0].stage = stage;
        assert_eq!(processing::edit_target(&s, &cancel).unwrap_err(), EXPIRED);
    }
}

#[tokio::test]
async fn cancelled_waiter_leaves_processing_to_the_running_job() {
    let state = State::default();
    let running = state.processing.lock().await;
    let cancel = tokio_util::sync::CancellationToken::new();
    let waiting = state.processing_permit(&cancel);
    tokio::pin!(waiting);
    tokio::select! {
        biased;
        _ = &mut waiting => panic!("overlapping work"),
        () = tokio::task::yield_now() => cancel.cancel(),
    }
    assert!(waiting.await.is_none());
    assert!(state.processing.try_lock().is_err());
    drop(running);
    assert!(state.processing_permit(&cancel).await.is_none());
    assert!(state.processing.try_lock().is_ok());
}
