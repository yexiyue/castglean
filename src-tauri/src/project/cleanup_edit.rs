//! Review and apply cleanup as part of the project structure transaction.
use super::{
    Chapter, ProjectDocument, ProjectError,
    cleanup::{self, CleanupCandidate, DuplicateChapterNumber},
    detection::{self, ImportIssue},
    partition, store,
};
use sea_orm::DatabaseConnection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChapterCleanupInspection {
    pub revision: u32,
    pub candidates: Vec<CleanupCandidate>,
    pub duplicate_numbers: Vec<DuplicateChapterNumber>,
    pub excluded: Vec<CleanupCandidate>,
}

pub(super) async fn inspect(
    db: &DatabaseConnection,
    root: &Path,
    id: &str,
) -> Result<ChapterCleanupInspection, ProjectError> {
    let state = store::read(db, root, id).await?;
    let preview = cleanup::inspect(&state.document);
    Ok(ChapterCleanupInspection {
        revision: state.document.project.revision,
        candidates: preview.candidates,
        duplicate_numbers: preview.duplicate_numbers,
        excluded: state.document.project.excluded_chapters,
    })
}

pub(super) fn apply(
    document: &mut ProjectDocument,
    issues: &mut Vec<ImportIssue>,
    exclude_ids: &[String],
    restore_ids: &[String],
) -> Result<(), ProjectError> {
    let exclude: HashSet<_> = exclude_ids.iter().map(String::as_str).collect();
    let restore: HashSet<_> = restore_ids.iter().map(String::as_str).collect();
    if (exclude.is_empty() && restore.is_empty())
        || exclude.len() != exclude_ids.len()
        || restore.len() != restore_ids.len()
    {
        return Err(ProjectError::InvalidProject);
    }

    let candidates: Vec<_> = if exclude.is_empty() {
        Vec::new()
    } else {
        cleanup::inspect(document)
            .candidates
            .into_iter()
            .filter(|item| exclude.contains(item.chapter.id.as_str()))
            .collect()
    };
    let project = &mut document.project;
    let restore_exists = project
        .excluded_chapters
        .iter()
        .filter(|item| restore.contains(item.chapter.id.as_str()))
        .count()
        == restore.len();
    if candidates.len() != exclude.len() || !restore_exists {
        return Err(ProjectError::Conflict);
    }

    let restored: Vec<_> = project
        .excluded_chapters
        .extract_if(.., |item| restore.contains(item.chapter.id.as_str()))
        .map(|item| item.chapter)
        .collect();

    let affected: HashSet<_> = candidates
        .iter()
        .map(|item| &item.chapter)
        .chain(&restored)
        .map(|chapter| chapter.source_id.clone())
        .collect();
    project
        .chapters
        .retain(|chapter| !exclude.contains(chapter.id.as_str()));
    project.excluded_chapters.extend(candidates);
    restore_chapters(document, restored);
    document.validate()?;

    issues.retain(|issue| !affected.contains(&issue.source_id));
    for source in &document.project.sources {
        if affected.contains(&source.id) {
            issues.extend(detection::issues_for_chapters(
                source,
                &document.project.chapters,
            ));
        }
    }
    Ok(())
}

