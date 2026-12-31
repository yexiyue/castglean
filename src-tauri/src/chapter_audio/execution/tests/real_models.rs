use super::*;

/// 真实整章验收（显式、需要就绪权重）：自撰公开样文，多音色按正文顺序合成，
/// 走完整 `drive` 循环与产物发布。与 `cached_nano_synthesis` 同一显式类别。
#[tokio::test(flavor = "current_thread")]
#[ignore = "explicit real synthesis using prepared weights only"]
async fn real_kokoro_generates_a_multi_voice_chapter_in_order() -> anyhow::Result<()> {
    let hub_cache = std::env::var_os("TALETWILL_HUB_CACHE").expect("set TALETWILL_HUB_CACHE");
    talechime::run_local(async {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("engine-data");
        let registry = talechime::Registry::with_storage_paths(
            root.clone(),
            dir.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::path::PathBuf::from(hub_cache),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        anyhow::ensure!(
            registry.resource_status("kokoro", Some("1.1-zh-g2pw")).await?
                == talechime::ResourceStatus::Ready,
            "prepare Kokoro 1.1-zh-g2pw resources first"
        );

        // 自撰公开样文：旁白 + 两个角色，含触发切分的长段。
        let pieces: &[(&str, &str)] = &[
            ("第一章 渡口\n\n", "zf_001"),
            ("傍晚的渡口起了风，河面上一层一层的浪推着旧木船轻轻摇晃。\n\n", "zf_001"),
            ("沈青把斗笠往下压了压，望向奔驰S600和Apple，问道：", "zf_001"),
            ("“周叔，今晚还能过河吗？”\n\n", "zf_003"),
            ("老周蹲在船头收缆绳，头也不抬地说：", "zf_001"),
            ("“过不了，上游下了大雨，水还要涨。”\n\n", "zm_009"),
            (
                "沈青望着对岸渐渐亮起来的灯火，心里有些着急。她这一趟是替师父送一封信，\
                 信封用蜡封得严严实实，压在包袱最底下。临行前师父只交代了一句话，\
                 说这封信必须在三日之内送到对岸的药铺掌柜手里，迟一日便可能误了大事。\
                 她一路不敢耽搁，翻过两座山，走了整整一天半，鞋底都磨薄了一层，\
                 却没想到最后被一条河拦住了去路。河水比她来时宽了不止一倍，\
                 浑黄的浪头卷着断枝和草叶，一下一下拍在石阶上，溅起的水花打湿了她的裤脚。\n\n",
                "zf_001",
            ),
            ("“那明天呢？”", "zf_003"),
            ("沈青又问。\n\n", "zf_001"),
            // 2026-11-11 真实失败形态：单元内部全角缩进 + CRLF + 单引号，
            // 规范化前 Kokoro 前端直接拒绝；混入正文验证修复覆盖真实模式。
            (
                "\u{3000}\u{3000}沈青心道：‘水势若是退了，这信便送得成。’ \r\n\
                 \u{3000}\u{3000}她又望了望河面，暗暗添了一句：‘可别误了三日之期。’\n\n",
                "zf_001",
            ),
            ("老周终于站起身，拍了拍手上的泥，说：", "zf_001"),
            ("“明天一早看水势。你要是不嫌弃，今晚就在我那间棚子里歇一宿。”", "zm_009"),
        ];
        let text: String = pieces.iter().map(|(piece, _)| *piece).collect();
        let mut units = Vec::new();
        let mut cursor = 0u32;
        for (index, (piece, voice)) in pieces.iter().enumerate() {
            let range = ByteRange {
                start: cursor,
                end: cursor + piece.len() as u32,
            };
            cursor = range.end;
            for unit in split_range_pub(&text, range.clone()) {
                let empty = text[unit.start as usize..unit.end as usize].trim().is_empty();
                units.push(PlannedUnit {
                    segment_id: format!("seg-{index}"),
                    range: unit,
                    line: 0,
                    target: (if *voice == "zf_003" {
                        BindingTarget::Character {
                            character_id: "c-shenqing".into(),
                        }
                    } else if *voice == "zm_009" {
                        BindingTarget::Character {
                            character_id: "c-laozhou".into(),
                        }
                    } else {
                        BindingTarget::Narrator
                    }).into(),
                    voice: (*voice).to_owned(),
                    config: (!empty).then(UnitConfig::fixture),
                });
            }
        }
        assert_eq!(cursor as usize, text.len());
        let unit_count = units.len();
        assert!(unit_count > pieces.len(), "long pieces must split: {unit_count}");

        let db = crate::database::open(&dir.path().join("real.sqlite3")).await?;
        for sql in [
            "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
            "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'raw', 'raw', 1, 'sha', 'sha', 1)",
            "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, '第一章', 0, 40, 0, 0, '[]')",
        ] {
            db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
                .await?;
        }
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, format!("UPDATE chapters SET end = {} WHERE id = 'c'", text.len()))).await?;
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, "INSERT INTO analysis_versions VALUES ('v-real','p','c',NULL,'{}','1')")).await?;
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, "INSERT INTO analysis_states VALUES ('c','p','v-real',1,0,NULL)")).await?;
        for (id, kind, character, voice) in [("b0", "narrator", "", "zf_001"), ("b1", "character", "c-shenqing", "zf_003"), ("b2", "character", "c-laozhou", "zm_009")] {
            let content = serde_json::json!({"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":voice},"origin":null,"updatedAt":"1"});
            db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite, "INSERT INTO voice_bindings VALUES (?, 'p', ?, ?, 1, ?)", [id.into(), kind.into(), character.into(), content.to_string().into()])).await?;
        }
        let plan = Plan {
            version_id: Some("v-real".into()),
            source_id: "s".into(),
            source_sha256: "sha".into(),
            units,
        };
        store::insert(&db, "r-real", "p", "c", &plan, store::SourceCheck::Fixture).await?;
        let state = ChapterAudioState::new(dir.path().join("audio"));

        let mut options = talechime::ModelOptions::new("kokoro", &root);
        options.model = Some("1.1-zh-g2pw".into());
        options.device = talechime::Device::Cpu;
        let started = std::time::Instant::now();
        let mut engine = talechime::Engine::load(&registry, options, |_| {}).await?;
        let loading = started.elapsed();
        let (cancel, mut receiver) = watch::channel(false);
        let seen = RefCell::new(Vec::new());
        drive(ChapterRun{app: None, db: &db, state:&state, run_id:"r-real"}, &text, || None,
            &mut EngineSynth(&engine),
            &mut receiver,
            &|row| seen.borrow_mut().push(row),
        )
        .await?;
        let synthesizing = started.elapsed() - loading;
        engine.close().await?;

        let run = store::find(&db, "r-real").await?;
        assert_eq!(run.status, "succeeded");
        assert_eq!(run.completed_units as usize, unit_count);
        assert_eq!(run.failed_index, None);
        let rows = store::units(&db, "r-real").await?;
        let mut coverage = 0u32;
        let mut total_ms = 0.0;
        for (index, row) in rows.iter().enumerate() {
            assert_eq!(row.index as usize, index);
            coverage += (row.range_end - row.range_start) as u32;
            if row.status == "done" {
                let media = row.media_id.as_ref().expect("done units publish media");
                let path = state.media_path(media).expect("media resolves to a file");
                let mut reader = hound::WavReader::open(&path)?;
                let spec = reader.spec();
                assert_eq!(
                    (spec.sample_rate, spec.channels, spec.bits_per_sample),
                    (24000, 1, 16)
                );
                // 时长不代表有声：每个单元必须含真实信号，而不是静音占位。
                let peak = reader
                    .samples::<i16>()
                    .map(|sample| sample.map(i16::unsigned_abs))
                    .try_fold(0u16, |peak, sample| sample.map(|value| peak.max(value)))?;
                assert!(peak > 1000, "unit {index} is near silent: peak {peak}");
                total_ms += row.duration_ms.unwrap();
            }
        }
        assert_eq!(coverage as usize, text.len(), "units cover the chapter exactly");
        let final_ms = run.final_duration_ms.expect("final duration recorded");
        assert!(
            (final_ms - total_ms).abs() < 2.0,
            "final duration matches unit sum: {final_ms} vs {total_ms}"
        );
        let final_media = run.final_media_id.unwrap();
        let final_path = state.media_path(&final_media).unwrap();
        assert_eq!(hound::WavReader::open(&final_path)?.spec().sample_rate, 24000);
        let pause_after = rows.iter().find(|unit| unit.status == "done").unwrap().index as u32;
        let arrangement = crate::chapter_audio::arrangement::edit(&db, "p", "r-real", 0, &uuid::Uuid::new_v4().to_string(), crate::chapter_audio::arrangement::ChapterPauseEdit::Set { after_index: pause_after, duration_ms: 750 }).await?;
        assert_eq!(arrangement.revision, 1);
        let playback = crate::chapter_audio::playback::prepare(&db, &state, "p", "r-real", 0, false).await?;
        assert_eq!(playback.gap_index, None);
        assert_eq!(playback.entries.iter().filter(|entry| entry.pause_after == Some(pause_after)).count(), 1);
        let inputs: Vec<_> = playback.entries.iter().map(|entry| state.media_path(&entry.media_id).unwrap()).collect();
        let export_path = dir.path().join("chapter-export.wav");
        let duration = crate::chapter_audio::export::write(&inputs, &export_path, None, &std::sync::atomic::AtomicBool::new(false), |_, _| {})?;
        assert!((duration - final_ms - 750.0).abs() < 2.0);
        let exported = hound::WavReader::open(export_path)?;
        assert_eq!(exported.spec().sample_rate, 24000);
        if let Some(output) = std::env::var_os("TALETWILL_AUDIO_OUTPUT") {
            let output = std::path::PathBuf::from(output);
            anyhow::ensure!(output.is_absolute(), "output must be an absolute path");
            let mut destination = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(output)?;
            std::io::copy(&mut std::fs::File::open(&final_path)?, &mut destination)?;
        }
        println!(
            "Kokoro real chapter: units={unit_count} audio={:.1}s load={loading:?} synthesize={synthesizing:?}",
            final_ms / 1000.0
        );
        drop(cancel);
        anyhow::Ok(())
    })
    .await
}

