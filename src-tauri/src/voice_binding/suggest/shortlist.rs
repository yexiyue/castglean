//! Indices into the frozen catalog. Keep full references for explicit requests.
use super::super::{matching, tags, types::*};
use crate::voices::OfficialVoice;
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

#[derive(serde::Serialize)]
pub(super) struct Matches {
    library: Vec<usize>,
    presets: Vec<usize>,
}

pub(super) fn rank(input: &StoredCastingInput) -> BTreeMap<String, Matches> {
    input
        .characters
        .iter()
        .map(|c| {
            (
                format!("character:{}", c.character_id),
                c.voice_gender.map(|g| g.value),
            )
        })
        .chain(input.narrator.then(|| ("narrator".into(), None)))
        .map(|(key, gender)| {
            let target = Target::new(input, &key, gender);
            let matches = Matches {
                library: target.library(&input.catalog.library),
                presets: target.presets(&input.catalog.presets),
            };
            (key, matches)
        })
        .collect()
}

/// Keep every ranking boundary. Within a tie, offer one representative
/// per acoustic family first, then fill spare slots in catalog order.
fn diverse<K: Eq, G: Ord>(
    ranked: &[(K, usize)],
    limit: usize,
    family: impl Fn(usize) -> Option<G>,
) -> Vec<usize> {
    let mut seen = BTreeSet::new();
    let mut selected = Vec::with_capacity(limit);
    for tier in ranked.chunk_by(|a, b| a.0 == b.0) {
        let mut similar = Vec::new();
        for &(_, i) in tier {
            if family(i).is_some_and(|group| !seen.insert(group)) {
                similar.push(i);
            } else {
                selected.push(i);
                if selected.len() == limit {
                    return selected;
                }
            }
        }
        selected.extend(similar.into_iter().take(limit - selected.len()));
        if selected.len() == limit {
            break;
        }
    }
    selected
}

struct Target<'a> {
    traits: super::super::age::Traits,
    gender: Option<VoiceGender>,
    narrator: bool,
    profile: String,
    instructions: &'a str,
    occupied: BTreeSet<&'a str>,
}

impl<'a> Target<'a> {
    fn new(input: &'a StoredCastingInput, key: &str, gender: Option<VoiceGender>) -> Self {
        // Keys are namespaced. Fingerprints are hex and can never equal a voice key.
        let mut occupied = BTreeSet::new();
        for row in input.bindings.iter().filter(|row| row.target_key != key) {
            occupied.insert(row.voice_key.as_str());
            occupied.extend(row.fingerprint.as_deref());
        }
        let row = input.profiles.iter().find(|p| p.target_key == key);
        let traits = row.map(|p| p.traits).unwrap_or_default();
        Self {
            traits,
            gender,
            narrator: key == "narrator",
            profile: format!(
                "{} {}",
                row.map_or("", |p| p.text.as_str()),
                traits.keywords()
            ),
            instructions: &input.instructions,
            occupied,
        }
    }

    fn named(&self, name: &str) -> bool {
        !name.is_empty() && self.instructions.contains(name)
    }

    fn conflict(&self, gender: Option<VoiceGender>) -> bool {
        self.gender.zip(gender).is_some_and(|(a, b)| a != b)
    }

