use super::*;
use sea_orm::ConnectionTrait;
use std::path::PathBuf;

async fn fixture(
    cache: PathBuf,
) -> (
    tempfile::TempDir,
    sea_orm::DatabaseConnection,
    EngineState,
    EmotionTarget,
) {
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let source = &mut project.document.project.sources[0];
    source.text = "小林高兴地说：“\n我好开心啊！\n\r\n”🌙".into();
    source.raw_sha256 = crate::project::hash(source.text.as_bytes());
    source.sha256 = source.raw_sha256.clone();
    crate::project::publish_source(root.path(), source, source.text.as_bytes()).unwrap();
    project.document.project.chapters[0].end = source.text.len() as u32;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let target = EmotionTarget {
        source: query::binding(&db, "project", "chapter").await.unwrap(),
        revision: 0,
        scope: EmotionScope::Chapter,
    };
    let engine = EngineState::new(
        root.path().join("settings.json"),
        cache,
        root.path().join("data"),
        root.path().join("cache"),
    );
    (root, db, engine, target)
}

#[tokio::test]
async fn rejects_stale_and_invalid_ranges_before_inference() {
    let cache = tempfile::tempdir().unwrap();
    let (root, db, engine, mut target) = fixture(cache.path().into()).await;
    let text = query::read_text(root.path(), &target.source).unwrap();
    let rows = missing(&db, &text, &target).await;
    assert_eq!(rows.len(), 3);
    assert_eq!(
        &text[rows[1].start as usize..rows[1].end as usize],
        "我好开心啊！\n"
    );
    target.revision = 1;
    assert!(matches!(
        target.current(&db).await,
        Err(EmotionError::Changed)
    ));
    target.revision = 0;
    target.source.sha256.push('0');
    assert!(matches!(
        target.current(&db).await,
        Err(EmotionError::Changed)
    ));
    target.source.sha256.pop();
    for (start, end) in [(1, 3), (3, 3), (3, 1), (0, target.source.end + 1)] {
        assert!(matches!(
            analyze(
                &db,
                root.path(),
                &engine,
                EmotionTarget {
                    source: target.source.clone(),
                    revision: 0,
                    scope: EmotionScope::Selection {
                        range: ByteRange { start, end }
                    }
                },
                false,
                &CancellationToken::new(),
                |_| true
            )
            .await,
            Err(EmotionError::Changed)
        ));
    }
    target.scope = EmotionScope::Passage {
        range: rows[1].clone(),
    };
    let token = CancellationToken::new();
    assert!(matches!(
        analyze(&db, root.path(), &engine, target, false, &token, |_| true).await,
        Err(EmotionError::ModelUnavailable)
    ));
    assert!(cache.path().read_dir().unwrap().next().is_none());
}

#[tokio::test]
async fn chapter_uses_the_adopted_partition_instead_of_line_boundaries() {
    use crate::chapter_analysis::edits::{self, Edit, ManualSpeaker};
    let cache = tempfile::tempdir().unwrap();
    let (root, db, _, mut target) = fixture(cache.path().into()).await;
    let text = query::read_text(root.path(), &target.source).unwrap();
    let range = ByteRange {
        start: text.find('“').unwrap() as u32,
        end: target.source.end,
    };
    let token = CancellationToken::new();
    let selection = sample_entry(ByteRange { start: 0, end: 3 }, true);
    let old_line = sample_entry(missing(&db, &text, &target).await.remove(0), false);
    storage::save(&db, &target, None, vec![&selection, &old_line], &token)
        .await
        .unwrap();
    edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        0,
        Edit::AssignRange {
            source: target.source.clone(),
            range: range.clone(),
            kind: SegmentKind::Narration,
            speaker: ManualSpeaker::Narrator,
        },
    )
    .await
    .unwrap();
    // The old request completed after publication. It cannot erase the saved selection.
    assert!(matches!(
        storage::save(&db, &target, None, vec![], &token).await,
        Err(EmotionError::Changed)
    ));
    target.revision = 1;
    let restored = read(&db, root.path(), target.source.clone(), 1)
        .await
        .unwrap();
    assert_eq!(restored.rows.len(), 1);
    assert!(restored.rows[0].selection);
    assert_eq!(restored.rows[0].range, selection.range);
    assert!(!restored.complete);
    let rows = missing(&db, &text, &target).await;
    assert_eq!(
        rows,
        [
            ByteRange {
                start: 0,
                end: range.start
            },
            range
        ]
    );
}

