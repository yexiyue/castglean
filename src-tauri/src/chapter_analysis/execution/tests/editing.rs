use super::*;

#[tokio::test]
async fn first_draft_direct_edit_reopen_reanalysis_updates_human_and_undo() {
    let (root, db, session) = imported_fixture().await;
    let (lease, input) = start(&db, &session).await;
    let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
    publish_and_finish(
        &db,
        &lease,
        &input,
        vec![segment(&input.dependencies.source)],
        vec![],
        &text,
    )
    .await
    .unwrap();
    let initial = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert_eq!(initial.revision, 1);
    assert_eq!(initial.pending_count, 1);
    let v = query::version(&db, "project", initial.version_id.as_deref().unwrap())
        .await
        .unwrap();
    let command = uuid::Uuid::new_v4().to_string();
    let edit = crate::chapter_analysis::edits::Edit::Segment {
        id: v.segments[0].id.clone(),
        kind: SegmentKind::Thought,
        attribution: Attribution::Unknown,
        confirm: true,
    };
    let saved = crate::chapter_analysis::edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &command,
        1,
        edit.clone(),
    )
    .await
    .unwrap();
    assert_eq!(saved.revision, 2);
    assert_eq!(
        crate::chapter_analysis::edits::apply(
            &db,
            root.path(),
            "project",
            "chapter",
            &command,
            1,
            edit
        )
        .await
        .unwrap()
        .revision,
        2
    );
    assert_eq!(
        query::snapshot(&db, root.path(), "project", "chapter")
            .await
            .unwrap()
            .pending_count,
        0
    );
    let (lease, input) = start(&db, &session).await;
    publish_and_finish(
        &db,
        &lease,
        &input,
        vec![segment(&input.dependencies.source)],
        vec![],
        &text,
    )
    .await
    .unwrap();
    let snapshot = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert_eq!(snapshot.revision, 3);
    assert!(snapshot.candidate_ids.is_empty());
    let retained = query::version(&db, "project", snapshot.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(retained.segments[0].kind, SegmentKind::Speech);
    assert_eq!(retained.segments[0].review, ReviewStatus::Unreviewed);
    crate::chapter_analysis::edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        3,
        crate::chapter_analysis::edits::Edit::Undo,
    )
    .await
    .unwrap();
    let final_state = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let final_version = query::version(&db, "project", final_state.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(final_version.segments[0].kind, SegmentKind::Thought);
    assert_eq!(
        query::read_text(root.path(), &input.dependencies.source).unwrap(),
        text
    );
    assert!(
        query::segments(
            &db,
            root.path(),
            "elsewhere",
            &final_version.id,
            ByteRange { start: 0, end: 1 },
            None
        )
        .await
        .is_err()
    );
    let path = root.path().join("app.sqlite3");
    db.close().await.unwrap();
    let reopened = crate::database::open(&path).await.unwrap();
    assert_eq!(
        query::snapshot(&reopened, root.path(), "project", "chapter")
            .await
            .unwrap()
            .revision,
        4
    );
}

#[tokio::test]
async fn listening_preflight_requests_a_changed_book_narrator_for_unresolved_speech() {
    use crate::{
        chapter_audio as audio,
        voice_binding::{self, BindingTarget, VoiceRef},
    };
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let source = &input.dependencies.source;
    let text = query::read_text(root.path(), source).unwrap();
    publish_and_finish(&db, &lease, &input, vec![segment(source)], vec![], &text)
        .await
        .unwrap();
    let voice = |name: &str| VoiceRef::Preset {
        backend: "kokoro".into(),
        model: "unavailable-model".into(),
        voice: name.into(),
    };
    let old = voice("old");
    let preferred = voice("preferred");
    let assign = |choices, narrator| {
        voice_binding::fill_missing(
            &db,
            source,
            "listen",
            vec![BindingTarget::Narrator],
            choices,
            narrator,
        )
    };
    let choices = [old.clone(), preferred.clone()];
    assign(&choices, None).await.unwrap();
    let engine = crate::engine::EngineState::new(
        root.path().join("engine.json"),
        root.path().join("hub"),
        root.path().join("data"),
        root.path().join("cache"),
    );
    let build = |narrator| {
        audio::plan::build(
            &db,
            root.path(),
            &engine,
            audio::plan::Request {
                project_id: "project",
                chapter_id: "chapter",
                input: audio::ChapterAudioInput::Listening {
                    device: None,
                    narrator,
                },
                auto_style: false,
            },
            |_, _, _| Ok(crate::engine::InferenceDevice::Cpu),
        )
    };
    let blocker = |outcome| match outcome {
        audio::plan::Outcome::Blocked(mut blockers) if blockers.len() == 1 => {
            blockers.remove(0).kind
        }
        _ => panic!("expected one narrator blocker"),
    };
    assert_eq!(
        blocker(build(None).await.unwrap()),
        audio::ChapterAudioBlockerKind::ResourceNotReady
    );
    assert_eq!(
        blocker(build(Some(preferred.clone())).await.unwrap()),
        audio::ChapterAudioBlockerKind::MissingBinding
    );
    assign(&choices, Some(&preferred)).await.unwrap();
    assert_eq!(
        blocker(build(Some(preferred.clone())).await.unwrap()),
        audio::ChapterAudioBlockerKind::ResourceNotReady
    );
    assert_eq!(
        voice_binding::project_bindings(&db, "project")
            .await
            .unwrap()[0]
            .voice,
        Some(preferred)
    );
}
