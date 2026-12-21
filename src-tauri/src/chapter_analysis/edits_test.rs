use super::*;
use crate::chapter_analysis::review;

#[test]
fn manual_speaker_change_keeps_cue_only_for_an_exact_range() {
    use crate::chapter_audio::NarrationCue;
    let mut version = manual::empty(SourceBinding {
        project_id: "project".into(),
        chapter_id: "chapter".into(),
        source_id: "source".into(),
        sha256: "a".repeat(64),
        start: 0,
        end: 12,
    });
    let whole = version.segments[0].range.clone();
    manual::fill_narrator(&mut version).unwrap();
    version.segments[0].cue = Some(NarrationCue::Joy);
    version.update_format();
    let speaker = Attribution::Resolved {
        character_id: "speaker".into(),
    };
    manual::assign(&mut version, &whole, SegmentKind::Speech, speaker.clone());
    assert_eq!(version.segments[0].cue, Some(NarrationCue::Joy));

    let part = ByteRange { start: 3, end: 9 };
    manual::assign(
        &mut version,
        &part,
        SegmentKind::Narration,
        Attribution::Narrator,
    );
    assert_eq!(version.segments[1].range, part);
    assert_eq!(version.segments[1].cue, None);
    manual::assign(&mut version, &whole, SegmentKind::Speech, speaker);
    assert_eq!(version.segments.len(), 1);
    assert_eq!(version.segments[0].cue, None);
}

