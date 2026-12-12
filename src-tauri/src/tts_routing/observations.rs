//! 按实际音色查找质量证据。质量和冷、热耗时分别计量。
use super::{Language, Purpose, Rating, store::statement};
use crate::{chapter_audio::plan::SynthesisDevice, engine::ModelEntry, voice_binding::VoiceRef};
use sea_orm::{ConnectionTrait, FromQueryResult};
use std::collections::HashMap;

#[derive(Default)]
pub(crate) struct Observations {
    feedback: HashMap<String, Vec<Feedback>>,
    timing: Vec<Timing>,
}

struct Feedback {
    project: String,
    target: String,
    backend: String,
    model: String,
    revision: String,
    vote: i32,
    fit_only: bool,
}

#[derive(FromQueryResult)]
struct FeedbackRow {
    project_id: String,
    target: String,
    backend: String,
    model: String,
    revision: String,
    voice: String,
    rating: Option<String>,
    comparison: i32,
    adopted: bool,
}

#[derive(FromQueryResult)]
struct Timing {
    backend: String,
    model: String,
    revision: String,
    device: String,
    cold: bool,
    first_ms: Option<f64>,
    rtf: f64,
}

impl Observations {
    pub(crate) async fn load(
        db: &impl ConnectionTrait,
        language: Language,
    ) -> Result<Self, sea_orm::DbErr> {
        let mut feedback: HashMap<String, Vec<Feedback>> = HashMap::new();
        let rows = FeedbackRow::find_by_statement(statement(
            "SELECT project_id, target, backend, model, revision, voice, rating, comparison, adopted
             FROM tts_feedback WHERE language = ? OR language = 'unknown'",
            [language.key().into()],
        )).all(db).await?;
        for row in rows {
            let signals = Signals {
                rating: row.rating.as_deref().and_then(Rating::parse),
                comparison: row.comparison,
                adopted: row.adopted,
            };
            let vote = signals.vote();
            if vote == 0 {
                continue;
            }
            feedback.entry(row.voice).or_default().push(Feedback {
                project: row.project_id,
                target: row.target,
                backend: row.backend,
                model: row.model,
                revision: row.revision,
                vote,
                fit_only: signals.fit_only(),
            });
        }
        let timing = Timing::find_by_statement(statement(
            "SELECT backend, model, revision, device, cold, first_ms, rtf FROM tts_timing
             WHERE preview = 0 AND samples >= 2",
            [],
        ))
        .all(db)
        .await?;
        Ok(Self { feedback, timing })
    }

    pub(crate) fn quality(
        &self,
        project: &str,
        target: &str,
        voice: &VoiceRef,
        revision: &str,
    ) -> f64 {
        let VoiceRef::Preset {
            backend,
            model,
            voice,
        } = voice
        else {
            return 0.0;
        };
        let mut positive = 0.0;
        let mut negative = 0.0;
        let kind = target.split(':').next();
        let Some(feedback) = self.feedback.get(voice) else {
            return 0.0;
        };
        for item in feedback {
            if item.backend != *backend
                || item.model != *model
                || item.revision != revision
                || item.target.split(':').next() != kind
            {
                continue;
            }
            let exact = item.project == project && item.target == target;
            if item.fit_only && !exact {
                continue;
            }
            let scale = if exact {
                1.0
            } else if item.project == project {
                0.35
            } else {
                0.15
            };
            positive += f64::from(item.vote.max(0)) * scale;
            negative += f64::from((-item.vote).max(0)) * scale;
        }
        (positive - negative) / (8.0 + positive + negative)
    }

    pub(crate) fn speed(
        &self,
        entry: &ModelEntry,
        revision: &str,
        device: SynthesisDevice,
        purpose: Purpose,
    ) -> Option<f64> {
        let rows = self.timing.iter().filter(|item| {
            item.backend == entry.backend
                && item.model == entry.model
                && item.revision == revision
                && item.device == device.as_str()
        });
        match purpose {
            Purpose::Listening => rows.filter(|item| item.cold).find_map(|item| item.first_ms),
            Purpose::Production => rows
                .filter(|item| !item.cold)
                .map(|item| item.rtf)
                .min_by(f64::total_cmp),
        }
    }
}

