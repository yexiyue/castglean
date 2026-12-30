//! Capture casting inputs and commit the complete chapter assignment.
use super::{
    assign::{self, CastingFacts},
    catalog::CatalogView,
    pool::CastingPool,
    profile, store,
    types::*,
};
use crate::chapter_analysis::{self, SourceBinding};
use sea_orm::{ConnectionTrait, DatabaseConnection, TransactionTrait};

impl store::BindingView {
    pub(crate) fn superseded_by_book_narrator(&self, preferred: &VoiceRef) -> bool {
        self.target == BindingTarget::Narrator
            && matches!(self.origin, Some(BindingOrigin::Automatic { .. }))
            && self.voice.as_ref().is_some_and(|old| old != preferred)
    }
}

pub(crate) struct CastingScope {
    pub version_id: Option<String>,
    pub targets: Vec<BindingTarget>,
}

pub(crate) async fn casting_needed(
    db: &DatabaseConnection,
    project_id: &str,
    scope: &CastingScope,
    pool: &CastingPool,
    narrator: Option<&VoiceRef>,
) -> Result<bool, BindingError> {
    let facts = facts(db, project_id).await?;
    Ok(!assign::assign(&scope.targets, &facts, pool, narrator)?.is_empty())
}

/// The caller supplies the locked transaction when calculating a write.
async fn facts(db: &impl ConnectionTrait, project_id: &str) -> Result<CastingFacts, BindingError> {
    let profiles = profile::profiles(db, project_id).await?;
    let mut facts = CastingFacts {
        bindings: store::bindings(db, project_id).await?,
        ..Default::default()
    };
    for entry in profiles {
        let key = crate::tts_routing::target_key(&entry.target);
        facts.traits.insert(key, entry.traits);
        let text = format!("{} {}", entry.text, entry.traits.keywords());
        if !text.trim().is_empty() {
            facts
                .profiles
                .insert(crate::tts_routing::target_key(&entry.target), text);
        }
        if let (BindingTarget::Character { character_id }, Some(gender)) =
            (entry.target, entry.effective_gender)
        {
            facts.genders.insert(character_id, gender);
        }
    }
    Ok(facts)
}

#[derive(Default)]
pub(crate) struct CastChanges {
    pub assigned: usize,
    pub narrator_fallbacks: usize,
}

pub(crate) async fn commit_cast(
    db: &DatabaseConnection,
    source: &SourceBinding,
    run_id: &str,
    scope: &CastingScope,
    pool: &CastingPool,
    narrator: Option<&VoiceRef>,
) -> Result<CastChanges, BindingError> {
    let project_id = &source.project_id;
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    let revision = crate::project::store::lock(&tx, project_id)
        .await
        .map_err(|_| BindingError::NotFound)?;
    let current_version = chapter_analysis::analysis_state(&tx, project_id, &source.chapter_id)
        .await
        .map_err(|_| BindingError::ReadFailed)?
        .map(|state| state.current_version_id);
    if current_version != scope.version_id
        || &chapter_analysis::analysis_binding(&tx, project_id, &source.chapter_id)
            .await
            .map_err(|_| BindingError::InvalidTarget)?
            != source
    {
        return Err(BindingError::Conflict);
    }
    let facts = facts(&tx, project_id).await?;
    let changes = assign::assign(&scope.targets, &facts, pool, narrator)?;
    let catalog = CatalogView::from_parts(
        pool.choices(None).filter_map(|v| match v {
            VoiceRef::Library { id } => Some(id.clone()),
            _ => None,
        }),
        pool.choices(None).filter_map(|voice| match voice {
            VoiceRef::Preset {
                backend,
                model,
                voice,
            } => Some((backend.clone(), model.clone(), voice.clone())),
            VoiceRef::Library { .. } => None,
        }),
    );
    let counts = CastChanges {
        assigned: changes.len(),
        narrator_fallbacks: changes
            .iter()
            .filter(|change| change.basis == AutomaticBasis::NarratorFallback)
            .count(),
    };
    for change in changes {
        let saved = facts
            .bindings
            .iter()
            .find(|binding| {
                &binding.target == change.target && binding.voice.as_ref() == Some(change.voice)
            })
            .and_then(|binding| binding.clone_route.as_ref());
        let clone_route = pool.selected_route(change.voice, saved)?;
        let edit = store::BindingEdit::Bind {
            clone_route: clone_route.map(Box::new),
            voice: change.voice.clone(),
            origin: BindingOrigin::Automatic {
                run_id: run_id.into(),
                basis: change.basis,
                reason: change.reason,
            },
        };
        let command_id = uuid::Uuid::new_v4().to_string();
        let write = store::BindingWrite::new(
            project_id,
            change.target,
            &command_id,
            revision,
            change.revision,
            &edit,
        )?;
        write.apply_locked(&tx, &catalog, edit).await?;
    }
    tx.commit().await.map_err(|_| BindingError::WriteFailed)?;
    Ok(counts)
}

#[cfg(test)]
pub(crate) async fn fill_missing(
    db: &DatabaseConnection,
    source: &SourceBinding,
    run_id: &str,
    targets: Vec<BindingTarget>,
    choices: &[VoiceRef],
    narrator: Option<&VoiceRef>,
) -> Result<(), BindingError> {
    let version_id = chapter_analysis::analysis_state(db, &source.project_id, &source.chapter_id)
        .await
        .map_err(|_| BindingError::ReadFailed)?
        .map(|state| state.current_version_id);
    commit_cast(
        db,
        source,
        run_id,
        &CastingScope {
            version_id,
            targets,
        },
        &CastingPool::from_voices(choices),
        narrator,
    )
    .await
    .map(|_| ())
}