#[tokio::test]
async fn old_boundary_edit_cannot_modify_a_repartitioned_chapter() {
    use crate::project::{self, edits::ProjectEdit};
    let (root, db, project) = project::test_support::fixture().await;
    project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    project::edits::apply(
        &db,
        root.path(),
        "project",
        1,
        &uuid::Uuid::new_v4().to_string(),
        ProjectEdit::Rules {
            rules: crate::project::detection::builtin(),
        },
    )
    .await
    .unwrap();
    project::edits::apply(
        &db,
        root.path(),
        "project",
        2,
        &uuid::Uuid::new_v4().to_string(),
        ProjectEdit::Boundary {
            correction: project::Correction {
                source_id: "source".into(),
                line: 0,
                include: true,
                title: Some("人工标题".into()),
                volume_id: None,
            },
        },
    )
    .await
    .unwrap();
    let project = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    let chapter = project
        .document
        .project
        .chapters
        .iter()
        .find(|chapter| chapter.heading == Some(0))
        .unwrap();
    let chapter_id = chapter.id.clone();
    let binding = query::binding(&db, "project", &chapter_id).await.unwrap();
    let text = query::read_text(root.path(), &binding).unwrap();
    let range = ByteRange {
        start: binding.start,
        end: binding.end,
    };
    let original = AnalysisVersion {
        voice_facts: Default::default(),
        format_version: 1,
        id: uuid::Uuid::new_v4().to_string(),
        parent_id: None,
        run_id: None,
        dependencies: Dependencies {
            source: binding,
            analysis_revision: 0,
            human_revision: 0,
            characters: vec![],
            contexts: vec![],
        },
        segments: vec![Segment {
            id: uuid::Uuid::new_v4().to_string(),
            range: range.clone(),
            kind: SegmentKind::Narration,
            attribution: Attribution::Narrator,
            review: ReviewStatus::Unreviewed,
            evidence: vec![Evidence {
                range: range.clone(),
                reason: "公开合成原文".into(),
            }],
            reason: "公开样本".into(),
            cue: None,
        }],
        protections: vec![],
    };
    let tx = db.begin().await.unwrap();
    store::insert_version(&tx, &original, &text).await.unwrap();
    store::set_current(&tx, &original, 0, false, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let split = range.start + text.char_indices().nth(3).unwrap().0 as u32;
    let edit = Edit::Replace {
        range: range.clone(),
        segments: [(range.start, split), (split, range.end)]
            .into_iter()
            .map(|(start, end)| Segment {
                id: uuid::Uuid::new_v4().to_string(),
                range: ByteRange { start, end },
                ..original.segments[0].clone()
            })
            .collect(),
    };
    let Edit::Replace { segments, .. } = &edit else {
        unreachable!()
    };
    let mut proposed = original.clone();
    proposed.segments = segments.clone();
    super::super::validation::validate(&proposed, &text, &[]).unwrap();
    let command_id = uuid::Uuid::new_v4().to_string();
    project::edits::apply(
        &db,
        root.path(),
        "project",
        3,
        &uuid::Uuid::new_v4().to_string(),
        ProjectEdit::Boundary {
            correction: project::Correction {
                source_id: "source".into(),
                line: 1,
                include: true,
                title: Some("新章节".into()),
                volume_id: None,
            },
        },
    )
    .await
    .unwrap();

    let changed = query::snapshot(&db, root.path(), "project", &chapter_id)
        .await
        .unwrap();
    assert!(changed.stale);
    for _ in 0..2 {
        assert!(matches!(
            apply(
                &db,
                root.path(),
                "project",
                &chapter_id,
                &command_id,
                1,
                edit.clone()
            )
            .await,
            Err(AnalysisError::SourceChanged)
        ));
    }
    let after = query::snapshot(&db, root.path(), "project", &chapter_id)
        .await
        .unwrap();
    assert_eq!(after.version_id, changed.version_id);
    assert_eq!(after.revision, changed.revision);
    assert_eq!(
        query::version(&db, "project", &original.id).await.unwrap(),
        original
    );
}

#[tokio::test]
async fn partial_boundary_replacement_persists_uncovered_protection() {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let binding = query::binding(&db, "project", "chapter").await.unwrap();
    let text = query::read_text(root.path(), &binding).unwrap();
    let range = ByteRange {
        start: binding.start,
        end: binding.end,
    };
    let original = AnalysisVersion {
        voice_facts: Default::default(),
        format_version: 1,
        id: uuid::Uuid::new_v4().to_string(),
        parent_id: None,
        run_id: None,
        dependencies: Dependencies {
            source: binding,
            analysis_revision: 0,
            human_revision: 0,
            characters: vec![],
            contexts: vec![],
        },
        segments: vec![Segment {
            id: uuid::Uuid::new_v4().to_string(),
            range: range.clone(),
            kind: SegmentKind::Narration,
            attribution: Attribution::Narrator,
            review: ReviewStatus::Unreviewed,
            evidence: vec![Evidence {
                range: range.clone(),
                reason: "公开合成原文".into(),
            }],
            reason: "旁白".into(),
            cue: None,
        }],
        protections: vec![],
    };
    let tx = db.begin().await.unwrap();
    store::insert_version(&tx, &original, &text).await.unwrap();
    store::set_current(&tx, &original, 0, false, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let boundary = |index| text.char_indices().nth(index).unwrap().0 as u32;
    let (left, middle, right) = (boundary(3), boundary(4), boundary(6));
    let segments = [(range.start, left), (left, right), (right, range.end)]
        .into_iter()
        .map(|(start, end)| Segment {
            range: ByteRange { start, end },
            ..original.segments[0].clone()
        })
        .collect();
    let first = apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        1,
        Edit::Replace {
            range: range.clone(),
            segments,
        },
    )
    .await
    .unwrap();
    let protected = query::version(&db, "project", first.result_id.as_deref().unwrap())
        .await
        .unwrap();
    let fields = vec![
        ProtectedField::Boundary,
        ProtectedField::Kind,
        ProtectedField::Attribution,
        ProtectedField::Review,
    ];
    assert_eq!(
        protected.protections,
        vec![Protection {
            range: range.clone(),
            fields: fields.clone(),
        }]
    );

    let second = apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        first.revision,
        Edit::Replace {
            range: ByteRange {
                start: left,
                end: right,
            },
            segments: [(left, middle), (middle, right)]
                .into_iter()
                .map(|(start, end)| Segment {
                    range: ByteRange { start, end },
                    ..protected.segments[1].clone()
                })
                .collect(),
        },
    )
    .await
    .unwrap();
    let state = store::state(&db, "project", "chapter")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(state.current_version_id, second.result_id.unwrap());
    let saved = query::version(&db, "project", &state.current_version_id)
        .await
        .unwrap();
    assert_eq!(
        saved.protections,
        [(range.start, left), (right, range.end), (left, right)]
            .into_iter()
            .map(|(start, end)| Protection {
                range: ByteRange { start, end },
                fields: fields.clone(),
            })
            .collect::<Vec<_>>()
    );
    assert_eq!(saved.segments.first(), protected.segments.first());
    assert_eq!(saved.segments.last(), protected.segments.last());
    assert_eq!(
        query::version(&db, "project", &protected.id).await.unwrap(),
        protected
    );

    let mut candidate = saved.clone();
    for index in [0, saved.segments.len() - 1] {
        candidate.segments[index].kind = SegmentKind::Thought;
        candidate.segments[index].attribution = Attribution::Unknown;
    }
    let differences = review::differences(&saved, &candidate).unwrap();
    assert_eq!(differences.len(), 2);
    assert!(differences.iter().all(|group| group.conflict));
    let selected: Vec<_> = differences.iter().map(|group| group.id.clone()).collect();
    assert_eq!(
        review::merge(&saved, &differences, &selected, &[]),
        Err(AnalysisError::Conflict)
    );
}

