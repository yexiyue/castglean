//! CastGlean voices built from a neutral, reproducible model-scoped reference.
//! The model owns its revision-scoped cache. No library entry or book text is involved.
use super::{
    PcmBudget, encode_wav,
    narration::{SynthesisMode, use_narrator},
};
use crate::voice_binding::VoiceGender::{self, Female, Male};
use sha2::{Digest, Sha256};
use talechime::{Capabilities, Engine, SeedPolicy, SynthesisOptions, VoiceCandidate, VoiceSource};
use tokio::sync::watch;

const REFERENCE: &str = "清晨，阳光穿过窗帘。街道渐渐热闹起来，新的一天开始了。";

pub(crate) struct Role {
    id: &'static str,
    name: &'static str,
    pub(crate) gender: VoiceGender,
    /// Public matching hints only. The private synthesis prompt and seed
    /// determine the cached recording and never enter casting requests.
    pub(crate) profile: &'static str,
    description: &'static str,
    seed: u64,
}

// The ID is persisted in bindings and frozen recordings. Change its version
// when changing the sound. Order is also the default casting order within a gender.
const ROLES: &[Role] = &[
    Role {
        id: "cg-v1-m-clear",
        profile: "普通话，青年男声，清朗自然",
        name: "清朗男声 · Clear",
        gender: Male,
        description: "年轻成年男性，清亮自然的中音，普通话，语速适中",
        seed: 103,
    },
    Role {
        id: "cg-v1-f-warm",
        profile: "普通话，青年女声，温柔清澈",
        name: "温柔女声 · Warm",
        gender: Female,
        description: "年轻成年女性，温柔清澈的嗓音，普通话，语速适中",
        seed: 211,
    },
    Role {
        id: "cg-v1-m-deep",
        profile: "普通话，中年男声，浑厚低沉，沉稳",
        name: "浑厚男声 · Deep",
        gender: Male,
        description: "中年男性，浑厚低沉的男低音，胸腔共鸣明显，沉稳的普通话",
        seed: 317,
    },
    Role {
        id: "cg-v1-f-bright",
        profile: "普通话，青年女声，明亮轻快",
        name: "明快女声 · Bright",
        gender: Female,
        description: "年轻成年女性，明亮偏高的女声，吐字轻快，标准普通话",
        seed: 421,
    },
    Role {
        id: "cg-v1-m-rough",
        profile: "普通话，老年男声，略带沙哑，语速舒缓",
        name: "沙哑男声 · Gravelly",
        gender: Male,
        description: "年长男性，略带沙哑和颗粒感的低音，缓慢从容的普通话",
        seed: 521,
    },
    Role {
        id: "cg-v1-f-low",
        profile: "普通话，成熟女声，沉静清晰",
        name: "沉静女声 · Low",
        gender: Female,
        description: "成熟女性，沉静有磁性的女低音，咬字清晰，标准普通话",
        seed: 631,
    },
    Role {
        id: "cg-v1-m-brisk",
        profile: "普通话，男声，爽朗利落",
        name: "爽朗男声 · Brisk",
        gender: Male,
        description: "成年男性，爽朗有力的男中音，干脆利落，普通话",
        seed: 733,
    },
    Role {
        id: "cg-v1-f-rich",
        profile: "普通话，老年女声，醇厚慈祥",
        name: "醇厚女声 · Rich",
        gender: Female,
        description: "年长女性，醇厚慈祥的女中音，语速稍慢，普通话",
        seed: 839,
    },
];

fn supports(caps: &Capabilities) -> bool {
    caps.backend == "voxcpm"
        && caps.model.as_deref() == Some("2b-q8_0")
        && caps.cloning
        && caps.style
        && caps.voices.iter().any(|v| v == "narrator")
}

pub(super) fn presets(caps: &Capabilities) -> impl Iterator<Item = (&str, &str)> {
    let roles = if supports(caps) { ROLES } else { &[] };
    roles.iter().map(|role| (role.id, role.name))
}

