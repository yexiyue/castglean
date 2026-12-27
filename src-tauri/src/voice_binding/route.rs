//! A confirmed clone pins a model revision and the recordings it may use.
use super::types::{BindingError, VoiceRef};
use crate::{engine, voices};
use serde::{Deserialize, Serialize};
use talechime::{Registry, VoiceAsset};

/// The exact engine used for a confirmed library voice, independent of global model order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CloneRoute {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub versions: Option<crate::voices::versions::FrozenVersions>,
    pub fingerprint: String,
    pub backend: String,
    pub model: String,
    pub revision: String,
}

impl CloneRoute {
    pub(super) fn validate(&self, voice: Option<&VoiceRef>) -> Result<(), BindingError> {
        if self.versions.as_ref().is_some_and(|v| !v.valid()) {
            return Err(BindingError::InvalidData);
        }
        if self.fingerprint.len() != 64
            || !self.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
            || !matches!(voice, Some(VoiceRef::Library { .. }))
            || [&self.backend, &self.model, &self.revision]
                .iter()
                .any(|v| v.trim().is_empty())
        {
            return Err(BindingError::InvalidData);
        }
        Ok(())
    }

    /// Manual confirmation and adoption both resolve the exact selected model.
    /// Device and availability are checked again at synthesis time.
    pub(super) fn confirm(
        registry: &Registry,
        asset: &VoiceAsset,
        backend: &str,
        model: &str,
    ) -> Result<Self, BindingError> {
        Self::confirm_versions(registry, asset, backend, model, None)
    }
    pub(super) fn confirm_versions(
        registry: &Registry,
        asset: &VoiceAsset,
        backend: &str,
        model: &str,
        versions: Option<crate::voices::versions::FrozenVersions>,
    ) -> Result<Self, BindingError> {
        let caps = registry
            .capabilities_for(backend, Some(model))
            .map_err(|_| BindingError::InvalidVoiceRef)?;
        if !caps.cloning
            || caps.model.as_deref() != Some(model)
            || (versions.is_none() && !voices::supports_reference(backend, model, asset))
        {
            return Err(BindingError::InvalidVoiceRef);
        }
        let revision = engine::catalog::text_revision(registry, backend, model)
            .ok_or(BindingError::InvalidVoiceRef)?;
        Ok(Self {
            versions,
            fingerprint: asset.fingerprint().into(),
            backend: backend.into(),
            model: model.into(),
            revision,
        })
    }

    #[cfg(test)]
    pub(crate) fn matches_reference(&self, asset: &VoiceAsset) -> bool {
        self.fingerprint == asset.fingerprint()
            && voices::supports_reference(&self.backend, &self.model, asset)
    }

    pub(crate) fn matches_model(&self, backend: &str, model: &str, revision: &str) -> bool {
        self.backend == backend && self.model == model && self.revision == revision
    }
}
