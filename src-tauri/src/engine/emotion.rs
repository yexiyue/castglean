//! Text analysis shares the host's download client, never a speech backend.
use super::{InferenceDevice, ModelCapabilities, ModelEntry, inventory};
use castglean_emotion::{Classifier, FILES, MODEL_ID, ModelFile, REVISION};
use std::path::{Path, PathBuf};
use talechime::{Downloads, Event, FileProgressBridge, ResourceInventory, ResourceStatus};
use talechime_backends::downloads::HubResource;
use tokio::sync::mpsc;

pub(super) const BACKEND: &str = "emotion";
pub(super) const MODEL: &str = "roberta-multilabel-28-3-classes";

pub(super) fn matches(backend: &str, model: &str) -> bool {
    backend == BACKEND && model == MODEL
}

pub(super) async fn entry(state: &super::EngineState) -> anyhow::Result<ModelEntry> {
    let cache = state.download_config()?.cache_dir;
    let resource = inventory::from_scan(inspect(&cache).await.map(|scan| scan.status));
    Ok(ModelEntry {
        backend: BACKEND.into(),
        model: MODEL.into(),
        name: "Liudev RoBERTa".into(),
        compiled_devices: vec![InferenceDevice::Cpu],
        available_devices: vec![InferenceDevice::Cpu],
        voice_catalog: vec![],
        default_voice: String::new(),
        capabilities: ModelCapabilities {
            preset: false,
            reference_cloning: false,
            narration_style: false,
            style: false,
        },
        style_spec: None,
        voices: 0,
        resource,
        unavailable_reason: None,
    })
}

// TaleChime's generic transfer API returns canonical blob paths. Offline
// lookup must follow snapshot links individually, never assume sibling blobs.
fn repo_folder() -> String {
    format!("models--{}", MODEL_ID.replace('/', "--"))
}

fn snapshot(cache: &Path) -> PathBuf {
    cache.join(repo_folder()).join("snapshots").join(REVISION)
}

fn cached(cache: &Path, name: &str) -> anyhow::Result<Option<PathBuf>> {
    checked_path(cache, &snapshot(cache).join(name))
}

pub(super) fn checked_path(cache: &Path, path: &Path) -> anyhow::Result<Option<PathBuf>> {
    // Missing files still need a safe destination. Check the nearest
    // existing directory too, in case the snapshot itself is a link.
    for candidate in path.ancestors().take_while(|p| *p != cache) {
        match candidate.canonicalize() {
            Ok(resolved) => {
                anyhow::ensure!(
                    resolved.starts_with(cache.canonicalize()?),
                    "resource outside Hub cache"
                );
                return Ok((candidate == path).then_some(resolved));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // A dangling link is not a safe destination for new data.
                if candidate.symlink_metadata().is_ok() {
                    anyhow::bail!("unresolved Hub cache link");
                }
            }
            Err(error) => return Err(error.into()),
        }
    }
    Ok(None)
}

// The Hub writes to these paths before publishing a snapshot. Only the
// existing SDK creates directories, takes locks and writes model files.
fn check_destinations(cache: &Path) -> anyhow::Result<()> {
    let repo = repo_folder();
    checked_path(cache, &cache.join(&repo).join("blobs"))?;
    checked_path(cache, &cache.join(".locks").join(&repo))?;
    checked_path(cache, &snapshot(cache))?;
    Ok(())
}

pub(super) struct Scan {
    pub status: ResourceStatus,
    pub inventory: ResourceInventory,
    pub missing: Vec<ModelFile>,
}

pub(super) async fn inspect(cache: &Path) -> anyhow::Result<Scan> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut missing = Vec::new();
        let mut missing_bytes = 0;
        let mut fingerprint = format!("{MODEL_ID}@{REVISION}");
        for file in FILES {
            let valid = match cached(&cache, file.name)? {
                Some(path) => file.verified(&path)?,
                None => false,
            };
            if !valid {
                missing.push(file);
                missing_bytes += file.size;
            }
            fingerprint.push_str(&format!(
                "/{}:{}:{}:{valid}",
                file.name, file.size, file.sha256
            ));
        }
        if !missing.is_empty() {
            check_destinations(&cache)?;
        }
        let ready = FILES.len() - missing.len();
        let status = match ready {
            0 => ResourceStatus::Missing { missing_bytes },
            n if n == FILES.len() => ResourceStatus::Ready,
            _ => ResourceStatus::Partial {
                ready,
                total: FILES.len(),
                missing_bytes,
            },
        };
        Ok(Scan {
            status,
            inventory: ResourceInventory {
                missing_bytes,
                fingerprint,
            },
            missing,
        })
    })
    .await?
}

