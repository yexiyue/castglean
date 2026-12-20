//! Only a model's registered ids carry a tag. Names are display text.
use super::types::{VoiceGender, VoiceRef};

use crate::tts_routing::Language;

pub(crate) const VOXCPM_Q8_REVISION: &str = "backend-owned-text-v2:169f64d8b98bbaab1761e4ca3a83e6af653456cc-candle-v1:official-backend-text-v3";
pub(crate) const QWEN_MODEL: &str = "1.7b-customvoice";
pub(crate) const QWEN_REVISION: &str =
    "backend-owned-text-v2:0c0e3051f131929182e2c023b9537f8b1c68adfe:official-backend-text-v3";

/// Public hints for both the AI catalog and automatic assignment.
/// A new model revision must be reviewed before using its profiles.
pub(super) fn preset_description(
    backend: &str,
    model: &str,
    revision: &str,
    voice: &str,
) -> Option<&'static str> {
    match (backend, model, revision) {
        ("qwen", QWEN_MODEL, QWEN_REVISION) => qwen_profile(voice).map(|(_, _, text)| text),
        ("voxcpm", "2b-q8_0", VOXCPM_Q8_REVISION) => {
            crate::engine::role_preset(backend, model, voice).map(|role| role.profile)
        }
        _ => None,
    }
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
        ("kokoro", "1.1-zh-g2pw") if voice.starts_with("zf_") => Some(VoiceGender::Female),
        ("kokoro", "1.1-zh-g2pw") if voice.starts_with("zm_") => Some(VoiceGender::Male),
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
        let kokoro = registry.capabilities_for("kokoro", Some("1.1-zh-g2pw"))?;
        assert!(kokoro.voices.iter().any(|id| id == "zm_009"));
        let model = "2b-q8_0";
        let vox = registry.capabilities_for("voxcpm", Some(model))?;
        let revision = crate::engine::catalog::text_revision(&registry, "voxcpm", model).unwrap();
        assert_eq!(revision, VOXCPM_Q8_REVISION);
        let presets = crate::engine::catalog::preset_catalog(&vox);
        let described: Vec<_> = presets
            .iter()
            .filter_map(|p| preset_description("voxcpm", model, &revision, &p.id))
            .collect();
        assert_eq!(described.len(), 8);
        for p in &presets {
            assert_eq!(preset_description("voxcpm", model, "other", &p.id), None);
        }
        assert_eq!(
            preset_description("voxcpm", model, &revision, "narrator"),
            None
        );
        assert_eq!(
            preset_description("voxcpm", "2b-bf16", &revision, "cg-v1-m-clear"),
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
