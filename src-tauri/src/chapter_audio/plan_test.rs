//! 纯核心测试：切分覆盖、归属解析、阻塞聚合与单元映射。
use super::preflight::casting_targets;
use super::segmentation::MAX_UNIT_CHARS;
use super::*;
use crate::voice_binding::VoiceRef;
use serde_json::json;

#[test]
fn unit_snapshots_keep_style_out_of_the_engine_identity() -> anyhow::Result<()> {
    let mut config = UnitConfig::fixture();
    config.engine.backend = "qwen".into();
    config.engine.model = "1.7b-customvoice".into();
    let engine = serde_json::to_value(&config.engine)?;
    assert!(serde_json::from_value::<UnitConfig>(engine.clone()).is_err());
    for (style, state) in [
        (NarrationStyle::Off {}, "off"),
        (NarrationStyle::pending(0), "pending"),
        (NarrationStyle::joyful(), "resolved"),
        (NarrationStyle::explicit(NarrationCue::Anger), "explicit"),
    ] {
        config.style = style;
        let mut snapshot = serde_json::to_value(&config)?;
        assert_eq!(snapshot["engine"], engine);
        assert_eq!(snapshot["style"]["state"], state);
        assert_eq!(
            snapshot["style"].get("cue").is_some(),
            matches!(state, "resolved" | "explicit")
        );
        assert_eq!(
            serde_json::from_value::<UnitConfig>(snapshot.clone())?,
            config
        );
        snapshot["style"]["cue"] = json!(null);
        assert!(serde_json::from_value::<UnitConfig>(snapshot).is_err());
    }
    Ok(())
}

fn assemble(
    text: &str,
    version_id: &str,
    segments: &[Segment],
    characters: &[Character],
    bindings: &[BindingView],
    facts: impl Fn(&str, &str) -> Option<ModelFacts>,
) -> Outcome {
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "source".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    assemble_multirole(
        text,
        &source,
        version_id,
        segments,
        Casting {
            characters,
            bindings,
            group_settings: &[],
        },
        facts,
        PlanOptions {
            cache: None,
            choices: &library::Choices::new(),
            overrides: &BTreeMap::new(),
            auto_style: true,
        },
    )
}

fn segment(id: &str, start: usize, end: usize, attribution: Attribution) -> Segment {
    serde_json::from_value(json!({
        "id": id,
        "range": {"start": start, "end": end},
        "kind": "narration",
        "attribution": attribution,
        "review": "confirmed",
        "evidence": [],
        "reason": "test"
    }))
    .unwrap()
}

fn character(id: &str, name: &str) -> Character {
    serde_json::from_value(json!({
        "id": id,
        "projectId": "p",
        "displayName": name,
        "status": "confirmed",
        "revision": 1,
        "origin": {
            "projectId": "p", "chapterId": "c", "sourceId": "s",
            "sha256": "x", "start": 0, "end": 10
        },
        "evidence": []
    }))
    .unwrap()
}

fn binding(target: BindingTarget, voice: Option<VoiceRef>) -> BindingView {
    BindingView {
        binding_id: format!("b-{}", target.storage_key()),
        target,
        revision: 1,
        voice,
        clone_route: None,
        origin: None,
        updated_at: "1".into(),
    }
}

fn role(id: &str) -> BindingTarget {
    BindingTarget::Character {
        character_id: id.into(),
    }
}

fn preset(backend: &str, model: &str, voice: &str) -> VoiceRef {
    VoiceRef::Preset {
        backend: backend.into(),
        model: model.into(),
        voice: voice.into(),
    }
}

fn kokoro(voices: &'static [&'static str]) -> impl Fn(&str, &str) -> Option<ModelFacts> {
    move |backend, model| {
        (backend == "kokoro" && model == "1.1-zh-g2pw").then(|| ModelFacts {
            text_semantics: "test-model:test-text".into(),
            ready: true,
            preset: true,
            supports_style: false,
            style: NarrationStyle::Off {},
            device: Ok(InferenceDevice::Cpu),
            voices: voices.iter().map(|v| v.to_string()).collect(),
            state: "Ready".into(),
        })
    }
}

fn blocked(outcome: Outcome) -> Vec<ChapterAudioBlocker> {
    match outcome {
        Outcome::Blocked(blockers) => blockers,
        Outcome::Ready(_) => panic!("expected blockers"),
    }
}

fn ready(outcome: Outcome) -> Plan {
    match outcome {
        Outcome::Ready(plan) => plan,
        Outcome::Blocked(blockers) => panic!("unexpected blockers: {blockers:?}"),
    }
}

fn whole(text: &str) -> ByteRange {
    ByteRange {
        start: 0,
        end: text.len() as u32,
    }
}

fn assert_partition(text: &str, range: &ByteRange, units: &[ByteRange]) {
    assert_eq!(units.first().unwrap().start, range.start);
    assert_eq!(units.last().unwrap().end, range.end);
    for pair in units.windows(2) {
        assert_eq!(pair[0].end, pair[1].start, "no gaps or overlaps");
    }
    for unit in units {
        let slice = &text[unit.start as usize..unit.end as usize];
        assert!(slice.chars().count() <= MAX_UNIT_CHARS, "{slice:?}");
    }
}

#[test]
fn split_counts_characters_already_scanned_after_early_sentence_boundary() {
    for boundary in [1, 2, 30, 119] {
        let text = format!("{}。{}", "字".repeat(boundary - 1), "字".repeat(260));
        let range = whole(&text);
        assert_partition(&text, &range, &split_range(&text, range.clone()));
    }
}