#[cfg(not(any(windows, target_os = "linux")))]
async fn cpu_engine(
    registry: &talechime::Registry,
    backend: &str,
    model: &str,
) -> anyhow::Result<EngineConfig> {
    anyhow::ensure!(
        registry.resource_status(backend, Some(model)).await? == talechime::ResourceStatus::Ready,
        "model resources are unavailable: {backend}/{model}"
    );
    Ok(EngineConfig {
        backend: backend.into(),
        model: model.into(),
        device: InferenceDevice::Cpu,
        text_semantics: crate::engine::catalog::text_revision(registry, backend, model)
            .ok_or_else(|| anyhow::anyhow!("unresolved model: {backend}/{model}"))?,
    })
}

#[cfg(not(any(windows, target_os = "linux")))]
#[tokio::test(flavor = "current_thread")]
#[ignore = "explicit Kokoro and MOSS synthesis using prepared weights"]
async fn real_model_switch_redoes_only_the_changed_character() -> anyhow::Result<()> {
    talechime::run_local(async {
        let fx = fixture().await;
        let root = fx._root.path().join("engine-data");
        let registry = talechime::Registry::with_storage_paths(
            root,
            fx._root.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::env::var_os("TALETWILL_HUB_CACHE")
                    .ok_or_else(|| anyhow::anyhow!("set TALETWILL_HUB_CACHE"))?
                    .into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let kokoro = cpu_engine(&registry, "kokoro", "1.1-zh-g2pw").await?;
        let moss = cpu_engine(&registry, "moss", "nano-candle").await?;
        let mut plan = fixture_plan();
        for config in plan.units.iter_mut().filter_map(|unit| unit.config.as_mut()) {
            config.engine = kokoro.clone();
        }
        store::finish(
            &fx.db, "r1",
            terminal(ChapterAudioStatus::Cancelled, None, None, None),
        ).await?;
        store::insert(&fx.db, "base", "p", "c", &plan, store::SourceCheck::Fixture).await?;
        let (_signal, mut cancel) = idle();
        let mut synth = ChapterSynth::new(registry.clone(), registry.root().join(talechime::VOICE_LIBRARY_DIR), cancel.clone());
        let start = std::time::Instant::now();
        drive(fx.job("base"), TEXT, || None, &mut synth, &mut cancel, &|_| {}).await?;
        synth.close().await.map_err(anyhow::Error::msg)?;
        let base = store::find(&fx.db, "base").await?;
        anyhow::ensure!(base.adoption == "adopted", "original synthesis failed: {:?}", base.error_detail);
        let base_units = store::units(&fx.db, "base").await?;

        fx.db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE voice_bindings SET content = replace(replace(replace(content, 'kokoro', 'moss'), '1.1-zh-g2pw', 'nano-candle'), 'zm_009', 'Weiguo') WHERE id = 'b2'",
        )).await?;
        plan.units[2].config.as_mut().unwrap().engine = moss;
        plan.units[2].voice = "Weiguo".into();
        let scope = reuse::redo_scope(&base, &base_units, &plan, |unit| fx.state.readable_unit(unit));
        assert_eq!(scope.redo_indexes(), [2]);
        store::derive(&fx.db, &fx.state, store::Derivation {
            run_id: "mixed",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &base,
            kind: ChapterAudioKind::Redo,
            source_check: store::SourceCheck::Fixture,
        }, &scope).await?;
        drive(fx.job("mixed"), TEXT, || None, &mut synth, &mut cancel, &|_| {}).await?;
        synth.close().await.map_err(anyhow::Error::msg)?;
        let mixed = store::find(&fx.db, "mixed").await?;
        anyhow::ensure!(mixed.adoption == "adopted", "mixed synthesis failed: {:?}", mixed.error_detail);
        for index in [0, 3] {
            assert_eq!(
                std::fs::read(fx.state.unit_path("base", index))?,
                std::fs::read(fx.state.unit_path("mixed", index))?,
            );
        }
        assert_eq!(hound::WavReader::open(fx.state.unit_path("mixed", 0))?.spec().sample_rate, 24_000);
        let moss_spec = hound::WavReader::open(fx.state.unit_path("mixed", 2))?.spec();
        assert_eq!((moss_spec.sample_rate, moss_spec.channels), (48_000, 2));
        assert_eq!(
            hound::WavReader::open(fx.state.final_path("mixed"))?.spec(),
            moss_spec
        );

        crate::chapter_audio::arrangement::edit(
            &fx.db, "p", "mixed", 0, "keep-a-pause",
            crate::chapter_audio::arrangement::ChapterPauseEdit::Set { after_index: 0, duration_ms: 750 },
        ).await?;
        let playback = crate::chapter_audio::playback::prepare(&fx.db, &fx.state, "p", "mixed", 0, false).await?;
        assert_eq!(playback.entries.iter().map(|entry| entry.unit_index).collect::<Vec<_>>(), [0, 0, 2, 3]);
        let inputs = playback.entries.iter().map(|entry| fx.state.media_path(&entry.media_id).unwrap()).collect::<Vec<_>>();
        let output = fx._root.path().join("export.wav");
        let duration = crate::chapter_audio::export::materialize(&inputs, &output, || false)?;
        let timeline = playback.entries.iter().map(|entry| entry.duration_ms).sum::<f64>();
        assert!((duration - timeline).abs() < 0.03);
        eprintln!("Kokoro CPU → mixed MOSS CPU redo: {:?}, export {duration:.0} ms", start.elapsed());
        Ok(())
    }).await
}

