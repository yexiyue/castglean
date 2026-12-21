use super::*;

#[tokio::test]
async fn previously_frozen_first_result_preserves_the_newer_human_revision() {
    let (root, db, session) = fixture().await;
    let (a, input_a) = start(&db, &session).await;
    let second = ai::create_session(
        &db,
        CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            title: "第二会话".into(),
        },
    )
    .await
    .unwrap();
    let text = query::read_text(root.path(), &input_a.dependencies.source).unwrap();
    publish_and_finish(
        &db,
        &a,
        &input_a,
        vec![segment(&input_a.dependencies.source)],
        vec![],
        &text,
    )
    .await
    .unwrap();
    let initial = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let version = query::version(&db, "project", initial.version_id.as_deref().unwrap())
        .await
        .unwrap();
    crate::chapter_analysis::edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        1,
        crate::chapter_analysis::edits::Edit::Segment {
            id: version.segments[0].id.clone(),
            kind: SegmentKind::Thought,
            attribution: Attribution::Unknown,
            confirm: true,
        },
    )
    .await
    .unwrap();
    // A job admitted before chapter exclusion can still reach publication
    // with the original revision-zero input.
    let (b, _) = start(&db, &second.id).await;
    publish_and_finish(
        &db,
        &b,
        &input_a,
        vec![segment(&input_a.dependencies.source)],
        vec![],
        &text,
    )
    .await
    .unwrap();
    let now = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert_eq!(now.revision, 2);
    assert_eq!(now.candidate_ids.len(), 1);
    assert_eq!(now.pending_count, 0);
    let current = query::version(&db, "project", now.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(current.segments[0].kind, SegmentKind::Thought);
}

#[tokio::test]
async fn cancellation_never_publishes_or_sends_another_window() {
    let server = crate::llm::test_support::Fixture::new(|_, _, _| {
        panic!("cancelled analysis must not call model")
    });
    let (_config, state, selection, _) = crate::llm::test_support::configured(&server.endpoint);
    let connection = state.acquire_for_run(&selection).unwrap();
    let model = crate::llm::configured_model(&connection, None, None).unwrap();
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        execute(
            &db,
            root.path(),
            &lease,
            Models::fixture(model, None, None),
            &token
        )
        .await
        .unwrap_err(),
        RunFailure::Cancelled
    );
    assert!(
        query::snapshot(&db, root.path(), "project", "chapter")
            .await
            .unwrap()
            .version_id
            .is_none()
    );
    // A model result racing with a persisted cancellation cannot publish either.
    runs::cancel(&db, lease.parent().run_id()).await.unwrap();
    let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
    assert_eq!(
        publish_and_finish(
            &db,
            &lease,
            &input,
            vec![segment(&input.dependencies.source)],
            vec![],
            &text
        )
        .await
        .unwrap_err(),
        RunFailure::Cancelled
    );
    assert!(
        query::snapshot(&db, root.path(), "project", "chapter")
            .await
            .unwrap()
            .version_id
            .is_none()
    );
}

