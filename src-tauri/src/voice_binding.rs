//! Character-to-voice binding: targets, voice references, profiles and casting suggestions.
mod adoption;
mod assign;
mod automatic;
#[cfg(test)]
pub(crate) use automatic::fill_missing;
pub(crate) use automatic::{CastingScope, casting_needed, commit_cast};
mod presets;
pub(crate) use presets::ReadyModel;
pub(crate) use presets::{load_presets, ready_presets};
mod catalog;
pub(crate) mod commands;
pub(crate) mod comparison;
mod profile;
mod query;
mod store;
pub(crate) mod suggest;
mod tags;
mod types;

// Cross-module surface: only what other domains consume. Everything else stays
// module-internal and is re-exported here when a consumer appears.
pub(crate) use catalog::{
    CatalogProvider, CatalogView, VoiceValidity, read as read_catalog, snapshot as catalog_snapshot,
};
pub(crate) use profile::{character_genders, save_analyzed_genders};
pub(crate) use query::{VoiceReferenceView, references_with_titles};
pub(crate) use store::{BindingView, bindings as project_bindings};
pub(crate) use types::{
    BindingError, BindingTarget, CatalogSnapshot, EffectiveGender, VoiceGender, VoiceRef,
};
#[cfg(test)]
pub(crate) use {
    catalog::CatalogView as TestCatalogView,
    store::{BindingEdit as TestBindingEdit, apply as test_apply_binding},
    types::BindingOrigin as TestBindingOrigin,
};