#[test]
fn split_prefers_sentence_bounds_and_covers_exactly() {
    let text = "他走了很远。".repeat(60);
    let range = whole(&text);
    let units = split_range(&text, range.clone());
    assert!(units.len() > 1);
    assert_partition(&text, &range, &units);
    for unit in &units {
        assert!(text[unit.start as usize..unit.end as usize].ends_with('。'));
    }
}

#[test]
fn split_keeps_closing_quotes_with_their_sentence() {
    let text = format!("{}“好。”他说。", "字".repeat(MAX_UNIT_CHARS - 4));
    let units = split_range(&text, whole(&text));
    assert_partition(&text, &whole(&text), &units);
    let first = &text[units[0].start as usize..units[0].end as usize];
    assert!(first.ends_with("“好。”"), "closing quote stays: {first:?}");
}

#[test]
fn split_hard_cuts_without_punctuation_and_merges_trailing_space() {
    let text = format!("{} \n\n", "字".repeat(300));
    let range = whole(&text);
    let units = split_range(&text, range.clone());
    assert_eq!(units.len(), 3);
    assert_partition(&text, &range, &units);
    assert_eq!(units.last().unwrap().end, range.end);
    for unit in &units {
        assert!(
            !text[unit.start as usize..unit.end as usize]
                .trim()
                .is_empty()
        );
    }
}

#[test]
fn split_keeps_words_and_numbers_intact_at_the_limit() {
    for expression in [
        "hello-world",
        "don't",
        "S600",
        "12.5%",
        "２０２６/１２/０１",
    ] {
        for prefix in 110..120 {
            let text = format!("{}{expression}结尾", "字".repeat(prefix));
            let units = split_range(&text, whole(&text));
            assert_partition(&text, &whole(&text), &units);
            assert!(
                units.iter().any(|unit| {
                    text[unit.start as usize..unit.end as usize].contains(expression)
                }),
                "expression split: {expression}"
            );
        }
    }
    let text = format!("{}结束", "a".repeat(MAX_UNIT_CHARS + 1));
    let units = split_range(&text, whole(&text));
    assert_eq!(
        &text[units[0].start as usize..units[0].end as usize],
        "a".repeat(MAX_UNIT_CHARS + 1)
    );
}

#[test]
fn split_whitespace_segment_stays_a_single_covering_unit() {
    let text = "前文。\n\n \n后文。";
    let range = ByteRange {
        start: "前文。".len() as u32,
        end: "前文。\n\n \n".len() as u32,
    };
    assert_eq!(split_range(text, range.clone()), vec![range]);
}

#[test]
fn split_never_panics_on_ranges_off_character_boundaries() {
    // 分析校验在上游拒绝此类范围；切分自身只需保持覆盖、不切坏 UTF-8。
    let text = "汉字汉字";
    let misaligned = ByteRange { start: 1, end: 7 };
    assert_eq!(split_range(text, misaligned.clone()), vec![misaligned]);
    let beyond = ByteRange { start: 0, end: 99 };
    assert_eq!(split_range(text, beyond.clone()), vec![beyond]);
}

#[test]
fn assemble_builds_units_with_voices_in_source_order() {
    let narration = "夜色沉了下来。\n";
    let text = format!("{narration}“明天再走吧。”");
    let segments = vec![
        segment("s1", 0, narration.len(), Attribution::Narrator),
        segment(
            "s2",
            narration.len(),
            text.len(),
            Attribution::Resolved {
                character_id: "c1".into(),
            },
        ),
    ];
    let bindings = vec![
        binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        ),
        binding(role("c1"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
    ];
    let plan = ready(assemble(
        &text,
        "v1",
        &segments,
        &[character("c1", "林川")],
        &bindings,
        kokoro(&["zf_001", "zm_008"]),
    ));
    let config = &plan.units[0].config.as_ref().unwrap().engine;
    assert_eq!(
        (config.backend.as_str(), config.model.as_str()),
        ("kokoro", "1.1-zh-g2pw")
    );
    assert_eq!(plan.version_id.as_deref(), Some("v1"));
    assert_eq!(config.text_semantics, "test-model:test-text");
    let voices: Vec<_> = plan.units.iter().map(|u| u.voice.as_str()).collect();
    assert_eq!(voices, ["zf_001", "zm_008"]);
    assert!(plan.units.iter().all(|u| u.config.is_some()));
    let summary = plan.summary();
    assert_eq!(
        (
            summary.unit_count,
            summary.narration_units,
            summary.character_count
        ),
        (2, 1, 1)
    );
}

#[test]
fn assemble_reports_unknown_and_ambiguous_with_first_location() {
    let lines = ["一句话。\n", "又一句。\n", "第三句。"];
    let text = lines.concat();
    let (a, b) = (lines[0].len(), lines[0].len() + lines[1].len());
    let segments = vec![
        segment("s1", 0, a, Attribution::Unknown),
        segment("s2", a, b, Attribution::Unknown),
        segment(
            "s3",
            b,
            text.len(),
            Attribution::Ambiguous {
                character_ids: vec!["c1".into(), "c2".into()],
            },
        ),
    ];
    let blockers = blocked(assemble(
        &text,
        "v1",
        &segments,
        &[character("c1", "甲"), character("c2", "乙")],
        &[],
        kokoro(&["zf_001"]),
    ));
    assert_eq!(blockers.len(), 2, "{blockers:?}");
    let unknown = &blockers[0];
    assert_eq!(unknown.kind, ChapterAudioBlockerKind::UnknownAttribution);
    assert_eq!((unknown.count, unknown.line), (2, 0));
    assert_eq!(unknown.segment_id.as_deref(), Some("s1"));
    let ambiguous = &blockers[1];
    assert_eq!(
        ambiguous.kind,
        ChapterAudioBlockerKind::AmbiguousAttribution
    );
    assert_eq!((ambiguous.count, ambiguous.line), (1, 2));
}

fn three_speakers() -> (String, Vec<Segment>, Vec<Character>) {
    let lines = ["甲说话。\n", "旁白。\n", "乙说话。"];
    let text = lines.concat();
    let (a, b) = (lines[0].len(), lines[0].len() + lines[1].len());
    let segments = vec![
        segment(
            "s1",
            0,
            a,
            Attribution::Resolved {
                character_id: "c1".into(),
            },
        ),
        segment("s2", a, b, Attribution::Narrator),
        segment(
            "s3",
            b,
            text.len(),
            Attribution::Resolved {
                character_id: "c2".into(),
            },
        ),
    ];
    (
        text,
        segments,
        vec![character("c1", "甲"), character("c2", "乙")],
    )
}

#[test]
fn assemble_blocks_missing_and_unbound_targets_without_fallback() {
    let (text, segments, characters) = three_speakers();
    let bindings = vec![
        binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        ),
        binding(role("c2"), None),
    ];
    let blockers = blocked(assemble(
        &text,
        "v1",
        &segments,
        &characters,
        &bindings,
        kokoro(&["zf_001"]),
    ));
    assert_eq!(blockers.len(), 2, "{blockers:?}");
    assert!(
        blockers
            .iter()
            .all(|b| b.kind == ChapterAudioBlockerKind::MissingBinding)
    );
    let names: Vec<_> = blockers
        .iter()
        .map(|b| b.character_name.as_deref().unwrap())
        .collect();
    assert_eq!(names, ["甲", "乙"]);
    assert_eq!(blockers[1].line, 2, "locates the unbound character's line");
}

