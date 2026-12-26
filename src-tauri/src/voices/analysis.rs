//! Recording-derived suggestions. Never grant access, infer a casting gender,
//! or feed estimated ages into the hard eligibility test.
use super::{VoiceError, VoiceFailure, VoiceGender, VoiceState};
use crate::engine::{
    EngineState,
    voice_models::{Comparator, ENCODER, LABELS, MODELS},
};
use castglean_voice_analysis::{Analysis, Classifier, Kind};

use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::PathBuf,
    sync::LazyLock,
};
use tauri::Manager;

pub(crate) const YOUNG_HINT: &str = "声线偏年轻";
pub(crate) const MATURE_HINT: &str = "声线偏老练";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct VoiceAnalysis {
    pub hz: u16,
    pub span: u8,
    pub balance: i16,
    pub gender: Option<VoiceGender>,
    pub band: Option<AgeBand>,
    pub gender_checked: bool,
    pub age_checked: bool,
    /// Young minus mature cosine similarity in 1/10000 units, male then female.
    #[serde(default)]
    pub ecapa_v1: Option<[i16; 2]>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub(crate) enum AgeBand {
    #[serde(rename = "teens")]
    Teens,
    #[serde(rename = "20s")]
    Twenties,
    #[serde(rename = "30s")]
    Thirties,
    #[serde(rename = "40s")]
    Forties,
    #[serde(rename = "50s")]
    Fifties,
    #[serde(rename = "60s")]
    Sixties,
    #[serde(rename = "70+")]
    Older,
}

impl VoiceAnalysis {
    fn merge(raw: Analysis, previous: Option<Self>) -> Self {
        let mut result = Self {
            ecapa_v1: previous.and_then(|p| p.ecapa_v1),
            hz: raw.hz,
            span: raw.span,
            balance: raw.balance,
            gender: previous.and_then(|p| p.gender),
            band: previous.and_then(|p| p.band),
            gender_checked: previous.is_some_and(|p| p.gender_checked),
            age_checked: previous.is_some_and(|p| p.age_checked),
        };
        if let Some((index, score)) = raw.gender {
            result.gender_checked = true;
            result.gender = (score >= 0.70).then_some(if index == 0 {
                VoiceGender::Female
            } else {
                VoiceGender::Male
            });
        }
        if let Some((index, score)) = raw.age {
            use AgeBand::*;
            result.age_checked = true;
            result.band = [Teens, Twenties, Thirties, Forties, Fifties, Sixties, Older]
                .get(index)
                .copied()
                .filter(|_| score >= 0.50);
        }
        result
    }
    fn needs(self) -> [bool; MODELS.len()] {
        MODELS.map(|model| match model.classifier_kind() {
            Some(Kind::Gender) => !self.gender_checked,
            Some(Kind::Age) => !self.age_checked,
            None => false,
        })
    }

    fn valid(&self) -> bool {
        (self.gender_checked || self.gender.is_none())
            && (self.age_checked || self.band.is_none())
            && (55..=550).contains(&self.hz)
            && self
                .ecapa_v1
                .is_none_or(|d| d.iter().all(|x| x.unsigned_abs() <= 20000))
            && self.span <= 48
            && (-120..=60).contains(&self.balance)
    }

    pub(crate) fn hint(self, gender: Option<VoiceGender>, description: Option<&str>) -> String {
        // Only approved labels determine the comparison group. Never promote
        // a classifier prediction to a user permission.
        let pitch = match gender {
            Some(VoiceGender::Male) if self.hz < 95 => "低音",
            Some(VoiceGender::Male) if self.hz > 145 => "高音",
            Some(VoiceGender::Female) if self.hz < 190 => "低音",
            Some(VoiceGender::Female) if self.hz > 240 => "高音",
            Some(_) => "中音",
            None => "",
        };
        let movement = match self.span {
            0..=7 => "语调平稳",
            11.. => "语调起伏大",
            _ => "语调起伏适中",
        };
        let direction = match (gender, self.ecapa_v1) {
            // The current centers label all ten official male voices as young.
            // Keep their measurements for inspection but omit them from casting.
            (Some(VoiceGender::Female), Some([_, score])) => match score {
                20.. => YOUNG_HINT,
                ..=-20 => MATURE_HINT,
                _ => "",
            },
            _ => "",
        };
        let separator = if direction.is_empty() { "" } else { "，" };
        format!(
            "{}\n录音分析：{pitch} {} Hz，{movement}{separator}{direction}",
            description.unwrap_or_default(),
            self.hz
        )
        .trim()
        .to_owned()
    }
}

static OFFICIAL: LazyLock<BTreeMap<String, VoiceAnalysis>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("analysis/official.json")).unwrap_or_default()
});
pub(super) fn official(fp: &str) -> Option<VoiceAnalysis> {
    OFFICIAL.get(fp).copied()
}