#[tokio::test]
async fn manual_attribution_first_save_atomic_retry_and_undo() {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let chapter = &project.document.project.chapters[0].id;
    let source = query::binding(&db, "project", chapter).await.unwrap();
    let text = query::read_text(root.path(), &source).unwrap();
    let at = source.start as usize;
    let end = text[at..source.end as usize]
        .char_indices()
        .nth(2)
        .unwrap()
        .0 as u32;
    let range = ByteRange {
        start: source.start,
        end: source.start + end,
    };
    let new = Edit::AssignRange {
        source: source.clone(),
        range: range.clone(),
        kind: SegmentKind::Speech,
        speaker: ManualSpeaker::New {
            name: "方源".into(),
        },
    };
    let command = uuid::Uuid::new_v4().to_string();
    let receipt = apply(
        &db,
        root.path(),
        "project",
        chapter,
        &command,
        0,
        new.clone(),
    )
    .await
    .unwrap();
    let replay = apply(&db, root.path(), "project", chapter, &command, 0, new)
        .await
        .unwrap();
    assert_eq!(receipt.result_id, replay.result_id);
    let characters = query::characters(&db, "project").await.unwrap();
    assert_eq!(characters.len(), 1);
    let assigned = query::version(&db, "project", receipt.result_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(assigned.segments[0].range, range);
    assert_eq!(
        assigned.segments[0].attribution,
        Attribution::Resolved {
            character_id: characters[0].id.clone()
        }
    );
    assert_eq!(assigned.segments[1].kind, SegmentKind::Unassigned);
    assert_eq!(assigned.segments.last().unwrap().range.end, source.end);
    let stale = Edit::AssignRange {
        source: source.clone(),
        range: range.clone(),
        kind: SegmentKind::Speech,
        speaker: ManualSpeaker::New {
            name: "不会提交".into(),
        },
    };
    assert!(matches!(
        apply(
            &db,
            root.path(),
            "project",
            chapter,
            &uuid::Uuid::new_v4().to_string(),
            0,
            stale
        )
        .await,
        Err(AnalysisError::Conflict)
    ));
    let foreign = Edit::AssignRange {
        source: source.clone(),
        range: range.clone(),
        kind: SegmentKind::Speech,
        speaker: ManualSpeaker::Existing {
            character_id: "different-project".into(),
        },
    };
    assert!(matches!(
        apply(
            &db,
            root.path(),
            "project",
            chapter,
            &uuid::Uuid::new_v4().to_string(),
            1,
            foreign
        )
        .await,
        Err(AnalysisError::InvalidData)
    ));
    let before = query::snapshot(&db, root.path(), "project", chapter)
        .await
        .unwrap();
    assert_eq!(before.revision, 1);
    assert!(before.can_undo);
    apply(
        &db,
        root.path(),
        "project",
        chapter,
        &uuid::Uuid::new_v4().to_string(),
        1,
        Edit::Undo,
    )
    .await
    .unwrap();
    let after = query::snapshot(&db, root.path(), "project", chapter)
        .await
        .unwrap();
    assert_eq!(after.revision, 2);
    assert!(after.version_id.is_none());
    assert_eq!(query::characters(&db, "project").await.unwrap(), characters);

    let reused = apply(
        &db,
        root.path(),
        "project",
        chapter,
        &uuid::Uuid::new_v4().to_string(),
        2,
        Edit::AssignRange {
            source: source.clone(),
            range,
            kind: SegmentKind::Thought,
            speaker: ManualSpeaker::Existing {
                character_id: characters[0].id.clone(),
            },
        },
    )
    .await
    .unwrap();
    let filled = apply(
        &db,
        root.path(),
        "project",
        chapter,
        &uuid::Uuid::new_v4().to_string(),
        3,
        Edit::FillNarrator { source },
    )
    .await
    .unwrap();
    let partial = query::version(&db, "project", reused.result_id.as_deref().unwrap())
        .await
        .unwrap();
    let complete = query::version(&db, "project", filled.result_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(complete.format_version, 1);
    assert_eq!(partial.segments[0], complete.segments[0]);
    assert_eq!(complete.segments[1].attribution, Attribution::Narrator);
    assert_eq!(query::characters(&db, "project").await.unwrap(), characters);
}

#[tokio::test]
async fn group_batch_is_atomic_replayable_and_undoable() {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let chapter_id = &project.document.project.chapters[0].id;
    let source = query::binding(&db, "project", chapter_id).await.unwrap();
    let text = query::read_text(root.path(), &source).unwrap();
    let mut cuts = text[source.start as usize..source.end as usize]
        .char_indices()
        .take(4)
        .map(|(index, _)| source.start + index as u32)
        .collect::<Vec<_>>();
    cuts.push(source.end);
    let mut start = manual::empty(source.clone());
    start.segments = cuts
        .windows(2)
        .enumerate()
        .map(|(index, bytes)| {
            let range = ByteRange {
                start: bytes[0],
                end: bytes[1],
            };
            let narration = index == 1;
            Segment {
                id: index.to_string(),
                kind: if narration {
                    SegmentKind::Narration
                } else {
                    SegmentKind::Speech
                },
                attribution: if narration {
                    Attribution::Narrator
                } else {
                    Attribution::Unknown
                },
                review: ReviewStatus::Unreviewed,
                evidence: vec![Evidence {
                    range: range.clone(),
                    reason: "source".into(),
                }],
                reason: "source".into(),
                range,
                cue: None,
            }
        })
        .collect();
    start.update_format();
    let tx = db.begin().await.unwrap();
    store::insert_version(&tx, &start, &text).await.unwrap();
    let revision = store::set_current(&tx, &start, 0, false, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let batch = |ids: &[&str]| Edit::AssignGroup {
        source: source.clone(),
        ids: ids.iter().map(|id| (*id).into()).collect(),
        target: groups::GroupSelection::New {
            name: "路过的少年".into(),
            anchor: start.segments[0].range.clone(),
        },
        mode: GroupSpeechMode::Anonymous,
    };
    let submit = |operation, expected, edit| {
        apply(
            &db,
            root.path(),
            "project",
            chapter_id,
            operation,
            expected,
            edit,
        )
    };
    let invalid = uuid::Uuid::new_v4().to_string();
    assert!(matches!(
        submit(&invalid, revision, batch(&["0", "1"])).await,
        Err(AnalysisError::Conflict)
    ));
    assert_eq!(
        store::state(&db, "project", chapter_id)
            .await
            .unwrap()
            .unwrap()
            .current_version_id,
        start.id
    );
    let command = uuid::Uuid::new_v4().to_string();
    let next = submit(&command, revision, batch(&["0", "2"]))
        .await
        .unwrap();
    let replay = submit(&command, revision, batch(&["0", "2"]))
        .await
        .unwrap();
    assert_eq!(next.result_id, replay.result_id);
    let after = query::version(&db, "project", next.result_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(after.format_version, 3);
    let Attribution::Group {
        group,
        mode: GroupSpeechMode::Anonymous,
    } = &after.segments[0].attribution
    else {
        panic!("missing group")
    };
    assert_eq!(after.segments[0].attribution, after.segments[2].attribution);
    assert_eq!(after.segments[1], start.segments[1]);
    assert_eq!(after.segments[3], start.segments[3]);
    assert_eq!(after.protections.len(), 2);
    let stale = uuid::Uuid::new_v4().to_string();
    assert!(matches!(
        submit(&stale, revision, batch(&["3"])).await,
        Err(AnalysisError::Conflict)
    ));
    let edit = Edit::AssignGroup {
        source: source.clone(),
        ids: vec!["2".into()],
        target: groups::GroupSelection::Existing {
            id: group.id.clone(),
        },
        mode: GroupSpeechMode::Chorus,
    };
    let command = uuid::Uuid::new_v4().to_string();
    let replaced = submit(&command, next.revision, edit).await.unwrap();
    let modified = query::version(&db, "project", replaced.result_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(
        modified.segments[2].attribution,
        Attribution::Group {
            group: group.clone(),
            mode: GroupSpeechMode::Chorus
        }
    );
    let undo = uuid::Uuid::new_v4().to_string();
    let restored = submit(&undo, replaced.revision, Edit::Undo).await.unwrap();
    let version = query::version(&db, "project", restored.result_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(version.segments, after.segments);
    assert_eq!(version.protections, after.protections);
}
