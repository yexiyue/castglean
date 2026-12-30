use super::*;

#[tokio::test]
async fn expired_warmup_skips_the_gate_and_never_loads_weights() {
    let gate = Semaphore::new(0);
    let cancel = CancellationToken::new();
    let job = Job::Warm(cancel.clone());
    let waiting = job.acquire(&gate);
    tokio::pin!(waiting);
    tokio::select! {
        biased;
        _ = &mut waiting => panic!("warmup bypassed the gate"),
        () = tokio::task::yield_now() => cancel.cancel(),
    }
    gate.add_permits(1);
    assert!(matches!(waiting.await, Err(CANCELLED)));
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(
        Job::Warm(cancel).run(empty.path(), &mut None),
        Err(CANCELLED)
    );
}

#[tokio::test]
async fn queued_isolation_can_cancel_without_waiting_for_synthesis() {
    let gate = Semaphore::new(1);
    let synthesis = gate.acquire().await.unwrap();
    let cancel = CancellationToken::new();
    let job = Job::Isolate {
        samples: vec![0.],
        rate: 48_000,
        cancel: cancel.clone(),
    };
    let waiting = job.acquire(&gate);
    tokio::pin!(waiting);
    tokio::select! {
        biased;
        _ = &mut waiting => panic!("overlapped synthesis"),
        () = tokio::task::yield_now() => cancel.cancel(),
    }
    assert!(matches!(waiting.await, Err(CANCELLED)));
    assert_eq!(gate.available_permits(), 0);
    drop(synthesis);
    assert_eq!(gate.available_permits(), 1);
}

#[tokio::test]
async fn mid_call_cancel_waits_for_real_exit_before_asr_can_run() {
    let gate = Semaphore::new(1);
    let session = Session::default();
    let cancel = CancellationToken::new();
    let job = Job::Isolate {
        samples: vec![0.1],
        rate: 48_000,
        cancel: cancel.clone(),
    };
    let (entered, started) = tokio::sync::oneshot::channel();
    let (finish, exit) = std::sync::mpsc::channel();
    let running = session.clone().dispatch(&gate, job, move |job, _| {
        let Job::Isolate { cancel, .. } = job else {
            panic!("wrong job")
        };
        entered.send(()).unwrap();
        exit.recv().unwrap();
        assert!(cancel.is_cancelled());
        Err(CANCELLED)
    });
    let exercise = async {
        started.await.unwrap();
        cancel.cancel();
        tokio::task::yield_now().await;
        assert!(session.needs_pressure_check());
        assert!(gate.try_acquire().is_err());
        finish.send(()).unwrap();
    };
    let (result, ()) = tokio::join!(running, exercise);
    assert_eq!(result, Err(CANCELLED));
    assert!(gate.try_acquire().is_ok());
    assert!(!session.needs_pressure_check());
}

#[tokio::test]
#[ignore = "requires the verified Bandit snapshot in HF_HUB_CACHE"]
async fn offline_warm_reuses_one_session_and_rejects_replaced_weights() -> anyhow::Result<()> {
    use crate::engine::{ResourceState, preparation};
    use std::time::Instant;
    let source = std::path::PathBuf::from(std::env::var_os("HF_HUB_CACHE").expect("HF_HUB_CACHE"));
    let manifest = DialogueIsolator::manifest();
    let root = tempfile::tempdir()?;
    let path = root.path();
    let state = EngineState::new(
        path.join("settings.json"),
        path.join("hub"),
        path.join("data/engine"),
        path.join("cache/engine"),
    );
    let clip = |rate: u32, frequency: f32| Job::Isolate {
        samples: (0..=rate)
            .map(|frame| {
                0.2 * (std::f32::consts::TAU * frequency * frame as f32 / rate as f32).sin()
            })
            .collect(),
        rate,
        cancel: CancellationToken::new(),
    };

    // Exercise the real shared cache read-only. A nonzero signal bypasses the
    // SDK silence shortcut, including a second pass requiring resampling.
    let mut slot = None;
    let start = Instant::now();
    Job::Warm(CancellationToken::new())
        .run(&source, &mut slot)
        .map_err(anyhow::Error::msg)?;
    eprintln!(
        "Bandit v2 revision={} cold={:?}",
        manifest.revision,
        start.elapsed()
    );
    for (rate, frequency) in [(48_000, 220.), (44_100, 330.)] {
        let start = Instant::now();
        let output = clip(rate, frequency)
            .run(&source, &mut slot)
            .map_err(anyhow::Error::msg)?;
        assert_eq!(output.len(), rate as usize + 1);
        assert!(output.iter().all(|v| v.is_finite()));
        assert!(output.iter().any(|v| *v != 0.));
        assert!(slot.is_some());
        eprintln!(
            "Bandit v2 rate={rate} frames={} elapsed={:?}",
            output.len(),
            start.elapsed()
        );
    }

    let registry = state.registry()?;
    let empty = registry.downloads().cache_dir();
    assert!(matches!(
        clip(48_000, 220.).run(empty, &mut slot),
        Err(CHANGED)
    ));
    drop(slot.take());
    assert!(matches!(
        Job::Warm(CancellationToken::new()).run(empty, &mut slot),
        Err(UNAVAILABLE)
    ));
    assert!(slot.is_none());
    let missing = preparation::plan(&state, BACKEND, Some(MODEL))
        .await?
        .download_bytes;
    assert!(missing > 0.);
    assert!(!manifest.present(empty));

    // Only the disposable copy may be changed or removed.
    let snapshot = empty
        .join(format!("models--{}", manifest.repo.replace('/', "--")))
        .join("snapshots")
        .join(manifest.revision);
    std::fs::create_dir_all(&snapshot)?;
    for file in manifest.files {
        std::fs::copy(
            manifest.cached_path(&source, file.name)?.unwrap(),
            snapshot.join(file.name),
        )?;
    }
    assert_eq!(
        preparation::plan(&state, BACKEND, Some(MODEL))
            .await?
            .download_bytes,
        0.
    );
    assert_eq!(entry(&state).await?.resource, ResourceState::Ready);
    Job::Warm(CancellationToken::new())
        .run(empty, &mut slot)
        .map_err(anyhow::Error::msg)?;
    let output = clip(48_000, 220.)
        .run(empty, &mut slot)
        .map_err(anyhow::Error::msg)?;
    assert_eq!(output.len(), 48_001);
    let plan = registry
        .removal_plan(talechime::RemovalTarget::Pinned(manifest), &[manifest])
        .await?;
    let report = registry.execute_removal(&plan).await?;
    assert!(report.complete && report.removed_bytes > 0);
    assert!(matches!(
        clip(48_000, 220.).run(empty, &mut slot),
        Err(CHANGED)
    ));
    drop(slot.take());
    assert!(matches!(
        Job::Warm(CancellationToken::new()).run(empty, &mut slot),
        Err(UNAVAILABLE)
    ));
    assert_eq!(
        entry(&state).await?.resource,
        ResourceState::Missing {
            missing_bytes: missing
        }
    );
    assert!(manifest.present(&source));
    eprintln!("Bandit v2 empty-root rejection, offline reload and isolated removal passed");
    Ok(())
}