#[test]
fn assemble_blocks_unconfirmed_clones_and_checks_each_preset_model() {
    let (text, segments, characters) = three_speakers();
    let narrator = binding(
        BindingTarget::Narrator,
        Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
    );
    let library = vec![
        narrator.clone(),
        binding(
            role("c1"),
            Some(VoiceRef::Library {
                id: "voice-a".into(),
            }),
        ),
        binding(role("c2"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
    ];
    let blockers = blocked(assemble(
        &text,
        "v1",
        &segments,
        &characters,
        &library,
        kokoro(&["zf_001", "zm_008"]),
    ));
    assert_eq!(blockers.len(), 1);
    assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::VoiceMissing);
    assert_eq!(
        blockers[0].detail.as_deref(),
        Some("voice-a（请先试听并确认克隆模型）")
    );
    assert_eq!(blockers[0].character_name.as_deref(), Some("甲"));

    let mixed = vec![
        narrator,
        binding(role("c1"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
        binding(role("c2"), Some(preset("moss", "nano-candle", "Weiguo"))),
    ];
    let blockers = blocked(assemble(
        &text,
        "v1",
        &segments,
        &characters,
        &mixed,
        kokoro(&["zf_001", "zm_008"]),
    ));
    assert_eq!(blockers.len(), 1);
    assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::ResourceNotReady);
    assert_eq!(blockers[0].detail.as_deref(), Some("moss/nano-candle"));
    assert_eq!(blockers[0].character_id.as_deref(), Some("c2"));

    for (backend, model) in [("moss", "nano-candle"), ("kokoro", "1.1-zh")] {
        let mut mixed = mixed.clone();
        mixed[2].voice = Some(preset(backend, model, "Weiguo"));
        let assemble_devices = |device| {
            assemble(&text, "v1", &segments, &characters, &mixed, |b, m| {
                if (b, m) == (backend, model) {
                    kokoro(&["Weiguo"])("kokoro", "1.1-zh-g2pw")
                        .map(|facts| ModelFacts { device, ..facts })
                } else {
                    kokoro(&["zf_001", "zm_008"])(b, m)
                }
            })
        };
        let plan = ready(assemble_devices(Ok(InferenceDevice::Metal)));
        assert_eq!(plan.models().len(), 2);
        assert!(plan.units.iter().any(|unit| {
            unit.voice == "Weiguo" && unit.config.as_ref().unwrap().engine.model == model
        }));
        let blockers = blocked(assemble_devices(Err(
            ChapterAudioBlockerKind::MetalUnavailable,
        )));
        assert_eq!(blockers.len(), 1);
        assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::MetalUnavailable);
        assert_eq!(blockers[0].character_id.as_deref(), Some("c2"));
    }
}

#[test]
fn both_modes_use_the_same_style_for_speech_and_skip_whitespace() {
    let text = "前章。好开心！  ";
    let start = "前章。".len();
    let end = text.trim_end().len();
    let mut source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "source".into(),
        sha256: "sha".into(),
        start: start as u32,
        end: end as u32,
    };
    let voice = preset("qwen", "1.7b-customvoice", "uncle_fu");
    let facts = |_: &str, _: &str| {
        Some(ModelFacts {
            text_semantics: "test".into(),
            ready: true,
            preset: true,
            supports_style: true,
            style: NarrationStyle::pending(start as u32),
            device: Ok(InferenceDevice::Cpu),
            voices: vec!["uncle_fu".into()],
            state: "Ready".into(),
        })
    };
    let single = ready(assemble_narrator(
        text,
        &source,
        Some(voice.clone()),
        facts,
        PlanOptions {
            cache: None,
            choices: &library::Choices::new(),
            overrides: &BTreeMap::new(),
            auto_style: true,
        },
    ));
    source.end = text.len() as u32;
    let segments = [
        segment(
            "s1",
            start,
            end,
            Attribution::Resolved {
                character_id: "x".into(),
            },
        ),
        segment("s2", end, text.len(), Attribution::Unassigned),
    ];
    let multi = ready(assemble_multirole(
        text,
        &source,
        "v1",
        &segments,
        Casting {
            characters: &[character("x", "小林")],
            bindings: &[binding(role("x"), Some(voice))],
            group_settings: &[],
        },
        facts,
        PlanOptions {
            cache: None,
            choices: &library::Choices::new(),
            overrides: &BTreeMap::new(),
            auto_style: true,
        },
    ));
    assert_eq!(
        single.units[0].config.as_ref().unwrap().style,
        NarrationStyle::pending(start as u32)
    );
    assert_eq!(single.units[0].config, multi.units[0].config);
    assert_eq!(single.units[0].range, multi.units[0].range);
    assert!(multi.units[1].config.is_none());
}