pub(crate) fn role_preset(backend: &str, model: &str, voice: &str) -> Option<&'static Role> {
    if (backend, model) != ("voxcpm", "2b-q8_0") {
        return None;
    }
    role_by_id(voice)
}

fn role_by_id(voice: &str) -> Option<&'static Role> {
    ROLES.iter().find(|role| role.id == voice)
}

// Separate from casting roles: preserve the native unstyled narrator when
// producing the anchor. Never bootstrap from book audio or a library voice.
struct Anchor {
    id: &'static str,
    name: &'static str,
    seed: u64,
    description: Option<&'static str>,
}

const NARRATOR: Anchor = Anchor {
    id: "cg-v1-natural-narrator",
    name: "CastGlean 固定旁白",
    seed: 42,
    description: None,
};

impl From<&Role> for Anchor {
    fn from(role: &Role) -> Self {
        Self {
            id: role.id,
            name: role.name,
            seed: role.seed,
            description: Some(role.description),
        }
    }
}

impl Anchor {
    fn reference_id(&self) -> String {
        // Keep engine ids separate from both public presets and user asset ids.
        let key = format!(
            "{}\n{}\n{}\n{REFERENCE}",
            self.id,
            self.seed,
            self.description.unwrap_or_default()
        );
        format!("cg-{:x}", Sha256::digest(key))
            .chars()
            .take(35)
            .collect()
    }

    async fn materialize(
        &self,
        engine: &Engine,
        caps: &Capabilities,
        cancel: &mut watch::Receiver<bool>,
        preparing: impl FnOnce(),
    ) -> Result<String, String> {
        let id = self.reference_id();
        let installed = format!("custom:{id}");
        if caps.voices.contains(&installed) {
            if caps.voice_names.get(&installed).map(String::as_str) != Some(self.name) {
                return Err("role reference identity mismatch".into());
            }
            return Ok(installed);
        }
        preparing();
        let options = SynthesisOptions {
            seed: SeedPolicy::Pinned(self.seed),
            ..Default::default()
        };
        let stream = engine
            .synthesize_with_options(
                REFERENCE,
                "narrator",
                self.description.map(str::to_owned),
                options,
            )
            .await
            .map_err(|error| error.to_string())?;
        let pcm = PcmBudget::Short.collect(stream, cancel).await?;
        let reference = VoiceCandidate::new(
            &id,
            self.name,
            encode_wav(&pcm)?,
            REFERENCE,
            self.description,
            VoiceSource::Designed(caps.backend.clone()),
        )
        .map_err(|error| error.to_string())?;
        if *cancel.borrow() {
            return Err("cancelled".into());
        }
        engine
            .install_candidate(&reference)
            .await
            .map_err(|error| error.to_string())
    }
}

/// A role has a private model id. Library assets and native presets pass through.
pub(crate) enum SynthVoice {
    Direct(String),
    Role(String),
}

impl SynthVoice {
    pub(crate) async fn preset(
        engine: &Engine,
        voice: &str,
        cancel: &mut watch::Receiver<bool>,
        preparing: impl FnOnce(),
    ) -> Result<Self, String> {
        if *cancel.borrow() {
            return Err("cancelled".into());
        }
        if voice == "narrator" {
            let caps = engine.capabilities().map_err(|error| error.to_string())?;
            if use_narrator(&caps.backend, caps.model.as_deref(), voice) {
                if !caps.cloning || !caps.voices.iter().any(|id| id == voice) {
                    return Err("missing fixed narrator capabilities".into());
                }
                return NARRATOR
                    .materialize(engine, &caps, cancel, preparing)
                    .await
                    .map(Self::Direct);
            }
        }
        let Some(role) = role_by_id(voice) else {
            return Ok(Self::Direct(voice.to_owned()));
        };
        let caps = engine.capabilities().map_err(|error| error.to_string())?;
        if !supports(&caps) {
            return Err("unsupported role voice".into());
        }
        Anchor::from(role)
            .materialize(engine, &caps, cancel, preparing)
            .await
            .map(Self::Role)
    }

