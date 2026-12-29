use super::*;
use crate::engine::EmotionPool;

fn one_unit(backend: &str, model: &str, voice: &str, text: &str) -> Plan {
    let mut plan = fixture_plan();
    plan.version_id = None;
    plan.units.truncate(1);
    let unit = &mut plan.units[0];
    unit.range.end = text.len() as u32;
    let engine = &mut unit.config.as_mut().unwrap().engine;
    engine.backend = backend.into();
    engine.model = model.into();
    unit.voice = voice.into();
    plan
}

async fn start(plan: &Plan) -> anyhow::Result<Fixture> {
    let fx = fixture().await;
    fx.db
        .execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = ? WHERE id = 'c'",
            [plan.units.last().unwrap().range.end.into()],
        ))
        .await?;
    store::finish(
        &fx.db,
        "r1",
        terminal(ChapterAudioStatus::Cancelled, None, None, None),
    )
    .await?;
    store::insert(&fx.db, "style", "p", "c", plan, store::SourceCheck::Fixture).await?;
    Ok(fx)
}

fn registry(root: &Path, cache: std::path::PathBuf) -> anyhow::Result<talechime::Registry> {
    crate::engine::EngineState::new(
        root.join("settings.json"),
        cache,
        root.join("data"),
        root.join("cache"),
    )
    .registry()
}

#[tokio::test]
async fn mixed_cast_freezes_and_reuses_only_compatible_spoken_directions() -> anyhow::Result<()> {
    mixed_cast(None).await
}

#[tokio::test]
#[ignore = "requires the offline Liudev snapshot in TALETWILL_HUB_CACHE"]
async fn local_emotion_mixed_cast_uses_distinct_directions() -> anyhow::Result<()> {
    let cache = std::env::var_os("TALETWILL_HUB_CACHE").expect("set TALETWILL_HUB_CACHE");
    let session = EmotionPool::default().session(Path::new(&cache)).unwrap();
    mixed_cast(Some(session)).await
}

async fn mixed_cast(emotion: Option<Arc<EmotionSession>>) -> anyhow::Result<()> {
    let mut plan = fixture_plan();
    let mut text = String::new();
    for (unit, piece) in
        plan.units
            .iter_mut()
            .zip(["小林高兴地说：", "\n\n", "我好开心啊！", "我好生气！"])
    {
        unit.range.start = text.len() as u32;
        text.push_str(piece);
        unit.range.end = text.len() as u32;
    }
    // The first voice is Kokoro. Even a supported voice must skip whitespace.
    for (index, backend, model, voice) in [
        (1, "qwen", "1.7b-customvoice", "uncle_fu"),
        (2, "qwen", "1.7b-customvoice", "uncle_fu"),
        (3, "voxcpm", "2b-q8_0", "narrator"),
    ] {
        let unit = &mut plan.units[index];
        unit.voice = voice.into();
        if let Some(config) = &mut unit.config {
            config.engine.backend = backend.into();
            config.engine.model = model.into();
            config.style = NarrationStyle::pending(0);
        }
    }
    let fx = start(&plan).await?;
    let pending = store::units(&fx.db, "style").await?;
    for (unit, row) in plan.units[2..].iter().zip(&pending[2..]) {
        let config = unit.config.as_ref().unwrap();
        assert_eq!(config.style, NarrationStyle::pending(0));
        fx.db
            .execute_raw(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE voice_bindings SET content = json_set(content, '$.voice.backend', ?, '$.voice.model', ?, '$.voice.voice', ?) WHERE character_id = ?",
                [
                    config.engine.backend.as_str().into(),
                    config.engine.model.as_str().into(),
                    unit.voice.as_str().into(),
                    row.character_id.as_str().into(),
                ],
            ))
            .await?;
        if emotion.is_none() {
            let mut resolved = config.clone();
            resolved.style = NarrationStyle::joyful();
            store::freeze_style(&fx.db, row, &resolved).await?;
        }
    }
    let last_direction = if emotion.is_some() {
        "生气"
    } else {
        "愉悦"
    };
    let mut synth = Fake::default();
    let (_signal, mut cancel) = idle();
    drive(
        fx.job("style"),
        &text,
        || emotion,
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    assert_eq!(
        synth.instructions,
        [
            None,
            Some("用轻快、愉悦的语气讲述。".into()),
            Some(last_direction.into())
        ]
    );
    assert_eq!(
        synth.calls[1],
        ("我好开心啊！".to_owned(), "uncle_fu".to_owned())
    );
    assert_eq!(
        synth.calls[2],
        ("我好生气！".to_owned(), "narrator".to_owned())
    );
    let run = store::find(&fx.db, "style").await?;
    let rows = store::units(&fx.db, "style").await?;
    assert_eq!(run.adoption, "adopted");
    assert!(reuse::plan_matches(&run, &plan, &rows));
    assert_eq!(
        reuse::redo_scope(&run, &rows, &plan, |_| true)
            .inherited()
            .len(),
        3
    );
    for config in plan.units.iter_mut().filter_map(|u| u.config.as_mut()) {
        config.style = NarrationStyle::Off {};
    }
    assert!(reuse::listening_matches(&run, &plan, &rows));
    assert_eq!(
        reuse::redo_scope(&run, &rows, &plan, |_| true).redo_indexes(),
        [2, 3]
    );
    Ok(())
}