#[test]
fn explicit_override_applies_without_auto_style_on_supported_models_only() {
    let text = "第一句。第二句。";
    let cut = "第一句。".len();
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "source".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    let segments = [
        segment("s1", 0, cut, Attribution::Narrator),
        segment(
            "s2",
            cut,
            text.len(),
            Attribution::Resolved {
                character_id: "x".into(),
            },
        ),
    ];
    let overrides = BTreeMap::from([
        (
            ByteRange {
                start: 0,
                end: cut as u32,
            },
            NarrationCue::Anger,
        ),
        (
            ByteRange {
                start: cut as u32,
                end: text.len() as u32,
            },
            NarrationCue::Warmth,
        ),
    ]);
    let facts = mixed_style_facts;
    let plan = ready(assemble_multirole(
        text,
        &source,
        "v1",
        &segments,
        Casting {
            characters: &[character("x", "小林")],
            bindings: &[
                binding(
                    BindingTarget::Narrator,
                    Some(preset("qwen", "1.7b-customvoice", "uncle_fu")),
                ),
                binding(role("x"), Some(preset("kokoro", "1.1-zh-g2pw", "zf_001"))),
            ],
            group_settings: &[],
        },
        facts,
        PlanOptions {
            cache: None,
            choices: &library::Choices::new(),
            overrides: &overrides,
            auto_style: false,
        },
    ));
    assert_eq!(
        plan.units[0].config.as_ref().unwrap().style,
        NarrationStyle::explicit(NarrationCue::Anger)
    );
    assert_eq!(
        plan.units[1].config.as_ref().unwrap().style,
        NarrationStyle::Off {}
    );
}

#[test]
fn narrator_mode_matches_contained_segment_and_enclosing_overrides_deterministically() {
    let text = "林舟抬头说：“别走。”\n第二段保持默认语气。";
    let quote_start = text.find('“').unwrap() as u32;
    let quote_end = (text.find('”').unwrap() + '”'.len_utf8()) as u32;
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "source".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    let overrides = BTreeMap::from([(
        ByteRange {
            start: quote_start,
            end: quote_end,
        },
        NarrationCue::Anger,
    )]);
    let facts = |backend: &str, model: &str| {
        (backend == "qwen" && model == "1.7b-customvoice").then(|| ModelFacts {
            text_semantics: "test".into(),
            ready: true,
            preset: true,
            supports_style: true,
            style: NarrationStyle::pending(0),
            device: Ok(InferenceDevice::Cpu),
            voices: vec!["uncle_fu".into()],
            state: "Ready".into(),
        })
    };
    let plan = ready(assemble_narrator(
        text,
        &source,
        Some(preset("qwen", "1.7b-customvoice", "uncle_fu")),
        facts,
        PlanOptions {
            cache: None,
            choices: &library::Choices::new(),
            overrides: &overrides,
            auto_style: true,
        },
    ));
    let spoken: Vec<_> = plan
        .units
        .iter()
        .filter_map(|unit| {
            unit.config.as_ref().map(|cfg| {
                (
                    &text[unit.range.start as usize..unit.range.end as usize],
                    &cfg.style,
                )
            })
        })
        .collect();
    assert_eq!(
        spoken,
        [
            ("林舟抬头说：", &NarrationStyle::pending(0)),
            ("“别走。”", &NarrationStyle::explicit(NarrationCue::Anger)),
            ("\n第二段保持默认语气。", &NarrationStyle::pending(0)),
        ]
    );
}

#[test]
fn nested_cues_keep_adjacent_text_and_utf8_boundaries() {
    let outer = ByteRange { start: 0, end: 12 };
    let inner = ByteRange { start: 3, end: 9 };
    let cues = BTreeMap::from([
        (outer.clone(), NarrationCue::Anger),
        (inner.clone(), NarrationCue::Sadness),
    ]);
    let parts = units::styled_ranges("甲乙丙丁", outer, &cues);
    assert_eq!(
        parts,
        [
            (ByteRange { start: 0, end: 3 }, Some(NarrationCue::Anger)),
            (inner, Some(NarrationCue::Sadness)),
            (ByteRange { start: 9, end: 12 }, Some(NarrationCue::Anger)),
        ]
    );
}

#[tokio::test]
#[ignore = "requires the offline Liudev snapshot in TALETWILL_HUB_CACHE"]
async fn local_emotion_preflight_gates_the_actual_voice_catalog() {
    let root = tempfile::tempdir().unwrap();
    let cache = std::env::var_os("TALETWILL_HUB_CACHE").expect("set TALETWILL_HUB_CACHE");
    let engine = crate::engine::EngineState::new(
        root.path().join("settings.json"),
        cache.into(),
        root.path().join("data"),
        root.path().join("cache"),
    );
    let qwen = preset("qwen", "1.7b-customvoice", "uncle_fu");
    let vox = preset("voxcpm", "2b-q8_0", "narrator");
    let kokoro = preset("kokoro", "1.1-zh-g2pw", "zf_001");
    for start in [None, Some(9)] {
        let facts = preflight::model_facts(&engine, vec![&qwen, &vox, &kokoro], start, |_, _| {
            Ok(InferenceDevice::Cpu)
        })
        .await
        .unwrap();
        let expected = start.map_or(NarrationStyle::Off {}, NarrationStyle::pending);
        assert_eq!(facts("qwen", "1.7b-customvoice").unwrap().style, expected);
        assert_eq!(facts("voxcpm", "2b-q8_0").unwrap().style, expected);
        assert_eq!(
            facts("kokoro", "1.1-zh-g2pw").unwrap().style,
            NarrationStyle::Off {}
        );
    }
}

