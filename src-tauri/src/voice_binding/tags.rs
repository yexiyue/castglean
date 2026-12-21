//! Only a model's registered ids carry a tag. Names are display text.
use super::types::{PresetCatalogEntry, VoiceGender, VoiceRef};

use crate::tts_routing::Language;

pub(crate) const VOXCPM_Q8_REVISION: &str = "backend-owned-text-v2:169f64d8b98bbaab1761e4ca3a83e6af653456cc-candle-v1:official-backend-text-v3";
pub(crate) const QWEN_MODEL: &str = "1.7b-customvoice";
pub(crate) const QWEN_REVISION: &str =
    "backend-owned-text-v2:0c0e3051f131929182e2c023b9537f8b1c68adfe:official-backend-text-v3";

pub(super) const KOKORO_REVISION: &str = "backend-owned-text-v2:01e7505-runtime-f32-v3-text-v5-loqui-neural-0.4.0:official-backend-text-v3";
const MOSS_REVISION: &str =
    "backend-owned-text-v2:44502f80dbf9743528fa921cc544d662c685ebec:official-backend-text-v3";

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    description: Option<String>,
    family: Option<u8>,
}

// Offline summaries only. Never bundle recordings or speaker vectors.
static SAMPLES: std::sync::LazyLock<std::collections::BTreeMap<String, Sample>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("samples.json")).unwrap_or_else(|error| {
            tracing::error!(%error,"invalid embedded voice summaries");
            Default::default()
        })
    });

pub(super) fn recording_family(fingerprint: &str) -> Option<u8> {
    SAMPLES.get(fingerprint)?.family
}

fn sample(backend: &str, model: &str, voice: &str) -> Option<&'static Sample> {
    SAMPLES.get(&format!("{backend}/{model}/{voice}"))
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum PresetFamily {
    Acoustic(u8),
    Description(&'static str),
}

/// Frozen inputs don't store model revisions. Only reuse a measured family
/// if the registered summary still matches the one frozen for this preset.
pub(super) fn preset_family(p: &PresetCatalogEntry) -> Option<PresetFamily> {
    let sample = sample(&p.backend, &p.model, &p.voice)?;
    let summary = sample.description.as_deref()?;
    if p.description.as_deref() != Some(summary) {
        return None;
    }
    Some(
        sample
            .family
            .map_or(PresetFamily::Description(summary), PresetFamily::Acoustic),
    )
}

/// Public hints for both the AI catalog and automatic assignment.
/// A new model revision must be reviewed before using its profiles.
pub(crate) fn preset_description(
    backend: &str,
    model: &str,
    revision: &str,
    voice: &str,
) -> Option<&'static str> {
    match (backend, model, revision) {
        ("qwen", QWEN_MODEL, QWEN_REVISION) => return qwen_profile(voice).map(|(_, _, text)| text),
        ("voxcpm", "2b-q8_0", VOXCPM_Q8_REVISION) if voice != "narrator" => {
            return crate::engine::role_preset(backend, model, voice).map(|role| role.profile);
        }
        ("kokoro", "1.1-zh-g2pw", KOKORO_REVISION)
        | ("moss", "nano-candle", MOSS_REVISION)
        | ("voxcpm", "2b-q8_0", VOXCPM_Q8_REVISION) => {}
        _ => return None,
    }
    sample(backend, model, voice)?.description.as_deref()
}

// Keep exact TaleChime IDs. Descriptors follow the Qwen CustomVoice speaker table.
// Dialects remain available for explicit casting, without imposing an accent on every book.
fn qwen_profile(id: &str) -> Option<(VoiceGender, Option<Language>, &'static str)> {
    use VoiceGender::{Female, Male};
    Some(match id {
        "uncle_fu" => (Male, Some(Language::Chinese), "普通话，成熟男声，低沉醇厚"),
        "serena" => (
            Female,
            Some(Language::Chinese),
            "普通话，青年女声，温暖轻柔",
        ),
        "vivian" => (
            Female,
            Some(Language::Chinese),
            "普通话，青年女声，明亮有棱角",
        ),
        "dylan" => (Male, None, "北京话，青年男声，清晰自然"),
        "eric" => (Male, None, "四川话，活泼男声，明亮微哑"),
        "ryan" => (Male, Some(Language::English), "英语，男声，节奏鲜明"),
        "aiden" => (
            Male,
            Some(Language::English),
            "美式英语，阳光男声，中音清晰",
        ),
        "ono_anna" => (Female, None, "日语，女声，轻快俏皮"),
        "sohee" => (Female, None, "韩语，女声，温暖且富有情感"),
        _ => return None,
    })
}

pub(super) fn automatic_qwen(voice: &str, revision: &str, language: Language) -> bool {
    revision == QWEN_REVISION
        && qwen_profile(voice).is_some_and(|(_, native, _)| native == Some(language))
}

