//! 循环测试：顺序与拼接、单元失败、取消与格式漂移，均不加载模型。
use super::*;
use crate::chapter_analysis::ByteRange;
use crate::chapter_audio::plan::split_range as split_range_pub;
use crate::chapter_audio::plan::{Plan, PlannedUnit};
use crate::voice_binding::BindingTarget;
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use std::cell::RefCell;

const TEXT: &str = "第一句[Hello]。\n\n第二句。第三句。";
/// 单元文本（空白单元不合成）与各自声音。
const UNITS: [(&str, &str); 4] = [
    ("第一句[Hello]。", "zf_001"),
    ("\n\n", "zf_001"),
    ("第二句。", "zm_009"),
    ("第三句。", "zf_001"),
];

/// Exercise the actual engine and output path with a plan built from a project.
pub(crate) async fn exercise_real_plan(
    db: &DatabaseConnection,
    root: &Path,
    engine_state: &crate::engine::EngineState,
    text: &str,
    plan: Plan,
) -> anyhow::Result<()> {
    talechime::run_local(async {
        let state = ChapterAudioState::new(root.join("integrated-audio"));
        store::insert(db, "integrated-run", "project", "chapter", &plan).await?;
        let registry = engine_state.registry()?;
        let mut options = talechime::ModelOptions::new("kokoro", root.join("engine-data"));
        options.model = Some("1.1-zh-g2pw".into());
        options.device = talechime::Device::Cpu;
        let mut engine = talechime::Engine::load(&registry, options, |_| {}).await?;
        let (_cancel, mut receiver) = watch::channel(false);
        drive(
            db,
            &state,
            "integrated-run",
            text,
            &mut EngineSynth(&engine),
            &mut receiver,
            &|_| {},
        )
        .await?;
        engine.close().await?;
        let run = store::find(db, "integrated-run").await?;
        anyhow::ensure!(
            run.status == "succeeded",
            "real synthesis did not succeed: {}",
            run.status
        );
        let rows = store::units(db, "integrated-run").await?;
        let after = rows
            .iter()
            .find(|unit| unit.status == "done")
            .expect("a playable unit")
            .index as u32;
        super::super::arrangement::edit(
            db,
            "project",
            "integrated-run",
            0,
            &uuid::Uuid::new_v4().to_string(),
            super::super::arrangement::ChapterPauseEdit::Set {
                after_index: after,
                duration_ms: 750,
            },
        )
        .await?;
        let playback =
            super::super::playback::prepare(db, &state, "project", "integrated-run", 0, false)
                .await?;
        anyhow::ensure!(
            playback.gap_index.is_none()
                && playback
                    .entries
                    .iter()
                    .any(|entry| entry.pause_after == Some(after)),
            "pause playback plan incomplete"
        );
        let inputs: Vec<_> = playback
            .entries
            .iter()
            .map(|entry| state.media_path(&entry.media_id).expect("playable media"))
            .collect();
        let target = root.join("integrated-export.wav");
        let duration = super::super::export::write(
            &inputs,
            &target,
            None,
            &std::sync::atomic::AtomicBool::new(false),
            |_, _| {},
        )?;
        anyhow::ensure!(
            (duration - run.final_duration_ms.expect("final duration") - 750.0).abs() < 2.0,
            "incorrect exported duration"
        );
        let mut output = hound::WavReader::open(target)?;
        anyhow::ensure!(
            output.spec().sample_rate == 24000,
            "unexpected audio format"
        );
        let peak = output.samples::<i16>().try_fold(0u16, |peak, sample| {
            sample.map(|sample| peak.max(sample.unsigned_abs()))
        })?;
        anyhow::ensure!(peak > 1000, "export is silent");
        Ok(())
    })
    .await
}

#[derive(Default)]
struct Fake {
    calls: Vec<(String, String)>,
    fail_at: Option<usize>,
    drift_at: Option<usize>,
    cancel_at: Option<(usize, watch::Sender<bool>)>,
}

