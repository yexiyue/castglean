//! Source-backed voice traits and the shared age eligibility policy.
use super::types::VoiceGender;
use crate::chapter_analysis::{ByteRange, SourceBinding};
use crate::voices::analysis::{MATURE_HINT, YOUNG_HINT};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

macro_rules! vocabulary {
    ($name:ident: $($label:ident),+) => {
        #[derive(Debug,Clone,Copy,PartialEq,Eq,Serialize,Deserialize,specta::Type,schemars::JsonSchema)]
        #[serde(rename_all="camelCase")]
        pub(crate) enum $name { $($label),+ }
    }
}
vocabulary!(VoiceAge: Child, Teen, YoungAdult, MiddleAged, Senior);
vocabulary!(VoicePitch: Low, Mid, High);
vocabulary!(VoiceTimbre: Clear, Warm, Deep, Rough, Bright, Soft);
vocabulary!(VoiceDelivery: Calm, Lively, Restrained, Lazy, Stern);

#[derive(
    Debug,
    Default,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Serialize,
    Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Traits {
    pub gender: Option<VoiceGender>,
    pub actual_age: Option<u16>,
    pub voice_age: Option<VoiceAge>,
    pub pitch: Option<VoicePitch>,
    pub timbre: Option<VoiceTimbre>,
    pub delivery: Option<VoiceDelivery>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Fact {
    pub traits: Traits,
    pub range: ByteRange,
}
pub(crate) type Facts = BTreeMap<String, Vec<Fact>>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChapterFacts {
    pub source: SourceBinding,
    pub version_id: String,
    pub facts: Vec<Fact>,
}
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct VoiceEvidence {
    pub chapters: BTreeMap<String, ChapterFacts>,
    pub human_age: Option<VoiceAge>,
}
impl VoiceEvidence {
    pub fn resolve(&self) -> (Traits, Vec<String>) {
        let mut conflicts = Vec::new();
        let mut result = Traits::default();
        macro_rules! resolve {
            ($field:ident) => {{
                let mut values = self
                    .chapters
                    .values()
                    .flat_map(|c| &c.facts)
                    .filter_map(|f| f.traits.$field);
                if let Some(first) = values.next() {
                    if values.any(|v| v != first) {
                        conflicts.push(stringify!($field).to_owned());
                    } else {
                        result.$field = Some(first);
                    }
                }
            }};
        }
        resolve!(gender);
        resolve!(actual_age);
        resolve!(voice_age);
        resolve!(pitch);
        resolve!(timbre);
        resolve!(delivery);
        if self.human_age.is_some() {
            result.voice_age = self.human_age;
        }
        (result, conflicts)
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Fit {
    Exact,
    Adjacent,
    Unknown,
    Conflict,
}

impl VoiceAge {
    fn from_years(years: u16) -> Self {
        match years {
            0..=12 => Self::Child,
            13..=17 => Self::Teen,
            18..=34 => Self::YoungAdult,
            35..=59 => Self::MiddleAged,
            _ => Self::Senior,
        }
    }
    fn label(text: &str) -> Option<Self> {
        use VoiceAge::*;
        // Official references put the age tag between gender and pitch.
        if let Some(age) = text.split('·').nth(1).map(str::trim) {
            match age {
                "成熟" | "中年" => return Some(MiddleAged),
                "青年" => return Some(YoungAdult),
                "老年" | "老者" | "老妪" => return Some(Senior),
                "少年" | "少女" => return Some(Teen),
                "儿童" => return Some(Child),
                _ => {}
            }
        }
        let mut labels = [
            (Child, "儿童"),
            (Child, "童声"),
            (Teen, "少年"),
            (Teen, "少女"),
            (YoungAdult, "青年"),
            (MiddleAged, "中年"),
            (MiddleAged, "成熟男声"),
            (MiddleAged, "成熟女声"),
            (Senior, "老年"),
        ]
        .into_iter()
        .filter_map(|(age, s)| text.contains(s).then_some(age));
        let first = labels.next()?;
        labels.all(|v| v == first).then_some(first)
    }
}
fn spoken_number(text: &str) -> Option<u32> {
    let mut sum = 0u32;
    let mut value = 0u32;
    for ch in text.chars() {
        let unit = match ch {
            '十' => 10,
            '百' => 100,
            '千' => 1000,
            '万' => 10000,
            _ => 0,
        };
        if unit != 0 {
            if unit == 10000 {
                sum = sum.checked_add(value)?.checked_mul(unit)?;
            } else {
                sum = sum.checked_add(value.max(1).checked_mul(unit)?)?;
            }
            value = 0;
        } else {
            let digit = match ch {
                '０'..='９' => ch as u32 - '０' as u32,
                '〇' => 0,
                '两' => 2,
                _ => ch.to_digit(10).or_else(|| {
                    "零一二三四五六七八九"
                        .chars()
                        .position(|c| c == ch)
                        .map(|n| n as u32)
                })?,
            };
            value = value.checked_mul(10)?.checked_add(digit)?;
        }
    }
    sum.checked_add(value)
}

impl Traits {
    /// Guard explicit years against a mismatched or invented source number.
    /// Identity and meaning still require attribution review.
    pub(crate) fn supported_by(self, text: &str) -> bool {
        if let Some(age) = self.voice_age {
            let markers: &[&str] = match age {
                VoiceAge::Child => &["儿童", "孩童", "童声", "稚嫩", "孩子"],
                VoiceAge::Teen => &["少年", "少女", "青涩", "青春期"],
                VoiceAge::YoungAdult => &["青年", "年轻", "年轻人"],
                VoiceAge::MiddleAged => &["中年", "成熟"],
                VoiceAge::Senior => &["老人", "老年", "年迈", "苍老", "老者", "老妪"],
            };
            let evidence = text.replace("少年老成", "");
            if !markers.iter().any(|word| evidence.contains(word))
                || !["声", "听", "嗓", "说话", "语调", "口吻"]
                    .iter()
                    .any(|word| evidence.contains(word))
            {
                return false;
            }
        }
        let Some(years) = self.actual_age else {
            return true;
        };
        text.match_indices(['岁', '歲']).any(|(end, _)| {
            let number = text[..end]
                .trim_end()
                .rsplit(|c: char| {
                    !c.is_ascii_digit()
                        && !('０'..='９').contains(&c)
                        && !"〇零一二两三四五六七八九十百千万".contains(c)
                })
                .next()
                .unwrap_or_default();
            !number.is_empty() && spoken_number(number) == Some(u32::from(years))
        })
    }
    pub(super) fn target_age(self) -> Option<VoiceAge> {
        self.voice_age
            .or_else(|| self.actual_age.map(VoiceAge::from_years))
    }
    pub(super) fn fit(self, description: Option<&str>) -> Fit {
        let Some(target) = self.target_age() else {
            return Fit::Exact;
        };
        let Some(candidate) = description.and_then(VoiceAge::label) else {
            return Fit::Unknown;
        };
        if target == candidate {
            return Fit::Exact;
        }
        // A teen request can use a young adult when no teen is available,
        // even if the character's chronological age is very different.
        if target == VoiceAge::Teen && candidate == VoiceAge::YoungAdult {
            return Fit::Adjacent;
        }
        if self.voice_age.is_none()
            && self.actual_age.is_some_and(|years| {
                [years.saturating_sub(2), years.saturating_add(2)]
                    .into_iter()
                    .any(|y| VoiceAge::from_years(y) == candidate)
            })
        {
            Fit::Adjacent
        } else {
            Fit::Conflict
        }
    }
    pub(super) fn keywords(self) -> String {
        use VoiceDelivery::*;
        use VoicePitch::*;
        use VoiceTimbre::*;
        [
            self.target_age().and_then(|a| match a {
                VoiceAge::Teen | VoiceAge::YoungAdult => Some(YOUNG_HINT),
                VoiceAge::MiddleAged => Some(MATURE_HINT),
                _ => None,
            }),
            self.pitch.map(|p| match p {
                Low => "低音，低沉",
                Mid => "中音",
                High => "高音",
            }),
            self.timbre.map(|t| match t {
                Clear => "清朗",
                Warm => "温暖",
                Deep => "低沉",
                Rough => "沙哑",
                Bright => "明亮",
                Soft => "温柔",
            }),
            self.delivery.map(|d| match d {
                Calm => "沉稳",
                Lively => "活泼",
                Restrained => "克制",
                Lazy => "慵懒",
                Stern => "威严",
            }),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("，")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn comparison_only_breaks_ties_for_eligible_voices() {
        let teen = Traits {
            actual_age: Some(18),
            ..Default::default()
        };
        for hint in ["声线偏年轻", "声线偏老练"] {
            assert_eq!(teen.fit(Some(hint)), Fit::Unknown);
            assert_eq!(teen.fit(Some(&format!("中年男声，{hint}"))), Fit::Conflict);
        }
        let affinity = |text| {
            crate::voice_binding::matching::affinity(
                &teen.keywords(),
                Some(text),
                false,
                Some(false),
            )
        };
        assert_eq!(affinity("声线偏年轻"), affinity("无明显倾向"));
        assert!(affinity("无明显倾向") < affinity("声线偏老练"));
        let profile = format!("低音 {}", teen.keywords());
        let rank = |text| {
            crate::voice_binding::matching::affinity(&profile, Some(text), false, Some(false))
        };
        assert!(rank("低音，声线偏老练") < rank("高音，声线偏年轻"));
    }
    #[test]
    fn complementary_chapters_and_disputes_resolve_per_field() {
        let mut evidence = VoiceEvidence::default();
        for (id, age, delivery) in [("a", 18, None), ("b", 42, Some(VoiceDelivery::Calm))] {
            evidence.chapters.insert(
                id.into(),
                ChapterFacts {
                    source: SourceBinding {
                        project_id: "book".into(),
                        chapter_id: id.into(),
                        source_id: "s".into(),
                        sha256: "hash".into(),
                        start: 0,
                        end: 3,
                    },
                    version_id: id.into(),
                    facts: vec![Fact {
                        traits: Traits {
                            actual_age: Some(age),
                            delivery,
                            ..Default::default()
                        },
                        range: ByteRange { start: 0, end: 3 },
                    }],
                },
            );
        }
        let (traits, conflicts) = evidence.resolve();
        assert_eq!(traits.actual_age, None);
        assert_eq!(traits.delivery, Some(VoiceDelivery::Calm));
        assert_eq!(conflicts, ["actual_age"]);
        evidence.human_age = Some(VoiceAge::Teen);
        assert_eq!(evidence.resolve().0.target_age(), Some(VoiceAge::Teen));
        evidence.chapters.remove("b");
        evidence.human_age = None;
        let (traits, conflicts) = evidence.resolve();
        assert!(conflicts.is_empty());
        assert_eq!(traits.target_age(), Some(VoiceAge::YoungAdult));
    }
    #[test]
    fn years_and_heard_age_are_independent() {
        use VoiceAge::*;
        for (years, band) in [
            (0, Child),
            (12, Child),
            (13, Teen),
            (17, Teen),
            (18, YoungAdult),
            (34, YoungAdult),
            (35, MiddleAged),
            (59, MiddleAged),
            (60, Senior),
        ] {
            assert_eq!(VoiceAge::from_years(years), band);
        }
        let role = Traits {
            actual_age: Some(18),
            delivery: Some(VoiceDelivery::Calm),
            ..Default::default()
        };
        for text in ["刚满十八岁", "年仅18岁", "１８ 岁"] {
            assert!(role.supported_by(text));
        }
        for text in ["少年老成", "十八名弟子", "一百一十八岁", "38岁"] {
            assert!(!role.supported_by(text));
        }
        assert_eq!(role.fit(Some("沉稳，中年男声")), Fit::Conflict);
        assert_eq!(role.fit(Some("成熟男声，低沉醇厚")), Fit::Conflict);
        assert_eq!(role.fit(Some("青年男声")), Fit::Exact);
        assert_eq!(role.fit(Some("少年男声")), Fit::Adjacent);
        assert_eq!(role.fit(Some("男声 · 成熟 · 中低 · 沉稳")), Fit::Conflict);
        assert_eq!(role.fit(Some("沉稳")), Fit::Unknown);
        assert_eq!(Traits::default().fit(Some("中年")), Fit::Exact);
        let fantasy = Traits {
            voice_age: Some(Teen),
            actual_age: Some(100),
            ..role
        };
        assert!(fantasy.supported_by("百岁老者，声音却如少年。"));
        assert!(!fantasy.supported_by("百岁老者是个掌门。"));
        assert!(!fantasy.supported_by("百岁老者少年老成，沉声说道。"));
        assert_eq!(fantasy.fit(Some("少年")), Fit::Exact);
        assert_eq!(fantasy.fit(Some("青年")), Fit::Adjacent);
        assert_eq!(fantasy.fit(Some("中年")), Fit::Conflict);
        assert_eq!(
            Traits {
                voice_age: Some(Child),
                ..role
            }
            .fit(Some("青年")),
            Fit::Conflict
        );
        assert_eq!(fantasy.fit(Some("老年")), Fit::Conflict);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod audition;
