//! Host acceptance and idle retention. The SDK owns signal processing.
pub(super) const INVALID_OUTPUT: &str = "dialogue_invalid_output";

pub(super) fn validate_output(samples: Vec<f32>, frames: usize) -> Result<Vec<f32>, &'static str> {
    if samples.len() != frames || samples.is_empty() || samples.iter().any(|v| !v.is_finite()) {
        return Err(INVALID_OUTPUT);
    }
    // Leave clipping intact for the studio's quality check. A silent stereo
    // downmix cannot become an adopted dialogue candidate.
    if samples.iter().all(|v| *v == 0.) {
        return Err("dialogue_silent");
    }
    Ok(samples)
}

// Reserve 1 GiB of headroom after a chunked CPU pass. Unknown pressure
// (including a macOS warning) also disables idle retention.
pub(super) fn can_retain(available: Option<u64>) -> bool {
    available.is_some_and(|bytes| bytes >= 1 << 30)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_finite_aligned_audible_candidates_survive() {
        for output in [
            vec![],
            vec![0.5],
            vec![f32::NAN, 1.0],
            vec![1.0, f32::INFINITY],
        ] {
            assert_eq!(validate_output(output, 2), Err("dialogue_invalid_output"));
        }
        assert_eq!(validate_output(vec![0., -0.], 2), Err("dialogue_silent"));
        assert_eq!(validate_output(vec![1.2, -0.5], 2), Ok(vec![1.2, -0.5]));
    }

    #[test]
    fn pressure_or_unknown_memory_discards_idle_weights() {
        assert!(!can_retain(None));
        assert!(!can_retain(Some(512 << 20)));
        assert!(can_retain(Some(2 << 30)));
    }
}