impl UnitSynth for Fake {
    async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
        let call = self.calls.len();
        self.calls.push((text.to_owned(), voice.to_owned()));
        if let Some((at, cancel)) = &self.cancel_at
            && *at == call
        {
            cancel.send_replace(true);
        }
        if self.fail_at == Some(call) {
            return Err("backend exploded with private detail".into());
        }
        Ok(Pcm {
            // 每次调用用不同幅值，拼接顺序可从样本直接核对。
            samples: vec![(call as f32 + 1.0) / 10.0; 240],
            sample_rate: if self.drift_at == Some(call) {
                16000
            } else {
                24000
            },
            channels: 1,
        })
    }
}

struct Fixture {
    _root: tempfile::TempDir,
    db: DatabaseConnection,
    state: ChapterAudioState,
    seen: RefCell<Vec<run::Model>>,
}

async fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    let db = crate::database::open(&root.path().join("test.sqlite3"))
        .await
        .unwrap();
    let chapter = format!(
        "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, '第一章', 0, {}, 0, 0, '[]')",
        TEXT.len()
    );
    for sql in [
        "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
        "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'raw', 'raw', 1, 'sha', 'sha', 1)",
        &chapter,
        "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')",
        "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)",
        r#"INSERT INTO voice_bindings VALUES ('b1','p','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#,
        r#"INSERT INTO voice_bindings VALUES ('b2','p','character','x',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zm_009"},"origin":null,"updatedAt":"1"}')"#,
        r#"INSERT INTO voice_bindings VALUES ('b3','p','character','y',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#,
    ] {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .unwrap();
    }
    let plan = fixture_plan();
    store::insert(&db, "r1", "p", "c", &plan).await.unwrap();
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    Fixture {
        _root: root,
        db,
        state,
        seen: RefCell::new(vec![]),
    }
}

impl Fixture {
    async fn drive(&self, fake: &mut Fake, cancel: &mut watch::Receiver<bool>) {
        drive(&self.db, &self.state, "r1", TEXT, fake, cancel, &|row| {
            self.seen.borrow_mut().push(row)
        })
        .await
        .unwrap();
    }
    async fn run(&self) -> run::Model {
        store::find(&self.db, "r1").await.unwrap()
    }
    async fn statuses(&self) -> Vec<String> {
        store::units(&self.db, "r1")
            .await
            .unwrap()
            .into_iter()
            .map(|u| u.status)
            .collect()
    }
    fn assert_monotonic(&self) {
        let seen = self.seen.borrow();
        assert!(
            seen.windows(2)
                .all(|w| w[0].completed_units <= w[1].completed_units),
            "progress never moves backwards"
        );
    }
}

fn fixture_plan() -> Plan {
    let mut start = 0u32;
    let units = UNITS
        .iter()
        .enumerate()
        .map(|(i, (text, voice))| {
            let range = ByteRange {
                start,
                end: start + text.len() as u32,
            };
            start = range.end;
            PlannedUnit {
                segment_id: format!("s{i}"),
                range,
                line: 0,
                target: (match i {
                    2 => BindingTarget::Character {
                        character_id: "x".into(),
                    },
                    3 => BindingTarget::Character {
                        character_id: "y".into(),
                    },
                    _ => BindingTarget::Narrator,
                })
                .into(),
                voice: (*voice).into(),
                character_name: None,
                config: None,
                empty: text.trim().is_empty(),
            }
        })
        .collect();
    Plan {
        version_id: Some("v1".into()),
        source_id: "s".into(),
        text_semantics: "test-model:test-text".into(),
        source_sha256: "sha".into(),
        backend: "kokoro".into(),
        model: "1.1-zh-g2pw".into(),
        device: crate::chapter_audio::plan::SynthesisDevice::Cpu,
        units,
    }
}

fn idle() -> (watch::Sender<bool>, watch::Receiver<bool>) {
    watch::channel(false)
}