pub(super) async fn prepare(
    downloads: &Downloads,
    missing: &[ModelFile],
    tx: mpsc::Sender<Event>,
) -> anyhow::Result<()> {
    for file in missing {
        check_destinations(downloads.cache_dir())?;
        let resource = HubResource {
            repo: MODEL_ID,
            revision: REVISION,
            filename: file.name,
            size: file.size,
            sha256: file.sha256,
        };
        let progress = FileProgressBridge::new(tx.clone(), file.name.to_owned(), file.size);
        downloads.ensure_resource(resource, progress).await?;
    }
    Ok(())
}

/// Metadata-only hint for chapter planning. Loading verifies the actual bytes.
pub(crate) fn available(cache: &Path) -> bool {
    FILES.into_iter().all(|file| {
        let Ok(Some(path)) = cached(cache, file.name) else {
            return false;
        };
        path.metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() == file.size)
    })
}

fn load_classifier(cache: &Path) -> anyhow::Result<Classifier> {
    let mut paths = FILES.map(|_| PathBuf::new());
    for (file, path) in FILES.into_iter().zip(&mut paths) {
        *path =
            cached(cache, file.name)?.ok_or_else(|| anyhow::anyhow!("missing {}", file.name))?;
    }
    Classifier::load_files(paths.each_ref().map(PathBuf::as_path)).map_err(Into::into)
}

mod session;
pub(crate) use session::{EmotionPool, EmotionSession};