/// The strongest signal of an artifact wins. A voice-fit rating alone is
/// specific to this character and must not affect the same voice elsewhere.
struct Signals {
    rating: Option<Rating>,
    comparison: i32,
    adopted: bool,
}

impl Signals {
    fn vote(&self) -> i32 {
        if self.adopted {
            4
        } else if self.comparison != 0 {
            3 * self.comparison
        } else {
            match self.rating {
                Some(Rating::Like) => 2,
                Some(Rating::Dislike | Rating::VoiceFit | Rating::Pronunciation) => -2,
                Some(Rating::TooSlow) | None => 0,
            }
        }
    }

    fn fit_only(&self) -> bool {
        !self.adopted && self.comparison == 0 && self.rating == Some(Rating::VoiceFit)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engine::ResourceState, tts_routing::test_support::model};

    #[test]
    fn a_quality_dimension_uses_the_strongest_signal() {
        let evidence = |rating, comparison, adopted| {
            Signals {
                rating,
                comparison,
                adopted,
            }
            .vote()
        };
        assert_eq!(evidence(Some(Rating::Like), -1, true), 4);
        assert_eq!(evidence(Some(Rating::Like), -1, false), -3);
        assert_eq!(evidence(Some(Rating::VoiceFit), 0, false), -2);
        assert_eq!(evidence(Some(Rating::TooSlow), 0, false), 0);
        assert_eq!(evidence(None, 0, false), 0);
    }

    #[test]
    fn voice_feedback_respects_identity_revision_and_character_scope() {
        let voice = |model: &str, voice: &str| VoiceRef::Preset {
            backend: "kokoro".into(),
            model: model.into(),
            voice: voice.into(),
        };
        let mut observations = Observations::default();
        observations.feedback.insert(
            "a".into(),
            vec![Feedback {
                project: "p".into(),
                target: "character:1".into(),
                backend: "kokoro".into(),
                model: "test".into(),
                revision: "r1".into(),
                vote: -2,
                fit_only: true,
            }],
        );
        let score = |project, target, model, name, revision| {
            observations.quality(project, target, &voice(model, name), revision)
        };
        assert_eq!(score("p", "character:1", "test", "a", "r1"), -0.2);
        assert_eq!(score("p", "character:1", "test", "b", "r1"), 0.0);
        assert_eq!(score("p", "character:1", "other", "a", "r1"), 0.0);
        assert_eq!(score("p", "character:1", "test", "a", "r2"), 0.0);
        assert_eq!(score("p", "character:2", "test", "a", "r1"), 0.0);
        assert_eq!(score("q", "character:1", "test", "a", "r1"), 0.0);
    }

    #[test]
    fn listening_and_production_use_separate_timing_observations() {
        let entry = model("kokoro", "test", ResourceState::Ready);
        let timing = |cold, first_ms, rtf| Timing {
            backend: "kokoro".into(),
            model: "test".into(),
            revision: "r".into(),
            device: "cpu".into(),
            cold,
            first_ms,
            rtf,
        };
        let observations = Observations {
            feedback: HashMap::new(),
            timing: vec![timing(true, Some(1200.0), 3.0), timing(false, None, 0.7)],
        };
        assert_eq!(
            observations.speed(&entry, "r", SynthesisDevice::Cpu, Purpose::Listening),
            Some(1200.0)
        );
        assert_eq!(
            observations.speed(&entry, "r", SynthesisDevice::Cpu, Purpose::Production),
            Some(0.7)
        );
        assert_eq!(
            observations.speed(&entry, "changed", SynthesisDevice::Cpu, Purpose::Production),
            None
        );
        assert_eq!(
            observations.speed(&entry, "r", SynthesisDevice::Metal, Purpose::Listening),
            None
        );
    }
}