#[tokio::test]
async fn model_load_failure_is_located_and_resume_keeps_the_completed_model() {
    struct Switching {
        loaded: Option<UnitConfig>,
        loads: Vec<String>,
        fail_moss: bool,
        fake: Fake,
    }

    impl UnitSynth for Switching {
        fn needs_load(&self, config: &UnitConfig) -> bool {
            self.loaded.as_ref() != Some(config)
        }

        async fn load(&mut self, config: UnitConfig) -> Result<(), String> {
            self.loads.push(config.model.clone());
            if self.fail_moss && config.backend == "moss" {
                return Err("test model load failed".into());
            }
            self.loaded = Some(config);
            Ok(())
        }

        async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
            self.fake.synthesize(text, voice).await
        }
    }

    let fx = fixture().await;
    let mut mixed = fixture_plan();
    for unit in mixed.units.iter_mut().filter(|unit| !unit.empty) {
        unit.config = Some(UnitConfig {
            backend: mixed.backend.clone(),
            model: mixed.model.clone(),
            device: mixed.device,
            text_semantics: mixed.text_semantics.clone(),
        });
    }
    let moss = mixed.units[2].config.as_mut().unwrap();
    moss.backend = "moss".into();
    moss.model = "nano-candle".into();

    store::finish(
        &fx.db,
        "r1",
        terminal(ChapterAudioStatus::Cancelled, None, None, None),
    )
    .await
    .unwrap();
    store::insert(&fx.db, "mixed", "p", "c", &mixed)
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
        &fx.db,
        &fx.state,
        "mixed",
        TEXT,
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
    changed.units[2].config.as_mut().unwrap().text_semantics = "changed-resource".into();
    assert!(!store::resumable(&failed, &changed, &units));
    assert!(store::resumable(&failed, &mixed, &units));

    store::resume(&fx.db, "mixed").await.unwrap();
    let mut synth = Switching {
        loaded: None,
        loads: vec![],
        fail_moss: false,
        fake: Fake::default(),
    };
    drive(
        &fx.db,
        &fx.state,
        "mixed",
        TEXT,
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
async fn passes_original_special_characters_to_backend() {
    let fx = fixture().await;
    let text = TEXT.replace("[Hello]", "['🙂]");
    assert_eq!(text.len(), TEXT.len());
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    drive(
        &fx.db,
        &fx.state,
        "r1",
        &text,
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
            "UPDATE chapter_audio_units SET status = 'empty'",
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
    assert!(!temporary(&path).exists(), "no staged file is left behind");
    // 目标目录不存在时写入失败，且不产生目标文件。
    let missing = root.path().join("missing/unit.wav");
    assert!(write_wav(&missing, &pcm).is_err());
    assert!(!missing.exists());
}

#[tokio::test]
async fn resume_only_synthesizes_unsettled_units_and_keeps_audio() {
    let fx = fixture().await;
    let mut failing = Fake {
        fail_at: Some(2),
        ..Default::default()
    };
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut failing, &mut receiver).await;
    let run = fx.run().await;
    assert_eq!(run.status, "failed");
    assert_eq!(run.completed_units, 3, "empty + two spoken units settled");

    // 续跑：只允许失败/未做的单元再次进入引擎。
    let row = store::resume(&fx.db, "r1").await.unwrap();
    assert_eq!(row.status, "queued");
    assert_eq!(row.completed_units, 2, "counting restarts from kept audio");
    let first = std::fs::read(fx.state.unit_path("r1", 0)).unwrap();
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;

    assert_eq!(fake.calls.len(), 1, "only the failed unit runs again");
    let run = fx.run().await;
    assert_eq!(run.status, "succeeded");
    assert_eq!(run.completed_units, 4, "exact settled count at terminal");
    assert_eq!(run.failed_index, None);
    assert_eq!(
        std::fs::read(fx.state.unit_path("r1", 0)).unwrap(),
        first,
        "kept unit audio is not regenerated"
    );
    let statuses = fx.statuses().await;
    assert_eq!(statuses.iter().filter(|s| *s == "done").count(), 3);
}

#[tokio::test]
async fn derived_runs_synthesize_only_changed_units_and_adopt_on_success() {
    use crate::database::entity::chapter_audio_unit as unit;
    let fx = fixture().await;
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    let base = fx.run().await;
    assert_eq!(base.adoption, "adopted");
    let first_final = std::fs::read(fx.state.final_path("r1")).unwrap();

    // 第 3 个单元换声：计划已变化，不能续跑原任务；派生后只有它进入引擎。
    let mut plan = fixture_plan();
    plan.units[3].voice = "zm_009".into();
    fx.db
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE voice_bindings SET content = replace(content, 'zf_001', 'zm_009') WHERE id = 'b3'",
        ))
        .await
        .unwrap();
    let base_units = store::units(&fx.db, "r1").await.unwrap();
    assert!(!store::resumable(&base, &plan, &base_units));
    let scope = store::redo_scope(&base, &base_units, &plan, |row: &unit::Model| {
        row.media_id
            .as_deref()
            .and_then(|id| fx.state.media_path(id))
            .is_some()
    });
    assert_eq!(scope.redo_indexes, vec![3]);
    store::derive(
        &fx.db,
        &fx.state,
        store::Derivation {
            run_id: "r2",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &base,
            kind: ChapterAudioKind::Redo,
        },
        &scope,
    )
    .await
    .unwrap();
    let mut fake = Fake::default();
    drive(
        &fx.db,
        &fx.state,
        "r2",
        TEXT,
        &mut fake,
        &mut receiver,
        &|_| {},
    )
    .await
    .unwrap();
    assert_eq!(
        fake.calls,
        vec![("第三句。".to_owned(), "zm_009".to_owned())],
        "only the changed unit reaches the engine"
    );
    let done = store::find(&fx.db, "r2").await.unwrap();
    assert_eq!(done.status, "succeeded");
    assert_eq!(done.adoption, "adopted");
    assert_eq!(
        store::find(&fx.db, "r1").await.unwrap().adoption,
        "none",
        "the previous version yields"
    );
    assert_eq!(
        std::fs::read(fx.state.final_path("r1")).unwrap(),
        first_final,
        "the previous version is untouched"
    );
    for index in [0u32, 2] {
        assert_eq!(
            std::fs::read(fx.state.unit_path("r2", index)).unwrap(),
            std::fs::read(fx.state.unit_path("r1", index)).unwrap(),
            "inherited unit {index} keeps its audio"
        );
    }
    // 整章拼接按正文顺序：沿用单元保持原幅值，只有第 3 个单元是新合成的。
    let mut reader = hound::WavReader::open(fx.state.final_path("r2")).unwrap();
    let samples: Vec<i16> = reader.samples::<i16>().map(|s| s.unwrap()).collect();
    assert_eq!(samples.len(), 720);
    for (offset, expected) in [(100, 3276), (340, 6553), (580, 3276)] {
        assert_eq!(samples[offset], expected, "sample {offset}");
    }
}