#[cfg(not(any(windows, target_os = "linux")))]
#[tokio::test(flavor = "current_thread")]
#[ignore = "explicit CPU cache benchmark using prepared Kokoro, MOSS or VoxCPM weights"]
async fn benchmark_chapter_cpu_model_cache() -> anyhow::Result<()> {
    talechime::run_local(async {
        let pair = std::env::var("TALETWILL_CPU_CACHE_PAIR")?;
        let mode = std::env::var("TALETWILL_CPU_CACHE_MODE")?;
        let (backend, model, other_voice) = match pair.as_str() {
            "moss" => ("moss", "nano-candle", "Weiguo"),
            "voxcpm" => ("voxcpm", "2b-q8_0", "narrator"),
            _ => anyhow::bail!("set TALETWILL_CPU_CACHE_PAIR to moss or voxcpm"),
        };
        let memory_override: Option<Box<dyn Fn() -> u64>> = match mode.as_str() {
            // Exercise the production pressure branch on the first CPU switch.
            "single" => Some(Box::new(|| 0)),
            "cached" => None,
            "lifecycle" if pair == "moss" => None,
            _ => anyhow::bail!("set TALETWILL_CPU_CACHE_MODE to single, cached, or lifecycle with moss"),
        };
        let fx = fixture().await;
        let registry = talechime::Registry::with_storage_paths(
            fx._root.path().join("engine-data"),
            fx._root.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::env::var_os("TALETWILL_HUB_CACHE")
                    .ok_or_else(|| anyhow::anyhow!("set TALETWILL_HUB_CACHE"))?
                    .into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let kokoro = cpu_engine(&registry, "kokoro", "1.1-zh-g2pw").await?;
        let other = cpu_engine(&registry, backend, model).await?;

        let sentences = ["晨光照进小屋。", "我们沿着河边走。", "树叶在风中摇动。", "远处传来一阵钟声。"];
        let text = sentences.concat();
        store::finish(&fx.db, "r1", terminal(ChapterAudioStatus::Cancelled, None, None, None)).await?;
        fx.db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapters SET \"end\" = ? WHERE id = 'c'",
            [(text.len() as i32).into()],
        )).await?;
        let mut plan = fixture_plan();
        let mut start = 0;
        plan.units = sentences.into_iter().enumerate().map(|(index, sentence)| {
            let end = start + sentence.len() as u32;
            let range = ByteRange { start, end };
            start = end;
            let alternate = index % 2 != 0;
            PlannedUnit {
                segment_id: format!("s{index}"),
                range,
                line: 0,
                target: (if alternate {
                    BindingTarget::Character { character_id: "x".into() }
                } else {
                    BindingTarget::Narrator
                }).into(),
                voice: if alternate { other_voice } else { "zf_001" }.into(),
                config: Some(UnitConfig { report: None, narration:None, reference:None,
                    engine: if alternate { other.clone() } else { kokoro.clone() },
                    style: NarrationStyle::Off {},
                }),
            }
        }).collect();
        store::insert(&fx.db, "cpu-cache-bench", "p", "c", &plan, store::SourceCheck::Fixture).await?;
        if mode == "lifecycle" {
            return exercise_cpu_cache_lifecycle(&fx, registry, &text, kokoro, other).await;
        }

        let (_sender, mut cancel) = idle();
        let mut synth = ChapterSynth::new(registry.clone(), registry.root().join(talechime::VOICE_LIBRARY_DIR), cancel.clone());
        synth.memory_override = memory_override;
        synth.benchmark_seed = Some(42);
        let first = std::cell::Cell::new(None);
        let started = std::time::Instant::now();
        let result = drive(fx.job("cpu-cache-bench"), &text, || None, &mut synth, &mut cancel, &|row| {
            if first.get().is_none() && row.completed_units > 0 {
                first.set(Some(started.elapsed()));
            }
            fx.seen.borrow_mut().push(row);
        }).await;
        let cleanup = synth.close().await;
        let elapsed = started.elapsed();
        result?;
        cleanup.map_err(anyhow::Error::msg)?;
        assert!(synth.loaded.is_none() && synth.standby.is_none());
        let row = store::find(&fx.db, "cpu-cache-bench").await?;
        anyhow::ensure!(row.status == "succeeded", "benchmark failed: {:?}", row.error_detail);
        let units = store::units(&fx.db, "cpu-cache-bench").await?;
        assert_eq!(units.len(), sentences.len());
        for unit in &units {
            assert!(fx.state.readable_unit(unit));
        }
        let loading: Vec<_> = fx.seen.borrow().iter()
            .filter(|row| row.stage == "loading")
            .filter_map(|row| row.current_index)
            .collect();
        assert!(loading.len() <= synth.load_count);
        let mut generating: Vec<_> = fx.seen.borrow().iter()
            .filter(|row| row.stage == "generating")
            .filter_map(|row| row.current_index)
            .collect();
        generating.dedup();
        assert_eq!(generating, [0, 1, 2, 3]);
        let first = first.get().expect("first unit was published");
        use sha2::Digest;
        let audio = std::fs::read(fx.state.final_path("cpu-cache-bench"))?;
        let audio_sha = sha2::Sha256::digest(audio);
        println!("CPU_CACHE_BENCH pair={pair} mode={mode} loads={} first_ms={} total_ms={} audio_ms={:.0} sha256={audio_sha:x}",
            synth.load_count, first.as_millis(), elapsed.as_millis(), row.final_duration_ms.unwrap());
        if mode == "single" {
            assert_eq!(synth.load_count, 4);
            assert!(!synth.cpu_cache_enabled, "the pressure branch must disable the extra slot");
        } else if synth.cpu_cache_enabled {
            assert_eq!(synth.load_count, 2);
        }
        Ok(())
    }).await
}