#[tokio::test]
async fn role_direction_preserves_multiline_dialogue_and_voice() -> anyhow::Result<()> {
    use crate::chapter_audio::NarrationCue;
    let text = "“先别走！”\r\n\r\n    “等我把话说完！”";
    let voice = "cg-v1-m-deep";
    let mut plan = one_unit("voxcpm", "2b-q8_0", voice, text);
    plan.units[0].config.as_mut().unwrap().style = NarrationStyle::analyzed(NarrationCue::Anger);
    let fx = start(&plan).await?;
    let mut synth = Fake::default();
    let (_signal, mut cancel) = idle();
    drive(
        fx.job("style"),
        text,
        || panic!("analyzed unit loaded the classifier"),
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    assert_eq!(synth.calls, [(text.to_owned(), voice.to_owned())]);
    assert_eq!(synth.instructions, [Some("生气".into())]);
    Ok(())
}

#[tokio::test]
async fn frozen_instruction_reaches_only_the_style_argument_and_survives_reuse()
-> anyhow::Result<()> {
    let text = "一句原文。";
    let mut plan = one_unit("qwen", "1.7b-customvoice", "uncle_fu", text);
    let config = plan.units[0].config.as_mut().unwrap();
    config.style = NarrationStyle::joyful();
    let fx = start(&plan).await?;
    let mut synth = Fake::default();
    let (_signal, mut cancel) = idle();
    drive(
        fx.job("style"),
        text,
        || panic!("frozen unit loaded the classifier"),
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    assert_eq!(synth.calls, [(text.to_owned(), "uncle_fu".to_owned())]);
    assert_eq!(
        synth.instructions,
        [Some("用轻快、愉悦的语气讲述。".into())]
    );
    let run = store::find(&fx.db, "style").await?;
    let rows = store::units(&fx.db, "style").await?;
    let saved = store::unit_config(&run, &rows[0], 0).unwrap();
    assert_eq!(run.adoption, "adopted");
    let mut wrong_mode = run.clone();
    wrong_mode.mode = "multi_role".into();
    assert!(store::unit_config(&wrong_mode, &rows[0], 0).is_none());

    let retake = reuse::retake_scope(&rows, &[0])?;
    store::derive(
        &fx.db,
        &fx.state,
        store::Derivation {
            run_id: "retake",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &run,
            kind: ChapterAudioKind::Retake,
            source_check: store::SourceCheck::Fixture,
        },
        &retake,
    )
    .await?;
    drive(
        fx.job("retake"),
        text,
        || panic!("retake loaded the classifier"),
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    assert_eq!(synth.instructions[0], synth.instructions[1]);
    assert_eq!(store::find(&fx.db, "retake").await?.adoption, "pending");

    // A completed unit cannot have a pending prediction or another chapter's context.
    let mut invalid = rows.clone();
    let mut broken = saved.clone();
    broken.style = NarrationStyle::pending(0);
    invalid[0].config = Some(serde_json::to_string(&broken)?);
    assert!(store::unit_config(&run, &invalid[0], 0).is_none());
    let mut positional = serde_json::to_value(&saved)?;
    positional["style"]["context"] =
        serde_json::json!([positional["style"]["context"]["policy"], 0]);
    invalid[0].config = Some(positional.to_string());
    assert!(store::unit_config(&run, &invalid[0], 0).is_none());
    let mut wrong_context = serde_json::to_value(&saved)?;
    wrong_context["style"]["context"]["chapter_start"] = 3.into();
    invalid[0].config = Some(serde_json::to_string(&wrong_context)?);
    assert!(!reuse::listening_matches(&run, &plan, &invalid));
    assert_eq!(
        reuse::redo_scope(&run, &invalid, &plan, |_| true).redo_indexes(),
        [0]
    );

    plan.units[0].config.as_mut().unwrap().style = NarrationStyle::Off {};
    assert_eq!(saved.engine, plan.units[0].config.as_ref().unwrap().engine);
    assert!(!reuse::plan_matches(&run, &plan, &rows));
    assert_eq!(
        reuse::redo_scope(&run, &rows, &plan, |_| true).redo_indexes(),
        [0]
    );

    plan.units[0].config.as_mut().unwrap().style = NarrationStyle::pending(0);
    let scope = reuse::redo_scope(&run, &rows, &plan, |_| true);
    assert_eq!(scope.inherited().len(), 1);
    let derived = store::derive(
        &fx.db,
        &fx.state,
        store::Derivation {
            run_id: "copy",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &run,
            kind: ChapterAudioKind::Redo,
            source_check: store::SourceCheck::Fixture,
        },
        &scope,
    )
    .await?;
    let copy = store::units(&fx.db, "copy").await?;
    assert_eq!(store::unit_config(&derived, &copy[0], 0), Some(saved));
    Ok(())
}

#[tokio::test]
async fn listening_recognizes_a_stopped_cuda_run_after_switching_to_cpu() -> anyhow::Result<()> {
    let mut plan = one_unit("indextts", "2.5", "narrator", "一句原文。");
    plan.units[0].config.as_mut().unwrap().engine.device = InferenceDevice::Cuda;
    let fx = start(&plan).await?;
    store::finish(
        &fx.db,
        "style",
        terminal(ChapterAudioStatus::Cancelled, None, None, None),
    )
    .await?;
    let row = store::find(&fx.db, "style").await?;
    let units = store::units(&fx.db, "style").await?;
    plan.units[0].config.as_mut().unwrap().engine.device = InferenceDevice::Cpu;
    assert!(reuse::listening_matches(&row, &plan, &units));
    // Persisting a resume still requires the original device and exact model.
    assert!(!reuse::resumable(&row, &plan, &units));
    plan.units[0]
        .config
        .as_mut()
        .unwrap()
        .engine
        .model
        .push_str("-different");
    assert!(!reuse::listening_matches(&row, &plan, &units));
    Ok(())
}

#[tokio::test]
async fn missing_snapshot_is_frozen_as_plain_audio_before_retry() -> anyhow::Result<()> {
    let text = "一句原文。";
    let mut plan = one_unit("voxcpm", "2b-q8_0", "narrator", text);
    plan.units[0].config.as_mut().unwrap().style = NarrationStyle::pending(0);
    let fx = start(&plan).await?;
    let mut synth = Fake {
        fail_at: Some(0),
        ..Default::default()
    };
    let (_signal, mut cancel) = idle();
    drive(
        fx.job("style"),
        text,
        || None,
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    let failed = store::find(&fx.db, "style").await?;
    let rows = store::units(&fx.db, "style").await?;
    assert_eq!(failed.status, "failed");
    assert_eq!(
        store::unit_config(&failed, &rows[0], 0).unwrap().style,
        NarrationStyle::Off {}
    );
    assert!(!reuse::resumable(&failed, &plan, &rows));
    assert!(reuse::listening_matches(&failed, &plan, &rows));
    let mut changed = plan.clone();
    changed.units[0].voice = "another".into();
    assert!(!reuse::listening_matches(&failed, &changed, &rows));
    plan.units[0].config.as_mut().unwrap().style = NarrationStyle::Off {};
    assert!(reuse::resumable(&failed, &plan, &rows));
    store::resume(&fx.db, "style", store::SourceCheck::Fixture).await?;
    drive(
        fx.job("style"),
        text,
        || panic!("resume retried a frozen fallback"),
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    assert_eq!(synth.instructions, [None, None]);
    assert_eq!(store::find(&fx.db, "style").await?.status, "succeeded");
    Ok(())
}

async fn real_narration(backend: &str, model: &str, voice: &str) -> anyhow::Result<()> {
    let cache = std::env::var_os("TALETWILL_HUB_CACHE").expect("set TALETWILL_HUB_CACHE");
    talechime::run_local(async {
        let root = tempfile::tempdir()?;
        let registry = registry(root.path(), cache.into())?;
        assert_eq!(
            registry.resource_status(backend, Some(model)).await?,
            talechime::ResourceStatus::Ready
        );
        let text = "我好开心啊！";
        let mut plan = one_unit(backend, model, voice, text);
        plan.units[0].config.as_mut().unwrap().engine.text_semantics =
            crate::engine::catalog::text_revision(&registry, backend, model).unwrap();
        assert!(crate::engine::emotion_available(
            registry.downloads().cache_dir()
        ));
        plan.units[0].config.as_mut().unwrap().style = NarrationStyle::pending(0);
        let fx = start(&plan).await?;
        let mut options = talechime::ModelOptions::new(backend, registry.root());
        options.model = Some(model.into());
        options.device = talechime::Device::Cpu;
        let mut engine = Engine::load(&registry, options, |_| {}).await?;
        let (_signal, mut cancel) = idle();
        let mut synth = EngineSynth(&engine);
        drive(
            fx.job("style"),
            text,
            || Some(EmotionSession::new(registry.downloads().cache_dir())),
            &mut synth,
            &mut cancel,
            &|_| {},
        )
        .await?;
        engine.close().await?;
        let run = store::find(&fx.db, "style").await?;
        assert_eq!(run.status, "succeeded", "{:?}", run.error_detail);
        let rows = store::units(&fx.db, "style").await?;
        let saved = store::unit_config(&run, &rows[0], 0).unwrap();
        let instruction = saved.style.instruction(backend, model, voice).unwrap();
        assert!(instruction.contains("愉悦"));
        assert!(reuse::plan_matches(&run, &plan, &rows));
        let mut audio = hound::WavReader::open(fx.state.unit_path("style", 0))?;
        assert!(
            audio
                .samples::<i16>()
                .any(|s| s.unwrap().unsigned_abs() > 1000)
        );
        eprintln!(
            "{backend} {model} {instruction} {:?} ms, {} Hz",
            rows[0].duration_ms,
            audio.spec().sample_rate
        );
        Ok(())
    })
    .await
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires Liudev and Qwen CustomVoice snapshots in TALETWILL_HUB_CACHE"]
async fn local_style_qwen() -> anyhow::Result<()> {
    real_narration("qwen", "1.7b-customvoice", "uncle_fu").await
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires Liudev and VoxCPM Q8 snapshots in TALETWILL_HUB_CACHE"]
async fn local_style_voxcpm() -> anyhow::Result<()> {
    real_narration("voxcpm", "2b-q8_0", "narrator").await
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires Liudev and VoxCPM Q8 snapshots in TALETWILL_HUB_CACHE"]
async fn local_style_voxcpm_role() -> anyhow::Result<()> {
    real_narration("voxcpm", "2b-q8_0", "cg-v1-m-clear").await
}