    fn library(&self, voices: &[CatalogVoice]) -> Vec<usize> {
        let mut ranked = voices
            .iter()
            .enumerate()
            .filter_map(|(i, v)| {
                let fit = self.traits.fit(v.description.as_deref());
                if fit == super::super::age::Fit::Conflict {
                    return None;
                }
                let requested = self.named(&v.name) || self.named(&v.id);
                if !requested && self.conflict(v.gender) {
                    return None;
                }
                let key = VoiceRef::Library { id: v.id.clone() }.key();
                let occupied = self.occupied.contains(key.as_str())
                    || v.fingerprint
                        .as_deref()
                        .is_some_and(|fp| self.occupied.contains(fp));
                let combined = v
                    .recording_hint
                    .as_ref()
                    .map(|hint| format!("{} {hint}", v.description.as_deref().unwrap_or_default()));
                let relevance = matching::affinity(
                    &self.profile,
                    combined.as_deref().or(v.description.as_deref()),
                    self.narrator,
                    v.narrator,
                );
                Some((
                    (
                        fit,
                        !requested,
                        occupied,
                        self.gender.is_some() && v.gender.is_none(),
                        relevance,
                    ),
                    i,
                ))
            })
            .collect::<Vec<_>>();
        ranked.sort_unstable();
        // Rank first so an explicitly requested copy represents its group.
        let mut seen = BTreeSet::new();
        ranked.retain(|&(_, i)| {
            voices[i]
                .fingerprint
                .as_deref()
                .is_none_or(|fp| seen.insert(fp))
        });
        diverse(&ranked, 4, |i| {
            voices[i]
                .fingerprint
                .as_deref()
                .and_then(tags::recording_family)
        })
    }

    fn presets(&self, voices: &[PresetCatalogEntry]) -> Vec<usize> {
        let mut ranked = voices
            .iter()
            .enumerate()
            .filter_map(|(i, p)| {
                let voice = VoiceRef::Preset {
                    backend: p.backend.clone(),
                    model: p.model.clone(),
                    voice: p.voice.clone(),
                };
                let requested = self.named(&p.name) || self.named(&p.voice);
                let gender = p.description.as_ref().and_then(|_| tags::gender(&voice));
                if !requested && self.conflict(gender) {
                    return None;
                }
                let description = p.description.as_deref().unwrap_or_default();
                let foreign = ["北京话", "四川话", "英语", "日语", "韩语"]
                    .iter()
                    .any(|&lang| {
                        description.contains(lang)
                            && !self.profile.contains(lang)
                            && !self.named(lang)
                    });
                let fit = self.traits.fit(p.description.as_deref());
                if fit == super::super::age::Fit::Conflict {
                    return None;
                }
                let priority = (
                    fit,
                    !requested,
                    foreign,
                    self.occupied.contains(voice.key().as_str()),
                    self.gender.is_some() && gender.is_none(),
                    p.ready == Some(false),
                    Reverse(matching::hits(&self.profile, description)),
                );
                Some((priority, i))
            })
            .collect::<Vec<_>>();
        ranked.sort_unstable();
        diverse(&ranked, 6, |i| tags::preset_family(&voices[i]))
    }
}