pub(super) async fn verify(cache: &Path) -> anyhow::Result<()> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || load_classifier(&cache).map(drop)).await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        EngineState, ResourceKey, ResourceState, catalog,
        preparation::{self, Target},
    };
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        time::Duration,
    };

    fn host(root: &Path, cache: &str) -> EngineState {
        EngineState::new(
            root.join("settings.json"),
            root.join(cache),
            root.join("data"),
            root.join("app-cache"),
        )
    }

    #[cfg(unix)]
    #[test]
    fn rejects_snapshot_links_outside_hub_even_before_download() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let cache = root.path().join("hub");
        let dir = snapshot(&cache);
        fs::create_dir_all(dir.parent().unwrap())?;
        std::os::unix::fs::symlink(root.path(), dir)?;
        assert!(cached(&cache, FILES[0].name).is_err());
        fs::write(root.path().join(FILES[0].name), b"outside")?;
        assert!(cached(&cache, FILES[0].name).is_err());
        assert!(!available(&cache));
        assert!(load_classifier(&cache).is_err());
        Ok(())
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn rejects_external_blob_and_lock_directories() -> anyhow::Result<()> {
        #[cfg(unix)]
        use std::os::unix::fs::symlink as link;
        #[cfg(windows)]
        use std::os::windows::fs::symlink_dir as link;
        let root = tempfile::tempdir()?;
        for folder in ["blobs", ".locks"] {
            let cache = root.path().join(folder);
            let repo = cache.join(repo_folder());
            fs::create_dir_all(&repo)?;
            let destination = if folder == "blobs" {
                repo.join(folder)
            } else {
                cache.join(folder)
            };
            let outside = root.path().join("outside");
            fs::create_dir_all(&outside)?;
            let result = link(&outside, destination);
            #[cfg(windows)]
            if result
                .as_ref()
                .is_err_and(|e| e.raw_os_error() == Some(1314))
            {
                eprintln!("symlink privilege unavailable");
                return Ok(());
            }
            result?;
            assert!(check_destinations(&cache).is_err());
        }
        Ok(())
    }

    #[tokio::test]
    async fn offline_plan_rejects_unknown_models_and_detects_corruption() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let state = host(root.path(), "hub");
        let cache = &state.default_cache_dir;
        let registry = state.registry()?;
        assert!(Target::resolve(&registry, BACKEND, None).is_err());
        assert!(Target::resolve(&registry, BACKEND, Some("../other")).is_err());
        assert_eq!(MODEL_ID, format!("liudev/{MODEL}"));
        let plan = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        assert_eq!(plan.download_bytes, 409_630_841.);
        assert_eq!(
            plan.peak_additional_bytes,
            if cfg!(windows) {
                819_261_682.
            } else {
                plan.download_bytes
            }
        );
        assert_eq!(plan.cache_dir, cache.display().to_string());
        let target = Target::resolve(&registry, BACKEND, Some(MODEL))?;
        assert!(!available(cache));
        assert!(target.verify().await.is_err());
        let dir = snapshot(cache);
        assert!(!dir.exists());
        fs::create_dir_all(&dir)?;
        fs::write(dir.join(FILES[0].name), vec![0; FILES[0].size as usize])?;
        assert!(!available(cache));
        assert_eq!(inspect(cache).await?.missing, FILES);
        assert!(target.verify().await.is_err());
        assert!(!dir.join(FILES[1].name).exists());
        Ok(())
    }

    #[tokio::test]
    async fn subscription_restores_paused_analysis_only_in_its_hub_and_never_as_speech()
    -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let state = host(root.path(), "hub");
        assert_eq!(ResourceKey::model(BACKEND, MODEL), ResourceKey::Emotion);
        let paused = ResourceState::Paused {
            downloaded_bytes: 100.,
            total_bytes: 409_630_841.,
            current_file: Some(FILES[0].name.to_owned()),
        };
        state.record_task_state(BACKEND, MODEL, paused.clone());
        state.persist_resource_tasks()?;
        drop(state);
        let restored = host(root.path(), "hub");
        let entries = catalog::resource_entries(&restored, |_, _| {}).await?;
        let speech = catalog::routing_models(&restored).await?;
        assert_eq!(
            entries.len(),
            speech.len() + 2 + crate::engine::voice_models::all().count()
        );
        assert!(speech.iter().all(|entry| entry.backend != BACKEND));
        let analysis = entries
            .iter()
            .find(|entry| entry.backend == BACKEND)
            .unwrap();
        assert_eq!(analysis.resource, paused);
        assert!(analysis.voice_catalog.is_empty() && !analysis.capabilities.preset);
        assert_eq!(restored.active_preparations(), Ok(0));
        assert!(
            host(root.path(), "other")
                .task_state(BACKEND, MODEL)
                .is_none()
        );
        Ok(())
    }

    // A loopback Hub serves only the missing config. It exits before verification
    // and the second plan, so any extra request for a cached file fails.
    #[tokio::test]
    #[ignore = "requires CASTGLEAN_EMOTION_DIR with the pinned local snapshot"]
    async fn shared_hub_repairs_only_config_and_loads_offline() -> anyhow::Result<()> {
        let source = PathBuf::from(
            std::env::var_os("CASTGLEAN_EMOTION_DIR").expect("CASTGLEAN_EMOTION_DIR"),
        );
        let root = tempfile::tempdir()?;
        let state = host(root.path(), "hub");
        let cache = &state.default_cache_dir;
        let dir = snapshot(cache);
        fs::create_dir_all(&dir)?;
        let [config, tokenizer, weights] = FILES;
        for file in [tokenizer, weights] {
            fs::copy(source.join(file.name), dir.join(file.name))?;
        }
        let body = fs::read(source.join(config.name))?;
        fs::write(dir.join(config.name), b"truncated")?;
        assert!(!available(cache));
        fs::write(dir.join(config.name), vec![0; body.len()])?;
        assert!(available(cache));
        assert!(load_classifier(cache).is_err());
        let listener = TcpListener::bind("127.0.0.1:0")?;
        state.settings.lock().unwrap().download_endpoint =
            Some(format!("http://{}", listener.local_addr()?));
        let registry = state.registry()?;
        let mut target = Target::resolve(&registry, BACKEND, Some(MODEL))?;
        let preview = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        let inventory = target
            .plan_download(&registry, &state.download_config()?)
            .await?;
        assert_eq!(inventory.fingerprint, preview.fingerprint);
        assert_eq!(inventory.missing_bytes, config.size);
        assert_eq!(
            preparation::status(&registry, BACKEND, MODEL).await?,
            ResourceStatus::Partial {
                ready: 2,
                total: 3,
                missing_bytes: config.size
            }
        );
        // A file disappears after confirmation. The transfer must not add
        // the newly missing tokenizer to the approved config-only request.
        let tokenizer_path = dir.join(tokenizer.name);
        fs::remove_file(&tokenizer_path)?;
        let server = std::thread::spawn(move || -> std::io::Result<()> {
            for method in ["HEAD", "GET"] {
                let (mut stream, _) = listener.accept()?;
                stream.set_read_timeout(Some(Duration::from_secs(5)))?;
                let mut lines = BufReader::new(&mut stream).lines();
                let request = lines.next().unwrap()?;
                assert!(
                    request.starts_with(&format!(
                        "{method} /{MODEL_ID}/resolve/{REVISION}/{} ",
                        config.name
                    )),
                    "{request}"
                );
                for line in lines {
                    if line?.is_empty() {
                        break;
                    }
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nETag: \"{}\"\r\nX-Repo-Commit: {REVISION}\r\nConnection: close\r\n\r\n",
                    body.len(),
                    config.sha256
                )?;
                if method == "GET" {
                    stream.write_all(&body)?;
                }
            }
            Ok(())
        });
        let (tx, mut rx) = mpsc::channel(16);
        let collect = async {
            let mut last = 0;
            while let Some(Event::ModelProgress {
                downloaded, total, ..
            }) = rx.recv().await
            {
                assert_eq!(total, config.size);
                last = downloaded;
            }
            last
        };
        let (result, bytes) = tokio::join!(target.prepare_resources(tx), collect);
        result?;
        server.join().unwrap()?;
        assert_eq!(bytes, config.size);
        let next = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        assert_eq!(next.download_bytes, tokenizer.size as f64);
        assert_ne!(next.fingerprint, preview.fingerprint);
        fs::copy(source.join(tokenizer.name), tokenizer_path)?;
        assert_eq!(
            preparation::plan(&state, BACKEND, Some(MODEL))
                .await?
                .download_bytes,
            0.
        );
        target.verify().await.unwrap();
        Ok(())
    }
}
