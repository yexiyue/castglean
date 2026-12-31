//! Real offline trial. The project, private bundles and library are temporary.
use super::*;
use crate::chapter_audio::plan;
use crate::engine::EngineState;
use std::path::PathBuf;
use std::time::Instant;

mod fixtures;
use fixtures::CHAPTERS;

fn engine(root: &Path) -> anyhow::Result<EngineState> {
    Ok(EngineState::new(
        root.join("settings.json"),
        std::env::var_os("TALETWILL_HUB_CACHE")
            .ok_or_else(|| anyhow::anyhow!("set TALETWILL_HUB_CACHE"))?
            .into(),
        root.join("engine"),
        root.join("cache"),
    ))
}

async fn setup(
    root: &Path,
    db: &DatabaseConnection,
    folder: &Path,
    revision: &str,
) -> anyhow::Result<()> {
    fixtures::project(root, db).await?;
    let roles = fixtures::install(root, folder, revision)?;
    let source = crate::chapter_analysis::analysis_binding(db, "p", "c1").await?;
    let scope = plan::casting_scope(db, &store::sources_root(root), &source).await?;
    crate::voice_binding::suggest::cast_trial(db, &source, &scope, roles).await
}

#[tokio::test]
async fn private_bundles_feed_frozen_shortlists_and_automatic_cast() -> anyhow::Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let db = crate::database::open(&root.join("book.sqlite3")).await?;
    let mut rows = String::new();
    for (index, key) in ["N1", "N2", "D1", "D2"].into_iter().enumerate() {
        rows.push_str(&format!("{key}\t测试素材。\n"));
        let mut writer = hound::WavWriter::create(
            root.join(format!("{key}.wav")),
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )?;
        for i in 0..24000 {
            writer.write_sample(((i % (60 + index)) as i16 - 30) * 100)?;
        }
        writer.finalize()?;
    }
    std::fs::write(root.join("references.tsv"), rows)?;
    setup(root, &db, root, "test-revision").await
}

async fn render(
    root: &Path,
    db: &DatabaseConnection,
    index: usize,
    output: Option<&Path>,
) -> anyhow::Result<Vec<Vec<u8>>> {
    let state = ChapterAudioState::new(root.join("audio"));
    let engine = engine(root)?;
    let (chapter, lines, keys) = CHAPTERS[index];
    let sources = store::sources_root(root);
    let source = crate::chapter_analysis::analysis_binding(db, "p", chapter).await?;
    let text = crate::chapter_analysis::read_analysis_text(&sources, &source)?;
    let bindings = crate::voice_binding::project_bindings(db, "p").await?;
    let started = Instant::now();
    let request = plan::Request {
        use_wetts: false,
        project_id: "p",
        chapter_id: chapter,
        auto_style: false,
        input: ChapterAudioInput::MultiRole {
            device: Some(ChapterAudioDeviceChoice::Metal),
        },
    };
    let plan = match plan::build(db, &sources, &engine, request, |_, _, _| {
        Ok(InferenceDevice::Metal)
    })
    .await?
    {
        plan::Outcome::Blocked(errors) => {
            anyhow::bail!("preflight blockers: {}", serde_json::to_string(&errors)?)
        }
        plan::Outcome::Ready(plan) => plan,
    };
    assert_eq!(plan.units.len(), 4);
    for ((unit, line), key) in plan.units.iter().zip(lines).zip(keys) {
        assert_eq!(
            &text[unit.range.start as usize..unit.range.end as usize],
            line
        );
        assert_eq!(unit.voice, key.to_lowercase());
        let binding = bindings
            .iter()
            .find(|b| b.target.character_id().unwrap_or("N1") == key)
            .unwrap();
        let config = unit.config.as_ref().unwrap();
        assert!(config.matches_binding(binding));
        assert_eq!(config.engine.device, InferenceDevice::Metal);
    }
    println!("{chapter} preflight {:?}", started.elapsed());
    let (_signal, mut cancel) = idle();
    let mut synth = ChapterSynth::new(
        engine.registry()?,
        engine.voice_library_root(),
        cancel.clone(),
    );
    synth.benchmark_seed = Some(3279);
    if index == 0 {
        let start = Instant::now();
        for (unit, key) in plan.units.iter().zip(keys) {
            let config = unit.config.as_ref().unwrap();
            if synth.needs_load(&config.engine) {
                synth
                    .load(config.engine.clone())
                    .await
                    .map_err(anyhow::Error::msg)?;
            }
            let preview = synth
                .synthesize(Utterance {
                    continuous: false,
                    text: "车到了，我们走吧。",
                    voice: &unit.voice,
                    reference: config.reference.as_ref(),
                    style: None,
                })
                .await
                .map_err(anyhow::Error::msg)?;
            assert!(preview.samples.iter().all(|v| v.is_finite()));
            assert!(preview.samples.iter().any(|v| v.abs() > 0.0001));
            if let Some(dir) = output {
                write_wav(&dir.join(format!("preview-{key}.wav")), &preview)
                    .map_err(anyhow::Error::msg)?;
            }
        }
        println!(
            "four short previews using resolved clone references {:?}",
            start.elapsed()
        );
        synth.close().await.map_err(anyhow::Error::msg)?;
    }
    store::insert(
        db,
        chapter,
        "p",
        chapter,
        &plan,
        store::SourceCheck::Live(&engine, &plan),
    )
    .await?;
    let start = Instant::now();
    drive(
        ChapterRun {
            app: None,
            db,
            state: &state,
            run_id: chapter,
        },
        &text,
        || None,
        &mut synth,
        &mut cancel,
        &|_| {},
    )
    .await?;
    synth.close().await.map_err(anyhow::Error::msg)?;
    let run = store::find(db, chapter).await?;
    anyhow::ensure!(
        run.adoption == "adopted" && run.completed_units == 4,
        "{chapter}: {:?} {:?}",
        run.status,
        run.error_detail
    );
    let rows = store::units(db, chapter).await?;
    assert_eq!(rows.len(), 4);
    let mut recordings = vec![];
    for (i, row) in rows.iter().enumerate() {
        assert_eq!(row.voice, keys[i].to_lowercase());
        let path = state.unit_path(chapter, i as u32);
        let mut reader = hound::WavReader::open(&path)?;
        assert!(reader.samples::<i16>().any(|s| s.is_ok_and(|v| v != 0)));
        let bytes = std::fs::read(path)?;
        if let Some(dir) = output {
            std::fs::write(dir.join(format!("{chapter}-{i}-{}.wav", keys[i])), &bytes)?;
        }
        recordings.push(bytes);
    }
    println!(
        "{chapter} four library units adopted in {:?}",
        start.elapsed()
    );
    Ok(recordings)
}