#[tokio::test]
async fn changed_chapter_range_reanalysis_requires_whole_candidate_adoption() {
    use crate::chapter_analysis::{candidates, edits};
    use sea_orm::IntoActiveModel;
    let (root, db, session) = fixture().await;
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
    let old = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let old_version = query::version(&db, "project", old.version_id.as_deref().unwrap())
        .await
        .unwrap();
    edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        1,
        edits::Edit::Segment {
            id: old_version.segments[0].id.clone(),
            kind: SegmentKind::Thought,
            attribution: Attribution::Unknown,
            confirm: true,
        },
    )
    .await
    .unwrap();
    // A structural edit preserves the first chapter identity but shrinks its range.
    let row = crate::database::entity::chapter::Entity::find_by_id("chapter")
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    let mut update = row.into_active_model();
    update.end = Set(text.char_indices().nth(2).unwrap().0 as i32);
    update.update(&db).await.unwrap();
    let stale = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert!(stale.stale);
    use crate::voice_binding::{VoiceGender, character_genders};
    for (id, discard) in [("discarded-hero", true), ("adopted-hero", false)] {
        let (lease, input) = start(&db, &session).await;
        let source = &input.dependencies.source;
        let mut line = segment(source);
        line.attribution = Attribution::Resolved {
            character_id: id.into(),
        };
        let character = Character {
            id: id.into(),
            project_id: "project".into(),
            display_name: "角色".into(),
            status: CharacterStatus::Candidate,
            revision: 1,
            origin: source.clone(),
            evidence: line.evidence.clone(),
        };
        crate::chapter_analysis::publication::publish(
            &db,
            &lease,
            &input,
            vec![line],
            vec![character],
            std::collections::BTreeMap::from([(
                id.into(),
                vec![crate::voice_binding::age::Fact {
                    range: crate::chapter_analysis::ByteRange {
                        start: source.start,
                        end: source.end,
                    },
                    traits: crate::voice_binding::age::Traits {
                        gender: Some(VoiceGender::Female),
                        ..Default::default()
                    },
                }],
            )]),
            &text,
        )
        .await
        .unwrap();
        runs::finish(&db, lease.parent(), ai::RunStatus::Succeeded, None)
            .await
            .unwrap();
        assert!(character_genders(&db, "project").await.unwrap().is_empty());
        if discard {
            let pending = query::snapshot(&db, root.path(), "project", "chapter")
                .await
                .unwrap();
            candidates::process(
                &db,
                root.path(),
                "project",
                &pending.candidate_ids[0],
                &uuid::Uuid::new_v4().to_string(),
                2,
                candidates::Decision {
                    selected: None,
                    allow_conflicts: vec![],
                },
            )
            .await
            .unwrap();
            assert!(character_genders(&db, "project").await.unwrap().is_empty());
        }
    }
    let saved = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert_eq!(saved.version_id, stale.version_id);
    assert_eq!(saved.revision, 2);
    let candidate = candidates::read(&db, "project", &saved.candidate_ids[0])
        .await
        .unwrap();
    assert!(!candidate.stale);
    assert!(candidate.source_changed);
    assert_eq!(candidate.differences.len(), 1);
    assert!(candidate.differences[0].conflict);
    let group = candidate.differences[0].id.clone();
    let command = uuid::Uuid::new_v4().to_string();
    assert!(
        candidates::process(
            &db,
            root.path(),
            "project",
            &candidate.id,
            &command,
            2,
            candidates::Decision {
                selected: Some(vec![group.clone()]),
                allow_conflicts: vec![]
            }
        )
        .await
        .is_err()
    );
    candidates::process(
        &db,
        root.path(),
        "project",
        &candidate.id,
        &command,
        2,
        candidates::Decision {
            selected: Some(vec![group.clone()]),
            allow_conflicts: vec![group],
        },
    )
    .await
    .unwrap();
    let adopted = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert!(!adopted.stale);
    assert_eq!(adopted.revision, 3);
    assert!(!adopted.can_undo);
    let genders = character_genders(&db, "project").await.unwrap();
    assert_eq!(genders.len(), 1);
    assert_eq!(genders["adopted-hero"].value, VoiceGender::Female);
    let (_next, next_input) = start(&db, &session).await;
    assert_eq!(next_input.voice_genders, genders);

    assert_eq!(
        query::version(&db, "project", stale.version_id.as_deref().unwrap())
            .await
            .unwrap()
            .protections
            .len(),
        1
    );
    assert_eq!(
        query::read_text(root.path(), &old_version.dependencies.source).unwrap(),
        text
    );
}

