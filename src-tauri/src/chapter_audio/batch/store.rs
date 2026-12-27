//! The chapter list is written atomically. Counts are projections, never event counters.
use super::super::{ChapterAudioDeviceChoice, ChapterAudioMode};
use crate::{
    ai::{Configuration, RunStatus},
    chapter_analysis::SourceBinding,
    voice_binding::VoiceRef,
};
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BatchStatus {
    Running,
    Stopped,
    Interrupted,
    Finished,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ChapterStage {
    Queued,
    Checking,
    Analyzing,
    Casting,
    WaitingForAudio,
    Generating,
    Reused,
    Completed,
    Failed,
}
impl ChapterStage {
    pub(super) fn pending(self) -> bool {
        !self.ready() && self != Self::Failed
    }

    pub(super) fn ready(self) -> bool {
        matches!(self, Self::Completed | Self::Reused)
    }
}
#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchChapter {
    pub chapter_id: String,
    pub title: String,
    pub stage: ChapterStage,
    pub run_id: Option<String>,
    pub error: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Item {
    pub source: SourceBinding,
    pub chapter: BatchChapter,
    pub analysis_id: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Record {
    #[serde(rename = "formatVersion")]
    pub format_version: u32,
    // The idempotency key describes the original request, even after an empty clear.
    #[serde(default)]
    // A missing target inside the pair is an ambiguous legacy single multi-role chapter.
    pub initial: Option<(String, Option<super::BatchTarget>)>,
    pub id: String,
    pub project: String,
    pub status: BatchStatus,
    pub items: Vec<Item>,
    pub mode: ChapterAudioMode,
    #[serde(default)]
    pub settings_save_failed: bool,
    pub device: Option<ChapterAudioDeviceChoice>,
    pub narrator: Option<VoiceRef>,
    pub narrator_route: Option<crate::voice_binding::CloneRoute>,
    pub configuration: Option<Configuration>,
}
#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningBatch {
    pub id: String,
    pub project_id: String,
    pub status: BatchStatus,
    pub mode: ChapterAudioMode,
    pub settings_save_failed: bool,
    pub chapters: Vec<BatchChapter>,
    pub analysis_jobs: BTreeMap<String, BatchAnalysisJob>,
    pub total: u32,
    pub ready: u32,
    pub failed: u32,
}
#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchAnalysisJob {
    pub id: String,
    pub status: RunStatus,
}

pub(super) const fn record_version() -> u32 {
    2
}

impl Record {
    pub(super) async fn capture_narrator(
        &mut self,
        db: &impl ConnectionTrait,
    ) -> Result<(), super::Error> {
        let binding = crate::voice_binding::narrator_binding(db, &self.project)
            .await
            .map_err(|_| super::Error::ReadFailed)?;
        self.narrator_route = binding.as_ref().and_then(|b| b.clone_route.clone());
        self.narrator = binding.and_then(|b| b.voice);
        Ok(())
    }

    pub async fn view(&self, db: &impl ConnectionTrait) -> anyhow::Result<ListeningBatch> {
        let ids: Vec<_> = self
            .items
            .iter()
            .filter_map(|item| item.analysis_id.as_deref())
            .collect();
        let mut runs = BTreeMap::new();
        if !ids.is_empty() {
            let query = Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT r.id, r.status FROM analysis_jobs r WHERE r.id IN (SELECT value FROM json_each(?)) AND batch_id=?",
                [serde_json::to_string(&ids)?.into(), self.id.as_str().into()],
            );
            for row in db.query_all_raw(query).await? {
                let id: String = row.try_get("", "id")?;
                let status: String = row.try_get("", "status")?;
                runs.insert(id, RunStatus::parse(&status)?);
            }
        }
        Ok(ListeningBatch {
            id: self.id.clone(),
            project_id: self.project.clone(),
            status: self.status,
            mode: self.mode,
            settings_save_failed: self.settings_save_failed,
            total: self.items.len() as u32,
            ready: self
                .items
                .iter()
                .filter(|i| i.chapter.stage.ready())
                .count() as u32,
            failed: self
                .items
                .iter()
                .filter(|i| i.chapter.stage == ChapterStage::Failed)
                .count() as u32,
            chapters: self.items.iter().map(|i| i.chapter.clone()).collect(),
            analysis_jobs: self
                .items
                .iter()
                .filter_map(|item| {
                    let id = item.analysis_id.as_ref()?;
                    let status = runs.get(id).copied()?;
                    Some((
                        item.chapter.chapter_id.clone(),
                        BatchAnalysisJob {
                            id: id.clone(),
                            status,
                        },
                    ))
                })
                .collect(),
        })
    }
    pub async fn save(&self, db: &impl ConnectionTrait) -> anyhow::Result<()> {
        let data = serde_json::to_string(self)?;
        let statement = Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO listening_batches(id,project_id,record) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record WHERE project_id=excluded.project_id",
            [
                self.id.clone().into(),
                self.project.clone().into(),
                data.into(),
            ],
        );
        let result = db.execute_raw(statement).await?;
        anyhow::ensure!(result.rows_affected() == 1, "batch identity conflict");
        Ok(())
    }
}
pub(super) async fn read(
    db: &impl ConnectionTrait,
    project: &str,
    id: Option<&str>,
) -> anyhow::Result<Option<Record>> {
    let query = Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT id,record FROM listening_batches WHERE project_id=?1 AND (?2 IS NULL OR id=?2) ORDER BY rowid DESC LIMIT 1",
        [project.into(), id.map(str::to_owned).into()],
    );
    let row = db.query_one_raw(query).await?;
    row.map(|r| {
        let record: Record = serde_json::from_str(&r.try_get::<String>("", "record")?)?;
        anyhow::ensure!(
            record.format_version == record_version(),
            "unsupported listening batch version"
        );
        anyhow::ensure!(
            record.project == project && record.id == r.try_get::<String>("", "id")?,
            "listening batch identity conflict"
        );
        Ok(record)
    })
    .transpose()
}

