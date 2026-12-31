//! Durable host task views, scoped to the three storage paths. Transfer checkpoints
//! remain owned by TaleChime; this file never stores credentials or remote URLs.
use super::{ResourceKey, ResourceState};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    time::{Duration, Instant},
};

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    cache_dir: PathBuf,
    #[serde(default)]
    data_dir: Option<PathBuf>,
    #[serde(default)]
    app_cache_dir: Option<PathBuf>,
    target: ResourceKey,
    state: ResourceState,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    version: u32,
    tasks: Vec<Record>,
}
pub(super) struct ResourceTasks {
    path: PathBuf,
    cache: PathBuf,
    data: PathBuf,
    app_cache: PathBuf,
    records: Vec<Record>,
    last_save: Option<Instant>,
    load_error: Option<String>,
}
impl ResourceTasks {
    pub fn load(
        path: PathBuf,
        cache: PathBuf,
        data: PathBuf,
        app_cache: PathBuf,
        legacy_data: &std::path::Path,
        legacy_app_cache: &std::path::Path,
    ) -> Self {
        let result = (|| -> anyhow::Result<Vec<Record>> {
            if !path.exists() {
                return Ok(vec![]);
            }
            anyhow::ensure!(
                std::fs::metadata(&path)?.len() <= 4 * 1024 * 1024,
                "resource preparation journal too large"
            );
            let mut stored: Stored = serde_json::from_slice(&std::fs::read(&path)?)?;
            anyhow::ensure!(
                stored.version == 1 && stored.tasks.len() <= 1024,
                "unsupported resource preparation journal"
            );
            let mut keys = std::collections::HashSet::new();
            for record in &mut stored.tasks {
                let data = record
                    .data_dir
                    .get_or_insert_with(|| legacy_data.to_owned());
                let app_cache = record
                    .app_cache_dir
                    .get_or_insert_with(|| legacy_app_cache.to_owned());
                anyhow::ensure!(
                    record.cache_dir.is_absolute()
                        && data.is_absolute()
                        && app_cache.is_absolute()
                        && record.target.valid()
                        && keys.insert((
                            record.cache_dir.clone(),
                            data.clone(),
                            app_cache.clone(),
                            record.target.clone()
                        ))
                        && valid(&record.state),
                    "invalid resource preparation journal"
                );
            }
            Ok(stored.tasks)
        })();
        let (records, load_error) = match result {
            Ok(records) => (records, None),
            Err(error) => (vec![], Some(error.to_string())),
        };
        Self {
            path,
            cache,
            data,
            app_cache,
            records,
            last_save: None,
            load_error,
        }
    }
    pub fn restored(&self) -> HashMap<ResourceKey, ResourceState> {
        self.records
            .iter()
            .filter(|r| {
                r.cache_dir == self.cache
                    && r.data_dir.as_ref() == Some(&self.data)
                    && r.app_cache_dir.as_ref() == Some(&self.app_cache)
            })
            .map(|r| {
                (
                    r.target.clone(),
                    paused(&r.state).unwrap_or_else(|| r.state.clone()),
                )
            })
            .collect()
    }
    pub fn switch_scope(
        &mut self,
        cache: PathBuf,
        data: PathBuf,
        app_cache: PathBuf,
    ) -> HashMap<ResourceKey, ResourceState> {
        self.cache = cache;
        self.data = data;
        self.app_cache = app_cache;
        self.restored()
    }
    pub fn save(
        &mut self,
        states: &HashMap<ResourceKey, ResourceState>,
        force: bool,
    ) -> anyhow::Result<()> {
        if let Some(error) = &self.load_error {
            anyhow::bail!("resource preparation journal unavailable: {error}");
        }
        if !force
            && self
                .last_save
                .is_some_and(|t| t.elapsed() < Duration::from_secs(1))
        {
            return Ok(());
        }
        let mut records: Vec<_> = self
            .records
            .iter()
            .filter(|r| {
                !(r.cache_dir == self.cache
                    && r.data_dir.as_ref() == Some(&self.data)
                    && r.app_cache_dir.as_ref() == Some(&self.app_cache))
            })
            .cloned()
            .collect();
        for (target, state) in states {
            records.push(Record {
                cache_dir: self.cache.clone(),
                data_dir: Some(self.data.clone()),
                app_cache_dir: Some(self.app_cache.clone()),
                target: target.clone(),
                state: match state {
                    ResourceState::Downloading {
                        activity: Some(_), ..
                    } => paused(state).unwrap_or_else(|| state.clone()),
                    _ => state.clone(),
                },
            });
        }
        anyhow::ensure!(records.len() <= 1024, "too many saved resource tasks");
        crate::atomic_json::save(
            &self.path,
            &Stored {
                version: 1,
                tasks: records.clone(),
            },
            Some(4 * 1024 * 1024),
        )?;
        self.records = records;
        self.last_save = Some(Instant::now());
        Ok(())
    }
}
fn valid(state: &ResourceState) -> bool {
    match state {
        ResourceState::Downloading {
            downloaded_bytes,
            total_bytes,
            ..
        }
        | ResourceState::Paused {
            downloaded_bytes,
            total_bytes,
            ..
        } => {
            downloaded_bytes.is_finite()
                && total_bytes.is_finite()
                && *downloaded_bytes >= 0.0
                && *total_bytes >= *downloaded_bytes
        }
        ResourceState::Interrupted { component, .. } => component.len() <= 4096,
        ResourceState::Preparing {
            completed, total, ..
        } => {
            completed.is_finite() && total.is_finite() && *completed >= 0.0 && *total >= *completed
        }
        ResourceState::Failed { missing_bytes, .. } => {
            missing_bytes.is_finite() && *missing_bytes >= 0.0
        }
        _ => false,
    }
}
pub(super) fn paused(state: &ResourceState) -> Option<ResourceState> {
    match state {
        ResourceState::Preparing {
            phase, component, ..
        } => Some(ResourceState::Interrupted {
            phase: *phase,
            component: component.clone(),
        }),
        ResourceState::Downloading {
            activity: Some(activity),
            total_bytes,
            current_file,
            ..
        } => Some(ResourceState::Paused {
            downloaded_bytes: activity.durable_bytes.min(*total_bytes),
            total_bytes: *total_bytes,
            current_file: current_file.clone(),
        }),
        ResourceState::Downloading {
            downloaded_bytes,
            total_bytes,
            current_file,
            ..
        }
        | ResourceState::Paused {
            downloaded_bytes,
            total_bytes,
            current_file,
        } => Some(ResourceState::Paused {
            downloaded_bytes: *downloaded_bytes,
            total_bytes: *total_bytes,
            current_file: current_file.clone(),
        }),
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn load(path: PathBuf, cache: PathBuf) -> ResourceTasks {
        let parent = path.parent().unwrap();
        let data = parent.join("data");
        let app_cache = parent.join("app-cache");
        ResourceTasks::load(
            path.clone(),
            cache,
            data.clone(),
            app_cache.clone(),
            &data,
            &app_cache,
        )
    }
    #[test]
    fn restart_only_restores_durable_coverage_and_never_persists_activity() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tasks.json");
        let cache = root.path().join("cache");
        let state = ResourceState::Downloading {
            downloaded_bytes: 95.,
            total_bytes: 100.,
            current_file: None,
            bytes_per_second: None,
            remaining_seconds: None,
            stalled: false,
            activity: Some(crate::engine::DownloadActivity {
                switched: false,
                platform: None,
                phase: crate::engine::DownloadPhase::Transferring,
                received_bytes: None,
                durable_bytes: 41.,
                verified_bytes: 0.,
                verification_total: 0.,
            }),
        };
        let mut journal = load(path.clone(), cache.clone());
        journal
            .save(&[(ResourceKey::model("moss", "nano"), state)].into(), true)
            .unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("activity"));
        assert_eq!(
            load(path, cache).restored().values().next(),
            Some(&ResourceState::Paused {
                downloaded_bytes: 41.,
                total_bytes: 100.,
                current_file: None
            })
        );
    }

    #[test]
    fn restart_pauses_downloads_and_cache_switch_preserves_other_records() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tasks.json");
        let cache = root.path().join("cache-a");
        let cache_b = root.path().join("cache-b");
        let state = ResourceState::Downloading {
            downloaded_bytes: 12.0,
            total_bytes: 100.0,
            current_file: Some("weights".into()),
            bytes_per_second: Some(3.0),
            remaining_seconds: Some(30.0),
            stalled: false,
            activity: None,
        };
        let states = [(ResourceKey::model("moss", "nano"), state.clone())].into();
        let mut journal = load(path.clone(), cache.clone());
        journal.save(&states, true).unwrap();
        let mut restarted = load(path.clone(), cache.clone());
        assert_eq!(
            restarted.restored().values().next(),
            paused(&state).as_ref()
        );
        assert!(
            restarted
                .switch_scope(
                    cache_b,
                    root.path().join("data"),
                    root.path().join("app-cache")
                )
                .is_empty()
        );
        restarted.save(&HashMap::new(), true).unwrap();
        assert_eq!(
            restarted
                .switch_scope(
                    cache,
                    root.path().join("data"),
                    root.path().join("app-cache")
                )
                .len(),
            1
        );
        restarted.save(&HashMap::new(), true).unwrap();
        assert!(
            load(path, root.path().join("cache-a"))
                .restored()
                .is_empty()
        );
    }
    #[test]
    fn changing_data_or_application_cache_keeps_each_scope_separate() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tasks.json");
        let hub = root.path().join("hub");
        let data = root.path().join("data");
        let app_cache = root.path().join("app-cache");
        let mut journal = load(path.clone(), hub.clone());
        let states = [(
            ResourceKey::model("moss", "nano"),
            ResourceState::Paused {
                downloaded_bytes: 2.0,
                total_bytes: 4.0,
                current_file: None,
            },
        )]
        .into();
        journal.save(&states, true).unwrap();
        assert!(
            journal
                .switch_scope(hub.clone(), root.path().join("data-b"), app_cache.clone())
                .is_empty()
        );
        journal.save(&HashMap::new(), true).unwrap();
        assert!(
            journal
                .switch_scope(hub.clone(), data.clone(), root.path().join("app-cache-b"))
                .is_empty()
        );
        journal.save(&HashMap::new(), true).unwrap();
        assert_eq!(
            journal
                .switch_scope(hub.clone(), data.clone(), app_cache.clone())
                .len(),
            1
        );
        assert_eq!(
            ResourceTasks::load(
                path,
                hub,
                data.clone(),
                app_cache.clone(),
                &data,
                &app_cache
            )
            .restored()
            .len(),
            1
        );
    }
    #[test]
    fn legacy_records_stay_bound_to_original_default_roots() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tasks.json");
        let hub = root.path().join("hub");
        let original_data = root.path().join("data");
        let original_cache = root.path().join("app-cache");
        let state = ResourceState::Paused {
            downloaded_bytes: 2.0,
            total_bytes: 4.0,
            current_file: None,
        };
        std::fs::write(
            &path,
            serde_json::to_vec(&serde_json::json!({"version": 1, "tasks": [{
                "cache_dir": hub, "target": ResourceKey::model("moss", "nano"), "state": state
            }]}))
            .unwrap(),
        )
        .unwrap();
        let mut journal = ResourceTasks::load(
            path,
            hub.clone(),
            root.path().join("other-data"),
            original_cache.clone(),
            &original_data,
            &original_cache,
        );
        assert!(journal.restored().is_empty());
        assert_eq!(
            journal
                .switch_scope(hub, original_data, original_cache)
                .len(),
            1
        );
    }
    #[test]
    fn design_and_synthesis_share_one_typed_journal_without_reading_old_files() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join("resource-downloads.json");
        std::fs::write(&old, b"old private journal").unwrap();
        let path = root.path().join("resource-preparations.json");
        let cache = root.path().join("cache");
        let state = ResourceState::Downloading {
            downloaded_bytes: 5.0,
            total_bytes: 20.0,
            current_file: None,
            bytes_per_second: None,
            remaining_seconds: None,
            stalled: false,
            activity: None,
        };
        let states = [
            (ResourceKey::model("moss", "nano"), state.clone()),
            (
                ResourceKey::Design {
                    engine: "qwen-voicedesign".into(),
                },
                state,
            ),
        ]
        .into();
        let mut journal = load(path.clone(), cache.clone());
        journal.save(&states, true).unwrap();
        let restored = load(path, cache).restored();
        assert_eq!(restored.len(), 2);
        assert!(
            restored
                .values()
                .all(|state| matches!(state, ResourceState::Paused { .. }))
        );
        assert_eq!(std::fs::read(old).unwrap(), b"old private journal");
    }
    #[test]
    fn interrupted_conversion_preserves_stage_without_resuming_or_touching_old_journal() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join("resource-downloads.json");
        std::fs::write(&old, b"old journal must stay unchanged").unwrap();
        let path = root.path().join("resource-preparations.json");
        let cache = root.path().join("cache");
        let state = ResourceState::Preparing {
            phase: super::super::PreparationPhase::Converting,
            component: "hift.safetensors".into(),
            completed: 1.0,
            total: 7.0,
        };
        let mut journal = load(path.clone(), cache.clone());
        journal
            .save(
                &[(ResourceKey::model("cosyvoice3", "0.5b"), state)].into(),
                true,
            )
            .unwrap();
        let restored = load(path, cache).restored();
        assert!(
            matches!(restored.values().next(), Some(ResourceState::Interrupted {
            phase: super::super::PreparationPhase::Converting, component
        }) if component == "hift.safetensors")
        );
        assert!(restored.values().all(|s| !s.active()));
        assert_eq!(
            std::fs::read(old).unwrap(),
            b"old journal must stay unchanged"
        );
    }
    #[test]
    fn invalid_journal_is_never_overwritten() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("tasks.json");
        std::fs::write(&path, b"private invalid data").unwrap();
        let mut journal = load(path.clone(), root.path().join("cache"));
        assert!(journal.save(&HashMap::new(), true).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"private invalid data");
    }
}