#[tokio::test]
async fn damaged_source_is_rejected_before_waiting_for_the_writer_and_receipts_still_replay() {
    use crate::chapter_analysis::edits::{self, Edit};
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
    let segment = segment(&input.dependencies.source);
    publish_and_finish(&db, &lease, &input, vec![segment.clone()], vec![], &text)
        .await
        .unwrap();
    let command = uuid::Uuid::new_v4().to_string();
    let edit = Edit::Segment {
        id: segment.id,
        kind: SegmentKind::Thought,
        attribution: Attribution::Unknown,
        confirm: true,
    };
    let saved = edits::apply(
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
    std::fs::write(
        root.path()
            .join(format!("{}.txt", input.dependencies.source.sha256)),
        "损坏来源",
    )
    .unwrap();
    // Already committed commands remain replayable even when the source later fails.
    assert_eq!(
        edits::apply(
            &db,
            root.path(),
            "project",
            "chapter",
            &command,
            1,
            edit.clone()
        )
        .await
        .unwrap(),
        saved
    );
    let tx = db.begin().await.unwrap();
    crate::project::store::lock(&tx, "project").await.unwrap();
    let new_command = uuid::Uuid::new_v4().to_string();
    let result = tokio::time::timeout(
        std::time::Duration::from_millis(500),
        edits::apply(
            &db,
            root.path(),
            "project",
            "chapter",
            &new_command,
            2,
            edit,
        ),
    )
    .await;
    assert!(matches!(result, Ok(Err(AnalysisError::SourceChanged))));
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn retired_analysis_inputs_are_rejected_without_deleting_current_results() {
    use crate::database::entity::analysis_input;
    let (_root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let current = serde_json::to_value(&input).unwrap();
    for (version, protocol) in [(1, 0), (2, 1), (99, 2)] {
        let mut retired = current.clone();
        retired["formatVersion"] = serde_json::json!(version);
        retired["protocol"] = serde_json::json!(protocol);
        let mut row: analysis_input::ActiveModel = analysis_input::Entity::find_by_id(lease.id())
            .one(&db)
            .await
            .unwrap()
            .unwrap()
            .into();
        row.content = Set(retired.clone());
        row.update(&db).await.unwrap();
        assert!(input::read(&db, lease.id()).await.is_err());
        assert!(
            crate::chapter_analysis::observation::run(&db, lease.id())
                .await
                .is_err()
        );
        assert_eq!(
            analysis_input::Entity::find_by_id(lease.id())
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .content,
            retired
        );
    }
    let mut row: analysis_input::ActiveModel = analysis_input::Entity::find_by_id(lease.id())
        .one(&db)
        .await
        .unwrap()
        .unwrap()
        .into();
    row.content = Set(current);
    row.update(&db).await.unwrap();
    assert!(input::read(&db, lease.id()).await.is_ok());
}

#[tokio::test]
async fn reanalysis_publishes_unprotected_changes_without_a_confirmation() {
    let (root, db, session) = imported_fixture().await;
    for kind in [SegmentKind::Speech, SegmentKind::Thought] {
        let (lease, input) = start(&db, &session).await;
        let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
        let mut next = segment(&input.dependencies.source);
        next.kind = kind;
        publish_and_finish(&db, &lease, &input, vec![next], vec![], &text)
            .await
            .unwrap();
    }
    let state = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert_eq!(state.revision, 2);
    assert!(state.candidate_ids.is_empty());
    let version = query::version(&db, "project", state.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(version.segments[0].kind, SegmentKind::Thought);
    assert_eq!(version.segments[0].review, ReviewStatus::Unreviewed);
    assert!(version.protections.is_empty());
    crate::chapter_analysis::edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        2,
        crate::chapter_analysis::edits::Edit::Undo,
    )
    .await
    .unwrap();
    let state = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let version = query::version(&db, "project", state.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(version.segments[0].kind, SegmentKind::Speech);
}

#[tokio::test]
async fn manual_attribution_older_ai_preserves_new_edits_and_later_ai_updates_with_notice() {
    use crate::chapter_analysis::edits::{self, Edit, ManualSpeaker};
    let (root, db, session) = imported_fixture().await;
    let (lease, frozen) = start(&db, &session).await;
    let source = frozen.dependencies.source.clone();
    let text = query::read_text(root.path(), &source).unwrap();
    let start = source.start;
    let end = start + text[start as usize..].char_indices().nth(2).unwrap().0 as u32;
    let assigned = edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        0,
        Edit::AssignRange {
            source: source.clone(),
            range: ByteRange { start, end },
            kind: SegmentKind::Speech,
            speaker: ManualSpeaker::New {
                name: "方源".into(),
            },
        },
    )
    .await
    .unwrap();
    let mut ai = segment(&source);
    ai.kind = SegmentKind::Narration;
    ai.attribution = Attribution::Narrator;
    publish_and_finish(&db, &lease, &frozen, vec![ai.clone()], vec![], &text)
        .await
        .unwrap();
    let current = store::state(&db, "project", "chapter")
        .await
        .unwrap()
        .unwrap();
    let protected = query::version(&db, "project", &current.current_version_id)
        .await
        .unwrap();
    let initial = query::version(&db, "project", assigned.result_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(protected.segments[0], initial.segments[0]);
    let (lease, frozen) = self::start(&db, &session).await;
    publish_and_finish(&db, &lease, &frozen, vec![ai], vec![], &text)
        .await
        .unwrap();
    let published = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let version = query::version(&db, "project", published.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(version.segments.len(), 1);
    assert_eq!(version.segments[0].attribution, Attribution::Narrator);
    assert!(published.can_undo);
    let rows = crate::database::entity::ai_message::Entity::find()
        .all(&db)
        .await
        .unwrap();
    assert!(rows.iter().flat_map(|row| row.parts.parts()).any(|part| matches!(
        part, MessagePart::Result { reference } if reference.notice == Some(crate::ai::messages::ResultNotice::ManualAttributionUpdated)
    )));
}
