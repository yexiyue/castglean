//! Atomic publication of validated chapter results; no model or tool execution.
use super::{input, query, review, store, types::*};
use crate::{
    ai::{
        RunFailure,
        messages::{ResultNotice, ResultReference},
        output::Output,
        runs::{self, Lease},
    },
    database::entity::{analysis_candidate, analysis_edit, character},
};
use sea_orm::{ActiveModelTrait, DatabaseConnection, DatabaseTransaction, Set, TransactionTrait};
use std::collections::{BTreeMap, BTreeSet};

use super::execution::failure;

pub(super) async fn publish(
    db: &DatabaseConnection,
    lease: &Lease,
    input: &input::Input,
    segments: Vec<Segment>,
    new_characters: Vec<Character>,
    genders: BTreeMap<String, crate::voice_binding::VoiceGender>,
    text: &str,
) -> Result<(), RunFailure> {
    let tx = db.begin().await.map_err(|_| RunFailure::StorageFailed)?;
    runs::lock(&tx, lease, false)
        .await
        .map_err(|_| RunFailure::Cancelled)?;
    store::check_dependencies(
        &tx,
        &input.dependencies,
        input.dependencies.analysis_revision != 0,
    )
    .await
    .map_err(failure)?;
    let b = &input.dependencies.source;
    for c in new_characters {
        character::ActiveModel {
            id: Set(c.id.clone()),
            project_id: Set(c.project_id.clone()),
            display_name: Set(c.display_name.clone()),
            status: Set("candidate".into()),
            revision: Set(1),
            content: Set(serde_json::to_value(c).map_err(|_| RunFailure::StorageFailed)?),
        }
        .insert(&tx)
        .await
        .map_err(|_| RunFailure::StorageFailed)?;
    }
    let current = store::state(&tx, &b.project_id, &b.chapter_id)
        .await
        .map_err(failure)?;
    let mut version = AnalysisVersion {
        format_version: 1,
        id: uuid::Uuid::new_v4().to_string(),
        parent_id: current.as_ref().map(|s| s.current_version_id.clone()),
        run_id: Some(lease.run_id().into()),
        dependencies: input.dependencies.clone(),
        segments,
        protections: vec![],
        genders,
    };
    version.update_format();
    store::insert_version(&tx, &version, text)
        .await
        .map_err(failure)?;
    let mut replaced_human = false;
    let result_id = if let Some(state) = current {
        let old = query::version(&tx, &b.project_id, &state.current_version_id)
            .await
            .map_err(failure)?;
        let same_source = old.dependencies.source == version.dependencies.source;
        let differences = if same_source {
            review::differences(&old, &version).map_err(failure)?
        } else {
            // A changed chapter range cannot be compared or merged piecewise. Keep the
            // old version intact and require explicit adoption of the whole new range.
            vec![review::Difference {
                id: format!("source:{}:{}", b.start, b.end),
                range: ByteRange {
                    start: b.start,
                    end: b.end,
                },
                current: old.segments.clone(),
                suggested: version.segments.clone(),
                conflict: true,
            }]
        };
        let based_on_current = input.dependencies.analysis_revision == state.revision as u32;
        let selected: Vec<_> = differences
            .iter()
            .filter(|group| {
                based_on_current
                    || (!group.conflict
                        && group
                            .current
                            .iter()
                            .all(|segment| segment.kind == SegmentKind::Unassigned))
            })
            .map(|group| group.id.clone())
            .collect();
        let protected_group_conflict = differences.iter().any(|difference| {
            difference.conflict
                && difference
                    .current
                    .iter()
                    .chain(&difference.suggested)
                    .any(|segment| matches!(segment.attribution, Attribution::Group { .. }))
        });
        if same_source
            && !protected_group_conflict
            && (based_on_current || !selected.is_empty() || differences.is_empty())
        {
            let allow_conflicts: Vec<_> = differences
                .iter()
                .filter(|group| based_on_current && group.conflict)
                .map(|group| group.id.clone())
                .collect();
            if selected.is_empty() {
                apply_genders(&tx, &version, Some(&old.segments))
                    .await
                    .map_err(failure)?;
                old.id
            } else {
                replaced_human = !allow_conflicts.is_empty();
                let mut merged = review::merge(&old, &differences, &selected, &allow_conflicts)
                    .map_err(failure)?;
                merged.dependencies = version.dependencies.clone();
                // The raw version owns the unique model run reference.
                merged.run_id = None;
                store::insert_version(&tx, &merged, text)
                    .await
                    .map_err(failure)?;
                let edit_id = uuid::Uuid::new_v4().to_string();
                let published_revision = store::set_current(
                    &tx,
                    &merged,
                    state.revision as u32,
                    false,
                    Some(edit_id.clone()),
                )
                .await
                .map_err(failure)?;
                analysis_edit::ActiveModel {
                    id: Set(edit_id),
                    project_id: Set(b.project_id.clone()),
                    chapter_id: Set(b.chapter_id.clone()),
                    before_version_id: Set(old.id.clone()),
                    after_version_id: Set(merged.id.clone()),
                    revision: Set(published_revision as i32),
                    operation: Set("auto_analysis".into()),
                }
                .insert(&tx)
                .await
                .map_err(|_| RunFailure::StorageFailed)?;
                apply_genders(&tx, &version, Some(&merged.segments))
                    .await
                    .map_err(failure)?;
                merged.id
            }
        } else {
            let id = uuid::Uuid::new_v4().to_string();
            analysis_candidate::ActiveModel {
                id: Set(id.clone()),
                project_id: Set(b.project_id.clone()),
                chapter_id: Set(b.chapter_id.clone()),
                version_id: Set(version.id.clone()),
                base_version_id: Set(Some(old.id)),
                base_revision: Set(state.revision),
                content: Set(
                    serde_json::to_value(differences).map_err(|_| RunFailure::StorageFailed)?
                ),
                status: Set("pending".into()),
            }
            .insert(&tx)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
            id
        }
    } else {
        store::set_current(&tx, &version, 0, false, None)
            .await
            .map_err(failure)?;
        apply_genders(&tx, &version, None).await.map_err(failure)?;
        version.id.clone()
    };
    Output::commit_result(
        tx,
        lease,
        ResultReference {
            kind: "chapter_analysis".into(),
            id: result_id,
            summary: "章节分析已保存，可直接修改归属和设置声音。".into(),
            notice: replaced_human.then_some(ResultNotice::ManualAttributionUpdated),
        },
    )
    .await
    .map(|_| ())
    .map_err(|_| RunFailure::StorageFailed)
}