#[cfg(not(any(windows, target_os = "linux")))]
async fn exercise_cpu_cache_lifecycle(
    fx: &Fixture,
    registry: talechime::Registry,
    text: &str,
    first_config: EngineConfig,
    second_config: EngineConfig,
) -> anyhow::Result<()> {
    const RUN: &str = "cpu-cache-bench";
    let make_synth = |cancel| {
        let mut synth = ChapterSynth::new(
            registry.clone(),
            registry.root().join(talechime::VOICE_LIBRARY_DIR),
            cancel,
        );
        synth.memory_override = Some(Box::new(|| 16 << 30));
        synth.benchmark_seed = Some(42);
        synth
    };
    let (sender, mut cancel) = idle();
    let mut synth = make_synth(cancel.clone());
    let result = drive(
        fx.job(RUN),
        text,
        || None,
        &mut synth,
        &mut cancel,
        &|row| {
            if row.completed_units == 2 {
                sender.send_replace(true);
            }
        },
    )
    .await;
    let had_standby = synth.standby.is_some();
    let cleanup = synth.close().await;
    result?;
    cleanup.map_err(anyhow::Error::msg)?;
    assert!(had_standby);
    assert!(synth.loaded.is_none() && synth.standby.is_none());
    assert_eq!(synth.load_count, 2);
    assert_eq!(store::find(&fx.db, RUN).await?.status, "cancelled");
    let before = store::units(&fx.db, RUN).await?;
    assert_eq!(
        before
            .iter()
            .map(|unit| unit.status.as_str())
            .collect::<Vec<_>>(),
        ["done", "done", "pending", "pending"]
    );

    store::resume(&fx.db, RUN, store::SourceCheck::Fixture).await?;
    let (_sender, mut cancel) = idle();
    let mut synth = make_synth(cancel.clone());
    let remaining = RefCell::new(Vec::new());
    drive(
        fx.job(RUN),
        text,
        || None,
        &mut synth,
        &mut cancel,
        &|row| {
            if row.stage == "generating"
                && let Some(index) = row.current_index
            {
                remaining.borrow_mut().push(index);
            }
        },
    )
    .await?;
    assert_eq!(*remaining.borrow(), [2, 3]);
    assert_eq!(synth.load_count, 2);
    let after = store::units(&fx.db, RUN).await?;
    for (old, resumed) in before[..2].iter().zip(&after) {
        assert_eq!(old.media_id, resumed.media_id);
        assert!(fx.state.readable_unit(resumed));
    }
    assert_eq!(store::find(&fx.db, RUN).await?.status, "succeeded");

    // Pressure must be observed before eviction. Subsequent reads report ample memory.
    assert!(synth.standby.is_some());
    let first_probe = std::cell::Cell::new(true);
    synth.memory_override = Some(Box::new(move || {
        if first_probe.replace(false) {
            0
        } else {
            16 << 30
        }
    }));
    let mut third_config = first_config.clone();
    third_config.model = "missing-test-model".into();
    assert!(synth.load(third_config).await.is_err());
    assert!(!synth.cpu_cache_enabled);
    assert!(synth.standby.is_none());
    synth.load(first_config).await.map_err(anyhow::Error::msg)?;
    synth
        .load(second_config)
        .await
        .map_err(anyhow::Error::msg)?;
    assert!(
        synth.standby.is_none(),
        "memory recovery cannot re-enable the cache"
    );
    synth.close().await.map_err(anyhow::Error::msg)?;
    Ok(())
}