#[tokio::test(flavor = "current_thread")]
#[ignore = "requires four internal trial references and cached Qwen 1.7B Base on Metal"]
async fn real_library_chapters_reopen_and_reuse() -> anyhow::Result<()> {
    talechime::run_local(async {
        let output = std::env::var_os("TALETWILL_TRIAL_OUTPUT").map(PathBuf::from);
        // A fresh test process must reconstruct the plan from the first
        // process's database and installed library, without the source bundles.
        if let Some(path) = std::env::var_os("TALETWILL_TRIAL_REOPEN") {
            let root = std::fs::canonicalize(path)?;
            anyhow::ensure!(
                root.parent() == Some(std::env::temp_dir().canonicalize()?.as_path())
                    && root
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .starts_with("taletwill-trial-")
                    && root.join("book.sqlite3").is_file()
                    && std::env::var("HF_HUB_OFFLINE").as_deref() == Ok("1")
                    && std::env::var_os("TALETWILL_TRIAL_REFS").is_none(),
                "expected isolated offline trial"
            );
            let db = crate::database::open(&root.join("book.sqlite3")).await?;
            store::recover(&db, &ChapterAudioState::new(root.join("audio"))).await?;
            assert_eq!(store::find(&db, "c1").await?.adoption, "adopted");
            render(&root, &db, 1, output.as_deref()).await?;
            db.close().await?;
            return Ok(());
        }
        let tmp = tempfile::Builder::new()
            .prefix("taletwill-trial-")
            .tempdir()?;
        let root = tmp.path();
        let path = root.join("book.sqlite3");
        let db = crate::database::open(&path).await?;
        let folder = PathBuf::from(
            std::env::var_os("TALETWILL_TRIAL_REFS")
                .ok_or_else(|| anyhow::anyhow!("set TALETWILL_TRIAL_REFS"))?,
        );
        if let Some(dir) = &output {
            std::fs::create_dir(dir)?;
        }
        let revision =
            crate::engine::catalog::text_revision(&engine(root)?.registry()?, "qwen", "1.7b-base")
                .ok_or_else(|| anyhow::anyhow!("missing Qwen Base"))?;
        setup(root, &db, &folder, &revision).await?;
        let original = render(root, &db, 0, output.as_deref()).await?;
        let first = store::units(&db, "c1").await?;
        db.close().await?;
        let status = std::process::Command::new(std::env::current_exe()?)
            .args([
                "real_library_chapters_reopen_and_reuse",
                "--ignored",
                "--nocapture",
            ])
            .env("TALETWILL_TRIAL_REOPEN", root)
            .env_remove("TALETWILL_TRIAL_REFS")
            .env("HF_HUB_OFFLINE", "1")
            .status()?;
        anyhow::ensure!(status.success(), "offline chapter process failed {status}");
        let db = crate::database::open(&path).await?;
        assert_eq!(store::find(&db, "c2").await?.adoption, "adopted");
        let state = ChapterAudioState::new(root.join("audio"));
        store::recover(&db, &state).await?;
        let restored = store::units(&db, "c1").await?;
        assert_eq!(restored.len(), original.len());
        assert_eq!(store::find(&db, "c1").await?.adoption, "adopted");
        for (index, bytes) in original.iter().enumerate() {
            assert_eq!(first[index].media_id, restored[index].media_id);
            let media = restored[index]
                .media_id
                .as_deref()
                .expect("published media");
            let path = state.media_path(media).expect("reopened media");
            anyhow::ensure!(
                std::fs::read(path)? == *bytes,
                "first chapter unit {index} changed"
            );
        }
        println!("offline restart preserved first chapter media ids and bytes");
        anyhow::Ok(())
    })
    .await
}
