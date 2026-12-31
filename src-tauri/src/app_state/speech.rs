//! 应用级的朗读模型偏好：自动选择朗读模型时依次尝试的顺序。
use super::{AppState, AppStateError};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::Manager;
use tauri_specta::Event;

#[derive(Clone, Serialize, specta::Type, tauri_specta::Event)]
/// 应用级朗读语气分析方式已更新。
pub(crate) struct StyleAnalysisModeChanged(pub StyleAnalysisMode);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum StyleAnalysisMode {
    /// 优先使用本地情绪模型（节省 LLM token）；未下载时多角色分析自动用 LLM 代替；单音色仅使用本地模型。
    #[default]
    PreferLocal,
    /// 多角色章节分析始终由 LLM 输出语气；单音色仍仅使用本地情绪模型。
    Llm,
    /// 仅使用本地情绪模型，绝不增加 LLM 语气输出。
    LocalOnly,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub(crate) struct SpeechModelKey {
    pub(crate) backend: String,
    pub(crate) model: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SpeechPreference {
    Quality,
    #[default]
    Balanced,
    Speed,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SentenceBreakMode {
    #[default]
    Wetts,
    Rules,
}

pub(crate) fn use_wetts(app: &tauri::AppHandle) -> bool {
    app.state::<Arc<AppState>>()
        .speech(None)
        .is_ok_and(|s| s.sentence_break_mode == SentenceBreakMode::Wetts)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn sentence_break_mode(
    state: tauri::State<'_, Arc<AppState>>,
    mode: Option<SentenceBreakMode>,
) -> Result<SentenceBreakMode, AppStateError> {
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        state
            .speech_preferences(mode, |s, value| s.sentence_break_mode = value)
            .map(|s| s.sentence_break_mode)
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
}

/// Preference for reference audio drafts only. Chapter readback has its own model.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TranscriptionPreference {
    #[default]
    Qwen,
    SenseVoice,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SpeechPreferences {
    /// 自动选择朗读模型时优先尝试的模型，按先后排列；为空表示全部沿用系统排序。
    #[serde(default)]
    pub(crate) model_priority: Vec<SpeechModelKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) preference: Option<SpeechPreference>,
    /// 多角色章节分析产出朗读语气的方式；单音色旁白始终仅依赖本地模型。
    #[serde(default)]
    pub(crate) style_analysis_mode: StyleAnalysisMode,
    #[serde(default)]
    pub(crate) transcription_preference: TranscriptionPreference,
    #[serde(default)]
    pub(crate) sentence_break_mode: SentenceBreakMode,
}

impl AppState {
    /// 传入 `None` 只读；传入顺序即保存，空列表表示恢复自动排序。
    pub(crate) fn speech(
        &self,
        order: Option<Vec<SpeechModelKey>>,
    ) -> Result<SpeechPreferences, AppStateError> {
        self.speech_preferences(order, |speech, value| speech.model_priority = value)
    }

    /// 传入 `None` 只读；传入模式即保存。
    pub(crate) fn style_analysis_mode(
        &self,
        mode: Option<StyleAnalysisMode>,
    ) -> Result<StyleAnalysisMode, AppStateError> {
        self.speech_preferences(mode, |speech, value| speech.style_analysis_mode = value)
            .map(|speech| speech.style_analysis_mode)
    }

    pub(crate) fn transcription_preference(
        &self,
        preference: Option<TranscriptionPreference>,
    ) -> Result<TranscriptionPreference, AppStateError> {
        self.speech_preferences(preference, |speech, value| {
            speech.transcription_preference = value
        })
        .map(|speech| speech.transcription_preference)
    }

    pub(crate) fn save_preference(
        &self,
        preference: SpeechPreference,
    ) -> Result<SpeechPreferences, AppStateError> {
        self.speech_preferences(Some(preference), |speech, value| {
            speech.preference = Some(value)
        })
    }

    fn speech_preferences<T>(
        &self,
        change: Option<T>,
        apply: impl FnOnce(&mut SpeechPreferences, T),
    ) -> Result<SpeechPreferences, AppStateError> {
        let mut state = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        let state = state.load(&self.path)?;
        if let Some(value) = change {
            let mut next = state.clone();
            apply(&mut next.speech, value);
            crate::atomic_json::save(&self.path, &next, None)
                .map_err(|_| AppStateError::WriteFailed)?;
            *state = next;
        }
        Ok(state.speech.clone())
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn transcription_preference(
    state: tauri::State<'_, Arc<AppState>>,
    preference: Option<TranscriptionPreference>,
) -> Result<TranscriptionPreference, AppStateError> {
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || state.transcription_preference(preference))
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn style_analysis_mode(
    app: tauri::AppHandle,
    mode: Option<StyleAnalysisMode>,
) -> Result<StyleAnalysisMode, AppStateError> {
    tauri::async_runtime::spawn_blocking(move || {
        let saved = app.state::<Arc<AppState>>().style_analysis_mode(mode)?;
        if mode.is_some() {
            let _ = StyleAnalysisModeChanged(saved).emit(&app);
        }
        Ok(saved)
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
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
        restored.save_preference(SpeechPreference::Speed).unwrap();
        let restored = AppState::open(path.clone());
        let saved = restored.speech(None).unwrap();
        assert_eq!(saved.preference, Some(SpeechPreference::Speed));
        assert_eq!(saved.model_priority.len(), 2);
        restored.speech(Some(Vec::new())).unwrap();
        assert_eq!(
            restored.speech(None).unwrap().preference,
            Some(SpeechPreference::Speed)
        );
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

    #[test]
    fn transcription_preference_survives_other_speech_settings() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        crate::atomic_json::save(
            &path,
            &serde_json::json!({"version":1,"onboardingCompleted":true,"speech":{"modelPriority":[]}}),
            None,
        )
        .unwrap();
        let app = AppState::open(path.clone());
        assert_eq!(
            app.transcription_preference(None).unwrap(),
            TranscriptionPreference::Qwen
        );
        assert_eq!(
            app.speech(None).unwrap().sentence_break_mode,
            SentenceBreakMode::Wetts
        );
        app.speech_preferences(Some(SentenceBreakMode::Rules), |speech, mode| {
            speech.sentence_break_mode = mode
        })
        .unwrap();
        app.transcription_preference(Some(TranscriptionPreference::SenseVoice))
            .unwrap();
        app.style_analysis_mode(Some(StyleAnalysisMode::Llm))
            .unwrap();
        let reopened = AppState::open(path);
        assert_eq!(
            reopened.speech(None).unwrap().sentence_break_mode,
            SentenceBreakMode::Rules
        );
        assert_eq!(
            reopened.transcription_preference(None).unwrap(),
            TranscriptionPreference::SenseVoice
        );
        assert_eq!(
            reopened.style_analysis_mode(None).unwrap(),
            StyleAnalysisMode::Llm
        );
    }

    #[test]
    fn style_analysis_mode_defaults_to_prefer_local_and_persists() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        crate::atomic_json::save(
            &path,
            &serde_json::json!({"version":1,"onboardingCompleted":true}),
            None,
        )
        .unwrap();
        let app = AppState::open(path.clone());
        assert_eq!(
            app.style_analysis_mode(None).unwrap(),
            StyleAnalysisMode::PreferLocal
        );
        assert_eq!(
            app.style_analysis_mode(Some(StyleAnalysisMode::Llm))
                .unwrap(),
            StyleAnalysisMode::Llm
        );
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains(r#""styleAnalysisMode":"llm""#), "{text}");
        let reopened = AppState::open(path);
        assert_eq!(
            reopened.style_analysis_mode(None).unwrap(),
            StyleAnalysisMode::Llm
        );
        assert_eq!(
            reopened
                .style_analysis_mode(Some(StyleAnalysisMode::LocalOnly))
                .unwrap(),
            StyleAnalysisMode::LocalOnly
        );
    }
}