pub(super) struct Store {
    directory: PathBuf,
    running: tokio::sync::Mutex<()>,
}
impl Store {
    pub(super) fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            running: Default::default(),
        }
    }
    fn path(&self, fp: &str) -> PathBuf {
        self.directory.join(format!("{fp}.json"))
    }
    pub(super) fn get(&self, fp: &str) -> Option<VoiceAnalysis> {
        let cached = self.cached(fp);
        if let Some(mut row) = official(fp) {
            row.ecapa_v1 = cached.and_then(|a| a.ecapa_v1);
            return Some(row);
        }
        cached
    }
    fn cached(&self, fp: &str) -> Option<VoiceAnalysis> {
        let file = fs::File::open(self.path(fp)).ok()?;
        if file.metadata().ok()?.len() > 1024 {
            return None;
        }
        serde_json::from_reader::<_, VoiceAnalysis>(file.take(1025))
            .ok()
            .filter(VoiceAnalysis::valid)
    }
    pub(super) fn save(&self, fp: &str, row: VoiceAnalysis) -> anyhow::Result<()> {
        anyhow::ensure!(row.valid());
        fs::create_dir_all(&self.directory)?;
        let mut temp = tempfile::NamedTempFile::new_in(&self.directory)?;
        temp.write_all(&serde_json::to_vec(&row)?)?;
        temp.persist(self.path(fp))?;
        Ok(())
    }
}

pub(crate) fn cache(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.try_state::<EngineState>()?
        .download_config()
        .ok()
        .map(|c| c.cache_dir)
}

/// Analyze a single WAV buffer using deterministic acoustics plus any ready local classifiers.
pub(crate) fn analyze_wav(
    wav: &[u8],
    cache: Option<&std::path::Path>,
) -> anyhow::Result<VoiceAnalysis> {
    let mut classifiers = Vec::new();
    if let Some(cache) = cache {
        for model in MODELS {
            if model.present(cache)
                && let Ok(classifier) = model.load(cache)
            {
                classifiers.push(classifier);
            }
        }
    }
    let mut row = VoiceAnalysis::merge(
        castglean_voice_analysis::analyze(wav, &mut classifiers)?,
        None,
    );
    if let Some(cache) = cache
        && ENCODER.present(cache)
        && LABELS.present(cache)
        && let Ok(comparator) = Comparator::load(cache)
    {
        row.ecapa_v1 = comparator.measure(wav).ok();
    }
    Ok(row)
}

#[derive(Default)]
struct Batch {
    sessions: [Option<anyhow::Result<Classifier>>; MODELS.len()],
    comparator: Option<anyhow::Result<Comparator>>,
}

