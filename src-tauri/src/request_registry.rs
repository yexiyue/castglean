//! Cancellation for short-lived IPC requests. Each command family owns its registry.
use std::collections::{HashMap, VecDeque};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct RequestRegistry {
    active: HashMap<Uuid, CancellationToken>,
    early_stops: VecDeque<Uuid>,
}

impl RequestRegistry {
    pub(crate) fn register(&mut self, id: Uuid) -> Option<CancellationToken> {
        if self.active.len() >= 4 || self.active.contains_key(&id) {
            return None;
        }
        let token = CancellationToken::new();
        if let Some(index) = self.early_stops.iter().position(|pending| *pending == id) {
            self.early_stops.remove(index);
            token.cancel();
        }
        self.active.insert(id, token.clone());
        Some(token)
    }

    pub(crate) fn finish(&mut self, id: Uuid) {
        self.active.remove(&id);
    }

    pub(crate) fn stop(&mut self, id: Uuid) {
        if let Some(token) = self.active.get(&id) {
            token.cancel();
        } else if !self.early_stops.contains(&id) {
            // The stop command can reach the host before the matching request.
            if self.early_stops.len() >= 32 {
                self.early_stops.pop_front();
            }
            self.early_stops.push_back(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn early_stop_cancels_only_the_matching_request() {
        let mut registry = RequestRegistry::default();
        let id = Uuid::new_v4();
        registry.stop(id);
        assert!(!registry.register(Uuid::new_v4()).unwrap().is_cancelled());
        assert!(registry.register(id).unwrap().is_cancelled());
        assert!(registry.early_stops.is_empty());
    }
}
