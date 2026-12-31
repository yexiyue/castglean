//! Freeze annotation-selected source coordinates; read immutable bytes later.
use super::{query, types::*};
use crate::database::entity::analysis_state;
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, QueryOrder};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FrozenExcerpt {
    pub source: SourceBinding,
    pub range: ByteRange,
}

impl FrozenExcerpt {
    /// Check coordinates while accepting a request, without opening the book under a writer.
    pub(crate) async fn verify(
        &self,
        db: &impl ConnectionTrait,
        project_id: &str,
    ) -> Result<(), AnalysisError> {
        if self.source != query::binding(db, project_id, &self.source.chapter_id).await?
            || self.range.start < self.source.start
            || self.range.end > self.source.end
            || self.range.start >= self.range.end
        {
            return Err(AnalysisError::SourceChanged);
        }
        Ok(())
    }

    /// A paragraph can be shared by many voices. Never fill a short sample with the next line.
    pub(crate) fn audition_text(&self, root: &Path) -> Result<String, AnalysisError> {
        let text = query::read_text(root, &self.source)?;
        self.audition_in(&text)
    }
    pub(crate) fn audition_in(&self, text: &str) -> Result<String, AnalysisError> {
        if !super::validation::range_valid(text, &self.source, &self.range) {
            return Err(AnalysisError::InvalidData);
        }
        first_paragraph(&text[self.range.start as usize..self.range.end as usize])
    }
}

fn first_paragraph(excerpt: &str) -> Result<String, AnalysisError> {
    let line = excerpt
        .trim_start_matches('\u{feff}')
        .split(['\r', '\n'])
        .map(str::trim)
        .find(|line| !line.is_empty())
        .ok_or(AnalysisError::InvalidData)?;
    let text: String = line.chars().take(500).collect();
    if text.contains('\0') {
        return Err(AnalysisError::InvalidData);
    }
    Ok(text)
}

/// Capture at most four segments from two chapters per identity and 600 overall.
/// Reads only annotation metadata, so acceptance never reads files under a writer.
pub(crate) async fn freeze_character_evidence(
    db: &impl ConnectionTrait,
    project_id: &str,
    characters: &[String],
) -> Result<BTreeMap<String, Vec<FrozenExcerpt>>, AnalysisError> {
    let mut result: BTreeMap<_, Vec<_>> =
        characters.iter().cloned().map(|id| (id, vec![])).collect();
    if result.is_empty() {
        return Ok(result);
    }
    let states = analysis_state::Entity::find()
        .filter(analysis_state::Column::ProjectId.eq(project_id))
        .order_by_asc(analysis_state::Column::Id)
        .all(db)
        .await?;
    let mut chapters: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut remaining = 600;
    for state in states {
        if remaining == 0 || result.values().all(|items| items.len() == 4) {
            break;
        }
        let version = query::version(db, project_id, &state.current_version_id).await?;
        for segment in &version.segments {
            let ids: &[String] = match &segment.attribution {
                Attribution::Resolved { character_id } => std::slice::from_ref(character_id),
                Attribution::Ambiguous { character_ids } => character_ids,
                _ => continue,
            };
            for id in ids {
                let Some(items) = result.get_mut(id) else {
                    continue;
                };
                let used = chapters.entry(id.clone()).or_default();
                if remaining == 0
                    || items.len() == 4
                    || (used.len() == 2 && !used.contains(&state.id))
                {
                    continue;
                }
                used.insert(state.id.clone());
                items.push(FrozenExcerpt {
                    source: version.dependencies.source.clone(),
                    range: segment.range.clone(),
                });
                remaining -= 1;
            }
        }
    }
    Ok(result)
}

