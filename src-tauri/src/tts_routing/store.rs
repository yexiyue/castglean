use sea_orm::{ConnectionTrait, DbBackend, DbErr, Statement, Value};
use serde::{Deserialize, Serialize};

pub(crate) const SCHEMA: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS tts_feedback (
        artifact TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        target TEXT NOT NULL,
        language TEXT NOT NULL,
        backend TEXT NOT NULL,
        model TEXT NOT NULL,
        revision TEXT NOT NULL,
        voice TEXT NOT NULL,
        rating TEXT,
        comparison INTEGER NOT NULL DEFAULT 0 CHECK(comparison IN (-1, 0, 1)),
        adopted INTEGER NOT NULL DEFAULT 0 CHECK(adopted IN (0, 1))
    )",
    "CREATE INDEX IF NOT EXISTS tts_feedback_scope ON tts_feedback(language, target, backend, model, revision, voice)",
    "CREATE TABLE IF NOT EXISTS tts_timing (
        backend TEXT NOT NULL, model TEXT NOT NULL, revision TEXT NOT NULL,
        device TEXT NOT NULL, cold INTEGER NOT NULL, preview INTEGER NOT NULL,
        samples INTEGER NOT NULL, wait_ms REAL NOT NULL, load_ms REAL NOT NULL,
        first_ms REAL, rtf REAL NOT NULL,
        PRIMARY KEY (backend, model, revision, device, cold, preview)
    ) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS tts_comparisons (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL,
        target TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)),
        vote TEXT,
        played_a INTEGER NOT NULL DEFAULT 0,
        played_b INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL DEFAULT (unixepoch())
    )",
    "CREATE INDEX IF NOT EXISTS tts_comparisons_target ON tts_comparisons(project_id, run_id, target, started_at)",
    "CREATE TABLE IF NOT EXISTS tts_comparison_ballots (
        id TEXT PRIMARY KEY NOT NULL,
        comparison_id TEXT NOT NULL REFERENCES tts_comparisons(id) ON DELETE CASCADE,
        vote TEXT NOT NULL
    )",
];