/// A real single-voice regression probe. Input and audit files stay outside the repository.
#[cfg(target_os = "macos")]
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires local Metal weights, input and a new audit directory"]
async fn real_narration_boundaries() -> anyhow::Result<()> {
    let output = std::path::PathBuf::from(std::env::var("TALETWILL_PROBE_DIR")?);
    let text = std::fs::read_to_string(std::env::var("TALETWILL_PROBE_TEXT")?)?;
    let (backend, model, voice) = match std::env::var("TALETWILL_PROBE_BACKEND")?.as_str() {
        "moss" => ("moss", "nano-candle", "Xiaoyu"),
        "qwen" => ("qwen", "1.7b-customvoice", "vivian"),
        "voxcpm" => ("voxcpm", "2b-q8_0", "narrator"),
        "kokoro" => ("kokoro", "1.1-zh-g2pw", "zf_001"),
        "realtime" => ("moss", "realtime-1.7b", "narrator"),
        "omnivoice" => ("omnivoice", "0.6b", "narrator"),
        "indextts" => ("indextts", "2.5", ""),
        "cosy" => ("cosyvoice3", "0.5b", ""),
        _ => anyhow::bail!("unknown backend"),
    };
    let dir = tempfile::tempdir()?;
    let hub = std::env::var("TALETWILL_HUB_CACHE")?;
    talechime::run_local(async {
        let registry = talechime::Registry::with_storage_paths(
            dir.path().join("data"),
            dir.path().join("cache"),
            &talechime::DownloadConfig {
                cache_dir: hub.into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let mut config = cpu_engine(&registry, backend, model).await?;
        config.device = InferenceDevice::Metal;
        let (_signal, cancel) = idle();
        let mut synth = ChapterSynth::new(
            registry.clone(),
            registry.root().join(talechime::VOICE_LIBRARY_DIR),
            cancel,
        );
        synth
            .load(config.clone())
            .await
            .map_err(anyhow::Error::msg)?;
        let installed;
        let voice = if voice.is_empty() {
            let Some((_, LoadedModel::Local(engine, _, _))) = synth.loaded.as_ref() else {
                anyhow::bail!("expected local engine")
            };
            let transcript = std::fs::read_to_string(std::env::var("TALETWILL_PROBE_TRANSCRIPT")?)?;
            let candidate = talechime::VoiceCandidate::new(
                "cg-probe-reference",
                "Probe",
                std::fs::read(std::env::var("TALETWILL_PROBE_REFERENCE")?)?,
                transcript.trim(),
                None,
                talechime::VoiceSource::Imported,
            )?;
            installed = engine.install_candidate(&candidate).await?;
            installed.as_str()
        } else {
            voice
        };
        if model == "nano-candle" {
            anyhow::ensure!(
                matches!(synth.loaded, Some((_, LoadedModel::Local(_, _, true)))),
                "prepare both readback models"
            );
        }
        std::fs::create_dir(&output)?;
        let ranges = crate::chapter_audio::plan::planned_ranges(
            &text,
            crate::chapter_analysis::ByteRange {
                start: 0,
                end: text.len().try_into()?,
            },
            Some(registry.downloads().cache_dir()),
            crate::chapter_audio::plan::budget(backend, model),
        )
        .into_iter()
        .map(|(range, _)| range)
        .collect::<Vec<_>>();
        anyhow::ensure!(!ranges.is_empty());
        for (i, r) in ranges.iter().enumerate() {
            let pcm = synth
                .synthesize(Utterance {
                    continuous: true,
                    text: &text[r.start as usize..r.end as usize],
                    voice,
                    reference: None,
                    style: None,
                })
                .await
                .map_err(anyhow::Error::msg)?;
            let ms =
                write_wav(&output.join(format!("{i:03}.wav")), &pcm).map_err(anyhow::Error::msg)?;
            eprintln!("{backend} {}..{} {ms:.0} ms", r.start, r.end);
        }
        synth.close().await.map_err(anyhow::Error::msg)
    })
    .await
}
