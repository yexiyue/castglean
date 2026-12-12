//! 循环测试：顺序与拼接、单元失败、取消与格式漂移，均不加载模型。
use super::*;
use crate::chapter_analysis::ByteRange;
use crate::chapter_audio::plan::split_range as split_range_pub;
use crate::chapter_audio::{
    plan::{Plan, PlannedUnit},
    reuse,
};
use crate::voice_binding::BindingTarget;
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use std::cell::RefCell;
use std::path::Path;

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
        store::insert(
            db,
            "integrated-run",
            "project",
            "chapter",
            &plan,
            store::SourceCheck::Current,
        )
        .await?;
        let registry = engine_state.registry()?;
        let mut options = talechime::ModelOptions::new("kokoro", root.join("engine-data"));
        options.model = Some("1.1-zh-g2pw".into());
        options.device = talechime::Device::Cpu;
        let mut engine = talechime::Engine::load(&registry, options, |_| {}).await?;
        let (_cancel, mut receiver) = watch::channel(false);
        drive(
            ChapterRun {
                db,
                state: &state,
                run_id: "integrated-run",
            },
            text,
            || None,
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
    instructions: Vec<Option<String>>,
    fail_at: Option<usize>,
    drift_at: Option<usize>,
    cancel_at: Option<(usize, watch::Sender<bool>)>,
}

impl UnitSynth for Fake {
    async fn synthesize(&mut self, utterance: Utterance<'_>) -> Result<Pcm, String> {
        let Utterance { text, voice, style } = utterance;
        self.instructions.push(style.map(str::to_owned));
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
    store::insert(&db, "r1", "p", "c", &plan, store::SourceCheck::Fixture)
        .await
        .unwrap();
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    Fixture {
        _root: root,
        db,
        state,
        seen: RefCell::new(vec![]),
    }
}

impl Fixture {
    fn job<'a>(&'a self, run_id: &'a str) -> ChapterRun<'a> {
        ChapterRun {
            db: &self.db,
            state: &self.state,
            run_id,
        }
    }

    async fn drive(&self, fake: &mut Fake, cancel: &mut watch::Receiver<bool>) {
        drive(self.job("r1"), TEXT, || None, fake, cancel, &|row| {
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
                config: UnitConfig::fixture(),
                empty: text.trim().is_empty(),
            }
        })
        .collect();
    Plan {
        version_id: Some("v1".into()),
        source_id: "s".into(),
        source_sha256: "sha".into(),
        units,
    }
}

fn idle() -> (watch::Sender<bool>, watch::Receiver<bool>) {
    watch::channel(false)
}

mod generation;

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
    let row = store::resume(&fx.db, "r1", store::SourceCheck::Fixture)
        .await
        .unwrap();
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
    assert!(!reuse::resumable(&base, &plan, &base_units));
    let scope = reuse::redo_scope(&base, &base_units, &plan, |row: &unit::Model| {
        row.media_id
            .as_deref()
            .and_then(|id| fx.state.media_path(id))
            .is_some()
    });
    assert_eq!(scope.redo_indexes(), vec![3]);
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
            source_check: store::SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    let mut fake = Fake::default();
    drive(
        fx.job("r2"),
        TEXT,
        || None,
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
    let units = store::units(&fx.db, "r1").await.unwrap();
    let scope = reuse::retake_scope(&units, &[3]).unwrap();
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
            source_check: store::SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    let mut fake = Fake::default();
    drive(
        fx.job("r2"),
        TEXT,
        || None,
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
    assert!(reuse::resumable(&current, &rebuilt, &units));
    for device in [SynthesisDevice::Cuda, SynthesisDevice::Metal] {
        rebuilt.units[0].config.device = device;
        assert!(!reuse::resumable(&current, &rebuilt, &units));
    }
    rebuilt.units[0].config.device = SynthesisDevice::parse(&current.device).unwrap();
    assert!(reuse::resumable(&current, &rebuilt, &units));
    // Missing or corrupt modern configs cannot fall back to run columns.
    assert!(current.models.is_some());
    let positional = serde_json::to_string(&(
        &current.backend,
        &current.model,
        &current.device,
        &current.text_semantics,
    ))
    .unwrap();
    for missing in [None, Some("invalid".into()), Some(positional)] {
        let mut damaged = units.clone();
        damaged[0].config = missing;
        assert!(!reuse::resumable(&current, &rebuilt, &damaged));
        assert!(
            reuse::redo_scope(&current, &damaged, &rebuilt, |_| true)
                .redo_indexes()
                .contains(&0)
        );
    }
    let mut legacy = current.clone();
    legacy.models = None;
    let mut old_units = units.clone();
    for unit in &mut old_units {
        unit.config = None;
    }
    assert!(reuse::resumable(&legacy, &rebuilt, &old_units));
    for semantics in ["backend-owned-text-v1", "future-version"] {
        legacy.text_semantics = semantics.into();
        assert!(!reuse::resumable(&legacy, &rebuilt, &old_units));
    }
    rebuilt.units[0].config.text_semantics = "new-model:test-text".into();
    assert!(!reuse::resumable(&current, &rebuilt, &units));
    rebuilt.units[0].config.text_semantics = "test-model:new-text".into();
    assert!(!reuse::resumable(&current, &rebuilt, &units));
    rebuilt.units[0].config.text_semantics = current.text_semantics.clone();
    // 任何指纹成分变化都拒绝续跑：版本、模型、单元音色、单元范围。
    rebuilt.version_id = Some("v2".into());
    assert!(!reuse::resumable(&current, &rebuilt, &units));
    let mut rebuilt = fixture_plan();
    rebuilt.units[0].config.model = "other-model".into();
    assert!(!reuse::resumable(&current, &rebuilt, &units));
    let mut rebuilt = fixture_plan();
    rebuilt.units[3].voice = "zm_010".into();
    assert!(!reuse::resumable(&current, &rebuilt, &units));
    let mut rebuilt = fixture_plan();
    rebuilt.units[3].range.end -= 1;
    assert!(!reuse::resumable(&current, &rebuilt, &units));
}

mod narration;
mod real_models;
