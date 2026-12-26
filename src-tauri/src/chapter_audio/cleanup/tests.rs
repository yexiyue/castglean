use super::*;
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use std::fs;

const BOOK: &str = "project";
const CHAPTER: &str = "chapter";

struct Fixture {
    _root: tempfile::TempDir,
    db: DatabaseConnection,
    state: ChapterAudioState,
}

impl Fixture {
    async fn new() -> Self {
        let (root, db, book) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &book, None)
            .await
            .unwrap();
        let state = ChapterAudioState::open(root.path().join("chapter-audio")).unwrap();
        Self {
            _root: root,
            db,
            state,
        }
    }

    async fn add(&self, adoption: &str) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let media = super::super::store::media_id();
        let unit = super::super::store::media_id();
        self.db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            "INSERT INTO chapter_audio_runs(id,project_id,chapter_id,mode,source_id,source_sha256,status,stage,unit_count,completed_units,revision,created_at,adoption,final_media_id)
             SELECT ?,project_id,'chapter','narrator',id,text_sha256,'succeeded','finished',1,1,1,'1',?,? FROM sources WHERE id='source'",
            [id.clone().into(),adoption.into(),media.clone().into()])).await.unwrap();
        self.db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            r#"INSERT INTO chapter_audio_units(id,run_id,"index",segment_id,range_start,range_end,line,target_kind,character_id,voice,config,status,media_id)
            SELECT ?, ?, 0,'s',start,end,0,'narrator','','v','{"style":{"state":"off"}}','done',? FROM chapters WHERE id='chapter'"#,
            [unit.clone().into(),id.clone().into(),unit.clone().into()])).await.unwrap();
        fs::create_dir(self.state.run_dir(&id)).unwrap();
        for (path, key) in [
            (self.state.final_path(&id), media),
            (self.state.unit_path(&id, 0), unit),
        ] {
            fs::write(&path, b"fixture").unwrap();
            assert!(self.state.publish_media(&key, path));
        }
        id
    }

    async fn plan(&self, scope: Scope, history: &History) -> Plan {
        let mut plan = Plan {
            id: uuid::Uuid::new_v4().to_string(),
            project: BOOK.into(),
            created: Instant::now(),
            scope,
            keep: 0,
            selected: HashMap::new(),
        };
        let rows = catalog::catalog(&self.db, BOOK).await.unwrap();
        let view = plan.preview(&self.state, rows, history, false);
        assert_eq!(view.selected_bytes, 14. * f64::from(view.versions));
        plan
    }

    async fn clean(&self, plan: Plan) -> Result<u32, Error> {
        plan.execute(&self.db, &self.state, |_| Ok(History::default()))
            .await
    }
}

#[tokio::test]
async fn one_use_confirmation_does_not_expand_to_later_versions() {
    let fixture = Fixture::new().await;
    let adopted = fixture.add("adopted").await;
    let old = fixture.add("none").await;
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    assert_eq!(plan.selected.len(), 1);
    let token = plan.id.clone();
    plan.issue().unwrap();
    assert!(Plan::consume("other", &token).is_err());
    let newer = fixture.add("none").await;
    let approved = Plan::consume(BOOK, &token).unwrap();
    assert!(Plan::consume(BOOK, &token).is_err());
    assert_eq!(fixture.clean(approved).await, Ok(0));
    assert!(fixture.state.final_path(&adopted).exists());
    assert!(fixture.state.final_path(&newer).exists());
    assert!(!fixture.state.run_dir(&old).exists());
    assert_eq!(catalog::catalog(&fixture.db, BOOK).await.unwrap().len(), 2);
}

#[tokio::test]
async fn recent_unfinished_active_and_changed_history_are_preserved() {
    let fixture = Fixture::new().await;
    let id = fixture.add("adopted").await;
    let history = |keep, finished, active| {
        History::new(
            std::iter::once((CHAPTER.into(), finished, Some(id.clone()))),
            keep,
            active,
        )
    };
    for guarded in [
        history(1, true, None),
        history(0, false, None),
        history(0, true, Some(id.clone())),
    ] {
        assert!(
            fixture
                .plan(Scope::Finished, &guarded)
                .await
                .selected
                .is_empty()
        );
    }
    let plan = fixture.plan(Scope::Finished, &history(0, true, None)).await;
    assert_eq!(plan.selected.len(), 1);
    assert_eq!(fixture.clean(plan).await, Err(Error::Conflict));
    assert!(fixture.state.final_path(&id).exists());
}

#[tokio::test]
async fn edited_shared_and_referenced_recordings_are_not_candidates() {
    let fixture = Fixture::new().await;
    let parent = fixture.add("none").await;
    let child = fixture.add("none").await;
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    fixture
        .db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_runs SET parent_run_id=? WHERE id=?",
            [parent.clone().into(), child.into()],
        ))
        .await
        .unwrap();
    assert_eq!(fixture.clean(plan).await, Err(Error::Conflict));
    assert!(
        fixture
            .plan(Scope::Unused, &History::default())
            .await
            .selected
            .is_empty()
    );
    fixture.db.execute_unprepared("UPDATE chapter_audio_runs SET parent_run_id=NULL;
        INSERT INTO chapter_audio_arrangements(id,revision,content) SELECT id,1,'{}' FROM chapter_audio_runs;
    ").await.unwrap();
    assert!(
        fixture
            .plan(Scope::Unused, &History::default())
            .await
            .selected
            .is_empty()
    );
    fixture
        .db
        .execute_unprepared(
            "DELETE FROM chapter_audio_arrangements;
        UPDATE chapter_audio_units SET media_id=(SELECT media_id FROM chapter_audio_units LIMIT 1)",
        )
        .await
        .unwrap();
    assert!(
        fixture
            .plan(Scope::Unused, &History::default())
            .await
            .selected
            .is_empty()
    );
    assert!(fixture.state.final_path(&parent).exists());
}