#[test]
fn assemble_blocks_unready_resources_and_missing_catalog_voices() {
    let text = "旁白一句。";
    let segments = vec![segment("s1", 0, text.len(), Attribution::Narrator)];
    let bindings = vec![binding(
        BindingTarget::Narrator,
        Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
    )];

    let not_ready = |_: &str, _: &str| {
        Some(ModelFacts {
            text_semantics: "test-model:test-text".into(),
            ready: false,
            preset: true,
            supports_style: false,
            style: NarrationStyle::Off {},
            device: Ok(InferenceDevice::Cpu),
            voices: vec!["zf_001".into()],
            state: "Missing".into(),
        })
    };
    let blockers = blocked(assemble(text, "v1", &segments, &[], &bindings, not_ready));
    assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::ResourceNotReady);
    assert!(blockers[0].detail.as_deref().unwrap().contains("Missing"));

    let unknown = blocked(assemble(text, "v1", &segments, &[], &bindings, |_, _| None));
    assert_eq!(unknown[0].kind, ChapterAudioBlockerKind::ResourceNotReady);
    assert_eq!(unknown[0].detail.as_deref(), Some("kokoro/1.1-zh-g2pw"));

    let missing = blocked(assemble(
        text,
        "v1",
        &segments,
        &[],
        &bindings,
        kokoro(&["zm_008"]),
    ));
    assert_eq!(missing[0].kind, ChapterAudioBlockerKind::VoiceMissing);
    assert_eq!(
        missing[0].detail.as_deref(),
        Some("kokoro/1.1-zh-g2pw/zf_001")
    );
}

#[test]
fn assemble_splits_long_segments_into_contiguous_units() {
    let text = "他走了很远。".repeat(40);
    let segments = vec![segment("s1", 0, text.len(), Attribution::Narrator)];
    let bindings = vec![binding(
        BindingTarget::Narrator,
        Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
    )];
    let plan = ready(assemble(
        &text,
        "v1",
        &segments,
        &[],
        &bindings,
        kokoro(&["zf_001"]),
    ));
    assert!(plan.units.len() > 1);
    let ranges: Vec<_> = plan.units.iter().map(|u| u.range.clone()).collect();
    assert_partition(&text, &whole(&text), &ranges);
    assert!(plan.units.iter().all(|u| u.segment_id == "s1"));
}

#[test]
fn indivisible_chinese_unit_never_falls_back_to_native_splitting() {
    let text = format!("甲{}", "！".repeat(110));
    let plan = ready(assemble(
        &text,
        "v1",
        &[segment("s1", 0, text.len(), Attribution::Narrator)],
        &[],
        &[binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        )],
        kokoro(&["zf_001"]),
    ));
    assert_eq!(plan.units.len(), 1);
    assert_eq!(plan.units[0].range, whole(&text));
    assert_eq!(
        plan.units[0].config.as_ref().unwrap().narration,
        Some(NarrationRevision::ContinuousV2)
    );
}

#[test]
fn split_keeps_numeric_percent_together_at_the_unit_limit() {
    for percent in ["50%", "50％", "５０％", "12.5％", "-0.5％"] {
        for prefix in 112..=MAX_UNIT_CHARS {
            let text = format!("{}{}的力道。", "甲".repeat(prefix), percent);
            let units = split_range(&text, whole(&text));
            let slices: Vec<_> = units
                .iter()
                .map(|r| &text[r.start as usize..r.end as usize])
                .collect();
            assert_eq!(slices.concat(), text);
            assert!(
                slices.iter().any(|slice| slice.contains(percent)),
                "{percent} was split: {slices:?}"
            );
        }
    }
}

#[test]
fn narrator_plan_covers_the_chapter_without_an_analysis_version() {
    let text = format!(
        "前章\n『对白』don't read this as a different voice.\n{}\n结尾。\n下章",
        "雨落。".repeat(160)
    );
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "s".into(),
        sha256: "source-hash".into(),
        start: "前章\n".len() as u32,
        end: (text.len() - "下章".len()) as u32,
    };
    let plan = ready(assemble_narrator(
        &text,
        &source,
        Some(preset("kokoro", "1.1-zh-g2pw", "a")),
        kokoro(&["a"]),
        PlanOptions {
            cache: None,
            choices: &library::Choices::new(),
            overrides: &BTreeMap::new(),
            auto_style: true,
        },
    ));
    assert_eq!(plan.mode(), ChapterAudioMode::Narrator);
    assert!(plan.version_id.is_none());
    assert_eq!(plan.source_sha256, source.sha256);
    assert_partition(
        &text,
        &ByteRange {
            start: source.start,
            end: source.end,
        },
        &plan
            .units
            .iter()
            .map(|unit| unit.range.clone())
            .collect::<Vec<_>>(),
    );
    assert!(
        plan.units
            .iter()
            .all(|unit| unit.target == BindingTarget::Narrator.into() && unit.voice == "a")
    );
    assert_eq!(
        blocked(assemble_narrator(
            &text,
            &source,
            None,
            kokoro(&["a"]),
            PlanOptions {
                cache: None,
                choices: &library::Choices::new(),
                overrides: &BTreeMap::new(),
                auto_style: true
            },
        ))[0]
            .kind,
        ChapterAudioBlockerKind::MissingBinding,
    );
    assert_eq!(
        blocked(assemble_narrator(
            &text,
            &source,
            Some(preset("kokoro", "1.1-zh-g2pw", "missing")),
            kokoro(&["a"]),
            PlanOptions {
                cache: None,
                choices: &library::Choices::new(),
                overrides: &BTreeMap::new(),
                auto_style: true
            },
        ))[0]
            .kind,
        ChapterAudioBlockerKind::VoiceMissing,
    );
}

