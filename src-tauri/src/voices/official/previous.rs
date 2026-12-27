//! The 1.0.1 reissue changed package metadata only. These are local cache
//! proofs, never download targets or authority for a new manual import.
use super::catalog::{File, Voice};
use serde::Deserialize;
use std::{collections::HashMap, sync::LazyLock};
use talechime::VoiceAsset;

#[derive(Deserialize)]
struct Previous {
    current: String,
    sha256: String,
    bytes: u32,
    digest: String,
}

// A missing proof disables reuse. It must not block the current catalog.
static PACKAGES: LazyLock<HashMap<String, Previous>> =
    LazyLock::new(|| serde_json::from_str(include_str!("previous.json")).unwrap_or_default());

pub(super) fn package(voice: &Voice) -> Option<(File, &'static str)> {
    let old = PACKAGES.get(&voice.id)?;
    let current = &voice.files.package;
    if current.sha256 != old.current {
        return None;
    }
    let file = File {
        path: current.path.clone(),
        bytes: old.bytes,
        sha256: old.sha256.clone(),
    };
    Some((file, &old.digest))
}

// Verified voices already show terms from the current catalog. Hide the
// duplicate historical footer only on an untouched, original asset.
pub(in crate::voices) fn description(asset: &VoiceAsset) -> Option<&str> {
    let text = asset.description()?;
    if PACKAGES
        .values()
        .any(|old| old.digest == asset.asset_digest())
        && let Some((summary, _)) = text.rsplit_once(" · ")
    {
        return Some(summary);
    }
    Some(text)
}
