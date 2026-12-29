use super::*;

#[tokio::test]
async fn model_load_failure_is_located_and_resume_keeps_the_completed_model() {
    struct Switching {
        loaded: Option<EngineConfig>,
        loads: Vec<String>,
        fail_moss: bool,
        fake: Fake,
    }

    impl UnitSynth for Switching {
        fn needs_load(&self, config: &EngineConfig) -> bool {
            self.loaded.as_ref() != Some(config)
        }

        async fn load(&mut self, config: EngineConfig) -> anyhow::Result<()> {
            self.loads.push(config.model.clone());
            if self.fail_moss && config.backend == "moss" {
                anyhow::bail!("test model load failed");
            }
            self.loaded = Some(config);
            Ok(())
        }

        async fn synthesize(&mut self, utterance: Utterance<'_>) -> anyhow::Result<Pcm> {
            self.fake.synthesize(utterance).await
        }
    }

    let fx = fixture().await;
    let mut mixed = fixture_plan();
    let moss = &mut mixed.units[2].config.as_mut().unwrap().engine;
    moss.backend = "moss".into();
    moss.model = "nano-candle".into();

    store::finish(
        &fx.db,
        "r1",
        terminal(ChapterAudioStatus::Cancelled, None, None, None),
    )
    .await
    .unwrap();
    store::insert(
        &fx.db,
        "mixed",
        "p",
        "c",
        &mixed,
        store::SourceCheck::Fixture,
    )
    .await
    .unwrap();
    let mut synth = Switching {
        loaded: None,
        loads: vec![],
        fail_moss: true,
        fake: Fake::default(),
    };
    let (_signal, mut cancel) = idle();
    drive(
        fx.job("mixed"),
        TEXT,
        || None,
        &mut synth,
        &mut cancel,
        &|row| {
            fx.seen.borrow_mut().push(row);
        },
    )
    .await
    .unwrap();
    let failed = store::find(&fx.db, "mixed").await.unwrap();
    assert_eq!(failed.failed_index, Some(2));
    assert_eq!(failed.error.as_deref(), Some(code::ENGINE));
    assert!(
        fx.seen
            .borrow()
            .iter()
            .any(|row| row.stage == "loading" && row.current_index == Some(2))
    );
    let units = store::units(&fx.db, "mixed").await.unwrap();
    assert_eq!(units[0].status, "done");
    let mut changed = mixed.clone();
    changed.units[2]
        .config
        .as_mut()
        .unwrap()
        .engine
        .text_semantics = "changed-resource".into();
    assert!(!reuse::resumable(&failed, &changed, &units));
    assert!(reuse::resumable(&failed, &mixed, &units));

    store::resume(&fx.db, "mixed", store::SourceCheck::Fixture)
        .await
        .unwrap();
    let mut synth = Switching {
        loaded: None,
        loads: vec![],
        fail_moss: false,
        fake: Fake::default(),
    };
    drive(
        fx.job("mixed"),
        TEXT,
        || None,
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await
    .unwrap();
    assert_eq!(synth.loads, ["nano-candle", "1.1-zh-g2pw"]);
    assert_eq!(
        synth
            .fake
            .calls
            .iter()
            .map(|call| call.0.as_str())
            .collect::<Vec<_>>(),
        ["第二句。", "第三句。"]
    );
    assert_eq!(
        store::units(&fx.db, "mixed").await.unwrap()[0].media_id,
        units[0].media_id
    );
    assert_eq!(
        store::find(&fx.db, "mixed").await.unwrap().status,
        "succeeded"
    );
}

#[tokio::test]
async fn failed_shutdown_cannot_publish_a_completed_chapter() {
    let fx = fixture().await;
    let mut fake = Fake {
        fail_close: true,
        ..Default::default()
    };
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    let run = fx.run().await;
    assert_eq!(run.status, "failed");
    assert!(run.final_media_id.is_none());
}

#[tokio::test]
async fn generates_units_in_order_and_concatenates_the_chapter() {
    let fx = fixture().await;
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;

    // 只合成非空单元，文本与声音按正文顺序、不遗漏不重复。
    let spoken: Vec<_> = UNITS.iter().filter(|(t, _)| !t.trim().is_empty()).collect();
    assert_eq!(fake.calls.len(), spoken.len());
    for ((text, voice), expected) in fake.calls.iter().zip(&spoken) {
        assert_eq!((text.as_str(), voice.as_str()), **expected);
    }
    let run = fx.run().await;
    assert_eq!(run.status, "succeeded");
    assert_eq!(run.completed_units, 4);
    assert_eq!(run.failed_index, None);
    assert_eq!(fx.statuses().await, ["done", "empty", "done", "done"]);
    assert_eq!(run.final_duration_ms, Some(30.0));
    let media = run.final_media_id.unwrap();
    let path = fx
        .state
        .media_path(&media)
        .expect("final audio is published");

    let mut reader = hound::WavReader::open(path).unwrap();
    assert_eq!(reader.spec().sample_rate, 24000);
    let samples: Vec<i16> = reader.samples::<i16>().map(Result::unwrap).collect();
    assert_eq!(samples.len(), 240 * 3);
    for (call, chunk) in samples.chunks(240).enumerate() {
        let expected = ((call as f32 + 1.0) / 10.0 * i16::MAX as f32) as i16;
        assert!(chunk.iter().all(|s| *s == expected), "unit {call} in order");
    }
    fx.assert_monotonic();
    let stages: Vec<_> = fx.seen.borrow().iter().map(|r| r.stage.clone()).collect();
    assert!(stages.contains(&"generating".to_owned()));
    assert!(stages.contains(&"concatenating".to_owned()));
    assert_eq!(stages.last().unwrap(), "finished");
}

#[tokio::test]
async fn a_failed_unit_commit_never_logs_completion() {
    let fx = fixture().await;
    fx.db
        .execute_unprepared(
            "CREATE TRIGGER deny_unit_commit BEFORE UPDATE OF status ON chapter_audio_units
             WHEN NEW.status = 'done' BEGIN SELECT RAISE(ABORT, 'unit commit denied'); END",
        )
        .await
        .unwrap();
    let (_guard, logs) = crate::logging::capture();
    let (_sender, mut cancel) = idle();
    let error = drive(
        fx.job("r1"),
        TEXT,
        || None,
        &mut Fake::default(),
        &mut cancel,
        &|_| {},
    )
    .await
    .unwrap_err();

    assert_eq!(error, ChapterAudioError::WriteFailed);
    assert_eq!(fx.run().await.completed_units, 0);
    let logs = logs.lock().unwrap();
    let output = std::str::from_utf8(&logs).unwrap();
    assert!(output.contains("unit_persist_failed"));
    assert!(!output.contains("unit_completed"));
    assert!(!output.contains("unit commit denied"));
}

#[tokio::test]
async fn passes_original_special_characters_to_backend() {
    let fx = fixture().await;
    let text = TEXT.replace("[Hello]", "['🙂]");
    assert_eq!(text.len(), TEXT.len());
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    drive(
        fx.job("r1"),
        &text,
        || None,
        &mut fake,
        &mut receiver,
        &|_| {},
    )
    .await
    .unwrap();
    assert_eq!(fake.calls[0].0, "第一句['🙂]。");
}

#[tokio::test]
async fn unit_failure_stops_reports_position_and_keeps_completed_audio() {
    let fx = fixture().await;
    let mut fake = Fake {
        fail_at: Some(1),
        ..Default::default()
    };
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;

    assert_eq!(fake.calls.len(), 2, "later units are not attempted");
    let run = fx.run().await;
    assert_eq!(run.status, "failed");
    assert_eq!(run.failed_index, Some(2));
    assert_eq!(
        run.error.as_deref(),
        Some(code::SYNTHESIS),
        "backend detail is not persisted as the user-facing error"
    );
    assert_eq!(run.completed_units, 2);
    assert_eq!(fx.statuses().await, ["done", "empty", "failed", "pending"]);
    assert!(
        run.final_media_id.is_none(),
        "partial runs are not a chapter"
    );
    assert!(!fx.state.final_path("r1").exists());
    assert!(
        fx.state.unit_path("r1", 0).is_file(),
        "completed audio stays"
    );
    fx.assert_monotonic();
}

#[tokio::test]
async fn cancellation_keeps_completed_units_and_never_reports_success() {
    let fx = fixture().await;
    let (cancel, mut receiver) = idle();
    let mut fake = Fake {
        cancel_at: Some((1, cancel)),
        ..Default::default()
    };
    fx.drive(&mut fake, &mut receiver).await;

    let run = fx.run().await;
    assert_eq!(run.status, "cancelled");
    assert_eq!(run.completed_units, 3);
    assert_eq!(run.failed_index, None, "cancellation is not a unit failure");
    assert_eq!(fx.statuses().await, ["done", "empty", "done", "pending"]);
    assert!(fx.state.unit_path("r1", 2).is_file());
    assert!(run.final_media_id.is_none());
    assert!(fx.state.unit_path("r1", 0).is_file());
}

#[tokio::test]
async fn cancellation_before_start_synthesizes_nothing() {
    let fx = fixture().await;
    let (cancel, mut receiver) = idle();
    cancel.send_replace(true);
    let mut fake = Fake::default();
    fx.drive(&mut fake, &mut receiver).await;
    assert!(fake.calls.is_empty());
    assert_eq!(fx.run().await.status, "cancelled");
    assert_eq!(
        fx.run().await.completed_units,
        0,
        "future whitespace is not completed"
    );
}

#[tokio::test]
async fn failure_before_whitespace_does_not_count_future_units() {
    let fx = fixture().await;
    let mut fake = Fake {
        fail_at: Some(0),
        ..Default::default()
    };
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    assert_eq!(fx.run().await.completed_units, 0);
    assert_eq!(
        fx.statuses().await,
        ["failed", "empty", "pending", "pending"]
    );
}

#[tokio::test]
async fn different_unit_formats_are_combined_without_rewriting_unit_media() {
    let fx = fixture().await;
    let mut fake = Fake {
        drift_at: Some(1),
        ..Default::default()
    };
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    let run = fx.run().await;
    assert_eq!(run.status, "succeeded");
    let combined = fx
        .state
        .media_path(run.final_media_id.as_deref().unwrap())
        .unwrap();
    assert_eq!(
        hound::WavReader::open(combined).unwrap().spec().sample_rate,
        48_000
    );
    let drifted = hound::WavReader::open(fx.state.unit_path("r1", 2)).unwrap();
    assert_ne!(drifted.spec().sample_rate, 48_000);
}

#[tokio::test]
async fn unit_range_off_a_character_boundary_fails_that_unit_without_synthesis() {
    let fx = fixture().await;
    // 把第三个单元的起点挪进一个汉字内部：不得切出损坏文本去合成。
    fx.db
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_units SET range_start = range_start + 1 WHERE \"index\" = 2",
        ))
        .await
        .unwrap();
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    assert_eq!(fake.calls.len(), 1, "only the first valid unit was spoken");
    let run = fx.run().await;
    assert_eq!(run.status, "failed");
    assert_eq!(run.error.as_deref(), Some(code::SOURCE));
    assert_eq!(run.failed_index, Some(2));
    assert!(run.final_media_id.is_none());
}