impl Batch {
    fn process(
        &mut self,
        state: &VoiceState,
        id: &str,
        cache: Option<&std::path::Path>,
    ) -> anyhow::Result<bool> {
        // Keep expensive model work outside the catalog lock. The file may
        // have been replaced by the time we publish the result.
        let ((asset, wav), previous, needed, compare) = {
            let _read = state.lock_catalog().map_err(|_| anyhow::anyhow!("busy"))?;
            let asset = state.library.get(id)?;
            let previous = state.analysis.get(asset.fingerprint());
            let mut needed = previous.map_or([true, true], VoiceAnalysis::needs);
            for (i, model) in MODELS.iter().enumerate() {
                needed[i] &= cache.is_some_and(|p| model.present(p));
            }
            let compare = previous.is_none_or(|row| row.ecapa_v1.is_none())
                && cache.is_some_and(|p| ENCODER.present(p) && LABELS.present(p));
            if previous.is_some() && !needed.contains(&true) && !compare {
                return Ok(true);
            }
            (state.library.load(id)?, previous, needed, compare)
        };
        let mut active = Vec::new();
        if let Some(cache) = cache {
            for ((slot, model), required) in self.sessions.iter_mut().zip(MODELS).zip(needed) {
                if required && let Ok(classifier) = slot.get_or_insert_with(|| model.load(cache)) {
                    active.push(classifier);
                }
            }
        }
        let mut row = match previous {
            Some(row) if active.is_empty() => row,
            _ => VoiceAnalysis::merge(castglean_voice_analysis::analyze(&wav, active)?, previous),
        };
        let mut complete = !needed
            .into_iter()
            .zip(row.needs())
            .any(|(requested, missing)| requested && missing);
        if compare && let Some(cache) = cache {
            let comparator = self
                .comparator
                .get_or_insert_with(|| Comparator::load(cache));
            row.ecapa_v1 = comparator.as_ref().ok().and_then(|c| c.measure(&wav).ok());
            complete &= row.ecapa_v1.is_some();
        }
        let _read = state.lock_catalog().map_err(|_| anyhow::anyhow!("busy"))?;
        anyhow::ensure!(state.library.get(id)?.fingerprint() == asset.fingerprint());
        state.analysis.save(asset.fingerprint(), row)?;
        Ok(complete)
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn analyze_library_voices(
    app: tauri::AppHandle,
    ids: Vec<String>,
) -> Result<Vec<String>, VoiceError> {
    if ids.is_empty() || ids.len() > 128 {
        return Err(VoiceError::new(VoiceFailure::LimitExceeded));
    }
    let usage = app
        .state::<crate::engine::EngineState>()
        .model_gate
        .enter()
        .map_err(|_| VoiceError::new(VoiceFailure::Busy))?;
    tauri::async_runtime::spawn_blocking(move || {
        let _usage = usage;
        let state = app.state::<VoiceState>();
        let _guard = state
            .analysis
            .running
            .try_lock()
            .map_err(|_| VoiceError::new(VoiceFailure::Busy))?;
        let cache = cache(&app);
        let mut batch = Batch::default();
        Ok(ids
            .into_iter()
            .filter(|id| !matches!(batch.process(&state, id, cache.as_deref()), Ok(true)))
            .collect())
    })
    .await
    .map_err(|_| VoiceError::new(VoiceFailure::Unavailable))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_table_is_complete_and_suggestions_cannot_override_permission() {
        let manifest: serde_json::Value =
            serde_json::from_str(include_str!("official/catalog.json")).unwrap();
        let voices = manifest["voices"].as_array().unwrap();
        assert_eq!(voices.len(), OFFICIAL.len());
        for voice in voices {
            let row = official(voice["fingerprint"].as_str().unwrap()).unwrap();
            assert!(row.valid());
            let hint = row.hint(None, None);
            assert!(!hint.contains("男") && !hint.contains("女") && !hint.contains("岁"));
            assert!(!hint.contains("低音") && !hint.contains("中音") && !hint.contains("高音"));
        }
        let row = VoiceAnalysis {
            ecapa_v1: None,
            hz: 115,
            span: 6,
            balance: -20,
            gender: Some(VoiceGender::Male),
            band: Some(AgeBand::Thirties),
            gender_checked: true,
            age_checked: true,
        };
        let hint = row.hint(Some(VoiceGender::Female), Some("青年，清朗"));
        assert!(hint.starts_with("青年，清朗"));
        assert!(hint.contains("低音"));
    }

    #[test]
    fn recording_change_or_corrupt_cache_drops_only_the_suggestion() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::new(temp.path().to_owned());
        let row = *OFFICIAL.values().next().unwrap();
        store.save("first", row).unwrap();
        assert_eq!(store.get("first"), Some(row));
        assert!(store.get("second").is_none());
        assert!(store.save("first", VoiceAnalysis { hz: 0, ..row }).is_err());
        assert_eq!(store.get("first"), Some(row));
        fs::write(store.path("first"), b"not-json").unwrap();
        assert!(store.get("first").is_none());
    }

    #[test]
    fn ecapa_supplements_official_measurements_and_requires_authorized_group() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::new(temp.path().into());
        let (fp, base) = OFFICIAL.first_key_value().unwrap();
        let mut row = *base;
        row.ecapa_v1 = Some([35, -42]);
        store.save(fp, row).unwrap();
        let result = store.get(fp).unwrap();
        assert_eq!(result, row);
        assert!(
            !result
                .hint(Some(VoiceGender::Male), None)
                .contains("声线偏年轻")
        );
        assert!(
            result
                .hint(Some(VoiceGender::Female), None)
                .contains("声线偏老练")
        );
        assert!(!result.hint(None, None).contains("声线"));
        assert!(store.get("changed").is_none());
        row.ecapa_v1 = Some([19, -19]);
        assert!(!row.hint(Some(VoiceGender::Male), None).contains("声线"));
        row.ecapa_v1 = Some([20001, 0]);
        assert!(!row.valid());
    }

    #[test]
    fn low_confidence_is_complete_and_partial_updates_preserve_prior_results() {
        let raw = |gender, age| Analysis {
            hz: 155,
            span: 10,
            balance: -16,
            gender,
            age,
        };
        let first = VoiceAnalysis::merge(raw(None, None), None);
        assert_eq!(first.needs(), [true, true]);
        let second = VoiceAnalysis::merge(raw(Some((0, 0.88)), None), Some(first));
        assert_eq!(second.needs(), [false, true]);
        let third = VoiceAnalysis::merge(raw(None, Some((3, 0.48))), Some(second));
        assert_eq!(third.needs(), [false, false]);
        assert_eq!(third.gender, Some(VoiceGender::Female));
        assert_eq!(third.band, None);
    }