/// Resource suggestions stay separate from selectable, locally resolved voices.
pub(in crate::voice_binding) fn missing(
    voices: &[OfficialVoice],
    target: &BindingTarget,
    profile: &str,
    gender: Option<VoiceGender>,
    traits: super::super::age::Traits,
) -> Vec<OfficialVoice> {
    let narrator = matches!(target, BindingTarget::Narrator);
    let mut ranked = voices
        .iter()
        .filter_map(|voice| {
            if voice.installed || (voice.group == "narrator") != narrator {
                return None;
            }
            if gender.is_some() && gender != voice.gender {
                return None;
            }
            let fit = traits.fit(Some(&voice.description));
            if fit == super::super::age::Fit::Conflict {
                return None;
            }
            let hint = voice
                .analysis
                .map(|a| a.hint(voice.gender, Some(&voice.description)));
            let hits = matching::hits(profile, hint.as_deref().unwrap_or(&voice.description));
            let named = !voice.name.is_empty() && profile.contains(&voice.name);
            if !named && hits == 0 && gender.is_none() {
                return None;
            }
            Some(((fit, !named), Reverse(hits), voice))
        })
        .collect::<Vec<_>>();
    ranked.sort_by_key(|(other, hits, _)| (*other, *hits));
    ranked
        .into_iter()
        .take(3)
        .map(|(_, _, v)| v.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn similar_voices_fill_spare_slots_without_crossing_a_priority_boundary() {
        let ranked = [(0, 0), (1, 1), (1, 2), (1, 3), (1, 4), (2, 5)];
        let group = |i| [Some(1), Some(1), Some(2), Some(2), None, Some(3)][i];
        assert_eq!(diverse(&ranked, 3, group), [0, 2, 4]);
        assert_eq!(diverse(&ranked, 5, group), [0, 2, 4, 1, 3]);
        assert_eq!(diverse(&ranked, 6, |_| None::<u8>), [0, 1, 2, 3, 4, 5]);
    }

    fn with_copies() -> StoredCastingInput {
        let mut input = super::super::draft::tests::input();
        let mut voice = input.catalog.library[0].clone();
        input.catalog.library = ["a", "a", "a", "b", "c", "d", "e"]
            .into_iter()
            .enumerate()
            .map(|(i, key)| {
                voice.id = format!("voice-{i}");
                voice.name = format!("试样{i}");
                voice.fingerprint = Some(key.repeat(64));
                voice.clone()
            })
            .collect();
        input.bindings[0] = BindingSnapshot::freeze(
            &BindingTarget::Narrator,
            &VoiceRef::Library {
                id: "voice-a".into(),
            },
            Some("a".repeat(64)),
            &input.catalog,
        );
        input
    }

    #[test]
    fn aliases_do_not_fill_the_shortlist_or_hide_another_targets_reservation() {
        let mut input = with_copies();
        let hero = |v: &StoredCastingInput| rank(v)["character:hero"].library.clone();
        assert_eq!(hero(&input), [3, 4, 5, 6]);
        assert_eq!(rank(&input)["narrator"].library, [0, 3, 4, 5]);
        input.instructions = "让试样2读这句".into();
        assert_eq!(hero(&input), [2, 3, 4, 5]);
        input.instructions.clear();
        input.bindings[0] = BindingSnapshot::freeze(
            &BindingTarget::Narrator,
            &VoiceRef::Library {
                id: "voice-1".into(),
            },
            None,
            &input.catalog,
        );
        assert_eq!(hero(&input), [3, 4, 5, 6]);
    }

    #[test]
    fn a_reference_replacement_invalidates_the_frozen_catalog() {
        let mut input = with_copies();
        let before = input.catalog.digest();
        input.catalog.library.reverse();
        assert_eq!(input.catalog.digest(), before);
        input.catalog.library[0].fingerprint = Some("f".repeat(64));
        assert_ne!(input.catalog.digest(), before);
    }

    #[test]
    fn recording_identity_survives_freezing_but_never_reaches_the_model() {
        let mut input = with_copies();
        input.bindings[0].fingerprint = Some("f".repeat(64));
        let stored = serde_json::to_vec(&input).unwrap();
        let loaded: StoredCastingInput = serde_json::from_slice(&stored).unwrap();
        assert_eq!(loaded, input);
        let payload = super::super::draft::Draft::new(loaded).payload();
        assert_eq!(payload["catalog"]["library"].as_array().unwrap().len(), 7);
        assert_eq!(payload["currentBindings"][0]["voiceKey"], "library:voice-a");
        let text = payload.to_string();
        assert!(!text.contains("fingerprint"));
        assert!(!text.contains(&"a".repeat(64)));
        assert!(!text.contains(&"f".repeat(64)));
    }
    #[test]
    fn pitch_breaks_ties_locally_without_rebinding_or_disclosing_analysis() {
        let mut input = super::super::draft::tests::input();
        input.instructions.clear();
        input.profiles.push(ProfileSnapshot {
            target_key: "character:hero".into(),
            text: "高音".into(),
            traits: Default::default(),
        });
        let mut other = input.catalog.library[0].clone();
        other.id = "another".into();
        other.name = "乙".into();
        other.fingerprint = Some("c".repeat(64));
        input.catalog.library.push(other);
        input.bindings.clear();
        assert_eq!(rank(&input)["character:hero"].library, [0, 1]);
        let original = input.catalog.digest();
        input.catalog.library[1].recording_hint = Some("录音分析：高音 276 Hz".into());
        assert_eq!(input.catalog.digest(), original);
        assert_eq!(rank(&input)["character:hero"].library, [1, 0]);
        assert!(
            !super::super::draft::Draft::new(input)
                .payload()
                .to_string()
                .contains("276 Hz")
        );
    }

    #[test]
    fn explicit_name_does_not_put_conflicting_age_back_on_shortlist() {
        let mut input = super::super::draft::tests::input();
        input.instructions = input.catalog.library[0].name.clone();
        input.profiles.push(ProfileSnapshot {
            target_key: "character:hero".into(),
            traits: crate::voice_binding::age::Traits {
                voice_age: Some(crate::voice_binding::age::VoiceAge::Teen),
                actual_age: Some(18),
                ..Default::default()
            },
            text: "老成".into(),
        });
        assert!(rank(&input)["character:hero"].library.is_empty());
        input.catalog.library[0].description = Some("普通话，青年男声".into());
        assert_eq!(rank(&input)["character:hero"].library, vec![0]);
    }
    #[test]
    fn verified_library_hints_filter_conflicts_without_guessing_from_free_text() {
        use VoiceGender::{Female, Male};
        let mut input = super::super::draft::tests::input();
        input.profiles.push(ProfileSnapshot {
            traits: Default::default(),
            target_key: "character:hero".into(),
            text: "青年清朗，利落".into(),
        });
        let voice = |name: &str, gender, narrator, description: &str| CatalogVoice {
            recording_hint: None,
            fingerprint: None,
            id: format!("id-{name}"),
            name: name.into(),
            description: Some(description.into()),
            gender,
            narrator,
        };
        input.catalog.library = vec![
            voice("甲", Some(Female), Some(false), "青年清朗利落"),
            voice("乙", None, None, "青年男声，清朗利落"),
            voice("丙", Some(Male), Some(true), "成熟低沉"),
            voice("丁", Some(Male), Some(false), "青年清朗利落"),
            voice("戊", Some(Male), None, "青年"),
        ];
        let result = rank(&input);
        assert_eq!(result["character:hero"].library, [3, 4, 2, 1]);
        assert_eq!(result["narrator"].library[0], 2);
        input.instructions = "指定甲".into();
        assert_eq!(rank(&input)["character:hero"].library, [0, 3, 4, 2]);
    }

    fn preset(backend: &str, model: &str, id: &str) -> PresetCatalogEntry {
        PresetCatalogEntry {
            backend: backend.into(),
            model: model.into(),
            voice: id.into(),
            name: id.into(),
            ready: Some(true),
            description: None,
        }
    }

    #[test]
    fn real_preset_ties_spread_out_but_honor_match_and_explicit_choice() {
        let mut input = super::super::draft::tests::input();
        input.instructions.clear();
        input.profiles.clear();
        input.catalog.presets = ["zm_020", "zm_041", "zm_009"]
            .map(|id| preset("kokoro", "1.1-zh-g2pw", id))
            .into();
        let order = |input: &StoredCastingInput| rank(input)["character:hero"].presets.clone();
        assert_eq!(order(&input), [0, 1, 2]);
        input
            .catalog
            .describe_presets("kokoro", "1.1-zh-g2pw", tags::KOKORO_REVISION);
        assert_eq!(order(&input), [0, 2, 1]);
        input.profiles.push(ProfileSnapshot {
            traits: Default::default(),
            target_key: "character:hero".into(),
            text: "明亮的低音".into(),
        });
        assert_eq!(order(&input)[0], 2);
        input.instructions = "指定 zm_041".into();
        assert_eq!(order(&input)[0], 1);
    }

    #[test]
    fn identical_summaries_do_not_fill_the_list_without_acoustic_groups() {
        let mut input = super::super::draft::tests::input();
        input.instructions.clear();
        input.profiles.clear();
        input.characters[0].voice_gender = None;
        input.catalog.presets = ["zf_002", "zf_004", "zf_001"]
            .map(|id| preset("kokoro", "1.1-zh-g2pw", id))
            .into();
        input
            .catalog
            .describe_presets("kokoro", "1.1-zh-g2pw", tags::KOKORO_REVISION);
        assert_eq!(rank(&input)["character:hero"].presets, [0, 2, 1]);
        input.catalog.presets[0].description = Some("其他版本的描述".into());
        assert_eq!(rank(&input)["character:hero"].presets, [0, 1, 2]);
    }

    #[test]
    fn mandarin_profile_surfaces_matching_qwen_among_other_ready_presets() {
        let mut input = super::super::draft::tests::input();
        input.instructions.clear();
        input.profiles.push(ProfileSnapshot {
            traits: Default::default(),
            target_key: "character:hero".into(),
            text: "成熟低沉的普通话男声".into(),
        });
        input.catalog.presets = vec![
            preset("kokoro", "1.1-zh-g2pw", "zm_009"),
            preset("moss", "nano-candle", "Weiguo"),
            preset("qwen", tags::QWEN_MODEL, "ryan"),
            preset("qwen", tags::QWEN_MODEL, "serena"),
            preset("qwen", tags::QWEN_MODEL, "uncle_fu"),
        ];
        input
            .catalog
            .describe_presets("qwen", tags::QWEN_MODEL, tags::QWEN_REVISION);
        let hero = &rank(&input)["character:hero"].presets;
        assert_eq!(hero.first(), Some(&4));
        assert!(!hero.contains(&3));
        input.instructions = "指定 zm_009".into();
        assert_eq!(rank(&input)["character:hero"].presets[0], 0);
    }

    #[test]
    fn new_roles_use_all_verified_profiles_without_exposing_generation_inputs() {
        let mut input = super::super::draft::tests::input();
        use VoiceGender::{Female, Male};
        let cases = [
            (
                "qwen",
                tags::QWEN_MODEL,
                "uncle_fu",
                Male,
                "成熟低沉的普通话男声",
            ),
            (
                "qwen",
                tags::QWEN_MODEL,
                "serena",
                Female,
                "温暖轻柔的普通话青年女声",
            ),
            (
                "qwen",
                tags::QWEN_MODEL,
                "vivian",
                Female,
                "明亮有棱角的青年女声",
            ),
            (
                "voxcpm",
                "2b-q8_0",
                "cg-v1-m-clear",
                Male,
                "清朗阳光的青年男声",
            ),
            ("voxcpm", "2b-q8_0", "cg-v1-m-rough", Male, "声音沙哑的老者"),
            (
                "voxcpm",
                "2b-q8_0",
                "cg-v1-m-deep",
                Male,
                "中年男声，低沉浑厚",
            ),
            ("voxcpm", "2b-q8_0", "cg-v1-m-brisk", Male, "爽朗利落的男声"),
            (
                "voxcpm",
                "2b-q8_0",
                "cg-v1-f-bright",
                Female,
                "明快轻快女声",
            ),
            (
                "voxcpm",
                "2b-q8_0",
                "cg-v1-f-low",
                Female,
                "成熟女声，声音沉静有磁性，吐字清晰",
            ),
            ("voxcpm", "2b-q8_0", "cg-v1-f-warm", Female, "温柔清澈女声"),
            (
                "voxcpm",
                "2b-q8_0",
                "cg-v1-f-rich",
                Female,
                "慈祥老年女声，声音醇厚",
            ),
        ];
        input.catalog.presets = cases
            .iter()
            .map(|&(backend, model, id, _, _)| preset(backend, model, id))
            .collect();
        let identity = input.catalog.digest();
        input
            .catalog
            .describe_presets("qwen", tags::QWEN_MODEL, tags::QWEN_REVISION);
        input
            .catalog
            .describe_presets("voxcpm", "2b-q8_0", tags::VOXCPM_Q8_REVISION);
        assert_ne!(input.catalog.digest(), identity);
        for (_, _, expected, value, text) in cases {
            input.characters[0].voice_gender = Some(EffectiveGender {
                value,
                source: VoiceGenderSource::Human,
            });
            input.profiles = vec![ProfileSnapshot {
                traits: Default::default(),
                target_key: "character:hero".into(),
                text: text.into(),
            }];
            let first = rank(&input)["character:hero"].presets[0];
            assert_eq!(input.catalog.presets[first].voice, expected, "{text}");
        }
        let payload = super::super::draft::Draft::new(input.clone()).payload();
        assert!(
            payload["catalog"]["presets"]
                .as_array()
                .unwrap()
                .iter()
                .all(|p| p["description"].is_string())
        );
        assert!(!payload.to_string().contains("语速适中"));
        input
            .catalog
            .describe_presets("voxcpm", "2b-q8_0", "unknown");
        assert!(
            input
                .catalog
                .presets
                .iter()
                .filter(|p| p.backend == "voxcpm")
                .all(|p| p.description.is_none())
        );
        assert_ne!(input.catalog.digest(), identity);
    }

    #[test]
    fn preserves_requested_and_ranks_frozen_profiles_without_new_references() {
        let mut input = super::super::draft::tests::input();
        input.profiles.push(ProfileSnapshot {
            traits: Default::default(),
            target_key: "character:hero".into(),
            text: "成熟低沉".into(),
        });
        let entry = input.catalog.presets[0].clone();
        input.catalog.presets = (0..10)
            .map(|i| PresetCatalogEntry {
                voice: format!("v-{i}"),
                ready: Some(i != 7),
                description: Some(if i >= 7 { "成熟低沉" } else { "明亮" }.into()),
                ..entry.clone()
            })
            .collect();
        input.instructions = "指定 v-9".into();
        let result = rank(&input);
        let hero = &result["character:hero"];
        assert_eq!(hero.presets, [9, 8, 0, 1, 2, 3]);
        assert_eq!(hero.library, [0]);
        assert!(result.contains_key("narrator"));
    }

    #[test]
    fn separates_missing_official_matches_from_local_bindings() {
        let voice = |id: &str, tags: &str| OfficialVoice {
            id: id.into(),
            name: id.into(),
            group: "young-f".into(),
            gender: Some(VoiceGender::Female),
            analysis: None,
            description: tags.into(),
            terms: "test".into(),
            attribution: "fixture".into(),
            models: vec!["qwen/base".into()],
            preview_model: "qwen/base".into(),
            bytes: 64,
            installed: false,
            local_id: None,
        };
        let mut voices = vec![
            voice("已装", "女 · 青年 · 明亮"),
            voice("不符", "男 · 青年 · 明亮"),
            voice("旁白", "女 · 青年 · 明亮"),
            voice("甲", "女 · 成熟"),
            voice("乙", "女 · 青年"),
            voice("丙", "女 · 青年 · 明亮"),
            voice("丁", "女 · 成熟"),
        ];
        voices[0].installed = true;
        voices[1].gender = Some(VoiceGender::Male);
        voices[2].group = "narrator".into();
        let target = BindingTarget::Character {
            character_id: "hero".into(),
        };
        let matches = missing(
            &voices,
            &target,
            "明亮青年，指定丁",
            Some(VoiceGender::Female),
            Default::default(),
        );
        assert_eq!(
            matches.iter().map(|v| v.id.as_str()).collect::<Vec<_>>(),
            ["丁", "丙", "乙"]
        );
        assert!(missing(&voices, &target, "", None, Default::default()).is_empty());
        let frozen = super::super::draft::tests::input();
        let view = crate::voice_binding::CatalogView::from_snapshot(&frozen.catalog);
        for item in matches {
            assert_eq!(
                view.evaluate(&VoiceRef::Library { id: item.id }),
                crate::voice_binding::VoiceValidity::LibraryMissing
            );
        }
    }
}