#[tokio::test]
async fn chapter_without_speakable_text_fails_instead_of_publishing_silence() {
    let fx = fixture().await;
    // 把全部单元改为空白：没有任何音频产出时不得报告整章成功。
    fx.db
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_units SET status = 'empty', config = NULL",
        ))
        .await
        .unwrap();
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    assert!(fake.calls.is_empty());
    let run = fx.run().await;
    assert_eq!(run.status, "failed");
    assert_eq!(run.error.as_deref(), Some(code::NO_AUDIO));
    assert!(run.final_media_id.is_none());
    assert!(!fx.state.final_path("r1").exists());
}

#[test]
fn staged_audio_is_published_only_after_a_complete_write() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("unit-0000.wav");
    let pcm = Pcm {
        samples: vec![0.5; 2400],
        sample_rate: 24000,
        channels: 1,
    };
    assert_eq!(write_wav(&path, &pcm).unwrap(), 100.0);
    assert!(path.is_file());
    assert!(
        !path.with_extension("wav.tmp").exists(),
        "no staged file is left behind"
    );
    // 目标目录不存在时写入失败，且不产生目标文件。
    let missing = root.path().join("missing/unit.wav");
    assert!(write_wav(&missing, &pcm).is_err());
    assert!(!missing.exists());
}