async fn missing(db: &DatabaseConnection, text: &str, target: &EmotionTarget) -> Vec<ByteRange> {
    let version = target.current(db).await.unwrap();
    target
        .restore(db, text, version.as_deref(), vec![])
        .await
        .unwrap()
        .pending(target, text, false)
        .unwrap()
}

fn sample_entry(range: ByteRange, selection: bool) -> Entry {
    Entry {
        range,
        selection,
        labels: EmotionLabels::default(),
    }
}

#[tokio::test]
async fn reopen_and_directory_save_preserve_empty_labels_without_a_model() {
    let cache = tempfile::tempdir().unwrap();
    let (root, db, engine, target) = fixture(cache.path().into()).await;
    let text = query::read_text(root.path(), &target.source).unwrap();
    let rows = missing(&db, &text, &target).await;
    let entries: Vec<_> = rows.into_iter().map(|r| sample_entry(r, false)).collect();
    let token = CancellationToken::new();
    storage::save(&db, &target, None, entries.iter().collect(), &token)
        .await
        .unwrap();
    let mut project = crate::project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    let revision = project.document.project.revision;
    project.document.project.chapters[0].title = "新的标题".into();
    project.document.project.revision += 1;
    crate::project::store::save(&db, root.path(), &project, Some(revision))
        .await
        .unwrap();
    db.close().await.unwrap();
    let db = crate::database::open(&root.path().join("app.sqlite3"))
        .await
        .unwrap();
    let source = target.source.clone();
    let restored = read(&db, root.path(), source.clone(), 0).await.unwrap();
    assert!(restored.complete);
    assert_eq!(
        restored.rows.iter().map(|e| e.line).collect::<Vec<_>>(),
        [0, 1, 3]
    );
    let cached = analyze(&db, root.path(), &engine, target, false, &token, |_| {
        panic!("no inference on a hit")
    })
    .await
    .unwrap();
    assert!(
        cached.complete
            && cached
                .rows
                .iter()
                .all(|e| e.labels == EmotionLabels::default())
    );
    let single = || EmotionTarget {
        source: source.clone(),
        revision: 0,
        scope: EmotionScope::Passage {
            range: entries[1].range.clone(),
        },
    };
    assert!(
        analyze(&db, root.path(), &engine, single(), false, &token, |_| {
            false
        })
        .await
        .unwrap()
        .complete
    );
    assert!(matches!(
        analyze(&db, root.path(), &engine, single(), true, &token, |_| true).await,
        Err(EmotionError::ModelUnavailable)
    ));
    token.cancel();
    assert!(matches!(
        storage::save(&db, &single(), None, vec![], &token).await,
        Err(EmotionError::Cancelled)
    ));
    assert!(read(&db, root.path(), source, 0).await.unwrap().complete);
    assert!(cache.path().read_dir().unwrap().next().is_none());
}

#[tokio::test]
async fn only_exact_ranges_survive_repartition_and_selections_do_not_fill_gaps() {
    let (root, db, _, target) = fixture(PathBuf::new()).await;
    let text = query::read_text(root.path(), &target.source).unwrap();
    let partition = missing(&db, &text, &target).await;
    let first = partition.first().unwrap().clone();
    let entries = vec![
        sample_entry(first.clone(), false),
        sample_entry(ByteRange { start: 0, end: 3 }, true),
        sample_entry(
            ByteRange {
                start: 0,
                end: target.source.end,
            },
            false,
        ),
    ];
    let mut results = target.restore(&db, &text, None, entries).await.unwrap();
    assert_eq!(results.pending(&target, &text, false).unwrap().len(), 2);
    assert_eq!(results.pending(&target, &text, true).unwrap().len(), 3);
    let projection = results.project(&text);
    assert!(!projection.complete);
    assert_eq!(projection.rows.len(), 2);
    assert!(projection.rows[0].selection);
    assert_eq!(projection.rows[1].range, first);
    assert!(!projection.rows[1].selection);
}

