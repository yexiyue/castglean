//! Only a model's registered ids carry a tag. Names are display text.
use super::types::{VoiceGender, VoiceRef};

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
            ("kokoro", "1.1-zh-g2pw", "zf_001", Some(Female)),
            ("kokoro", "1.1-zh-g2pw", "zm_001", Some(Male)),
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
}