fn restore_chapters(document: &mut ProjectDocument, mut chapters: Vec<Chapter>) {
    if chapters.is_empty() {
        return;
    }
    let project = &mut document.project;
    let order: HashMap<_, _> = project
        .sources
        .iter()
        .enumerate()
        .map(|(index, source)| (&source.id, index))
        .collect();
    for chapter in &mut chapters {
        chapter.volume_id = partition::volume_at(
            &project.volumes,
            &chapter.source_id,
            chapter.heading.unwrap_or(0),
        );
    }
    project.chapters.extend(chapters);
    project
        .chapters
        .sort_by_key(|chapter| (order.get(&chapter.source_id).copied(), chapter.start));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        novel_import::{
            confirm::{ImportSource, confirm},
            selection::Selections,
        },
        project::{
            cleanup::CleanupReason,
            detection::builtin,
            edits::{self, ProjectEdit},
            test_support::fixture,
        },
    };
    use std::path::PathBuf;

    async fn import(paths: &[PathBuf]) -> (tempfile::TempDir, DatabaseConnection) {
        let (root, db, mut state) = fixture().await;
        state.document.project.sources.clear();
        state.document.project.chapters.clear();
        state.edit.rules = serde_json::to_value(builtin()).unwrap();
        store::save(&db, root.path(), &state, None).await.unwrap();
        let selections = Selections::default();
        let mut revision = 1;
        for path in paths {
            let file = selections.select(path).unwrap();
            revision = confirm(
                &db,
                root.path(),
                &selections,
                ImportSource {
                    project_id: "project".into(),
                    revision,
                    selection_id: file.id,
                    encoding: file.encoding,
                    split: true,
                    command_id: uuid::Uuid::new_v4().to_string(),
                },
            )
            .await
            .unwrap()
            .revision;
        }
        (root, db)
    }

    async fn edit(db: &DatabaseConnection, root: &Path, revision: u32, edit: ProjectEdit) -> u32 {
        edits::apply(
            db,
            root,
            "project",
            revision,
            &uuid::Uuid::new_v4().to_string(),
            edit,
        )
        .await
        .unwrap()
        .revision
    }

    #[tokio::test]
    async fn cleanup_survives_reopen_and_redetection_with_stable_chapters() {
        let inputs = tempfile::tempdir().unwrap();
        let file = inputs.path().join("book.txt");
        std::fs::write(&file, "广告：https://example.com\n\n第1章 开始\r\n正文\n第2章 重现\n\n第2章 重现\n第二章正文\n第2章 不同标题\n另一段正文\n").unwrap();
        let (root, db) = import(&[file]).await;
        let original = store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project;
        let proposal = inspect(&db, root.path(), "project").await.unwrap();
        assert_eq!(proposal.candidates.len(), 2);
        assert_eq!(proposal.duplicate_numbers.len(), 1);
        let ids = proposal
            .candidates
            .into_iter()
            .map(|item| item.chapter.id)
            .collect::<Vec<_>>();
        let attempt = ProjectEdit::ChapterCleanup {
            exclude_ids: vec![proposal.duplicate_numbers[0].chapters[0].id.clone()],
            restore_ids: vec![],
        };
        assert_eq!(
            edits::apply(
                &db,
                root.path(),
                "project",
                proposal.revision,
                "00000000-0000-4000-8000-000000000001",
                attempt
            )
            .await,
            Err(ProjectError::Conflict)
        );
        let cleanup = ProjectEdit::ChapterCleanup {
            exclude_ids: ids.clone(),
            restore_ids: vec![],
        };
        let applied = edits::apply(
            &db,
            root.path(),
            "project",
            proposal.revision,
            "00000000-0000-4000-8000-000000000002",
            cleanup.clone(),
        )
        .await
        .unwrap();
        assert_eq!(
            edits::apply(
                &db,
                root.path(),
                "project",
                proposal.revision,
                "00000000-0000-4000-8000-000000000002",
                cleanup
            )
            .await
            .unwrap(),
            applied
        );
        drop(db);
        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        let cleaned = store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project;
        assert_eq!(
            cleaned.chapters,
            original
                .chapters
                .iter()
                .filter(|chapter| !ids.contains(&chapter.id))
                .cloned()
                .collect::<Vec<_>>()
        );
        assert_eq!(cleaned.excluded_chapters.len(), ids.len());
        assert_eq!(cleaned.sources[0].text, original.sources[0].text);

        let archived = &cleaned
            .excluded_chapters
            .iter()
            .find(|item| item.reason == CleanupReason::DuplicateTitle)
            .unwrap()
            .chapter;
        let correction = ProjectEdit::Boundary {
            correction: crate::project::Correction {
                source_id: archived.source_id.clone(),
                line: archived.heading.unwrap(),
                include: true,
                title: Some("第2章 人工改名".into()),
                volume_id: None,
            },
        };
        assert_eq!(
            edits::apply(
                &db,
                root.path(),
                "project",
                applied.revision,
                "00000000-0000-4000-8000-000000000004",
                correction,
            )
            .await,
            Err(ProjectError::Conflict)
        );

        let revision = edit(
            &db,
            root.path(),
            applied.revision,
            ProjectEdit::Rules { rules: builtin() },
        )
        .await;
        let again = inspect(&db, root.path(), "project").await.unwrap();
        assert!(again.candidates.is_empty());
        assert_eq!(again.duplicate_numbers[0].chapters.len(), 2);
        let revision = edit(
            &db,
            root.path(),
            revision,
            ProjectEdit::ChapterCleanup {
                exclude_ids: vec![],
                restore_ids: ids,
            },
        )
        .await;
        let restored = store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project;
        assert_eq!(restored.chapters, original.chapters);
        assert!(restored.excluded_chapters.is_empty());
        edits::undo(
            &db,
            root.path(),
            "project",
            revision,
            "00000000-0000-4000-8000-000000000003",
        )
        .await
        .unwrap();
        let undone = inspect(&db, root.path(), "project").await.unwrap();
        assert_eq!(undone.excluded.len(), 2);
    }

    #[tokio::test]
    #[ignore = "requires the four user-provided TXT files via CASTGLEAN_CLEANUP_SAMPLE_PATHS"]
    async fn four_local_txts_round_trip() {
        let paths =
            std::env::split_paths(&std::env::var_os("CASTGLEAN_CLEANUP_SAMPLE_PATHS").unwrap())
                .collect::<Vec<_>>();
        assert_eq!(paths.len(), 4);
        let input_hashes = paths
            .iter()
            .map(|path| super::super::hash(&std::fs::read(path).unwrap()))
            .collect::<Vec<_>>();
        let (root, db) = import(&paths).await;
        let before = store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project;
        let proposal = inspect(&db, root.path(), "project").await.unwrap();
        let ads = proposal
            .candidates
            .iter()
            .filter(|item| item.reason == CleanupReason::Advertisement)
            .count();
        let duplicates = proposal.candidates.len() - ads;
        let numbers = proposal
            .duplicate_numbers
            .iter()
            .map(|item| item.number)
            .collect::<Vec<_>>();
        assert_eq!((ads, duplicates), (4, 47));
        assert_eq!(numbers, vec![1125, 1775, 1862, 1967]);
        let selected = proposal
            .candidates
            .into_iter()
            .map(|item| item.chapter.id)
            .collect::<Vec<_>>();
        let revision = edit(
            &db,
            root.path(),
            proposal.revision,
            ProjectEdit::ChapterCleanup {
                exclude_ids: selected.clone(),
                restore_ids: vec![],
            },
        )
        .await;
        let after = store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project;
        assert_eq!(
            after.chapters,
            before
                .chapters
                .iter()
                .filter(|chapter| !selected.contains(&chapter.id))
                .cloned()
                .collect::<Vec<_>>()
        );
        assert_eq!(after.excluded_chapters.len(), 51);
        assert_eq!(
            after
                .sources
                .iter()
                .map(|source| &source.raw_sha256)
                .collect::<Vec<_>>(),
            before
                .sources
                .iter()
                .map(|source| &source.raw_sha256)
                .collect::<Vec<_>>()
        );
        edit(
            &db,
            root.path(),
            revision,
            ProjectEdit::ChapterCleanup {
                exclude_ids: vec![],
                restore_ids: selected,
            },
        )
        .await;
        let restored = store::read(&db, root.path(), "project")
            .await
            .unwrap()
            .document
            .project;
        assert_eq!(restored.chapters, before.chapters);
        assert!(restored.excluded_chapters.is_empty());
        for (path, hash) in paths.iter().zip(input_hashes) {
            assert_eq!(super::super::hash(&std::fs::read(path).unwrap()), hash);
        }
        eprintln!(
            "{} imported entries → {} after excluding {ads} advertising prefixes and {duplicates} empty duplicates → {} restored; numbered warnings: {numbers:?}",
            before.chapters.len(),
            after.chapters.len(),
            restored.chapters.len()
        );
    }
}
