//! 应用级的朗读模型偏好：自动选择朗读模型时依次尝试的顺序。
use super::{AppState, AppStateError};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub(crate) struct SpeechModelKey {
    pub(crate) backend: String,
    pub(crate) model: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeechPreferences {
    /// 自动选择朗读模型时优先尝试的模型，按先后排列；为空表示全部沿用系统排序。
    #[serde(default)]
    pub(crate) model_priority: Vec<SpeechModelKey>,
}

impl AppState {
    /// 传入 `None` 只读；传入顺序即保存，空列表表示恢复自动排序。
    pub(crate) fn speech(
        &self,
        order: Option<Vec<SpeechModelKey>>,
    ) -> Result<SpeechPreferences, AppStateError> {
        let mut state = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        let state = state.load(&self.path)?;
        if let Some(order) = order {
            let mut next = state.clone();
            next.speech.model_priority = order;
            crate::atomic_json::save(&self.path, &next, None)
                .map_err(|_| AppStateError::WriteFailed)?;
            *state = next;
        }
        Ok(state.speech.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(backend: &str, model: &str) -> SpeechModelKey {
        SpeechModelKey {
            backend: backend.into(),
            model: model.into(),
        }
    }

    #[test]
    fn the_saved_file_keeps_the_camel_case_field_of_its_neighbours() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        let app = AppState::open(path.clone());
        app.speech(Some(vec![key("moss", "nano-candle")])).unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains(r#""speech":{"modelPriority":["#), "{text}");
        assert!(!text.contains("model_priority"), "{text}");
    }

    #[test]
    fn order_survives_reopen_and_reset_clears_it() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        let app = AppState::open(path.clone());
        assert!(app.speech(None).unwrap().model_priority.is_empty());
        app.speech(Some(vec![key("moss", "nano-candle"), key("kokoro", "1.1")]))
            .unwrap();
        let restored = AppState::open(path.clone());
        assert_eq!(
            restored.speech(None).unwrap().model_priority,
            [key("moss", "nano-candle"), key("kokoro", "1.1")]
        );
        restored.speech(Some(Vec::new())).unwrap();
        assert!(
            AppState::open(path)
                .speech(None)
                .unwrap()
                .model_priority
                .is_empty()
        );
    }

    #[test]
    fn an_older_state_file_without_the_field_reads_as_automatic() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        crate::atomic_json::save(
            &path,
            &serde_json::json!({"version":1,"onboardingCompleted":true}),
            None,
        )
        .unwrap();
        let app = AppState::open(path.clone());
        assert!(app.speech(None).unwrap().model_priority.is_empty());
        app.speech(Some(vec![key("kokoro", "1.1")])).unwrap();
        let reopened = AppState::open(path);
        assert_eq!(
            reopened.speech(None).unwrap().model_priority,
            [key("kokoro", "1.1")]
        );
        assert!(reopened.snapshot().unwrap().onboarding_completed);
    }

    #[test]
    fn a_failed_startup_read_still_retries_the_save() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        std::fs::create_dir(&path).unwrap();
        let app = AppState::open(path.clone());
        assert!(matches!(
            app.speech(Some(vec![key("kokoro", "1.1")])),
            Err(AppStateError::Unavailable)
        ));
        std::fs::remove_dir(&path).unwrap();
        crate::atomic_json::save(
            &path,
            &serde_json::json!({"version":1,"onboardingCompleted":true}),
            None,
        )
        .unwrap();
        app.speech(Some(vec![key("kokoro", "1.1")])).unwrap();
        assert_eq!(
            AppState::open(path).speech(None).unwrap().model_priority,
            [key("kokoro", "1.1")]
        );
    }
}
