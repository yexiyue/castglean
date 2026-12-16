//! All assistant playback requests publish the same durable batch receipt.
mod count;
use super::{RunFailure, output::Output, tasks::Execution};
use crate::chapter_audio as audio;
pub(crate) use count::tool_chapter_count;
use sea_orm::EntityTrait;

impl Execution<'_> {
    pub(super) async fn listen(
        &self,
        project: &str,
        chapter: &str,
        count: u32,
    ) -> Result<serde_json::Value, RunFailure> {
        let app = self.app.ok_or(RunFailure::ConfigurationUnavailable)?;
        let row = crate::database::entity::ai_run::Entity::find_by_id(self.lease.run_id())
            .one(self.db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .ok_or(RunFailure::StorageFailed)?;
        let request = audio::batch::BatchRequest {
            project_id: project.into(),
            first_chapter_id: chapter.into(),
            target: if count == 1 {
                audio::batch::BatchTarget::MultiRoleChapter
            } else {
                audio::batch::BatchTarget::BookRange { count }
            },
            request_id: self.lease.run_id().into(),
            narrator: None,
            configuration: serde_json::from_value(row.configuration)
                .map_err(|_| RunFailure::StorageFailed)?,
        };
        match audio::batch::start_batch(app.clone(), request, Some(self.lease)).await {
            Ok(batch) => Ok(
                serde_json::json!({"status":"accepted", "batch_id":batch.id, "batch_status":batch.status}),
            ),
            Err(audio::ChapterAudioError::Conflict) => Err(RunFailure::StaleProject),
            Err(audio::ChapterAudioError::WriteFailed) => Err(RunFailure::StorageFailed),
            Err(error) => {
                self.listen_message(if matches!(error, audio::ChapterAudioError::InvalidData) {
                    "所选章数超出本书剩余范围，请缩小范围。"
                } else {
                    "未能启动连续收听，请查看当前制作任务。"
                })
                .await?;
                Err(RunFailure::ToolFailed)
            }
        }
    }

    async fn listening_output(&self) -> Result<Output, RunFailure> {
        Output::resume(self.db.clone(), self.lease.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)
    }

    async fn listen_message(&self, text: &str) -> Result<(), RunFailure> {
        let out = self.listening_output().await?;
        out.text(text)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        Ok(())
    }
}