    pub(crate) async fn synthesize(
        &self,
        engine: &Engine,
        text: &str,
        style: Option<String>,
        options: SynthesisOptions,
        mode: SynthesisMode,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<talechime::Pcm, String> {
        if *cancel.borrow() {
            return Err("cancelled".into());
        }
        let (Self::Direct(id) | Self::Role(id)) = self;
        let mut pcm = mode
            .synthesize(engine, text, id, style, options, cancel)
            .await?;
        if matches!(self, Self::Role(_)) {
            balance_role(&mut pcm.samples);
        }
        Ok(pcm)
    }
}

/// Keep ordinary dialogue around the measured narrator range (-24 to -18 dBFS).
/// One gain per utterance preserves phrasing. Don't chase pauses or the noise floor.
fn balance_role(samples: &mut [f32]) {
    if samples.is_empty() {
        return;
    }
    let (energy, peak) = samples
        .iter()
        .fold((0.0, 0.0_f32), |(energy, peak), &sample| {
            (energy + f64::from(sample).powi(2), peak.max(sample.abs()))
        });
    let rms = (energy / samples.len() as f64).sqrt() as f32;
    if peak < 0.12 {
        return;
    }
    let gain = if rms < 0.016 {
        1.0
    } else {
        (rms.clamp(0.063, 0.125) / rms).min(2.0)
    }
    .min(0.98 / peak);
    if gain != 1.0 {
        for sample in samples {
            *sample *= gain;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn narrator_is_isolated_from_roles_clones_and_other_backends() {
        for model in ["2b-q8_0", "2b-bf16"] {
            assert!(use_narrator("voxcpm", Some(model), "narrator"));
            assert!(!use_narrator("voxcpm", Some(model), "custom:chosen"));
            assert!(!use_narrator("voxcpm", Some(model), ROLES[0].id));
            assert!(!use_narrator("other", Some(model), "narrator"));
        }
        for (backend, model) in [("moss", "realtime-1.7b"), ("omnivoice", "0.6b")] {
            assert!(use_narrator(backend, Some(model), "narrator"));
            assert!(!use_narrator(backend, Some(model), "custom:chosen"));
        }
        assert!(!use_narrator("moss", Some("nano-candle"), "narrator"));
        assert!(NARRATOR.description.is_none());
        assert!(
            NARRATOR
                .reference_id()
                .parse::<talechime::VoiceId>()
                .is_ok()
        );
    }

    #[test]
    fn reference_ids_are_valid_unique_and_distinct_from_public_voices() {
        let mut ids = std::collections::HashSet::new();
        ids.insert(NARRATOR.reference_id());
        for role in ROLES {
            let id = Anchor::from(role).reference_id();
            assert_ne!(role.profile, role.description);
            assert!(!role.profile.contains(REFERENCE));
            assert!(!role.profile.contains(&role.seed.to_string()));
            assert!(id.parse::<talechime::VoiceId>().is_ok());
            assert_ne!(role.id, id);
            assert!(ids.insert(id));
        }
    }

    #[test]
    fn a_single_gain_leaves_quiet_audio_untouched_and_tames_loud_roles() {
        let mut quiet = [0., 0.03, -0.04, 0.];
        let before = quiet;
        balance_role(&mut quiet);
        assert_eq!(quiet, before);
        let mut soft = [0.; 64];
        soft[0] = 0.18;
        balance_role(&mut soft);
        assert_eq!(soft[0], 0.36);
        assert_eq!(soft[1], 0.);
        let mut loud = [0.5, -0.25, 0., 0.5];
        balance_role(&mut loud);
        assert_eq!(loud[0], -2. * loud[1]);
        assert_eq!(loud[2], 0.);
        let rms = (loud.iter().map(|x| x * x).sum::<f32>() / 4.).sqrt();
        assert!((rms - 0.125).abs() < 0.00001);
        let mut peak = [0.; 1024];
        peak[0] = 1.5;
        balance_role(&mut peak);
        assert!((peak[0] - 0.98).abs() < 0.00001);
    }
}