pub(super) fn gender(entry: &VoiceRef) -> Option<VoiceGender> {
    let VoiceRef::Preset {
        backend,
        model,
        voice,
    } = entry
    else {
        return None;
    };
    match (backend.as_str(), model.as_str()) {
        ("kokoro", "1.1-zh-g2pw") => {
            sample(backend, model, voice)?;
            match voice.split_once('_')?.0 {
                "zf" => Some(VoiceGender::Female),
                "zm" => Some(VoiceGender::Male),
                _ => None,
            }
        }
        ("qwen", QWEN_MODEL) => qwen_profile(voice).map(|profile| profile.0),
        _ => crate::engine::role_preset(backend, model, voice).map(|role| role.gender),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_match_only_registered_presets() {
        use VoiceGender::*;
        for (backend, model, voice, expected) in [
            ("qwen", QWEN_MODEL, "uncle_fu", Some(Male)),
            ("qwen", QWEN_MODEL, "serena", Some(Female)),
            ("qwen", QWEN_MODEL, "unknown", None),
            ("qwen", "0.6b-customvoice", "serena", None),
            ("other", QWEN_MODEL, "serena", None),
            ("kokoro", "1.1-zh-g2pw", "zf_001", Some(Female)),
            ("kokoro", "1.1-zh-g2pw", "zm_009", Some(Male)),
            ("kokoro", "1.1-zh-g2pw", "other", None),
            ("kokoro", "1.1-zh-g2pw", "zm_unknown", None),
            ("kokoro", "other-zh", "zf_001", None),
            ("other", "1.1-zh-g2pw", "zf_001", None),
            ("voxcpm", "2b-q8_0", "cg-v1-m-clear", Some(Male)),
            ("voxcpm", "2b-q8_0", "cg-v1-f-warm", Some(Female)),
            ("voxcpm", "2b-q8_0", "cg-v1-m-unknown", None),
            ("voxcpm", "2b-bf16", "cg-v1-m-clear", None),
            ("voxcpm", "2b-q8_0", "narrator", None),
        ] {
            assert_eq!(
                gender(&VoiceRef::Preset {
                    backend: backend.into(),
                    model: model.into(),
                    voice: voice.into()
                }),
                expected
            );
        }
        assert_eq!(gender(&VoiceRef::Library { id: "voice".into() }), None);
    }

    #[test]
    fn preset_profiles_match_the_compiled_registry() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let registry = talechime::Registry::with_downloads(
            Some(root.path().join("engine")),
            &talechime::DownloadConfig {
                cache_dir: root.path().join("hf-cache"),
                endpoint: None,
                token: None,
            },
        )?;
        for (backend, model, count) in [
            ("kokoro", "1.1-zh-g2pw", 100),
            ("moss", "nano-candle", 18),
            ("voxcpm", "2b-q8_0", 9),
            ("qwen", QWEN_MODEL, 9),
        ] {
            let caps = registry.capabilities_for(backend, Some(model))?;
            let presets = crate::engine::catalog::preset_catalog(&caps, Some(&registry));
            assert_eq!(presets.len(), count, "{backend}");
            for preset in presets {
                assert!(
                    preset
                        .description
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty()),
                    "{backend}/{}",
                    preset.id
                );
                assert_eq!(
                    preset_description(backend, model, "unknown", &preset.id),
                    None
                );
            }
        }
        assert_eq!(
            preset_description("voxcpm", "2b-bf16", VOXCPM_Q8_REVISION, "cg-v1-m-clear"),
            None
        );
        assert_eq!(
            preset_description("kokoro", "1.1-zh-g2pw", KOKORO_REVISION, "zm_unknown"),
            None
        );
        let revision =
            crate::engine::catalog::text_revision(&registry, "qwen", QWEN_MODEL).unwrap();
        assert_eq!(revision, QWEN_REVISION);
        let caps = registry.capabilities_for("qwen", Some(QWEN_MODEL))?;
        assert_eq!(caps.voices.len(), 9);
        for id in &caps.voices {
            let (gender, _, description) = qwen_profile(id).unwrap();
            assert_eq!(
                preset_description("qwen", QWEN_MODEL, &revision, id),
                Some(description)
            );
            assert_eq!(preset_description("qwen", QWEN_MODEL, "other", id), None);
            assert!(description.contains(match gender {
                VoiceGender::Male => "男声",
                VoiceGender::Female => "女声",
            }));
            assert_eq!(
                automatic_qwen(id, &revision, Language::Chinese),
                matches!(id.as_str(), "uncle_fu" | "serena" | "vivian")
            );
            assert_eq!(
                automatic_qwen(id, &revision, Language::English),
                matches!(id.as_str(), "ryan" | "aiden")
            );
            assert!(!automatic_qwen(id, "future", Language::Chinese));
        }
        Ok(())
    }
}
