//! A lazy CPU classifier. Concurrent attribution and synthesis share weights per Hub.
//! The last owner releases them, including after cancellation or a failed load.
use super::{Classifier, available, load_classifier};
use crate::engine::{
    EngineState,
    resources::{ModelGate, ModelUse},
};
use castglean_emotion::{Error, Input, MAX_BATCH, Prediction};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak},
};

#[derive(Default)]
pub(crate) struct EmotionPool(Mutex<HashMap<PathBuf, Weak<EmotionSession>>>, ModelGate);

pub(crate) struct EmotionSession {
    cache: PathBuf,
    model: OnceLock<Option<Box<Classifier>>>,
    _usage: ModelUse,
}

impl EngineState {
    /// Metadata check only. Call on the blocking pool, outside the job transaction.
    pub(crate) fn analysis_session(&self) -> Option<Arc<EmotionSession>> {
        let cache = self.download_config().ok()?.cache_dir;
        if !available(&cache) {
            return None;
        }
        self.emotion_pool.session(&cache)
    }
}

impl EmotionPool {
    pub(crate) fn with_gate(gate: ModelGate) -> Self {
        Self(Default::default(), gate)
    }

    pub(crate) fn session(&self, cache: &Path) -> Option<Arc<EmotionSession>> {
        let mut sessions = self.0.lock().ok()?;
        // An existing job keeps its fallback. A new job can use a repaired snapshot.
        if let Some(active) = sessions.get(cache).and_then(Weak::upgrade)
            && !active.load_failed()
        {
            return Some(active);
        }
        sessions.retain(|_, session| session.strong_count() > 0);
        let session = EmotionSession::leased(cache, self.1.enter().ok()?);
        sessions.insert(cache.to_owned(), Arc::downgrade(&session));
        Some(session)
    }
}

impl EmotionSession {
    #[cfg(test)]
    pub(crate) fn new(cache: &Path) -> Arc<Self> {
        Self::leased(cache, ModelGate::default().enter().unwrap())
    }

    fn leased(cache: &Path, usage: ModelUse) -> Arc<Self> {
        Arc::new(Self {
            cache: cache.to_owned(),
            model: OnceLock::new(),
            _usage: usage,
        })
    }

    /// Limit context before tokenization, even when the prefix contains an entire book.
    pub(crate) fn context(prefix: &str) -> &str {
        const CONTEXT_CHARS: usize = 120;
        let start = prefix
            .char_indices()
            .rev()
            .nth(CONTEXT_CHARS - 1)
            .map_or(0, |(i, _)| i);
        &prefix[start..]
    }

    fn load_failed(&self) -> bool {
        matches!(self.model.get(), Some(None))
    }

    pub(crate) async fn predict(self: &Arc<Self>, prefix: &str, text: &str) -> Option<Prediction> {
        self.predict_batch(&[Input {
            context: prefix,
            text,
        }])
        .await
        .pop()
        .flatten()
    }

    /// One bounded CPU job per batch. Keep output positions even for invalid targets.
    pub(crate) async fn predict_batch(
        self: &Arc<Self>,
        inputs: &[Input<'_>],
    ) -> Vec<Option<Prediction>> {
        let len = inputs.len();
        if self.load_failed() || !(1..=MAX_BATCH).contains(&len) {
            return vec![None; len];
        }
        let session = self.clone();
        let owned: Vec<_> = inputs
            .iter()
            .map(|input| {
                (
                    Self::context(input.context).to_owned(),
                    input.text.to_owned(),
                )
            })
            .collect();
        tokio::task::spawn_blocking(move || {
            let model = session.model.get_or_init(|| {
                let loaded = load_classifier(&session.cache).ok().map(Box::new);
                if loaded.is_none() {
                    tracing::warn!(event = "emotion_model_unavailable");
                }
                loaded
            });
            let mut results = vec![None; len];
            let Some(model) = model else { return results };
            let mut batch: Vec<_> = owned
                .iter()
                .map(|(context, text)| Input { context, text })
                .collect();
            let mut positions: Vec<_> = (0..len).collect();
            while !batch.is_empty() {
                match model.predict_batch(&batch) {
                    Ok(predictions) => {
                        for (index, prediction) in positions.into_iter().zip(predictions) {
                            results[index] = Some(prediction);
                        }
                        break;
                    }
                    Err(Error::Empty(i) | Error::TooLong(i) | Error::Tokenize(i)) => {
                        batch.remove(i);
                        positions.remove(i);
                    }
                    Err(_) => break,
                }
            }
            results
        })
        .await
        .unwrap_or_else(|_| vec![None; len])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_hubs_preserves_live_sessions_and_releases_idle_weights() {
        let pool = EmotionPool::default();
        let first = pool.session(Path::new("hub-a")).unwrap();
        assert!(!Arc::ptr_eq(
            &first,
            &pool.session(Path::new("hub-b")).unwrap()
        ));
        let shared = pool.session(Path::new("hub-a")).unwrap();
        assert!(Arc::ptr_eq(&first, &shared));
        let weak = Arc::downgrade(&first);
        drop((first, shared));
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn removal_waits_for_last_session_owner_and_blocks_new_sessions() {
        let gate = ModelGate::default();
        let pool = EmotionPool::with_gate(gate.clone());
        let cache = Path::new("hub");
        let first = pool.session(cache).unwrap();
        let second = pool.session(cache).unwrap();
        drop(first);
        assert!(gate.remove().is_err());
        drop(second);
        let removal = gate.remove().unwrap();
        assert!(pool.session(cache).is_none());
        drop(removal);
        assert!(pool.session(cache).is_some());
    }

    #[test]
    fn context_preserves_utf8_and_is_bounded() {
        assert_eq!(EmotionSession::context(""), "");
        let end = "雪🌙".repeat(60);
        assert_eq!(EmotionSession::context(&format!("早些时候{end}")), end);
    }

    #[tokio::test]
    async fn missing_snapshot_is_not_downloaded_and_only_a_new_job_can_retry() {
        let root = tempfile::tempdir().unwrap();
        let pool = EmotionPool::default();
        let session = pool.session(root.path()).unwrap();
        assert!(session.predict("", "雨。").await.is_none());
        assert!(session.load_failed());
        let retry = pool.session(root.path()).unwrap();
        assert!(!Arc::ptr_eq(&session, &retry));
        assert!(retry.model.get().is_none());
        assert!(Arc::ptr_eq(&retry, &pool.session(root.path()).unwrap()));
        assert!(session.load_failed());
        assert!(root.path().read_dir().unwrap().next().is_none());
    }
}
