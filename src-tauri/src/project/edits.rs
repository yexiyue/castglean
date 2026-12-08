//! Project edit use cases. The command receipt and new revision commit together.
use super::{
    ProjectError,
    receipts::{self, CommandResult},
    store,
};
use super::{
    detection::{HeadingRule, ImportIssue},
    partition,
};
use sea_orm::{DatabaseConnection, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum ProjectEdit {
    Info {
        title: String,
        description: String,
    },
    Boundary {
        correction: super::Correction,
    },
    Rules {
        rules: Vec<HeadingRule>,
    },
    Volume {
        source_id: String,
        line: u32,
        title: String,
    },
    ChapterCleanup {
        exclude_ids: Vec<String>,
        restore_ids: Vec<String>,
    },
}

pub(crate) fn capture_undo(state: &mut store::LocalProject) {
    state.edit.undo = Some(store::UndoState {
        document: state.document.clone(),
        rules: state.edit.rules.clone(),
        issues: state.edit.issues.clone(),
        single_chapter_sources: state.edit.single_chapter_sources.clone(),
    });
}

pub(crate) async fn apply(
    db: &DatabaseConnection,
    root: &Path,
    id: &str,
    revision: u32,
    command_id: &str,
    edit: ProjectEdit,
) -> Result<CommandResult, ProjectError> {
    let hash = receipts::fingerprint("edit_project", &(id, revision, &edit))?;
    if let Some(result) = receipts::replay(db, command_id, "edit_project", &hash).await? {
        return Ok(result);
    }
    let mut state = store::read(db, root, id).await?;
    if state.document.project.revision != revision {
        return receipts::replay(db, command_id, "edit_project", &hash)
            .await?
            .ok_or(ProjectError::Conflict);
    }
    capture_undo(&mut state);
    let token = CancellationToken::new();
    let mut issues: Vec<ImportIssue> = serde_json::from_value(state.edit.issues.clone())
        .map_err(|_| ProjectError::InvalidProject)?;
    match edit {
        ProjectEdit::Info { title, description } => {
            state.document.project.title = title;
            state.document.project.description = description;
        }
        ProjectEdit::Boundary { correction } => {
            partition::patch_boundaries(&mut state.document, &mut issues, vec![correction], &token)?
        }
        ProjectEdit::Rules { rules } => {
            let single: Vec<String> =
                serde_json::from_value(state.edit.single_chapter_sources.clone())
                    .map_err(|_| ProjectError::InvalidProject)?;
            partition::recalculate(&mut state.document, &rules, &single, &mut issues, &token)?;
            state.edit.rules =
                serde_json::to_value(rules).map_err(|_| ProjectError::InvalidProject)?;
        }
        ProjectEdit::Volume {
            source_id,
            line,
            title,
        } => {
            let volume_id = format!("{source_id}-v-{line}");
            state.document.project.volumes.retain(|v| v.id != volume_id);
            state.document.project.volumes.push(super::Volume {
                id: volume_id,
                source_id,
                line,
                title,
                manual: true,
            });
            partition::regroup(&mut state.document);
        }
        ProjectEdit::ChapterCleanup {
            exclude_ids,
            restore_ids,
        } => {
            super::cleanup_edit::apply(
                &mut state.document,
                &mut issues,
                &exclude_ids,
                &restore_ids,
            )?;
        }
    }
    state.edit.issues = serde_json::to_value(issues).map_err(|_| ProjectError::InvalidProject)?;
    state.document.project.revision = revision.checked_add(1).ok_or(ProjectError::TooLarge)?;
    let prepared = store::prepare(root, &state)?;
    let tx = db.begin().await.map_err(|_| ProjectError::WriteFailed)?;
    store::lock(&tx, id).await?;
    if let Some(result) = receipts::replay(&tx, command_id, "edit_project", &hash).await? {
        return Ok(result);
    }
    store::write(&tx, &prepared, Some(revision)).await?;
    let result = CommandResult {
        version: 1,
        project_id: id.into(),
        revision: state.document.project.revision,
        result_id: None,
    };
    receipts::record(&tx, command_id, "edit_project", &hash, &result).await?;
    tx.commit().await.map_err(|_| ProjectError::WriteFailed)?;
    Ok(result)
}

pub(crate) async fn undo(
    db: &DatabaseConnection,
    root: &Path,
    id: &str,
    revision: u32,
    command_id: &str,
) -> Result<CommandResult, ProjectError> {
    let hash = receipts::fingerprint("undo_project", &(id, revision))?;
    if let Some(result) = receipts::replay(db, command_id, "undo_project", &hash).await? {
        return Ok(result);
    }
    let mut state = store::read(db, root, id).await?;
    if state.document.project.revision != revision {
        return receipts::replay(db, command_id, "undo_project", &hash)
            .await?
            .ok_or(ProjectError::Conflict);
    }
    let undo = state.edit.undo.take().ok_or(ProjectError::NotFound)?;
    state.document = undo.document;
    state.document.project.revision = revision.checked_add(1).ok_or(ProjectError::TooLarge)?;
    state.edit.rules = undo.rules;
    state.edit.issues = undo.issues;
    state.edit.single_chapter_sources = undo.single_chapter_sources;
    let prepared = store::prepare(root, &state)?;
    let tx = db.begin().await.map_err(|_| ProjectError::WriteFailed)?;
    store::lock(&tx, id).await?;
    if let Some(result) = receipts::replay(&tx, command_id, "undo_project", &hash).await? {
        return Ok(result);
    }
    store::write(&tx, &prepared, Some(revision)).await?;
    let result = CommandResult {
        version: 1,
        project_id: id.into(),
        revision: state.document.project.revision,
        result_id: None,
    };
    receipts::record(&tx, command_id, "undo_project", &hash, &result).await?;
    tx.commit().await.map_err(|_| ProjectError::WriteFailed)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{self, test_support::fixture};
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    async fn edit(
        db: &DatabaseConnection,
        root: &Path,
        revision: u32,
        change: ProjectEdit,
    ) -> CommandResult {
        apply(
            db,
            root,
            "project",
            revision,
            &uuid::Uuid::new_v4().to_string(),
            change,
        )
        .await
        .unwrap()
    }
    #[tokio::test]
    async fn manual_edits_preserve_source_identity_corrections_and_undo_without_replaying_receipts()
    {
        let (root, db, state) = fixture().await;
        store::save(&db, root.path(), &state, None).await.unwrap();
        let rules = crate::project::detection::builtin();
        edit(
            &db,
            root.path(),
            1,
            ProjectEdit::Rules {
                rules: rules.clone(),
            },
        )
        .await;
        let split = store::read(&db, root.path(), "project").await.unwrap();
        let first = split
            .document
            .project
            .chapters
            .iter()
            .find(|c| c.heading == Some(0))
            .unwrap()
            .id
            .clone();
        edit(
            &db,
            root.path(),
            2,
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
        .await;
        edit(&db, root.path(), 3, ProjectEdit::Rules { rules }).await;
        edit(
            &db,
            root.path(),
            4,
            ProjectEdit::Volume {
                source_id: "source".into(),
                line: 0,
                title: "人工卷".into(),
            },
        )
        .await;
        let command = uuid::Uuid::new_v4().to_string();
        let info = ProjectEdit::Info {
            title: "修改名称".into(),
            description: "说明".into(),
        };
        let result = apply(&db, root.path(), "project", 5, &command, info.clone())
            .await
            .unwrap();
        let saved = store::read(&db, root.path(), "project").await.unwrap();
        assert_eq!(
            saved.document.project.sources[0].sha256,
            state.document.project.sources[0].sha256
        );
        assert_eq!(
            saved
                .document
                .project
                .chapters
                .iter()
                .find(|c| c.heading == Some(0))
                .unwrap()
                .id,
            first
        );
        assert!(
            saved
                .document
                .project
                .chapters
                .iter()
                .any(|c| c.title == "人工标题")
        );
        assert!(
            saved
                .document
                .project
                .volumes
                .iter()
                .any(|v| v.manual && v.title == "人工卷")
        );
        assert_eq!(saved.document.project.title, "修改名称");
        undo(
            &db,
            root.path(),
            "project",
            6,
            &uuid::Uuid::new_v4().to_string(),
        )
        .await
        .unwrap();
        assert_eq!(
            apply(&db, root.path(), "project", 5, &command, info)
                .await
                .unwrap(),
            result
        );
        let restored = store::read(&db, root.path(), "project").await.unwrap();
        assert_eq!(restored.document.project.revision, 7);
        assert_eq!(
            restored.document.project.title,
            state.document.project.title
        );
        assert!(
            restored
                .document
                .project
                .chapters
                .iter()
                .any(|c| c.id == first && c.title == "人工标题")
        );
    }

    #[tokio::test]
    async fn failed_edit_receipt_rolls_back_all_project_changes() {
        let (root, db, state) = fixture().await;
        store::save(&db, root.path(), &state, None).await.unwrap();
        db.execute_raw(Statement::from_string(DbBackend::Sqlite,"CREATE TRIGGER reject_edit BEFORE INSERT ON command_receipts BEGIN SELECT RAISE(ABORT, 'receipt failure'); END")).await.unwrap();
        assert!(
            apply(
                &db,
                root.path(),
                "project",
                1,
                &uuid::Uuid::new_v4().to_string(),
                ProjectEdit::Info {
                    title: "不应保存".into(),
                    description: String::new()
                }
            )
            .await
            .is_err()
        );
        let saved = store::read(&db, root.path(), "project").await.unwrap();
        assert_eq!(saved.document.project.revision, 1);
        assert_eq!(saved.document.project.title, state.document.project.title);
        assert_eq!(
            saved.document.project.chapters[0].id,
            state.document.project.chapters[0].id
        );
        assert!(saved.edit.undo.is_none());
    }
}