#[tokio::test]
async fn rejected_write_restores_every_staged_directory() {
    let fixture = Fixture::new().await;
    let id = fixture.add("none").await;
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    fixture.db.execute_unprepared("CREATE TRIGGER deny_cleanup BEFORE DELETE ON chapter_audio_runs BEGIN SELECT RAISE(ABORT,'deny'); END").await.unwrap();
    assert_eq!(fixture.clean(plan).await, Err(Error::WriteFailed));
    assert!(fixture.state.final_path(&id).exists());
    assert!(fixture.state.unit_path(&id, 0).exists());
}

#[cfg(unix)]
#[tokio::test]
async fn links_unknown_entries_and_stale_files_do_not_escape_the_fixture() {
    let fixture = Fixture::new().await;
    let id = fixture.add("none").await;
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    let file = fixture.state.final_path(&id);
    let external = fixture._root.path().join("outside.wav");
    fs::hard_link(&file, &external).unwrap();
    assert!(
        fixture
            .plan(Scope::Unused, &History::default())
            .await
            .selected
            .is_empty()
    );
    fs::remove_file(&file).unwrap();
    std::os::unix::fs::symlink(&external, &file).unwrap();
    assert_eq!(fixture.clean(plan).await, Err(Error::Conflict));
    assert_eq!(fs::read(&external).unwrap(), b"fixture");
    fs::remove_file(&file).unwrap();
    fs::write(&file, b"fixture").unwrap();
    fs::write(fixture.state.run_dir(&id).join("private.txt"), b"private").unwrap();
    assert!(
        fixture
            .plan(Scope::Unused, &History::default())
            .await
            .selected
            .is_empty()
    );
}

#[tokio::test]
async fn active_batch_and_manual_adoption_invalidate_confirmation() {
    let fixture = Fixture::new().await;
    let id = fixture.add("none").await;
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    fixture
        .db
        .execute_unprepared(
            r#"INSERT INTO listening_batches(id,project_id,record)
            VALUES('batch','project','{"status":"running","items":[]}')"#,
        )
        .await
        .unwrap();
    assert_eq!(fixture.clean(plan).await, Err(Error::Busy));
    fixture
        .db
        .execute_unprepared("DELETE FROM listening_batches")
        .await
        .unwrap();
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    fixture
        .db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO command_receipts(id,project_id,operation,request_hash,result)
         VALUES('receipt','project','chapter_audio_adopt','hash',json_object('runId',?))",
            [id.clone().into()],
        ))
        .await
        .unwrap();
    assert_eq!(fixture.clean(plan).await, Err(Error::Conflict));
    assert!(fixture.state.final_path(&id).exists());
}

#[tokio::test]
async fn playback_start_during_staging_rolls_back() {
    let fixture = Fixture::new().await;
    let id = fixture.add("none").await;
    let plan = fixture.plan(Scope::Unused, &History::default()).await;
    let playing = std::cell::Cell::new(false);
    let result = plan
        .execute(&fixture.db, &fixture.state, |_| {
            let active = playing.replace(true).then(|| id.clone());
            Ok(History::new(std::iter::empty(), 0, active))
        })
        .await;
    assert_eq!(result, Err(Error::Conflict));
    assert!(fixture.state.final_path(&id).exists());
}

#[tokio::test]
async fn completed_batch_and_finished_recording_commit_or_roll_back_together() {
    let fixture = Fixture::new().await;
    let id = fixture.add("adopted").await;
    let batch = serde_json::json!({
        "formatVersion":2,"id":"batch","project":BOOK,"mode":"narrator","status":"finished",
        "items":[{
            "source":{"projectId":BOOK,"chapterId":CHAPTER,"sourceId":"source","sha256":"hash","start":0,"end":10},
            "chapter":{"chapterId":CHAPTER,"title":"第一章","stage":"completed","runId":id}
        }]
    });
    fixture
        .db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO listening_batches(id,project_id,record) VALUES('batch','project',?)",
            [batch.to_string().into()],
        ))
        .await
        .unwrap();
    let history = || History::new(std::iter::once((CHAPTER.into(), true, None)), 0, None);
    fixture.db.execute_unprepared("CREATE TRIGGER fail_after_batch BEFORE DELETE ON chapter_audio_runs BEGIN SELECT RAISE(ABORT,'deny'); END").await.unwrap();
    for (expected, remaining) in [(Err(Error::WriteFailed), 1), (Ok(0), 0)] {
        let plan = fixture.plan(Scope::Finished, &history()).await;
        assert_eq!(plan.selected.len(), 1);
        assert_eq!(
            plan.execute(&fixture.db, &fixture.state, |_| Ok(history()))
                .await,
            expected
        );
        let row=fixture.db.query_one_raw(Statement::from_string(DbBackend::Sqlite,
            "SELECT json_array_length(record,'$.items') AS remaining FROM listening_batches WHERE id='batch'"
        )).await.unwrap().unwrap();
        assert_eq!(row.try_get::<i32>("", "remaining").unwrap(), remaining);
        assert_eq!(fixture.state.final_path(&id).exists(), remaining > 0);
        fixture
            .db
            .execute_unprepared("DROP TRIGGER IF EXISTS fail_after_batch")
            .await
            .unwrap();
    }
}
