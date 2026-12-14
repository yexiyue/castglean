use crate::Error;

/// Number of emotion labels at the start of [LABELS]. The remaining labels are tones.
pub const EMOTION_COUNT: usize = 28;

/// (label, inclusive threshold) in the pinned model's id2label order.
/// Thresholds come from the model card's PRODUCTION_THRESHOLDS.
pub const LABELS: [(&str, f32); 31] = [
    ("anger", 0.71),
    ("annoyance", 0.66),
    ("disapproval", 0.65),
    ("disgust", 0.75),
    ("fear", 0.73),
    ("nervousness", 0.74),
    ("embarrassment", 0.82),
    ("disappointment", 0.69),
    ("gratitude", 0.75),
    ("joy", 0.59),
    ("amusement", 0.65),
    ("excitement", 0.61),
    ("optimism", 0.73),
    ("pride", 0.73),
    ("relief", 0.75),
    ("admiration", 0.71),
    ("approval", 0.69),
    ("love", 0.77),
    ("caring", 0.73),
    ("desire", 0.78),
    ("neutral", 0.63),
    ("sadness", 0.68),
    ("grief", 0.80),
    ("remorse", 0.81),
    ("surprise", 0.59),
    ("realization", 0.61),
    ("curiosity", 0.78),
    ("confusion", 0.77),
    ("tone_positive", 0.49),
    ("tone_negative", 0.47),
    ("tone_neutral", 0.62),
];

/// Independent sigmoid scores for one target. Scores are not acting intensity.
#[derive(Debug, Clone, PartialEq)]
pub struct Prediction {
    scores: [f32; LABELS.len()],
    tokens: usize,
}

impl Prediction {
    pub(crate) fn new(values: Vec<f32>, tokens: usize) -> Result<Self, Error> {
        if !values.iter().all(|v| (0.0..=1.0).contains(v)) {
            return Err(Error::Output);
        }
        Ok(Self {
            scores: values.try_into().map_err(|_| Error::Output)?,
            tokens,
        })
    }

    /// Scores in [LABELS] order, including those below the thresholds.
    pub fn scores(&self) -> &[f32; LABELS.len()] {
        &self.scores
    }

    /// Number of tokens processed, including special tokens, excluding padding.
    pub fn tokens(&self) -> usize {
        self.tokens
    }

    /// Emotions passing their own thresholds. No match is distinct from neutral.
    pub fn emotions(&self) -> impl Iterator<Item = (&'static str, f32)> + '_ {
        self.selected(0..EMOTION_COUNT)
    }

    /// Positive, negative and neutral tone decisions. Multiple can apply.
    pub fn tones(&self) -> impl Iterator<Item = (&'static str, f32)> + '_ {
        self.selected(EMOTION_COUNT..LABELS.len())
    }

    fn selected(
        &self,
        indices: std::ops::Range<usize>,
    ) -> impl Iterator<Item = (&'static str, f32)> + '_ {
        indices.filter_map(|i| {
            let (name, threshold) = LABELS[i];
            (self.scores[i] >= threshold).then_some((name, self.scores[i]))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_inclusive_decisions() {
        let mut p = Prediction::new(vec![0.0; 31], 4).unwrap();
        assert!(p.emotions().next().is_none());
        p.scores[20] = 0.63;
        p.scores[28] = 0.49;
        p.scores[29] = 0.48;
        assert_eq!(p.emotions().collect::<Vec<_>>(), [("neutral", 0.63)]);
        assert_eq!(
            p.tones().collect::<Vec<_>>(),
            [("tone_positive", 0.49), ("tone_negative", 0.48)]
        );
        assert!(Prediction::new(vec![f32::NAN; 31], 4).is_err());
        assert!(Prediction::new(vec![0.0; 30], 4).is_err());
    }
}