#[test]
fn group_voice_selection_is_independent_of_voice_mode_and_unknown_attribution() {
    let text = "好！先走。等等。谁？哪位？";
    let group = crate::chapter_analysis::Attribution::Group {
        group: serde_json::from_value(json!({
            "id": "group-one", "name": "少年", "anchor": {"start": 0, "end": "好！".len()}
        }))
        .unwrap(),
        mode: GroupSpeechMode::Chorus,
    };
    let Attribution::Group {
        group: group_info, ..
    } = &group
    else {
        unreachable!()
    };
    let anonymous = Attribution::Group {
        group: group_info.clone(),
        mode: GroupSpeechMode::Anonymous,
    };
    let mut start = 0;
    let segments = [
        ("好！", group.clone()),
        ("先走。", anonymous.clone()),
        ("等等。", anonymous),
        ("谁？", Attribution::Unknown),
        (
            "哪位？",
            Attribution::Ambiguous {
                character_ids: vec!["a".into(), "b".into()],
            },
        ),
    ]
    .into_iter()
    .enumerate()
    .map(|(index, (line, attribution))| {
        let end = start + line.len();
        let result = segment(&format!("s{index}"), start, end, attribution);
        start = end;
        result
    })
    .collect::<Vec<_>>();
    let source = |text: &str| crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "s".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    let settings = [
        GroupVoiceSetting {
            group_id: group_info.id.clone(),
            range: None,
            voice: preset("kokoro", "1.1-zh-g2pw", "a"),
        },
        GroupVoiceSetting {
            group_id: group_info.id.clone(),
            range: Some(segments[2].range.clone()),
            voice: preset("kokoro", "1.1-zh-g2pw", "b"),
        },
    ];
    let assemble_with = |text: &str,
                         segments: &[Segment],
                         settings: &[GroupVoiceSetting],
                         bindings: &[BindingView]| {
        assemble_multirole(
            text,
            &source(text),
            "v",
            segments,
            Casting {
                characters: &[],
                bindings,
                group_settings: settings,
            },
            kokoro(&["a", "b"]),
            PlanOptions {
                cache: None,
                choices: &library::Choices::new(),
                overrides: &BTreeMap::new(),
                auto_style: true,
            },
        )
    };
    let assemble = |text: &str, segments: &[Segment], settings: &[GroupVoiceSetting]| {
        assemble_with(text, segments, settings, &[])
    };
    let issues = blocked(assemble(text, &segments, &settings));
    assert_eq!(
        issues
            .iter()
            .map(|issue| (issue.kind, issue.count))
            .collect::<Vec<_>>(),
        vec![
            (ChapterAudioBlockerKind::UnknownAttribution, 1),
            (ChapterAudioBlockerKind::AmbiguousAttribution, 1),
        ]
    );
    assert_eq!(
        casting_targets(&segments[..3], &[], text),
        [BindingTarget::Narrator]
    );
    assert!(casting_targets(&segments[..3], &settings, text).is_empty());
    let prefix = &text[..segments[2].range.end as usize];
    let plan = ready(assemble(prefix, &segments[..3], &settings));
    assert_eq!(
        plan.units
            .iter()
            .map(|unit| (unit.target.columns().0, unit.voice.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("group_chorus", "a"),
            ("group_anonymous", "a"),
            ("group_anonymous", "b")
        ]
    );
    let cleared = ready(assemble(prefix, &segments[..3], &settings[..1]));
    assert!(cleared.units.iter().all(|unit| unit.voice == "a"));
    let unavailable = blocked(assemble(prefix, &segments[..3], &settings[1..]));
    assert!(unavailable.iter().all(|issue| {
        issue.kind == ChapterAudioBlockerKind::MissingBinding
            && issue.group_id.as_deref() == Some("group-one")
    }));
    assert_eq!(unavailable.iter().map(|issue| issue.count).sum::<u32>(), 2);
    let overrides = segments[..3]
        .iter()
        .map(|segment| GroupVoiceSetting {
            group_id: group_info.id.clone(),
            range: Some(segment.range.clone()),
            voice: preset("kokoro", "1.1-zh-g2pw", "b"),
        })
        .collect::<Vec<_>>();
    let override_only = ready(assemble(prefix, &segments[..3], &overrides));
    assert!(override_only.units.iter().all(|unit| unit.voice == "b"));

    let narrator = [binding(
        BindingTarget::Narrator,
        Some(preset("kokoro", "1.1-zh-g2pw", "a")),
    )];
    let inherited = ready(assemble_with(
        prefix,
        &segments[..3],
        &settings[1..],
        &narrator,
    ));
    assert_eq!(
        inherited
            .units
            .iter()
            .map(|unit| (unit.target.columns().0, unit.voice.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("group_chorus", "a"),
            ("group_anonymous", "a"),
            ("group_anonymous", "b")
        ]
    );
    let explicitly_unavailable = [GroupVoiceSetting {
        group_id: group_info.id.clone(),
        range: None,
        voice: preset("kokoro", "1.1-zh-g2pw", "missing"),
    }];
    assert!(
        blocked(assemble_with(
            prefix,
            &segments[..3],
            &explicitly_unavailable,
            &narrator
        ))
        .iter()
        .all(|issue| issue.kind == ChapterAudioBlockerKind::VoiceMissing)
    );
    let pending = blocked(assemble_with(text, &segments, &[], &narrator));
    assert_eq!(
        pending.iter().map(|issue| issue.kind).collect::<Vec<_>>(),
        vec![
            ChapterAudioBlockerKind::UnknownAttribution,
            ChapterAudioBlockerKind::AmbiguousAttribution
        ]
    );
}

fn mixed_style_facts(backend: &str, model: &str) -> Option<ModelFacts> {
    if backend == "qwen" && model == "1.7b-customvoice" {
        return Some(ModelFacts {
            text_semantics: "test".into(),
            ready: true,
            preset: true,
            supports_style: true,
            style: NarrationStyle::Off {},
            device: Ok(InferenceDevice::Cpu),
            voices: vec!["uncle_fu".into()],
            state: "Ready".into(),
        });
    }
    kokoro(&["zf_001"])(backend, model)
}

#[test]
fn multirole_uses_analyzed_cues_and_overrides_only_on_supported_presets() {
    let (text, mut segments, characters) = three_speakers();
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "s".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    let qwen = preset("qwen", "1.7b-customvoice", "uncle_fu");
    let bindings = [
        binding(role("c1"), Some(qwen.clone())),
        binding(BindingTarget::Narrator, Some(qwen)),
        binding(role("c2"), Some(preset("kokoro", "1.1-zh-g2pw", "zf_001"))),
    ];
    segments[0].cue = Some(NarrationCue::Joy);
    segments[1].cue = Some(NarrationCue::Warmth);
    segments[2].cue = Some(NarrationCue::Anger);
    let overrides = BTreeMap::from([(segments[0].range.clone(), NarrationCue::Tension)]);
    for auto_style in [true, false] {
        let plan = ready(assemble_multirole(
            &text,
            &source,
            "v1",
            &segments,
            Casting {
                characters: &characters,
                bindings: &bindings,
                group_settings: &[],
            },
            mixed_style_facts,
            PlanOptions {
                cache: None,
                choices: &library::Choices::new(),
                overrides: &overrides,
                auto_style,
            },
        ));
        let style = |i: usize| &plan.units[i].config.as_ref().unwrap().style;
        assert_eq!(*style(0), NarrationStyle::explicit(NarrationCue::Tension));
        let expected = if auto_style {
            NarrationStyle::analyzed(NarrationCue::Warmth)
        } else {
            NarrationStyle::Off {}
        };
        assert_eq!(*style(1), expected);
        assert_eq!(*style(2), NarrationStyle::Off {});
    }
}

#[test]
fn multirole_does_not_invent_cues_for_unlabeled_segments() {
    let text = "晴。雨。";
    let mut segments = [
        segment("s1", 0, 6, Attribution::Narrator),
        segment("s2", 6, text.len(), Attribution::Narrator),
    ];
    segments[1].cue = Some(NarrationCue::Surprise);
    let bindings = [binding(
        BindingTarget::Narrator,
        Some(preset("qwen", "1.7b-customvoice", "uncle_fu")),
    )];
    let plan = ready(assemble(
        text,
        "v1",
        &segments,
        &[],
        &bindings,
        mixed_style_facts,
    ));
    assert_eq!(
        plan.units[0].config.as_ref().unwrap().style,
        NarrationStyle::Off {}
    );
    assert_eq!(
        plan.units[1].config.as_ref().unwrap().style,
        NarrationStyle::analyzed(NarrationCue::Surprise)
    );
}

#[test]
fn mixed_clone_plan_keeps_selection_separate_from_preset_routing() {
    let (text, segments, characters) = three_speakers();
    let bindings = [
        binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        ),
        binding(
            role("c1"),
            Some(VoiceRef::Library {
                id: "voice-a".into(),
            }),
        ),
        binding(role("c2"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
    ];
    let mut config = UnitConfig::fixture();
    config.engine.backend = "qwen".into();
    config.engine.model = "1.7b-base".into();
    config.reference = Some(Reference {
        binding_id: "binding".into(),
        binding_revision: 1,
        id: "voice-a".into(),
        fingerprint: "a".repeat(64),
    });
    let choices = library::Choices::from([(
        role("c1"),
        Ok(library::Choice {
            config: config.clone(),
            versions: None,
        }),
    )]);
    config.narration = Some(NarrationRevision::ContinuousV2);
    for chapter in ["c1", "c2"] {
        let source = crate::chapter_analysis::SourceBinding {
            project_id: "p".into(),
            chapter_id: chapter.into(),
            source_id: "s".into(),
            sha256: "sha".into(),
            start: 0,
            end: text.len() as u32,
        };
        let plan = ready(assemble_multirole(
            &text,
            &source,
            "v",
            &segments,
            Casting {
                characters: &characters,
                bindings: &bindings,
                group_settings: &[],
            },
            kokoro(&["zf_001", "zm_008"]),
            PlanOptions {
                cache: None,
                choices: &choices,
                overrides: &BTreeMap::new(),
                auto_style: true,
            },
        ));
        let planned = plan.units[0].config.as_ref().unwrap();
        assert!(planned.matches_plan(&config));
        assert_eq!(
            planned.report.unwrap().tone_skip,
            Some(crate::generation::ToneSkip::Reference)
        );
        assert_eq!(plan.units[0].voice, "voice-a");
        assert_eq!(plan.models().len(), 2);
        assert!(plan.units[1].config.as_ref().unwrap().reference.is_none());
    }
}

#[test]
fn continuous_narrator_keeps_opening_and_next_sentence_together_until_edited() {
    let text = format!("{}。{}。", "甲".repeat(77), "乙".repeat(15));
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "s".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    let build = |overrides: &BTreeMap<ByteRange, NarrationCue>| {
        ready(assemble_narrator(
            &text,
            &source,
            Some(preset("qwen", "1.7b-customvoice", "uncle_fu")),
            mixed_style_facts,
            PlanOptions {
                cache: None,
                choices: &library::Choices::new(),
                overrides,
                auto_style: false,
            },
        ))
    };
    let plan = build(&BTreeMap::new());
    assert_eq!(plan.units.len(), 1);
    let config = plan.units[0].config.as_ref().unwrap();
    assert_eq!(config.narration, Some(NarrationRevision::ContinuousV2));
    let mut old = config.clone();
    old.narration = Some(NarrationRevision::StableV1);
    assert!(!old.matches_plan(config));
    let second = ByteRange {
        start: 78 * 3,
        end: source.end,
    };
    let edited = build(&BTreeMap::from([(second.clone(), NarrationCue::Anger)]));
    let last = edited.units.last().unwrap();
    assert_eq!(last.range, second);
    assert_eq!(
        last.config.as_ref().unwrap().style,
        NarrationStyle::explicit(NarrationCue::Anger)
    );
}

#[test]
fn clone_versions_follow_manual_ranges_and_group_casting_without_preset_style() {
    use crate::voices::versions::{FrozenVersions, ReferenceMapping};
    let text = "甲乙丙丁戊己";
    let group = Attribution::Group {
        group: serde_json::from_value(json!({
            "id":"crowd","name":"人群","anchor":{"start":12,"end":15}
        }))
        .unwrap(),
        mode: GroupSpeechMode::Chorus,
    };
    let mut segments = [
        segment("s1", 0, 12, Attribution::Narrator),
        segment("s2", 12, 15, group.clone()),
        segment("s3", 15, 18, group),
    ];
    for segment in &mut segments {
        segment.cue = Some(NarrationCue::Anger);
    }
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "s".into(),
        sha256: "sha".into(),
        start: 0,
        end: text.len() as u32,
    };
    let versions = FrozenVersions {
        revision: 2,
        default_version: "b".repeat(64),
        mappings: vec![
            ReferenceMapping {
                cue: NarrationCue::Anger,
                version: "c".repeat(64),
            },
            ReferenceMapping {
                cue: NarrationCue::Joy,
                version: "d".repeat(64),
            },
        ],
    };
    let mut narrator = binding(
        BindingTarget::Narrator,
        Some(VoiceRef::Library {
            id: "voice-a".into(),
        }),
    );
    let mut config = UnitConfig::fixture();
    config.engine.backend = "qwen".into();
    config.engine.model = "1.7b-base".into();
    config.reference = Some(Reference {
        binding_id: narrator.binding_id.clone(),
        binding_revision: narrator.revision,
        id: "voice-a".into(),
        fingerprint: "a".repeat(64),
    });
    narrator.clone_route = Some(crate::voice_binding::CloneRoute {
        fingerprint: "a".repeat(64),
        backend: config.engine.backend.clone(),
        model: config.engine.model.clone(),
        revision: config.engine.text_semantics.clone(),
        versions: Some(versions.clone()),
    });
    let choices = library::Choices::from([(
        BindingTarget::Narrator,
        Ok(library::Choice {
            config: config.clone(),
            versions: Some(versions),
        }),
    )]);
    let overrides = BTreeMap::from([
        (ByteRange { start: 3, end: 9 }, NarrationCue::Joy),
        (ByteRange { start: 6, end: 9 }, NarrationCue::Plain),
        (ByteRange { start: 9, end: 12 }, NarrationCue::Sadness),
        (ByteRange { start: 12, end: 18 }, NarrationCue::Joy),
    ]);
    let group_settings = [GroupVoiceSetting {
        group_id: "crowd".into(),
        range: Some(segments[2].range.clone()),
        voice: preset("kokoro", "1.1-zh-g2pw", "manual"),
    }];
    let plan = ready(assemble_multirole(
        text,
        &source,
        "v",
        &segments,
        Casting {
            characters: &[],
            bindings: std::slice::from_ref(&narrator),
            group_settings: &group_settings,
        },
        kokoro(&["manual"]),
        PlanOptions {
            cache: None,
            choices: &choices,
            overrides: &overrides,
            auto_style: false,
        },
    ));
    assert_eq!(plan.units.len(), 6);
    for (unit, expected) in plan.units.iter().zip(["c", "d", "b", "b", "d"]) {
        let selected = unit.config.as_ref().unwrap();
        let reference = selected.reference.as_ref().unwrap();
        assert_eq!(unit.voice, "voice-a");
        assert_eq!(reference.id, "voice-a");
        assert_eq!(reference.fingerprint, expected.repeat(64));
        assert_eq!(selected.style, NarrationStyle::Off {});
        assert!(selected.matches_binding(&narrator));
    }
    assert_eq!(plan.units[5].voice, "manual");
    assert!(plan.units[5].config.as_ref().unwrap().reference.is_none());
    let warnings = |cue| {
        crate::chapter_audio::style_edit::unsupported_voices_for_edits(
            &plan,
            std::slice::from_ref(&narrator),
            &[(plan.units[1].range.clone(), Some(cue))],
        )
    };
    assert!(warnings(NarrationCue::Joy).is_empty());
    assert!(warnings(NarrationCue::Plain).is_empty());
    assert_eq!(warnings(NarrationCue::Sadness).len(), 1);
    // The anchor alone is not an authorized version when the default differs.
    assert!(!config.matches_binding(&narrator));
    narrator.clone_route.as_mut().unwrap().versions = None;
    assert!(config.matches_binding(&narrator));
    assert!(
        !plan.units[0]
            .config
            .as_ref()
            .unwrap()
            .matches_binding(&narrator)
    );
}