#[tokio::test]
async fn retakes_finish_pending_until_the_user_decides() {
    let fx = fixture().await;
    let mut fake = Fake::default();
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    let base = fx.run().await;
    let scope = store::retake_scope(&store::units(&fx.db, "r1").await.unwrap(), &[3]).unwrap();
    store::derive(
        &fx.db,
        &fx.state,
        store::Derivation {
            run_id: "r2",
            project_id: "p",
            chapter_id: "c",
            plan: &fixture_plan(),
            parent: &base,
            kind: ChapterAudioKind::Retake,
        },
        &scope,
    )
    .await
    .unwrap();
    let mut fake = Fake::default();
    drive(
        &fx.db,
        &fx.state,
        "r2",
        TEXT,
        &mut fake,
        &mut receiver,
        &|_| {},
    )
    .await
    .unwrap();
    assert_eq!(
        fake.calls.len(),
        1,
        "only the retaken unit reaches the engine"
    );
    let take = store::find(&fx.db, "r2").await.unwrap();
    assert_eq!(take.status, "succeeded");
    assert_eq!(take.adoption, "pending");
    assert_eq!(
        store::find(&fx.db, "r1").await.unwrap().adoption,
        "adopted",
        "the current version keeps its place until the user decides"
    );
}

#[tokio::test]
async fn resume_refuses_when_frozen_inputs_changed() {
    let fx = fixture().await;
    let mut fake = Fake {
        fail_at: Some(2),
        ..Default::default()
    };
    let (_cancel, mut receiver) = idle();
    fx.drive(&mut fake, &mut receiver).await;
    let run = fx.run().await;
    assert_eq!(run.status, "failed");

    let current = super::store::find(&fx.db, "r1").await.unwrap();
    let units = super::store::units(&fx.db, "r1").await.unwrap();
    // 与执行时的计划一致：从行重建的计划指纹应当匹配。
    let mut rebuilt = fixture_plan();
    assert!(super::store::resumable(&current, &rebuilt, &units));
    for device in [SynthesisDevice::Cuda, SynthesisDevice::Metal] {
        rebuilt.device = device;
        assert!(!super::store::resumable(&current, &rebuilt, &units));
    }
    rebuilt.device = SynthesisDevice::parse(&current.device).unwrap();
    assert!(super::store::resumable(&current, &rebuilt, &units));
    let mut legacy = current.clone();
    legacy.text_semantics = "backend-owned-text-v1".into();
    assert!(!super::store::resumable(&legacy, &rebuilt, &units));
    legacy.text_semantics = "future-version".into();
    assert!(!super::store::resumable(&legacy, &rebuilt, &units));
    rebuilt.text_semantics = "new-model:test-text".into();
    assert!(!super::store::resumable(&current, &rebuilt, &units));
    rebuilt.text_semantics = "test-model:new-text".into();
    assert!(!super::store::resumable(&current, &rebuilt, &units));
    rebuilt.text_semantics = current.text_semantics.clone();
    // 任何指纹成分变化都拒绝续跑：版本、模型、单元音色、单元范围。
    rebuilt.version_id = Some("v2".into());
    assert!(!super::store::resumable(&current, &rebuilt, &units));
    let mut rebuilt = fixture_plan();
    rebuilt.model = "other-model".into();
    assert!(!super::store::resumable(&current, &rebuilt, &units));
    let mut rebuilt = fixture_plan();
    rebuilt.units[3].voice = "zm_010".into();
    assert!(!super::store::resumable(&current, &rebuilt, &units));
    let mut rebuilt = fixture_plan();
    rebuilt.units[3].range.end -= 1;
    assert!(!super::store::resumable(&current, &rebuilt, &units));
}