pub(super) async fn interrupt_running(db: &impl ConnectionTrait) -> anyhow::Result<()> {
    db.execute_unprepared("UPDATE listening_batches SET record=json_set(record,'$.status','interrupted') WHERE json_extract(record,'$.status')='running'").await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn committed_items_survive_restart_and_never_double_count_on_replay() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::open(&root.path().join("test.sqlite3"))
            .await
            .unwrap();
        db.execute_unprepared(
            "INSERT INTO projects VALUES ('p', 'Book', '', 1, 'importing', '1', '1')",
        )
        .await
        .unwrap();
        let mut record = Record {
            format_version: record_version(),
            initial: None,
            id: "batch".into(),
            project: "p".into(),
            status: BatchStatus::Running,
            mode: ChapterAudioMode::Narrator,
            settings_save_failed: true,
            device: None,
            narrator: None,
            narrator_route: None,
            configuration: None,
            items: [
                ChapterStage::Reused,
                ChapterStage::Failed,
                ChapterStage::Generating,
            ]
            .into_iter()
            .enumerate()
            .map(|(i, stage)| {
                let id = i.to_string();
                Item {
                    source: SourceBinding {
                        project_id: "p".into(),
                        chapter_id: id.clone(),
                        source_id: "s".into(),
                        sha256: "hash".into(),
                        start: 0,
                        end: 1,
                    },
                    analysis_id: None,
                    chapter: BatchChapter {
                        chapter_id: id.clone(),
                        title: id,
                        stage,
                        run_id: None,
                        error: None,
                    },
                }
            })
            .collect(),
        };
        record.save(&db).await.unwrap();
        record.items[1].analysis_id = Some("analysis-run".into());
        db.execute_unprepared(
            "UPDATE listening_batches SET record=json_set(record,'$.formatVersion',3)",
        )
        .await
        .unwrap();
        assert!(read(&db, "p", Some("batch")).await.is_err());
        record.save(&db).await.unwrap();
        interrupt_running(&db).await.unwrap();
        let restored = read(&db, "p", Some("batch"))
            .await
            .unwrap()
            .unwrap()
            .view(&db)
            .await
            .unwrap();
        assert!(restored.analysis_jobs.is_empty());
        assert!(restored.settings_save_failed);
        assert_eq!(
            (
                restored.total,
                restored.ready,
                restored.failed,
                restored.status
            ),
            (3, 1, 1, BatchStatus::Interrupted)
        );
        assert!(read(&db, "other", Some("batch")).await.unwrap().is_none());
        record.items[1].chapter.stage = ChapterStage::Completed;
        record.items[2].chapter.stage = ChapterStage::Completed;
        record.status = BatchStatus::Finished;
        record.save(&db).await.unwrap();
        interrupt_running(&db).await.unwrap();
        let final_view = read(&db, "p", None)
            .await
            .unwrap()
            .unwrap()
            .view(&db)
            .await
            .unwrap();
        assert_eq!(
            (
                final_view.total,
                final_view.ready,
                final_view.failed,
                final_view.status
            ),
            (3, 3, 0, BatchStatus::Finished)
        );
    }
}
