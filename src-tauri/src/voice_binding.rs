//! Character-to-voice binding: targets, voice references, profiles and casting suggestions.
mod adoption;
pub(crate) mod age;
mod assign;
mod automatic;
#[cfg(test)]
pub(crate) use automatic::fill_missing;
pub(crate) use automatic::{CastChanges, CastingScope, casting_needed, commit_cast};
mod pool;
pub(crate) use pool::ReadyModel;
pub(crate) use pool::{casting_pool, load_presets, single_narrator};
mod catalog;
pub(crate) mod commands;
pub(crate) mod comparison;
mod matching;
mod profile;
mod query;
mod route;
mod selection;
mod store;
pub(crate) mod suggest;
mod tags;
pub(crate) use tags::QWEN_MODEL;
pub(crate) use tags::preset_description;
#[cfg(test)]
use tags::{QWEN_REVISION, VOXCPM_Q8_REVISION};
mod types;

// Cross-module surface: only what other domains consume. Everything else stays
// module-internal and is re-exported here when a consumer appears.
pub(crate) use catalog::{
    CatalogProvider, CatalogView, VoiceValidity, read as read_catalog, snapshot as catalog_snapshot,
};
pub(crate) use profile::{character_genders, publish_facts};
pub(crate) use query::{VoiceReferenceView, references_with_titles};
pub(crate) use store::{BindingView, bindings as project_bindings, narrator_binding};
pub(crate) use types::{
    BindingError, BindingTarget, CatalogSnapshot, CloneRoute, EffectiveGender, VoiceGender,
    VoiceRef,
};
#[cfg(test)]
pub(crate) use {
    catalog::CatalogView as TestCatalogView,
    pool::LibraryRole,
    store::{BindingEdit as TestBindingEdit, apply as test_apply_binding},
    types::BindingOrigin as TestBindingOrigin,
};

pub(crate) async fn has_saved_voice(
    db: &sea_orm::DatabaseConnection,
    project: &str,
) -> Result<bool, BindingError> {
    Ok(store::bindings(db, project)
        .await?
        .iter()
        .any(|row| row.voice.is_some()))
}
