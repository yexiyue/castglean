//! Explicit preset tags. The catalog's display labels are free text.
use super::types::{VoiceGender, VoiceRef};

/// What the host knows about a preset voice; `None` means unknown.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct PresetTags {
    pub gender: Option<VoiceGender>,
    /// Lower values are offered first. Reserved for listening annotations.
    pub priority: Option<u16>,
}

struct Rule {
    backend: &'static str,
    model: &'static str,
    prefix: &'static str,
    tags: PresetTags,
}

const RULES: &[Rule] = &[
    Rule {
        backend: "kokoro",
        model: "1.1-zh-g2pw",
        prefix: "zf_",
        tags: PresetTags {
            gender: Some(VoiceGender::Female),
            priority: None,
        },
    },
    Rule {
        backend: "kokoro",
        model: "1.1-zh-g2pw",
        prefix: "zm_",
        tags: PresetTags {
            gender: Some(VoiceGender::Male),
            priority: None,
        },
    },
];

pub(super) fn tags(entry: &VoiceRef) -> PresetTags {
    let VoiceRef::Preset {
        backend,
        model,
        voice,
    } = entry
    else {
        return PresetTags::default();
    };
    RULES
        .iter()
        .find(|rule| {
            backend == rule.backend && model == rule.model && voice.starts_with(rule.prefix)
        })
        .map_or_else(PresetTags::default, |rule| rule.tags)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_match_only_the_registered_backend_model_and_prefix() {
        for (backend, model, voice, gender) in [
            ("kokoro", "1.1-zh-g2pw", "zf_001", Some(VoiceGender::Female)),
            ("kokoro", "1.1-zh-g2pw", "zm_001", Some(VoiceGender::Male)),
            ("kokoro", "1.1-zh-g2pw", "other", None),
            ("kokoro", "other-zh", "zf_001", None),
            ("other", "1.1-zh-g2pw", "zf_001", None),
        ] {
            let preset = VoiceRef::Preset {
                backend: backend.into(),
                model: model.into(),
                voice: voice.into(),
            };
            assert_eq!(
                tags(&preset),
                PresetTags {
                    gender,
                    priority: None
                }
            );
        }
        assert_eq!(
            tags(&VoiceRef::Library { id: "voice".into() }),
            PresetTags::default()
        );
    }
}
