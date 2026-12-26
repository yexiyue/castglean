//! Display labels never participate in model resolution or transfer identity.
pub(super) fn labels(backend: &str, model: &str, fallback: String) -> (String, Option<String>) {
    let (name, spec) = match (backend, model) {
        ("kokoro", "1.1-zh-g2pw") => ("Kokoro", "82M · v1.1 zh · g2pW · Candle/ORT"),
        ("moss", "nano-candle") => ("MOSS Nano", "Candle"),
        ("moss", "realtime-1.7b") => ("MOSS Realtime", "1.7B"),
        ("voxcpm", "2b-q8_0") | ("design", "voxcpm") => ("VoxCPM 2", "2B · Q8_0"),
        ("omnivoice", "0.6b") | ("design", "omnivoice") => ("OmniVoice", "0.6B"),
        ("cosyvoice3", "0.5b") => ("CosyVoice 3", "Fun-CosyVoice3 0.5B"),
        ("indextts", "2.5") => return ("IndexTTS 2.5".into(), None),
        ("qwen", "0.6b-customvoice") => ("Qwen3 0.6B · 预置", "Qwen3-TTS 0.6B CustomVoice"),
        ("qwen", "1.7b-customvoice") => ("Qwen3 1.7B · 预置", "Qwen3-TTS 1.7B CustomVoice"),
        ("qwen", "0.6b-base") => ("Qwen3 0.6B · 克隆", "Qwen3-TTS 0.6B Base"),
        ("qwen", "1.7b-base") => ("Qwen3 1.7B · 克隆", "Qwen3-TTS 1.7B Base"),
        ("design", "moss-voicedesign") => ("MOSS · 音色设计", "MOSS 1.7B VoiceDesign"),
        ("design", "qwen-voicedesign") => ("Qwen3 · 音色设计", "Qwen3-TTS 1.7B VoiceDesign"),
        _ => return (fallback, None),
    };
    (name.into(), Some(spec.into()))
}

#[cfg(test)]
mod tests {
    use crate::engine::{EngineState, ModelPurpose, catalog};

    #[tokio::test]
    async fn catalog_names_distinguish_variants_without_runtime_or_release_tags()
    -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let state = EngineState::new(
            root.path().join("settings.json"),
            root.path().join("hub"),
            root.path().join("data"),
            root.path().join("app-cache"),
        );
        let entries = catalog::resource_entries(&state, |_, _| {}).await?;
        for row in &entries {
            let spec = row.technical_spec.as_deref().unwrap_or_default();
            for tag in ["实验", "experimental", "Candle", "g2pW", "Q8_0"] {
                assert!(!row.name.contains(tag), "{}", row.name);
            }
            assert!(!spec.contains("实验") && !spec.contains("experimental"));
            if row.purpose == ModelPurpose::Design {
                assert!(!spec.is_empty(), "{}", row.model);
            }
            if row.backend == "kokoro" {
                assert_eq!(row.name, "Kokoro");
                assert!(spec.contains("g2pW"));
            }
        }
        let mut qwen = entries
            .iter()
            .filter(|row| row.backend == "qwen")
            .map(|row| row.name.as_str())
            .collect::<Vec<_>>();
        qwen.sort_unstable();
        assert_eq!(
            qwen,
            [
                "Qwen3 0.6B · 克隆",
                "Qwen3 0.6B · 预置",
                "Qwen3 1.7B · 克隆",
                "Qwen3 1.7B · 预置"
            ]
        );
        Ok(())
    }
}