/// 真实整章验收（显式、需要就绪权重）：自撰公开样文，多音色按正文顺序合成，
/// 走完整 `drive` 循环与产物发布。与 `cached_nano_synthesis` 同一显式类别。
#[tokio::test(flavor = "current_thread")]
#[ignore = "explicit real synthesis using prepared weights only"]
async fn real_kokoro_generates_a_multi_voice_chapter_in_order() -> anyhow::Result<()> {
    let hub_cache = std::env::var_os("CASTGLEAN_HUB_CACHE").expect("set CASTGLEAN_HUB_CACHE");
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
                    character_name: None,
                    config: None,
                    empty,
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
            text_semantics: "test-model:test-text".into(),
            source_sha256: "sha".into(),
            backend: "kokoro".into(),
            model: "1.1-zh-g2pw".into(),
            device: crate::chapter_audio::plan::SynthesisDevice::Cpu,
            units,
        };
        store::insert(&db, "r-real", "p", "c", &plan).await?;
        let state = ChapterAudioState::new(dir.path().join("audio"));

        let mut options = talechime::ModelOptions::new("kokoro", &root);
        options.model = Some("1.1-zh-g2pw".into());
        options.device = talechime::Device::Cpu;
        let started = std::time::Instant::now();
        let mut engine = talechime::Engine::load(&registry, options, |_| {}).await?;
        let loading = started.elapsed();
        let (cancel, mut receiver) = watch::channel(false);
        let seen = RefCell::new(Vec::new());
        drive(
            &db,
            &state,
            "r-real",
            &text,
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
        if let Some(output) = std::env::var_os("CASTGLEAN_AUDIO_OUTPUT") {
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

#[cfg(not(windows))]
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
                cache_dir: std::env::var_os("CASTGLEAN_HUB_CACHE")
                    .ok_or_else(|| anyhow::anyhow!("set CASTGLEAN_HUB_CACHE"))?
                    .into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let config = |backend: &str, model: &str| UnitConfig {
            backend: backend.into(),
            model: model.into(),
            device: SynthesisDevice::Cpu,
            text_semantics: UnitConfig::current(&registry, backend, model).unwrap(),
        };
        let kokoro = config("kokoro", "1.1-zh-g2pw");
        let moss = config("moss", "nano-candle");
        for config in [&kokoro, &moss] {
            anyhow::ensure!(
                registry.resource_status(&config.backend, Some(&config.model)).await?
                    == talechime::ResourceStatus::Ready,
                "model resources are unavailable: {}/{}", config.backend, config.model
            );
        }
        let mut plan = fixture_plan();
        plan.text_semantics = kokoro.text_semantics.clone();
        // Keep the original task fixture for the regular tests. This run stores
        // the same legacy chapter-wide configuration as a pre-upgrade task.
        store::finish(
            &fx.db, "r1",
            terminal(ChapterAudioStatus::Cancelled, None, None, None),
        ).await?;
        store::insert(&fx.db, "legacy", "p", "c", &plan).await?;
        let (_signal, mut cancel) = idle();
        let mut synth = ChapterSynth::new(registry, cancel.clone());
        let start = std::time::Instant::now();
        drive(&fx.db, &fx.state, "legacy", TEXT, &mut synth, &mut cancel, &|_| {}).await?;
        synth.close().await.map_err(anyhow::Error::msg)?;
        let base = store::find(&fx.db, "legacy").await?;
        anyhow::ensure!(base.adoption == "adopted", "original synthesis failed: {:?}", base.error_detail);
        let base_units = store::units(&fx.db, "legacy").await?;

        fx.db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE voice_bindings SET content = replace(replace(replace(content, 'kokoro', 'moss'), '1.1-zh-g2pw', 'nano-candle'), 'zm_009', 'Weiguo') WHERE id = 'b2'",
        )).await?;
        for unit in plan.units.iter_mut().filter(|unit| !unit.empty) {
            unit.config = Some(kokoro.clone());
        }
        plan.units[2].config = Some(moss);
        plan.units[2].voice = "Weiguo".into();
        let scope = store::redo_scope(&base, &base_units, &plan, |unit| fx.state.readable_unit(unit));
        assert_eq!(scope.redo_indexes, [2]);
        store::derive(&fx.db, &fx.state, store::Derivation {
            run_id: "mixed",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &base,
            kind: ChapterAudioKind::Redo,
        }, &scope).await?;
        drive(&fx.db, &fx.state, "mixed", TEXT, &mut synth, &mut cancel, &|_| {}).await?;
        synth.close().await.map_err(anyhow::Error::msg)?;
        let mixed = store::find(&fx.db, "mixed").await?;
        anyhow::ensure!(mixed.adoption == "adopted", "mixed synthesis failed: {:?}", mixed.error_detail);
        for index in [0, 3] {
            assert_eq!(
                std::fs::read(fx.state.unit_path("legacy", index))?,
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

        super::super::arrangement::edit(
            &fx.db, "p", "mixed", 0, "keep-a-pause",
            super::super::arrangement::ChapterPauseEdit::Set { after_index: 0, duration_ms: 750 },
        ).await?;
        let playback = super::super::playback::prepare(&fx.db, &fx.state, "p", "mixed", 0, false).await?;
        assert_eq!(playback.entries.iter().map(|entry| entry.unit_index).collect::<Vec<_>>(), [0, 0, 2, 3]);
        let inputs = playback.entries.iter().map(|entry| fx.state.media_path(&entry.media_id).unwrap()).collect::<Vec<_>>();
        let output = fx._root.path().join("export.wav");
        let duration = super::super::export::materialize(&inputs, &output, || false)?;
        let timeline = playback.entries.iter().map(|entry| entry.duration_ms).sum::<f64>();
        assert!((duration - timeline).abs() < 0.03);
        eprintln!("Kokoro CPU → mixed MOSS CPU redo: {:?}, export {duration:.0} ms", start.elapsed());
        Ok(())
    }).await
}

