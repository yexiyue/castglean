//! Cross-project reference projections, independent of the IPC adapter.
use super::{
    store,
    types::{BindingError, BindingTarget, VoiceRef},
};
use crate::database::entity::project;
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, QueryFilter, QuerySelect};
use serde::Serialize;
use std::collections::BTreeMap;

/// A cross-project reference to one voice, with the project title for display.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoiceReferenceView {
    pub project_id: String,
    pub project_title: String,
    pub target: VoiceReferenceTarget,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(untagged)]
pub(crate) enum VoiceReferenceTarget {
    Binding(BindingTarget),
    Group(GroupVoiceTarget),
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum GroupVoiceTarget {
    Group {
        chapter_id: String,
        group_id: String,
        group_name: String,
        range: Option<crate::chapter_analysis::ByteRange>,
    },
}

/// Resolve all project titles in one bounded projection rather than one query
/// per target. Missing projects retain an empty title for diagnostic display.
pub(crate) async fn references_with_titles(
    db: &impl ConnectionTrait,
    voice: &VoiceRef,
) -> Result<Vec<VoiceReferenceView>, BindingError> {
    let mut references: Vec<_> = store::references(db, voice)
        .await?
        .into_iter()
        .map(|reference| {
            (
                reference.project_id,
                VoiceReferenceTarget::Binding(reference.target),
            )
        })
        .collect();
    references.extend(
        crate::chapter_audio::group_voice_references(db, voice)
            .await
            .map_err(|_| BindingError::ReadFailed)?
            .into_iter()
            .map(|reference| {
                (
                    reference.project_id,
                    VoiceReferenceTarget::Group(GroupVoiceTarget::Group {
                        chapter_id: reference.chapter_id,
                        group_id: reference.group_id,
                        group_name: reference.group_name,
                        range: reference.range,
                    }),
                )
            }),
    );
    if references.is_empty() {
        return Ok(vec![]);
    }
    let project_ids: std::collections::BTreeSet<_> = references
        .iter()
        .map(|(project_id, _)| project_id.clone())
        .collect();
    let titles: BTreeMap<String, String> = project::Entity::find()
        .select_only()
        .columns([project::Column::Id, project::Column::Title])
        .filter(project::Column::Id.is_in(project_ids))
        .into_tuple::<(String, String)>()
        .all(db)
        .await
        .map_err(|_| BindingError::ReadFailed)?
        .into_iter()
        .collect();
    Ok(references
        .into_iter()
        .map(|(project_id, target)| VoiceReferenceView {
            project_title: titles.get(&project_id).cloned().unwrap_or_default(),
            project_id,
            target,
        })
        .collect())
}
