//! Capture OpenAI-compatible reasoning metadata that Rig's model list omits.
use super::types::{LlmError, ReasoningSetting};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

pub(super) const MAX_MODELS: usize = 4096;

#[derive(Clone, Default)]
pub(super) struct Listing(Arc<Mutex<Index>>);

#[derive(Default)]
struct Index {
    seen: usize,
    levels: HashMap<String, Vec<ReasoningSetting>>,
}

impl Listing {
    pub(super) fn capture(&self, body: &[u8]) {
        let Ok(page) = serde_json::from_slice::<Value>(body) else {
            return;
        };
        let Some(entries) = page.get("data").and_then(Value::as_array) else {
            return;
        };
        let Ok(mut index) = self.0.lock() else {
            // finish reports a poisoned collector to the caller.
            return;
        };
        for entry in entries {
            if index.seen == MAX_MODELS {
                break;
            }
            let Some(id) = entry
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| id.len() <= 1024)
            else {
                continue;
            };
            let Some(levels) = entry.get("reasoning_levels").and_then(Value::as_array) else {
                continue;
            };
            // Duplicates consume the page budget, and the first declaration wins.
            index.seen += 1;
            index
                .levels
                .entry(id.to_owned())
                .or_insert_with(|| settings(levels));
        }
    }

    pub(super) fn finish(self) -> Result<HashMap<String, Vec<ReasoningSetting>>, LlmError> {
        let mut index = self.0.lock().map_err(|_| LlmError::ReadFailed)?;
        Ok(std::mem::take(&mut index.levels))
    }
}

fn settings(levels: &[Value]) -> Vec<ReasoningSetting> {
    let mut result = Vec::new();
    let known = levels.iter().filter_map(|level| match level.as_str()? {
        "none" => Some(Some(ReasoningSetting::Off)),
        "minimal" => Some(Some(ReasoningSetting::Minimal)),
        "low" => Some(Some(ReasoningSetting::Low)),
        "medium" => Some(Some(ReasoningSetting::Medium)),
        "high" => Some(Some(ReasoningSetting::High)),
        "xhigh" => Some(Some(ReasoningSetting::Xhigh)),
        "max" => Some(Some(ReasoningSetting::Max)),
        // Recognized on the wire, but the app cannot select it.
        "ultra" => Some(None),
        _ => None,
    });
    for level in known.take(16).flatten() {
        if !result.contains(&level) {
            result.push(level);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use ReasoningSetting::{High, Low};

    #[test]
    fn captures_the_first_declaration_across_pages_and_preserves_order() {
        let listing = Listing::default();
        listing.capture(br#"{"data":[{"id":"m"},{"id":"n","reasoning_levels":["ultra"]}]}"#);
        listing.capture(br#"{"data":[{"id":"m","reasoning_levels":["bad","high","low","high"]},{"id":"n","reasoning_levels":["low"]}]}"#);
        listing.capture(br#"{"data":[{"id":"m","reasoning_levels":["max"]}]}"#);
        let levels = listing.finish().unwrap();
        assert_eq!(levels["m"], [High, Low]);
        assert!(levels["n"].is_empty());
    }

    #[test]
    fn duplicates_count_toward_both_limits() {
        let listing = Listing::default();
        let mut levels = vec!["high"; 15];
        levels.extend(["ultra", "low"]);
        let first = serde_json::json!({"id":"m","reasoning_levels":levels});
        let body = serde_json::json!({"data":vec![first; MAX_MODELS]});
        listing.capture(&serde_json::to_vec(&body).unwrap());
        listing.capture(br#"{"data":[{"id":"late","reasoning_levels":["low"]}]}"#);
        let levels = listing.finish().unwrap();
        assert_eq!(levels["m"], [High]);
        assert!(!levels.contains_key("late"));
    }
}