pub(crate) fn statement(sql: &str, values: impl IntoIterator<Item = Value>) -> Statement {
    Statement::from_sql_and_values(DbBackend::Sqlite, sql, values)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Rating {
    Like,
    Dislike,
    VoiceFit,
    Pronunciation,
    TooSlow,
}

impl Rating {
    fn key(self) -> &'static str {
        match self {
            Self::Like => "like",
            Self::Dislike => "dislike",
            Self::VoiceFit => "voice_fit",
            Self::Pronunciation => "pronunciation",
            Self::TooSlow => "too_slow",
        }
    }

    pub(super) fn parse(key: &str) -> Option<Self> {
        match key {
            "like" => Some(Self::Like),
            "dislike" => Some(Self::Dislike),
            "voice_fit" => Some(Self::VoiceFit),
            "pronunciation" => Some(Self::Pronunciation),
            "too_slow" => Some(Self::TooSlow),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Artifact {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference_fingerprint: Option<String>,
    pub id: String,
    pub project: String,
    pub target: String,
    pub language: super::Language,
    pub backend: String,
    pub model: String,
    pub revision: String,
    pub voice: String,
}

impl Artifact {
    async fn current_reference(&self, app: &tauri::AppHandle, id: &str) -> Option<String> {
        crate::voices::VoiceState::reference(app, id)
            .await
            .filter(|asset| crate::voices::supports_reference(&self.backend, &self.model, asset))
            .map(|asset| asset.fingerprint().to_owned())
    }

    pub(crate) async fn freeze_reference(&mut self, app: &tauri::AppHandle) -> bool {
        let Some(id) = self.voice.strip_prefix("library:") else {
            return true;
        };
        self.reference_fingerprint = self.current_reference(app, id).await;
        self.reference_fingerprint.is_some()
    }

    pub(crate) async fn reference_matches(&self, app: &tauri::AppHandle) -> bool {
        let Some(id) = self.voice.strip_prefix("library:") else {
            return true;
        };
        self.reference_fingerprint.is_some()
            && self.reference_fingerprint == self.current_reference(app, id).await
    }

    pub(crate) fn audition(
        app: &tauri::AppHandle,
        id: String,
        project: String,
        target: &crate::voice_binding::BindingTarget,
        request: &crate::voices::studio::StudioRequest,
    ) -> Option<Self> {
        use crate::voices::studio::{StudioRequest, VoiceSelection};
        let StudioRequest::Audition {
            backend,
            model,
            voice,
            text,
            ..
        } = request
        else {
            return None;
        };
        let voice = match voice {
            VoiceSelection::Preset { voice } => voice.clone(),
            VoiceSelection::Library { id, version: None } => format!("library:{id}"),
            // A version audition is not evidence for the mutable library anchor.
            VoiceSelection::Library {
                version: Some(_), ..
            } => return None,
            VoiceSelection::Candidate { .. } => return None,
        };
        Some(Self {
            reference_fingerprint: None,
            id,
            project,
            target: super::target_key(target),
            language: super::Language::of(text),
            backend: backend.clone(),
            model: model.clone(),
            revision: super::revision(app, backend, model)?,
            voice,
        })
    }

    fn values(&self) -> [Value; 8] {
        [
            self.id.as_str(),
            &self.project,
            &self.target,
            self.language.key(),
            &self.backend,
            &self.model,
            &self.revision,
            &self.voice,
        ]
        .map(Value::from)
    }
}

pub(crate) async fn rating(db: &impl ConnectionTrait, id: &str) -> Result<Option<Rating>, DbErr> {
    db.query_one_raw(statement(
        "SELECT rating FROM tts_feedback WHERE artifact = ?",
        [id.into()],
    ))
    .await?
    .map(|row| row.try_get::<Option<String>>("", "rating"))
    .transpose()
    .map(|value| value.flatten().as_deref().and_then(Rating::parse))
}

pub(crate) async fn rate(
    db: &impl ConnectionTrait,
    artifact: &Artifact,
    rating: Option<Rating>,
) -> Result<(), DbErr> {
    db.execute_raw(statement(
        "INSERT INTO tts_feedback (artifact, project_id, target, language, backend, model, revision, voice, rating)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(artifact) DO UPDATE SET rating = excluded.rating",
        artifact.values().into_iter().chain([rating.map(Rating::key).into()]),
    )).await?;
    Ok(())
}

pub(crate) async fn adoption(db: &impl ConnectionTrait, artifact: &Artifact) -> Result<(), DbErr> {
    db.execute_raw(statement(
        "INSERT INTO tts_feedback (artifact, project_id, target, language, backend, model, revision, voice, adopted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1) ON CONFLICT(artifact) DO UPDATE SET adopted = 1",
        artifact.values(),
    )).await?;
    Ok(())
}

pub(crate) async fn compare(
    db: &impl ConnectionTrait,
    artifact: &Artifact,
    outcome: i32,
) -> Result<(), DbErr> {
    db.execute_raw(statement(
        "INSERT INTO tts_feedback (artifact, project_id, target, language, backend, model, revision, voice, comparison)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(artifact) DO UPDATE SET comparison = excluded.comparison",
        artifact.values().into_iter().chain([outcome.into()]),
    )).await?;
    Ok(())
}

#[derive(Debug)]
pub(crate) struct Sample<'a> {
    pub backend: &'a str,
    pub model: &'a str,
    pub revision: &'a str,
    pub device: &'a str,
    pub cold: bool,
    pub preview: bool,
    pub wait_ms: f64,
    pub load_ms: f64,
    pub first_ms: Option<f64>,
    pub synth_ms: f64,
    pub audio_ms: f64,
}

pub(crate) async fn sample(db: &impl ConnectionTrait, sample: Sample<'_>) -> Result<(), DbErr> {
    if sample.audio_ms <= 0.0 || !sample.audio_ms.is_finite() || !sample.synth_ms.is_finite() {
        return Ok(());
    }
    let rtf = (sample.synth_ms / sample.audio_ms).clamp(0.0, 100.0);
    db.execute_raw(statement(
        "INSERT INTO tts_timing (backend, model, revision, device, cold, preview, samples, wait_ms, load_ms, first_ms, rtf)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET
            samples = min(samples + 1, 32),
            wait_ms = wait_ms + (excluded.wait_ms - wait_ms) / min(samples + 1, 32),
            load_ms = load_ms + (excluded.load_ms - load_ms) / min(samples + 1, 32),
            first_ms = CASE WHEN excluded.first_ms IS NULL THEN first_ms
                WHEN first_ms IS NULL THEN excluded.first_ms
                ELSE first_ms + (excluded.first_ms - first_ms) / max(2, min(samples + 1, 8)) END,
            rtf = rtf + (excluded.rtf - rtf) / min(samples + 1, 32)",
        [
            sample.backend.into(), sample.model.into(), sample.revision.into(), sample.device.into(),
            sample.cold.into(), sample.preview.into(), sample.wait_ms.into(), sample.load_ms.into(),
            sample.first_ms.into(), rtf.into(),
        ],
    )).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tts_routing::Language;

    #[tokio::test]
    async fn feedback_migrates_and_persists_without_duplicate_evidence() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("test.sqlite3");
        let db = crate::database::open(&path).await?;
        db.execute_raw(statement(
            "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
            [],
        ))
        .await?;
        crate::database::restore_v25_audio_schema(&db).await?;
        for sql in [
            "DROP TABLE tts_comparison_ballots",
            "DROP TABLE tts_comparisons",
            "DROP TABLE tts_feedback",
            "DROP TABLE tts_timing",
            "PRAGMA user_version = 21",
        ] {
            db.execute_raw(statement(sql, [])).await?;
        }
        db.close().await?;
        let db = crate::database::open(&path).await?;
        let clip = Artifact {
            reference_fingerprint: None,
            id: "sample-a".into(),
            project: "p".into(),
            target: "narrator".into(),
            language: Language::Chinese,
            backend: "kokoro".into(),
            model: "test".into(),
            revision: "v1".into(),
            voice: "voice".into(),
        };
        rate(&db, &clip, Some(Rating::TooSlow)).await?;
        let (one, two) = tokio::join!(
            rate(&db, &clip, Some(Rating::Like)),
            rate(&db, &clip, Some(Rating::Like)),
        );
        one?;
        two?;
        db.close().await?;
        let db = crate::database::open(&path).await?;
        assert_eq!(rating(&db, &clip.id).await?, Some(Rating::Like));
        assert_eq!(
            db.query_all_raw(statement("SELECT artifact FROM tts_feedback", []))
                .await?
                .len(),
            1
        );
        rate(&db, &clip, None).await?;
        assert_eq!(rating(&db, &clip.id).await?, None);
        Ok(())
    }
}
