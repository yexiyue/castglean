//! A listening goal uses the frozen AI run for attribution and the chapter engine for audio.
mod count;
pub(super) use count::requested_count;
pub(crate) use count::tool_chapter_count;

use super::{
    RunFailure, WorkspaceContext,
    output::Output,
    tasks::{Execution, Model},
};
use crate::{
    app_state::book_audio::{BookAudioChange, book_audio_settings},
    chapter_audio::{
        self as audio, ChapterAudioBlockerKind as Blocker, ChapterAudioInput, ChapterAudioMode,
        commands,
    },
};

use sea_orm::EntityTrait;
use tauri::Manager;
use tauri_specta::Event;

/// Explicit playback commands are stable on both the first request and replay.
pub(super) fn explicit_request(text: &str) -> bool {
    let text = text
        .trim()
        .trim_end_matches(['。', '！', '!', '.'])
        .trim_end();
    matches!(
        text,
        "我想听这章的多角色版"
            | "我想听这一章的多角色版"
            | "听这章的多角色版"
            | "播放本章多角色版"
            | "多角色朗读本章"
    ) || text.eq_ignore_ascii_case("I want to hear this chapter with character voices")
        || text.eq_ignore_ascii_case("Play this chapter with character voices")
}

impl Execution<'_> {
    pub(super) async fn listen(
        &self,
        project: &str,
        context: &WorkspaceContext,
        model: Model,
    ) -> Result<serde_json::Value, RunFailure> {
        let app = self.app.ok_or(RunFailure::ConfigurationUnavailable)?;
        let chapter = context
            .chapter_id
            .as_deref()
            .ok_or(RunFailure::InvalidResponse)?;
        if let super::WorkspaceAction::ListenRange { count } = context.action {
            let row = crate::database::entity::ai_run::Entity::find_by_id(self.lease.run_id())
                .one(self.db)
                .await
                .map_err(|_| RunFailure::StorageFailed)?
                .ok_or(RunFailure::StorageFailed)?;
            let request = audio::batch::BatchRequest {
                project_id: project.into(),
                first_chapter_id: chapter.into(),
                count,
                request_id: self.lease.run_id().into(),
                narrator: None,
                configuration: serde_json::from_value(row.configuration)
                    .map_err(|_| RunFailure::StorageFailed)?,
            };
            return match audio::batch::start_batch(app.clone(), request, Some(self.lease)).await {
                Ok(batch) => Ok(
                    serde_json::json!({"status":"accepted", "batch_id":batch.id, "batch_status":batch.status}),
                ),
                Err(audio::ChapterAudioError::Conflict) => Err(RunFailure::StaleProject),
                Err(audio::ChapterAudioError::WriteFailed) => Err(RunFailure::StorageFailed),
                Err(error) => {
                    self.listen_message(
                        if matches!(error, audio::ChapterAudioError::InvalidData) {
                            "所选章数超出本书剩余范围，请缩小范围。"
                        } else {
                            "未能启动连续收听，请查看当前制作任务。"
                        },
                    )
                    .await?;
                    Err(RunFailure::ToolFailed)
                }
            };
        }
        let source = crate::chapter_analysis::frozen_source(self.db, self.lease.run_id())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        if source
            != crate::chapter_analysis::analysis_binding(self.db, project, chapter)
                .await
                .map_err(|_| RunFailure::StaleProject)?
        {
            return Err(RunFailure::StaleProject);
        }
        audio::ChapterListeningRequested {
            goal_id: self.lease.run_id().into(),
            project_id: project.into(),
            chapter_id: chapter.into(),
        }
        .emit(app)
        .map_err(|_| RunFailure::ToolFailed)?;
        let settings = book_audio_settings(
            app.clone(),
            project.into(),
            Some(BookAudioChange::Mode(ChapterAudioMode::MultiRole)),
        )
        .await
        .map_err(|_| RunFailure::StorageFailed)?
        .preferences;
        let existing = audio::store::reusable_recording(
            self.db,
            app.state::<audio::ChapterAudioState>().inner(),
            &source,
            ChapterAudioMode::MultiRole,
        )
        .await
        .map_err(|_| RunFailure::ToolFailed)?;
        let (job, reused_analysis) = if let Some(row) = existing {
            (
                audio::ListeningJob::reuse(self.lease.run_id(), row.id),
                true,
            )
        } else {
            let input = || ChapterAudioInput::Listening {
                device: settings.device,
                narrator: settings.voice.clone(),
            };
            let check = || {
                commands::chapter_audio_check(
                    app.clone(),
                    project.into(),
                    chapter.into(),
                    input(),
                    None,
                )
            };
            let mut preflight = check().await.map_err(|_| RunFailure::ToolFailed)?;
            let reused_analysis = !audio::needs_analysis(&preflight);
            if !reused_analysis {
                self.attribution(model).await?;
                preflight = check().await.map_err(|_| RunFailure::ToolFailed)?;
            }
            if let Err(error) = audio::complete_cast(
                app,
                &source,
                self.lease.run_id(),
                preflight,
                settings.device,
                settings.voice.as_ref(),
                crate::tts_routing::Purpose::Listening,
                self.token,
            )
            .await
            {
                let message = match error {
                    audio::PrepareError::Cancelled => return Err(RunFailure::Cancelled),
                    audio::PrepareError::Assignment => {
                        "未能补齐本章音色，请检查本机可用的预置音色及本书旁白设置。".into()
                    }
                    audio::PrepareError::Blocked(blocker) => {
                        let reason = match blocker.kind {
                            Blocker::VoiceMissing | Blocker::VoiceNotPreset => {
                                "已绑定的声音无法用于整章合成"
                            }
                            Blocker::ResourceNotReady => "本机语音模型尚未就绪",
                            Blocker::MetalUnavailable => "当前声音不支持本书选择的 Metal 设备",
                            _ => "归属分析需要复核",
                        };
                        format!(
                            "第 {} 行：{reason}。请查看章节生成前检查。",
                            blocker.line + 1
                        )
                    }
                };
                self.listen_message(&message).await?;
                return Err(RunFailure::ToolFailed);
            }
            if self.token.is_cancelled() {
                return Err(RunFailure::Cancelled);
            }
            let job = audio::ListeningJob::start(app, &source, self.lease.run_id(), input())
                .await
                .map_err(|error| {
                    tracing::info!(?error, "chapter audio admission failed");
                    RunFailure::ToolFailed
                })?;
            (job, reused_analysis)
        };
        let out = Output::resume(self.db.clone(), self.lease.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        if attach_chapter_results(self.db, &out, &job.id, reused_analysis)
            .await
            .is_err()
        {
            job.cancel_owned(app)
                .await
                .map_err(|_| RunFailure::ToolFailed)?;
            return Err(RunFailure::StorageFailed);
        }
        match job.follow(app, self.db, &source, self.token).await {
            Ok(audio::ListeningEnd::Complete) => {}
            Ok(audio::ListeningEnd::Cancelled) => return Err(RunFailure::Cancelled),
            Err(error) => {
                tracing::info!(?error, "chapter listening failed");
                self.listen_message("本章音频未能完成，请查看章节生成记录。")
                    .await?;
                return Err(RunFailure::ToolFailed);
            }
        }
        Ok(serde_json::json!({"status":"completed", "audio_id":job.id}))
    }

    async fn listen_message(&self, text: &str) -> Result<(), RunFailure> {
        let out = Output::resume(self.db.clone(), self.lease.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        out.text(text)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        Ok(())
    }
}

async fn attach_chapter_results(
    db: &sea_orm::DatabaseConnection,
    out: &Output,
    recording_id: &str,
    reused_analysis: bool,
) -> Result<(), super::AiError> {
    use super::{AiError, messages::ResultReference};
    if reused_analysis {
        let recording = audio::store::find(db, recording_id)
            .await
            .map_err(|_| AiError::StorageFailed)?;
        out.result(ResultReference {
            kind: "chapter_analysis".into(),
            id: recording
                .analysis_version_id
                .ok_or(AiError::StorageFailed)?,
            summary: "本章朗读沿用已保存的角色归属。".into(),
            notice: None,
        })
        .await?;
    }
    out.result(ResultReference {
        kind: "chapter_audio".into(),
        id: recording_id.into(),
        summary: "本章多角色版".into(),
        notice: None,
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_explicit_playback_commands_bypass_model_routing() {
        assert!(explicit_request(" 我想听这章的多角色版。 "));
        assert!(explicit_request("Play this chapter with character voices!"));
        for text in [
            "如果我说我想听这章的多角色版会怎样？",
            "先不要播放本章多角色版",
            "分析本章",
            "我想听这章的多角色版，但先别播放",
        ] {
            assert!(!explicit_request(text));
        }
    }

    #[tokio::test]
    async fn listening_reply_restores_attribution_from_the_admitted_recording() {
        use crate::ai::{
            self,
            messages::MessagePart,
            test_support::{fixture, request, sql},
        };
        let (root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = ai::runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        for statement in [
            "INSERT INTO chapters VALUES ('c','p','s',NULL,'章',0,1,0,0,'[]')",
            "INSERT INTO analysis_versions VALUES ('used','p','c',NULL,'{}','1'),('newer','p','c',NULL,'{}','2')",
            "INSERT INTO analysis_states VALUES ('c','p','newer',2,1,NULL)",
            "INSERT INTO chapter_audio_runs (id,project_id,chapter_id,analysis_version_id,mode,
                source_id,source_sha256,backend,model,device,text_semantics,status,stage,
                unit_count,completed_units,revision,created_at) VALUES
                ('recording','p','c','used','multi_role','s','text','cpu','m','cpu','v1','queued','queued',1,0,1,'1')",
        ] {
            sql(&db, statement).await;
        }
        let out = Output::resume(db.clone(), lease.clone()).await.unwrap();
        attach_chapter_results(&db, &out, "recording", true)
            .await
            .unwrap();
        ai::runs::finish(&db, &lease, ai::RunStatus::Succeeded, None)
            .await
            .unwrap();
        let reopened = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        let history = ai::history_page(&reopened, &session.id, None, 10)
            .await
            .unwrap();
        assert_eq!(history.messages.len(), 2);
        let reply = &history.messages[1];
        assert_eq!(reply.run_id.as_deref(), Some(run.id.as_str()));
        assert!(matches!(reply.parts.parts(),
            [MessagePart::Result { reference: analysis }, MessagePart::Result { reference: audio }]
            if analysis.kind == "chapter_analysis" && analysis.id == "used" && analysis.notice.is_none()
                && audio.kind == "chapter_audio" && audio.id == "recording"));
    }
}