/// Materialize only the frozen coordinates, without consulting current analysis.
pub(crate) fn read_frozen_evidence(
    root: &Path,
    frozen: &BTreeMap<String, Vec<FrozenExcerpt>>,
) -> Result<BTreeMap<String, Vec<String>>, AnalysisError> {
    let mut cached_hash = String::new();
    let mut text = String::new();
    frozen
        .iter()
        .map(|(id, excerpts)| {
            let samples = excerpts
                .iter()
                .map(|excerpt| {
                    if cached_hash != excerpt.source.sha256 {
                        text.clear();
                        text = query::read_text(root, &excerpt.source)?;
                        cached_hash.clone_from(&excerpt.source.sha256);
                    }
                    if !super::validation::range_valid(&text, &excerpt.source, &excerpt.range) {
                        return Err(AnalysisError::InvalidData);
                    }
                    let slice = text
                        .get(excerpt.range.start as usize..excerpt.range.end as usize)
                        .ok_or(AnalysisError::InvalidData)?;
                    Ok(slice.chars().take(160).collect())
                })
                .collect::<Result<Vec<String>, AnalysisError>>()?;
            Ok((id.clone(), samples))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm::{ActiveModelTrait, Set, TransactionTrait};

    #[test]
    fn paragraph_limit_applies_after_whitespace_and_counts_unicode_characters() {
        let expected = format!("{}🪶", "风".repeat(499));
        let text = format!("\u{feff}{}\r\n  {expected}雨\r另一段", " ".repeat(9000));
        assert_eq!(first_paragraph(&text).unwrap(), expected);
        assert!(first_paragraph("\r\n\t ").is_err());
        assert!(first_paragraph("字\0符").is_err());
    }

    #[tokio::test]
    async fn audition_reads_one_paragraph_and_checks_source_and_byte_boundaries() {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None)
            .await
            .unwrap();
        let source = query::binding(&db, "project", "chapter").await.unwrap();
        let text = query::read_text(root.path(), &source).unwrap();
        let start = text.find("\r\n正文").unwrap() as u32;
        let excerpt = FrozenExcerpt {
            range: ByteRange {
                start,
                end: source.end,
            },
            source,
        };
        excerpt.verify(&db, "project").await.unwrap();
        assert_eq!(excerpt.audition_text(root.path()).unwrap(), "正文🙂");
        let mut first = excerpt.clone();
        first.range.start = first.source.start;
        assert_eq!(first.audition_text(root.path()).unwrap(), "第一章 开始");
        let mut partial = excerpt.clone();
        partial.range.start = text.find('🙂').unwrap() as u32;
        partial.range.end = partial.range.start + '🙂'.len_utf8() as u32;
        assert_eq!(partial.audition_text(root.path()).unwrap(), "🙂");
        partial.range.start += 1;
        assert!(partial.audition_text(root.path()).is_err());
        let mut invalid = excerpt.clone();
        invalid.range.end += 1;
        assert!(invalid.verify(&db, "project").await.is_err());
        invalid.range.end = invalid.range.start;
        assert!(invalid.verify(&db, "project").await.is_err());
        invalid.range.end = invalid.range.start + 2;
        assert!(invalid.audition_text(root.path()).is_err());
        let mut invalid = excerpt.clone();
        invalid.source.sha256 = "stale".into();
        assert!(invalid.verify(&db, "project").await.is_err());
        assert!(excerpt.verify(&db, "other").await.is_err());
    }

    #[tokio::test]
    async fn frozen_coordinates_survive_changes_to_current_attribution() {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None)
            .await
            .unwrap();
        let source = query::binding(&db, "project", "chapter").await.unwrap();
        let text = query::read_text(root.path(), &source).unwrap();
        let character = Character {
            id: "hero".into(),
            project_id: "project".into(),
            display_name: "主角".into(),
            status: CharacterStatus::Confirmed,
            revision: 1,
            origin: source.clone(),
            evidence: vec![],
        };
        crate::database::entity::character::ActiveModel {
            id: Set(character.id.clone()),
            project_id: Set(character.project_id.clone()),
            display_name: Set(character.display_name.clone()),
            status: Set("confirmed".into()),
            revision: Set(1),
            content: Set(serde_json::to_value(character).unwrap()),
        }
        .insert(&db)
        .await
        .unwrap();
        let range = ByteRange {
            start: source.start,
            end: source.end,
        };
        let version = AnalysisVersion {
            voice_facts: Default::default(),
            format_version: 1,
            id: uuid::Uuid::new_v4().to_string(),
            parent_id: None,
            run_id: None,
            dependencies: Dependencies {
                source,
                analysis_revision: 0,
                human_revision: 0,
                characters: vec![],
                contexts: vec![],
            },
            segments: vec![Segment {
                id: "s1".into(),
                range: range.clone(),
                kind: SegmentKind::Speech,
                attribution: Attribution::Resolved {
                    character_id: "hero".into(),
                },
                review: ReviewStatus::Unreviewed,
                evidence: vec![Evidence {
                    range,
                    reason: "公开合成原文".into(),
                }],
                reason: "测试片段".into(),
                cue: None,
            }],
            protections: vec![],
        };
        let tx = db.begin().await.unwrap();
        super::super::store::insert_version(&tx, &version, &text)
            .await
            .unwrap();
        super::super::store::set_current(&tx, &version, 0, false, None)
            .await
            .unwrap();
        let frozen = freeze_character_evidence(&tx, "project", &["hero".into()])
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let frozen: BTreeMap<String, Vec<FrozenExcerpt>> =
            serde_json::from_slice(&serde_json::to_vec(&frozen).unwrap()).unwrap();
        analysis_state::Entity::delete_by_id("chapter")
            .exec(&db)
            .await
            .unwrap();
        assert!(
            freeze_character_evidence(&db, "project", &["hero".into()])
                .await
                .unwrap()["hero"]
                .is_empty()
        );
        let samples = read_frozen_evidence(root.path(), &frozen).unwrap();
        assert_eq!(
            samples["hero"],
            vec![text.chars().take(160).collect::<String>()]
        );
        let mut invalid = frozen;
        invalid.get_mut("hero").unwrap()[0].range.start = 1;
        assert!(read_frozen_evidence(root.path(), &invalid).is_err());
    }
}