#[tokio::test]
async fn reject_changed_inputs_and_invalid_records_without_rewriting_them() {
    let (root, db, _, target) = fixture(PathBuf::new()).await;
    let token = CancellationToken::new();
    let entry = sample_entry(ByteRange { start: 0, end: 3 }, true);
    for (field, value) in [
        ("version", "0"),
        ("modelRevision", "'old'"),
        ("source.sha256", "'other'"),
        ("source.start", "3"),
        ("source.end", "3"),
        ("source.sourceId", "'other'"),
    ] {
        storage::save(&db, &target, None, vec![&entry], &token)
            .await
            .unwrap();
        db.execute_unprepared(&format!(
            "UPDATE chapter_emotions SET record=json_set(record,'$.{field}',{value})"
        ))
        .await
        .unwrap();
        assert!(
            read(&db, root.path(), target.source.clone(), 0)
                .await
                .unwrap()
                .rows
                .is_empty()
        );
    }
    for (field, value) in [
        ("range.start", "1"),
        ("labels.emotions", "json('[\"tone_negative\"]')"),
        ("labels.emotions", "json('[\"joy\",\"joy\"]')"),
        ("labels.tones", "json('[\"joy\"]')"),
        ("labels.tones", "json('[\"unknown\"]')"),
    ] {
        storage::save(&db, &target, None, vec![&entry], &token)
            .await
            .unwrap();
        db.execute_unprepared(&format!(
            "UPDATE chapter_emotions SET record=json_set(record,'$.entries[0].{field}',{value})"
        ))
        .await
        .unwrap();
        assert!(matches!(
            read(&db, root.path(), target.source.clone(), 0).await,
            Err(EmotionError::Failed)
        ));
    }
}

#[tokio::test]
#[ignore = "requires the offline Liudev snapshot in CASTGLEAN_HUB_CACHE"]
async fn local_model_analyzes_only_missing_ranges_and_reopens_without_weights() {
    let cache = std::env::var_os("CASTGLEAN_HUB_CACHE").expect("set CASTGLEAN_HUB_CACHE");
    let (root, db, engine, mut target) = fixture(cache.into()).await;
    let text = query::read_text(root.path(), &target.source).unwrap();
    let range = missing(&db, &text, &target).await.remove(1);
    target.scope = EmotionScope::Passage { range };
    let source = target.source.clone();
    let token = CancellationToken::new();
    let single = analyze(&db, root.path(), &engine, target, false, &token, |p| {
        p.total == 1
    })
    .await
    .unwrap();
    assert!(!single.complete);
    assert!(
        single.rows[0]
            .labels
            .emotions
            .iter()
            .any(|label| label == "joy")
    );
    let chapter = || EmotionTarget {
        source: source.clone(),
        revision: 0,
        scope: EmotionScope::Chapter,
    };
    let mut progress = vec![];
    let full = analyze(&db, root.path(), &engine, chapter(), false, &token, |p| {
        progress.push((p.completed, p.total));
        true
    })
    .await
    .unwrap();
    assert_eq!(progress[0], (0, 2));
    assert!(full.complete);
    assert_eq!(single.rows[0].labels, full.rows[1].labels);
    assert!(matches!(
        analyze(&db, root.path(), &engine, chapter(), true, &token, |_| {
            token.cancel();
            true
        })
        .await,
        Err(EmotionError::Cancelled)
    ));
    db.close().await.unwrap();
    let db = crate::database::open(&root.path().join("app.sqlite3"))
        .await
        .unwrap();
    let cache = tempfile::tempdir().unwrap();
    let offline = EngineState::new(
        root.path().join("settings.json"),
        cache.path().into(),
        root.path().join("data"),
        root.path().join("cache"),
    );
    let result = analyze(
        &db,
        root.path(),
        &offline,
        chapter(),
        false,
        &CancellationToken::new(),
        |_| false,
    )
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(&result).unwrap(),
        serde_json::to_value(full).unwrap()
    );
    let record = db
        .query_one_raw(sea_orm::Statement::from_string(
            sea_orm::DbBackend::Sqlite,
            "SELECT record FROM chapter_emotions",
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get::<String>("", "record")
        .unwrap();
    assert!(!record.contains("开心") && !record.contains("score") && !record.contains("line"));
}

#[tokio::test]
async fn selecting_a_cached_passage_preserves_it_after_splitting_without_a_model() {
    use crate::chapter_analysis::edits::{self, Edit, ManualSpeaker};
    let cache = tempfile::tempdir().unwrap();
    let (root, db, engine, mut target) = fixture(cache.path().into()).await;
    let text = query::read_text(root.path(), &target.source).unwrap();
    let range = missing(&db, &text, &target).await.remove(0);
    let token = CancellationToken::new();
    storage::save(
        &db,
        &target,
        None,
        vec![&sample_entry(range.clone(), false)],
        &token,
    )
    .await
    .unwrap();
    let source = target.source.clone();
    target.scope = EmotionScope::Selection {
        range: range.clone(),
    };
    let result = analyze(&db, root.path(), &engine, target, false, &token, |_| false)
        .await
        .unwrap();
    assert_eq!(result.rows.len(), 1);
    assert!(result.rows[0].selection);
    edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        0,
        Edit::AssignRange {
            source: source.clone(),
            range: ByteRange { start: 0, end: 6 },
            kind: SegmentKind::Narration,
            speaker: ManualSpeaker::Narrator,
        },
    )
    .await
    .unwrap();
    let retrieved = read(&db, root.path(), source.clone(), 1).await.unwrap();
    assert_eq!(retrieved.rows[0].range, range);
    assert!(retrieved.rows[0].selection);
    let stale = EmotionTarget {
        source,
        revision: 1,
        scope: EmotionScope::Passage { range },
    };
    assert!(matches!(
        analyze(&db, root.path(), &engine, stale, false, &token, |_| true).await,
        Err(EmotionError::Changed)
    ));
}