/// Activate eligible facts from the raw model version. Partial adoption does
/// not seed profiles for new identities excluded from the effective result.
pub(super) async fn apply_genders(
    tx: &DatabaseTransaction,
    raw: &AnalysisVersion,
    effective: Option<&[Segment]>,
) -> Result<(), AnalysisError> {
    if raw.genders.is_empty() {
        return Ok(());
    }
    let filtered;
    let genders = if let Some(segments) = effective {
        let mut eligible: BTreeSet<_> = raw
            .dependencies
            .characters
            .iter()
            .map(|identity| identity.id.as_str())
            .collect();
        for segment in segments {
            match &segment.attribution {
                Attribution::Resolved { character_id } => {
                    eligible.insert(character_id.as_str());
                }
                Attribution::Ambiguous { character_ids } => {
                    eligible.extend(character_ids.iter().map(String::as_str))
                }
                _ => {}
            }
        }
        filtered = raw
            .genders
            .iter()
            .filter(|(id, _)| eligible.contains(id.as_str()))
            .map(|(id, value)| (id.clone(), *value))
            .collect();
        &filtered
    } else {
        &raw.genders
    };
    crate::voice_binding::save_analyzed_genders(
        tx,
        &raw.dependencies.source.project_id,
        &raw.id,
        genders,
    )
    .await
    .map_err(|_| AnalysisError::WriteFailed)
}
