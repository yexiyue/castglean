//! Shared, deterministic profile hints. Never infer gender from free text.
use crate::voices::analysis::{MATURE_HINT, YOUNG_HINT};
use std::cmp::Reverse;

const TRAITS: &[&str] = &[
    "青年",
    "中年",
    "成熟",
    "老年",
    "低音",
    "中音",
    "高音",
    "低沉",
    "温暖",
    "醇厚",
    "轻柔",
    "明亮",
    "清晰",
    "活泼",
    "磁性",
    "平稳",
    "舒缓",
    "节奏偏快",
    "起伏明显",
    "沉稳",
    "冷静",
    "温厚",
    "温柔",
    "清透",
    "清朗",
    "利落",
    "清甜",
    "亲切",
    "轻快",
    "克制",
    "爽朗",
    "细腻",
    "叙事",
    "纪实",
    "冷淡",
    "阳光",
    "儒雅",
    "慵懒",
    "知性",
    "清冷",
    "干练",
    "威严",
    "沧桑",
    "浑厚",
    "沙哑",
    "端庄",
    "强势",
    "沉静",
    "老者",
    "老妪",
    "喜剧",
    "反派",
    "少年",
    "异域",
    "中低",
    "中高",
    "普通话",
    "北京话",
    "四川话",
    "日语",
    "英语",
    "韩语",
];

fn mentions(text: &str, word: &str) -> bool {
    text.contains(word)
        || match word {
            "沙哑" => ["微哑", "嘶哑", "粗粝"]
                .iter()
                .any(|alias| text.contains(alias)),
            "清冷" => text.contains("清冽"),
            "清朗" => text.contains("清亮"),
            _ => false,
        }
}

pub(super) fn hits(profile: &str, description: &str) -> usize {
    if profile.is_empty() || description.is_empty() {
        return 0;
    }
    TRAITS
        .iter()
        .filter(|&&word| mentions(profile, word) && mentions(description, word))
        .count()
}

// Only break ties between otherwise eligible voices. Purpose is unknown for
// personal voices, so don't treat a missing label as a negative match.
pub(super) fn affinity(
    profile: &str,
    description: Option<&str>,
    narrator: bool,
    intended: Option<bool>,
) -> (Reverse<usize>, bool, bool) {
    let description = description.unwrap_or_default();
    // Direction is weak evidence. Never reward it like an explicit trait.
    let contrary = (profile.contains(YOUNG_HINT) && description.contains(MATURE_HINT))
        || (profile.contains(MATURE_HINT) && description.contains(YOUNG_HINT));
    (
        Reverse(hits(profile, description)),
        intended != Some(narrator),
        contrary,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, BTreeSet};

    #[test]
    fn related_words_count_once_without_assuming_low_pitch_means_magnetic() {
        assert_eq!(hits("沙哑", "微哑、粗粝"), 1);
        assert_eq!(hits("低音，有磁性", "低音"), 1);
        assert_eq!(hits("清冷", "清冽"), 1);
        assert_eq!(hits("清冷", "平静清晰"), 0);
    }

    #[test]
    fn every_planned_voice_trait_is_recognized_once() {
        let plan: BTreeMap<String, String> =
            serde_json::from_str(include_str!("../../../tools/official-voices/plan.json")).unwrap();
        assert_eq!(plan.len(), 32);
        assert_eq!(TRAITS.iter().collect::<BTreeSet<_>>().len(), TRAITS.len());
        for (slot, tone) in plan {
            let profile = format!("希望{tone}，保持{tone}");
            assert_eq!(hits(&profile, &tone), 1, "{slot} {tone}");
        }
        assert_eq!(hits("男声", "男声"), 0);
        assert_eq!(hits("青年，清冷", "青年，知性"), 1);
        assert_eq!(hits("青年，清冷", "青年，清冷"), 2);
    }
}
