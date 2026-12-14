use super::*;
use sea_orm::{ConnectionTrait, EntityTrait, Set};

async fn fixture() -> (
    tempfile::TempDir,
    sea_orm::DatabaseConnection,
    SourceBinding,
    String,
) {
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let source = &mut project.document.project.sources[0];
    source.text = "小林高兴地说：\n“我好开心啊！”\n   \n夜色渐深。".into();
    source.raw_sha256 = crate::project::hash(source.text.as_bytes());
    source.sha256 = source.raw_sha256.clone();
    crate::project::publish_source(root.path(), source, source.text.as_bytes()).unwrap();
    let text = source.text.clone();
    project.document.project.chapters[0].end = source.text.len() as u32;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let binding = query::binding(&db, "project", "chapter").await.unwrap();
    (root, db, binding, text)
}

#[tokio::test]
async fn saves_reloads_and_clears_controlled_overrides_without_storing_text() {
    let (root, db, binding, text) = fixture().await;
    let quote_start = text.find('“').unwrap() as u32;
    let quote_end = (text.find('”').unwrap() + '”'.len_utf8()) as u32;
    let range = ByteRange {
        start: quote_start,
        end: quote_end,
    };

    let (_, saved) = set_overrides(
        &db,
        root.path(),
        "project",
        "chapter",
        &[(range.clone(), Some(NarrationCue::Joy))],
    )
    .await
    .unwrap();
    assert_eq!(
        saved,
        vec![NarrationStyleOverride {
            range: range.clone(),
            cue: NarrationCue::Joy
        }]
    );
    assert_eq!(load_overrides(&db, &binding).await.unwrap(), saved);

    let row = crate::database::entity::chapter_emotion::Entity::find_by_id((
        "project".into(),
        "chapter".into(),
    ))
    .one(&db)
    .await
    .unwrap()
    .unwrap();
    assert!(!row.record.contains("我好开心"));
    assert!(row.record.contains("\"version\":2"));

    let (_, updated) = set_overrides(
        &db,
        root.path(),
        "project",
        "chapter",
        &[(range.clone(), Some(NarrationCue::Plain))],
    )
    .await
    .unwrap();
    assert_eq!(updated[0].cue, NarrationCue::Plain);

    let (_, cleared) = set_overrides(&db, root.path(), "project", "chapter", &[(range, None)])
        .await
        .unwrap();
    assert!(cleared.is_empty());
    assert!(
        crate::database::entity::chapter_emotion::Entity::find_by_id((
            "project".into(),
            "chapter".into()
        ))
        .one(&db)
        .await
        .unwrap()
        .is_none()
    );
}

#[tokio::test]
async fn gracefully_ignores_legacy_v1_documents_and_source_mismatches() {
    let (root, db, mut binding, text) = fixture().await;
    let v1_record = serde_json::json!({
        "version": 1,
        "modelRevision": "old-rev",
        "source": binding,
        "entries": [{
            "range": { "start": 0, "end": 6 },
            "selection": false,
            "labels": { "emotions": ["joy"], "tones": [] }
        }]
    })
    .to_string();
    crate::database::entity::chapter_emotion::Entity::insert(
        crate::database::entity::chapter_emotion::ActiveModel {
            project_id: Set("project".into()),
            chapter_id: Set("chapter".into()),
            record: Set(v1_record),
        },
    )
    .exec(&db)
    .await
    .unwrap();

    assert!(load_overrides(&db, &binding).await.unwrap().is_empty());

    let range = ByteRange {
        start: 0,
        end: text.find('\n').unwrap() as u32,
    };
    let (_, saved) = set_overrides(
        &db,
        root.path(),
        "project",
        "chapter",
        &[(range, Some(NarrationCue::Anger))],
    )
    .await
    .unwrap();
    assert_eq!(saved.len(), 1);

    binding.sha256.push('x');
    assert!(load_overrides(&db, &binding).await.unwrap().is_empty());
}

#[tokio::test]
async fn rejects_invalid_or_whitespace_ranges() {
    let (root, db, binding, text) = fixture().await;
    let ws_start = text.find("   ").unwrap() as u32;
    let ws_end = ws_start + 3;
    for (start, end) in [
        (1, 3),
        (3, 3),
        (6, 3),
        (0, binding.end + 1),
        (ws_start, ws_end),
    ] {
        assert!(
            set_overrides(
                &db,
                root.path(),
                "project",
                "chapter",
                &[(ByteRange { start, end }, Some(NarrationCue::Sadness))],
            )
            .await
            .is_err()
        );
    }
    let count = db
        .query_one_raw(sea_orm::Statement::from_string(
            sea_orm::DbBackend::Sqlite,
            "SELECT COUNT(*) FROM chapter_emotions",
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get_by_index::<i64>(0)
        .unwrap();
    assert_eq!(count, 0);
}
