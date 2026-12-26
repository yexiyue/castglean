//! Host synthesis policy shared by auditions and chapter generation.
//! Planning targets leave headroom for the backend's hard inference limits.
use super::PcmBudget;
use talechime::{Engine, SeedPolicy, SynthesisOptions};
use tokio::sync::watch;

pub(crate) fn unit_budget(backend: &str, model: &str) -> Option<usize> {
    match (backend, model) {
        ("qwen" | "voxcpm", _) => Some(96),
        ("moss", "nano-candle") => Some(62),
        ("kokoro", "1.1-zh-g2pw") | ("moss", "realtime-1.7b") | ("omnivoice", "0.6b") => Some(76),
        ("indextts", "2.5") | ("cosyvoice3", "0.5b") => Some(68),
        _ => None,
    }
}

pub(crate) fn use_narrator(backend: &str, model: Option<&str>, voice: &str) -> bool {
    voice == "narrator"
        && matches!(
            (backend, model),
            ("voxcpm", Some("2b-q8_0" | "2b-bf16"))
                | ("moss", Some("realtime-1.7b"))
                | ("omnivoice", Some("0.6b"))
        )
}

fn stable_seed(backend: &str, model: Option<&str>, seed: SeedPolicy) -> SeedPolicy {
    match (backend, model, seed) {
        ("qwen" | "voxcpm" | "indextts" | "cosyvoice3" | "omnivoice", _, SeedPolicy::Auto)
        | ("moss", Some("realtime-1.7b"), SeedPolicy::Auto) => SeedPolicy::Pinned(42),
        _ => seed,
    }
}

// Nano sometimes vocalizes CJK corner quotes. Keep the immutable range and
// sentence punctuation intact, modifying only the per-request speech copy.
fn planned_text<'a>(model: &str, text: &'a str) -> std::borrow::Cow<'a, str> {
    const QUOTES: [char; 4] = ['「', '」', '『', '』'];
    if model == "nano-candle" && text.contains(QUOTES) {
        text.replace(QUOTES, "").into()
    } else {
        text.into()
    }
}

fn chinese_narration_defaults(
    backend: &str,
    model: Option<&str>,
    text: &str,
    options: &mut SynthesisOptions,
) {
    use crate::tts_routing::Language;
    if backend == "qwen"
        && model == Some("1.7b-customvoice")
        && options.params.is_empty()
        && Language::of(text) == Language::Chinese
    {
        options.params = talechime::QwenParams::default()
            .language("chinese")
            .temperature(0.65)
            .to_generation_params();
    }
}

pub(crate) enum SynthesisMode {
    Preview,
    Chapter,
    Planned,
}

impl SynthesisMode {
    pub(super) async fn synthesize(
        self,
        engine: &Engine,
        text: &str,
        id: &str,
        style: Option<String>,
        mut options: SynthesisOptions,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<talechime::Pcm, String> {
        // The same speaker may arrive as a library ID or an installed custom ID.
        // Keep sampling consistent across auditions and units without rewriting either.
        let caps = engine.capabilities().map_err(|error| error.to_string())?;
        options.seed = stable_seed(&caps.backend, caps.model.as_deref(), options.seed);
        chinese_narration_defaults(&caps.backend, caps.model.as_deref(), text, &mut options);
        let stream = if matches!(self, Self::Planned) {
            engine
                .synthesize_unit_with_options(
                    planned_text(caps.model.as_deref().unwrap_or_default(), text).as_ref(),
                    id,
                    style,
                    options,
                )
                .await
        } else {
            engine
                .synthesize_with_options(text, id, style, options)
                .await
        }
        .map_err(|error| error.to_string())?;
        let budget = match self {
            Self::Preview => PcmBudget::Short,
            Self::Chapter | Self::Planned => PcmBudget::Unit,
        };
        budget.collect(stream, cancel).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_narrators_respect_pinned_seeds() {
        for (backend, model) in [("moss", "realtime-1.7b"), ("omnivoice", "0.6b")] {
            assert_eq!(
                stable_seed(backend, Some(model), SeedPolicy::Auto),
                SeedPolicy::Pinned(42)
            );
            assert_eq!(
                stable_seed(backend, Some(model), SeedPolicy::Pinned(9)),
                SeedPolicy::Pinned(9)
            );
        }
    }
    #[test]
    fn only_nano_omits_corner_quotes_in_the_speech_copy() {
        let original = "『是的。』『还有小雨，「等一等！」』";
        assert_eq!(
            planned_text("nano-candle", original),
            "是的。还有小雨，等一等！"
        );
        assert_eq!(planned_text("qwen", original), original);
        assert_eq!(planned_text("voxcpm", original), original);
    }

    #[test]
    fn qwen_defaults_respect_model_language_and_explicit_params() {
        let mut options = SynthesisOptions::default();
        let model = Some("1.7b-customvoice");
        let text = "第二天清晨，我们终于到达了故乡。";
        chinese_narration_defaults("qwen", Some("1.7b-base"), text, &mut options);
        chinese_narration_defaults(
            "qwen",
            model,
            "The story begins in the woods.",
            &mut options,
        );
        assert!(options.params.is_empty());
        chinese_narration_defaults("qwen", model, text, &mut options);
        assert!(!options.params.is_empty());
        let custom = talechime::QwenParams::default()
            .temperature(0.9)
            .to_generation_params();
        options.params = custom.clone();
        chinese_narration_defaults("qwen", model, text, &mut options);
        assert_eq!(options.params, custom);
    }

    #[test]
    fn stable_sampling_preserves_explicit_seeds_and_retry_variation() {
        for backend in ["qwen", "voxcpm", "indextts", "cosyvoice3", "omnivoice"] {
            let policy = stable_seed(backend, None, SeedPolicy::Auto);
            assert_eq!(policy, SeedPolicy::Pinned(42));
            assert_ne!(policy.resolve(0, 0), policy.resolve(1, 1));
            assert_eq!(
                stable_seed(backend, None, SeedPolicy::Pinned(9)),
                SeedPolicy::Pinned(9)
            );
        }
        assert_eq!(
            stable_seed("moss", Some("nano-candle"), SeedPolicy::Auto),
            SeedPolicy::Auto
        );
    }
}