#[tokio::test]
async fn stale_attribution_uses_current_source_lines_and_rejects_the_old_binding() {
    use crate::chapter_analysis::edits::{self, Edit};
    let (root, db, _, mut target) = fixture(PathBuf::new()).await;
    edits::apply(
        &db,
        root.path(),
        "project",
        "chapter",
        &uuid::Uuid::new_v4().to_string(),
        0,
        Edit::AssignRange {
            source: target.source.clone(),
            range: ByteRange {
                start: 0,
                end: target.source.end,
            },
            kind: SegmentKind::Narration,
            speaker: edits::ManualSpeaker::Narrator,
        },
    )
    .await
    .unwrap();
    target.revision = 1;
    db.execute_unprepared("UPDATE chapters SET start=3 WHERE id='chapter'")
        .await
        .unwrap();
    assert!(matches!(
        target.current(&db).await,
        Err(EmotionError::Changed)
    ));
    target.source = query::binding(&db, "project", "chapter").await.unwrap();
    let text = query::read_text(root.path(), &target.source).unwrap();
    let rows = missing(&db, &text, &target).await;
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].start, 3);
}

#[tokio::test]
async fn chapter_limit_only_counts_missing_passages() {
    let (_, db, _, mut target) = fixture(PathBuf::new()).await;
    let text = "甲\r\n".repeat(LIMIT + 1);
    target.source.end = text.len() as u32;
    let mut all = target.restore(&db, &text, None, vec![]).await.unwrap();
    assert!(matches!(
        all.pending(&target, &text, false),
        Err(EmotionError::TooLarge)
    ));
    let stored = (0..LIMIT as u32)
        .map(|i| {
            sample_entry(
                ByteRange {
                    start: i * 5,
                    end: i * 5 + 5,
                },
                false,
            )
        })
        .collect();
    let mut partial = target.restore(&db, &text, None, stored).await.unwrap();
    let gaps = partial.pending(&target, &text, false).unwrap();
    assert_eq!(gaps.len(), 1);
    partial.put(gaps[0].clone(), EmotionLabels::default(), &target.scope);
    let result = partial.project(&text);
    assert!(result.complete);
    assert_eq!(result.rows.last().unwrap().line, LIMIT as u32);
}