#[cfg(not(windows))]
#[tokio::test(flavor = "current_thread")]
#[ignore = "explicit CPU cache benchmark using prepared Kokoro, MOSS or VoxCPM weights"]
async fn benchmark_chapter_cpu_model_cache() -> anyhow::Result<()> {
    talechime::run_local(async {
        let pair = std::env::var("CASTGLEAN_CPU_CACHE_PAIR")?;
        let mode = std::env::var("CASTGLEAN_CPU_CACHE_MODE")?;
        let (backend, model, other_voice) = match pair.as_str() {
            "moss" => ("moss", "nano-candle", "Weiguo"),
            "voxcpm" => ("voxcpm", "2b-q8_0", "narrator"),
            _ => anyhow::bail!("set CASTGLEAN_CPU_CACHE_PAIR to moss or voxcpm"),
        };
        let memory_override: Option<Box<dyn Fn() -> u64>> = match mode.as_str() {
            // Exercise the production pressure branch on the first CPU switch.
            "single" => Some(Box::new(|| 0)),
            "cached" => None,
            "lifecycle" if pair == "moss" => None,
            _ => anyhow::bail!("set CASTGLEAN_CPU_CACHE_MODE to single, cached, or lifecycle with moss"),
        };
        let fx = fixture().await;
        let registry = talechime::Registry::with_storage_paths(
            fx._root.path().join("engine-data"),
            fx._root.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::env::var_os("CASTGLEAN_HUB_CACHE")
                    .ok_or_else(|| anyhow::anyhow!("set CASTGLEAN_HUB_CACHE"))?
                    .into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let config = |backend: &str, model: &str| UnitConfig {
            backend: backend.into(),
            model: model.into(),
            device: SynthesisDevice::Cpu,
            text_semantics: UnitConfig::current(&registry, backend, model).unwrap(),
        };
        let kokoro = config("kokoro", "1.1-zh-g2pw");
        let other = config(backend, model);
        for config in [&kokoro, &other] {
            anyhow::ensure!(
                registry.resource_status(&config.backend, Some(&config.model)).await?
                    == talechime::ResourceStatus::Ready,
                "model resources are unavailable: {}/{}", config.backend, config.model
            );
        }

        let sentences = ["晨光照进小屋。", "我们沿着河边走。", "树叶在风中摇动。", "远处传来一阵钟声。"];
        let text = sentences.concat();
        store::finish(&fx.db, "r1", terminal(ChapterAudioStatus::Cancelled, None, None, None)).await?;
        fx.db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapters SET \"end\" = ? WHERE id = 'c'",
            [(text.len() as i32).into()],
        )).await?;
        let mut plan = fixture_plan();
        plan.text_semantics = kokoro.text_semantics.clone();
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
                character_name: None,
                voice: if alternate { other_voice } else { "zf_001" }.into(),
                config: Some(if alternate { other.clone() } else { kokoro.clone() }),
                empty: false,
            }
        }).collect();
        store::insert(&fx.db, "cpu-cache-bench", "p", "c", &plan).await?;
        if mode == "lifecycle" {
            return exercise_cpu_cache_lifecycle(&fx, registry, &text, kokoro, other).await;
        }

        let (_sender, mut cancel) = idle();
        let mut synth = ChapterSynth::new(registry, cancel.clone());
        synth.memory_override = memory_override;
        synth.benchmark_seed = Some(42);
        let first = std::cell::Cell::new(None);
        let started = std::time::Instant::now();
        let result = drive(&fx.db, &fx.state, "cpu-cache-bench", &text, &mut synth, &mut cancel, &|row| {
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

#[cfg(not(windows))]
async fn exercise_cpu_cache_lifecycle(
    fx: &Fixture,
    registry: talechime::Registry,
    text: &str,
    first_config: UnitConfig,
    second_config: UnitConfig,
) -> anyhow::Result<()> {
    const RUN: &str = "cpu-cache-bench";
    let make_synth = |cancel| {
        let mut synth = ChapterSynth::new(registry.clone(), cancel);
        synth.memory_override = Some(Box::new(|| 16 << 30));
        synth.benchmark_seed = Some(42);
        synth
    };
    let (sender, mut cancel) = idle();
    let mut synth = make_synth(cancel.clone());
    let result = drive(
        &fx.db,
        &fx.state,
        RUN,
        text,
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

    store::resume(&fx.db, RUN).await?;
    let (_sender, mut cancel) = idle();
    let mut synth = make_synth(cancel.clone());
    let remaining = RefCell::new(Vec::new());
    drive(
        &fx.db,
        &fx.state,
        RUN,
        text,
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