    #[test]
    #[ignore = "Requires a Hub cache containing only the two ECAPA resources"]
    fn ecapa_incremental_analysis() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let cache = PathBuf::from(std::env::var("CASTGLEAN_TEST_HUB")?);
        let wav = fs::read(
            PathBuf::from(std::env::var("CASTGLEAN_TEST_REFERENCES")?).join("mature-f-01.wav"),
        )?;
        let state = VoiceState::new(root.path().join("library")).unwrap();
        let id = "ecapa-import";
        state.library.create(
            id,
            "测试",
            &wav,
            "测试文本",
            Some("人工描述"),
            talechime::VoiceSource::Imported,
        )?;
        let asset = state.library.get(id)?;
        let read = || state.analysis.get(asset.fingerprint()).unwrap();
        assert!(Batch::default().process(&state, id, None)?);
        let initial = read();
        assert_eq!(initial.ecapa_v1, None);
        assert!(Batch::default().process(&state, id, Some(&cache))?);
        let row = read();
        assert!(row.ecapa_v1.is_some());
        assert_eq!(
            VoiceAnalysis {
                ecapa_v1: None,
                ..row
            },
            initial
        );
        let mut fresh = Batch::default();
        assert!(fresh.process(&state, id, Some(&cache))?);
        assert!(fresh.comparator.is_none());
        assert_eq!(state.library.get(id)?.description(), Some("人工描述"));
        Ok(())
    }

    #[test]
    #[ignore = "Requires verified local Hub models and official reference WAVs"]
    fn native_matches_published_analysis() {
        let directory = PathBuf::from(std::env::var_os("CASTGLEAN_TEST_REFERENCES").unwrap());
        let cache = PathBuf::from(std::env::var_os("CASTGLEAN_TEST_HUB").unwrap());
        let mut models = MODELS.map(|model| model.load(&cache).unwrap());
        assert!(castglean_voice_analysis::analyze(b"broken", models.iter_mut()).is_err());
        let manifest: serde_json::Value =
            serde_json::from_str(include_str!("official/catalog.json")).unwrap();
        for v in manifest["voices"].as_array().unwrap() {
            let wav =
                fs::read(directory.join(format!("{}.wav", v["id"].as_str().unwrap()))).unwrap();
            use sha2::{Digest, Sha256};
            assert_eq!(
                format!("{:x}", Sha256::digest(&wav)),
                v["referenceSha256"].as_str().unwrap()
            );
            let row = VoiceAnalysis::merge(
                castglean_voice_analysis::analyze(&wav, models.iter_mut()).unwrap(),
                None,
            );
            let expected = official(v["fingerprint"].as_str().unwrap()).unwrap();
            assert_eq!(
                (row.hz, row.span, row.balance, row.gender),
                (
                    expected.hz,
                    expected.span,
                    expected.balance,
                    expected.gender
                ),
                "{}",
                v["id"]
            );
            assert_eq!(row.band, expected.band, "{}", v["id"]);
        }
    }

    #[test]
    #[ignore = "Requires a verified Hub and reference WAVs"]
    fn native_incremental_library_analysis() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let cache = PathBuf::from(std::env::var("CASTGLEAN_TEST_HUB")?);
        let wav = fs::read(
            PathBuf::from(std::env::var("CASTGLEAN_TEST_REFERENCES")?).join("mature-f-01.wav"),
        )?;
        let state = VoiceState::new(root.path().join("library")).unwrap();
        let id = "test-import";
        state.library.create(
            id,
            "测试",
            &wav,
            "测试文本",
            Some("我的描述"),
            talechime::VoiceSource::Imported,
        )?;
        let asset = state.library.get(id)?;
        let read = || state.analysis.get(asset.fingerprint()).unwrap();
        assert!(state.analysis.get(asset.fingerprint()).is_none());
        let mut batch = Batch::default();
        assert!(batch.process(&state, id, None)?);
        assert_eq!(read().needs(), [true, true]);
        let partial = root.path().join("partial");
        let model = MODELS[0];
        let folder = "models--empiriolabsai--speaker-gender/snapshots/ba8aead476ae327c9edd2b3f7e880dfed85fef99/onnx";
        fs::create_dir_all(partial.join(folder))?;
        fs::copy(
            cache.join(folder).join("model_quantized.onnx"),
            partial.join(folder).join("model_quantized.onnx"),
        )?;
        assert!(model.present(&partial));
        assert!(batch.process(&state, id, Some(&partial))?);
        assert_eq!(read().needs(), [false, true]);
        assert_eq!(read().gender, Some(VoiceGender::Female));
        drop(batch);
        let mut next = Batch::default();
        assert!(next.process(&state, id, Some(&cache))?);
        assert!(next.sessions[0].is_none());
        assert_eq!(read().needs(), [false, false]);
        assert_eq!(read().band, Some(AgeBand::Thirties));
        assert_eq!(read().gender, Some(VoiceGender::Female));
        assert_eq!(state.library.get(id)?.description(), Some("我的描述"));
        Ok(())
    }
}
