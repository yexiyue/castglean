use super::*;

fn voice(model: &str, id: &str) -> VoiceRef {
    VoiceRef::Preset {
        backend: "kokoro".into(),
        model: model.into(),
        voice: id.into(),
    }
}

#[test]
fn kokoro_gender_requires_registered_id_and_revision() {
    let known = voice("1.1-zh-g2pw", "zm_009");
    let unknown = voice("1.1-zh-g2pw", "zm_unknown");
    let mut pool = CastingPool::from_voices(&[known.clone(), unknown.clone()]);
    assert_eq!(pool.gender(&known), Some(VoiceGender::Male));
    assert_eq!(pool.gender(&unknown), None);
    pool.models[0].revision = "unknown".into();
    assert_eq!(pool.gender(&known), None);
}

fn attempts(bank: &CastingPool) -> Vec<usize> {
    let (narrator, rows) = bank.narrator_order();
    assert_eq!(narrator, bank.default_narrator());
    let mut ordered = rows
        .iter()
        .enumerate()
        .filter_map(|(index, row)| row.tried.map(|rank| (rank, index)))
        .collect::<Vec<_>>();
    ordered.sort_unstable();
    ordered.into_iter().map(|(_, index)| index).collect()
}

#[test]
fn measured_preferences_respect_eligibility_feedback_order_and_missing_data() {
    use SpeechPreference::*;
    let good = voice("good", "a");
    let fast = voice("fast", "b");
    let mut pool = CastingPool::from_voices(&[good.clone(), fast.clone()]);
    pool.set_preference(None);
    assert_eq!(pool.preference, Balanced);
    pool.models[0].metrics = Metrics {
        score: Some(95),
        rtf: Some(1000),
        style: true,
    };
    pool.models[1].metrics = Metrics {
        score: Some(85),
        rtf: Some(600),
        style: false,
    };
    pool.set_preference(None);
    assert_eq!(pool.preference, Quality);
    assert_eq!(pool.default_narrator(), Some(&good));
    pool.set_preference(Some(Balanced));
    assert_eq!(pool.default_narrator(), Some(&good));
    pool.models[0].metrics.rtf = Some(1001);
    assert_eq!(pool.default_narrator(), Some(&fast));
    pool.models[0].metrics.rtf = None;
    pool.set_preference(Some(Speed));
    assert_eq!(pool.default_narrator(), Some(&fast));
    pool.models[0].priority = 0;
    assert_eq!(pool.default_narrator(), Some(&good));
    assert!(matches!(pool.reason(), Some(SpeechReason::Manual)));
    pool.models[0].eligible = false;
    assert_eq!(pool.default_narrator(), Some(&fast));
    pool.models[1].metrics.score = None;
    pool.set_preference(None);
    assert_eq!(pool.preference, Balanced);
}

#[test]
fn save_skips_missing_ineligible_and_duplicate_models() {
    let mut bank = CastingPool::from_voices(&[voice("blocked", "a"), voice("ready", "b")]);
    bank.models[0].eligible = false;
    let key = |model: &str| SpeechModelKey {
        backend: "kokoro".into(),
        model: model.into(),
    };
    let submitted = vec![
        key("missing"),
        key("blocked"),
        key("ready"),
        key("ready"),
        key("gone"),
    ];
    assert!(bank.narrating_keys(submitted) == [key("ready")]);
    assert!(bank.narrating_keys(Vec::new()).is_empty());
}

#[test]
fn default_prefers_supported_engine_voice_and_falls_back_in_catalog_order() {
    let first = voice("main", "first");
    let engine_default = voice("main", "engine");
    let mut bank = CastingPool::from_voices(&[first.clone(), engine_default.clone()]);
    assert_eq!(bank.default_narrator(), Some(&first));
    bank.models[0].default_voice = "engine".into();
    assert_eq!(bank.default_narrator(), Some(&engine_default));
}

#[test]
fn default_voice_does_not_break_ties_across_models() {
    let first = voice("one", "first");
    let later = voice("two", "engine");
    let mut bank = CastingPool::from_voices(&[first.clone(), later]);
    bank.models[1].default_voice = "engine".into();
    bank.models[0].speed = Some(20.0);
    assert_eq!(bank.default_narrator(), Some(&first));
    assert_eq!(attempts(&bank), [0, 1]);
}

#[test]
fn prioritizes_the_narrator_model_and_uses_inventory_order_for_library_voices() {
    let a = voice("one", "a");
    let b = voice("two", "b");
    let bank = CastingPool::from_voices(&[a.clone(), b.clone()]);
    assert_eq!(bank.choices(Some(&b)).collect::<Vec<_>>(), [&b, &a]);
    assert_eq!(
        bank.choices(Some(&VoiceRef::Library {
            id: "library".into()
        }))
        .collect::<Vec<_>>(),
        [&a, &b]
    );
}

#[test]
fn an_ineligible_model_stays_available_for_existing_bindings_only() {
    let retained = voice("retained", "a");
    let available = voice("available", "b");
    let mut bank = CastingPool::from_voices(&[retained.clone(), available.clone()]);
    bank.models[0].eligible = false;
    assert!(bank.contains(&retained));
    assert_eq!(bank.default_narrator(), Some(&available));
    assert_eq!(
        bank.best_role(
            Some(&retained),
            &super::super::types::BindingTarget::Narrator,
            "",
            None,
            |_| true,
        ),
        Some(&available),
    );
}

#[test]
fn a_saved_order_outranks_speed_and_unlisted_models_follow_in_system_order() {
    let slow = voice("slow", "a");
    let fast = voice("fast", "b");
    let later = voice("later", "c");
    let mut bank = CastingPool::from_voices(&[slow.clone(), fast.clone(), later]);
    for entry in &mut bank.models {
        entry.revision = "r".into();
    }
    bank.models[0].speed = Some(10.0);
    bank.models[1].speed = Some(2.0);
    assert_eq!(attempts(&bank), [1, 0, 2]);
    assert_eq!(bank.default_narrator(), Some(&fast));

    // 手动把较慢的排到前面：它成为默认旁白，未列入的仍按系统排序跟在后面。
    bank.models[0].priority = 0;
    assert_eq!(attempts(&bank), [0, 1, 2]);
    assert_eq!(bank.default_narrator(), Some(&slow));

    // 首选不适用（语言或内存）时顺延到下一个适用的模型。
    bank.models[0].eligible = false;
    assert_eq!(attempts(&bank), [1, 2]);
    assert_eq!(bank.default_narrator(), Some(&fast));
    assert!(bank.contains(&slow));
}

#[tokio::test]
async fn similar_quality_prefers_speed_but_observed_preference_can_change_the_default()
-> anyhow::Result<()> {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None).await?;
    let preferred = voice("preferred", "a");
    let fast = voice("fast", "b");
    let mut pool = CastingPool::from_voices(&[preferred.clone(), fast.clone()]);
    pool.project_id = "project".into();
    pool.models[0].revision = "r".into();
    pool.models[0].speed = Some(10.0);
    pool.models[1].revision = "r".into();
    pool.models[1].speed = Some(2.0);
    assert_eq!(pool.default_narrator(), Some(&fast));
    let artifact = routing::Artifact {
        reference_fingerprint: None,
        id: "sample".into(),
        project: "project".into(),
        target: "narrator".into(),
        language: Language::Chinese,
        backend: "kokoro".into(),
        model: "preferred".into(),
        revision: "r".into(),
        voice: "a".into(),
    };
    routing::rate(&db, &artifact, Some(routing::Rating::Like)).await?;
    pool.observations = Observations::load(&db, Language::Chinese).await?;
    assert_eq!(pool.default_narrator(), Some(&preferred));
    assert!(matches!(pool.reason(), Some(SpeechReason::Feedback)));
    routing::rate(&db, &artifact, Some(routing::Rating::Dislike)).await?;
    pool.observations = Observations::load(&db, Language::Chinese).await?;
    assert_eq!(pool.default_narrator(), Some(&fast));
    routing::rate(&db, &artifact, None).await?;
    pool.observations = Observations::load(&db, Language::Chinese).await?;
    assert_eq!(pool.default_narrator(), Some(&fast));
    Ok(())
}
fn vox(voice: &str) -> VoiceRef {
    VoiceRef::Preset {
        backend: "voxcpm".into(),
        model: "2b-q8_0".into(),
        voice: voice.into(),
    }
}

#[test]
fn installed_roles_without_presets_share_one_identity_across_engines() {
    let mut pool = CastingPool::from_voices(&[]);
    let role = |id: &str, backend: &str| LibraryRole {
        narrator: None,
        description: None,
        id: id.into(),
        gender: Some(VoiceGender::Female),
        device: InferenceDevice::Cpu,

        route: crate::voice_binding::CloneRoute {
            versions: None,
            fingerprint: "a".repeat(64),
            backend: backend.into(),
            model: "base".into(),
            revision: "r".into(),
        },
    };
    pool.add_role(role("local-id", "qwen"));
    pool.add_role(role("local-id", "voxcpm"));
    pool.add_role(role("other-id", "other"));
    assert_eq!(pool.choices(None).count(), 1);
    let voice = pool.default_narrator().unwrap();
    assert_eq!(pool.gender(voice), Some(VoiceGender::Female));
    assert_eq!(pool.route(voice).unwrap().backend, "qwen");
    assert!(!pool.contains(&VoiceRef::Library {
        id: "private".into()
    }));
}

#[test]
fn library_profiles_break_ties_only_for_new_assignments() {
    use crate::voice_binding::BindingTarget;
    let mut pool = CastingPool::from_voices(&[]);
    for (id, narrator, description) in [
        ("bright", false, "女 · 青年 · 明亮"),
        ("narrative", true, "女 · 成熟 · 温厚"),
        ("gentle", false, "女 · 青年 · 温柔清透"),
    ] {
        pool.add_role(LibraryRole {
            id: id.to_owned(),
            gender: Some(VoiceGender::Female),
            narrator: Some(narrator),
            description: Some(description.into()),
            device: InferenceDevice::Metal,

            route: crate::voice_binding::CloneRoute {
                versions: None,
                fingerprint: id.to_owned(),
                backend: "qwen".into(),
                model: "1.7b-base".into(),
                revision: "r".into(),
            },
        });
    }
    let reference = |id: &str| VoiceRef::Library { id: id.into() };
    let old = reference("bright");
    let target = BindingTarget::Character {
        character_id: "a".into(),
    };
    let mut saved = pool.route(&old).unwrap().clone();
    saved.model = "another-approved-model".into();
    assert_eq!(
        pool.selected_route(&old, Some(&saved)).unwrap().as_ref(),
        Some(&saved)
    );
    saved.fingerprint = "replaced".into();
    assert!(!pool.can_reuse(&old, Some(&saved)));
    assert!(pool.selected_route(&old, Some(&saved)).is_err());
    assert!(!pool.can_reuse(&old, None));
    assert_eq!(pool.narrator_order().1.len(), 1);
    assert_eq!(pool.choices(None).count(), 3);
    assert_eq!(pool.default_narrator(), Some(&reference("narrative")));
    assert_eq!(
        pool.best_role(None, &target, "温柔清透", None, |_| true),
        Some(&reference("gentle"))
    );
    assert_eq!(
        pool.best_role(None, &target, "温柔清透", Some(&old), |_| true),
        Some(&old)
    );
    assert_eq!(
        pool.best_role(None, &target, "温柔清透", None, |v| v
            != &reference("gentle")),
        Some(&old)
    );
}

#[test]
fn structured_age_overrides_model_priority_and_preserves_human_choices() {
    use crate::voice_binding::BindingTarget;
    let uncle = VoiceRef::Preset {
        backend: "qwen".into(),
        model: super::super::QWEN_MODEL.into(),
        voice: "uncle_fu".into(),
    };
    let clear = vox("cg-v1-m-clear");
    let rough = vox("cg-v1-m-rough");
    let mut pool = CastingPool::from_voices(&[uncle.clone(), clear.clone(), rough.clone()]);
    for entry in &mut pool.models {
        entry.device = InferenceDevice::Metal;
        entry.evidence = Some(CompatibilityEvidence::Expressive);
    }
    pool.models[0].revision = super::super::QWEN_REVISION.into();
    pool.models[1].revision = super::super::VOXCPM_Q8_REVISION.into();
    let target = BindingTarget::Character {
        character_id: "hero".into(),
    };
    let select = |pool: &CastingPool, text: &str| {
        pool.best_role(None, &target, text, None, |_| true).cloned()
    };
    assert_eq!(select(&pool, "成熟低沉的普通话男声"), Some(uncle.clone()));
    assert_eq!(select(&pool, "清朗阳光的青年男声"), Some(clear.clone()));
    assert_eq!(select(&pool, "沙哑的老年男声"), Some(rough));
    pool.set_priority(&[SpeechModelKey {
        backend: "qwen".into(),
        model: super::super::QWEN_MODEL.into(),
    }]);
    // Unconstrained ranking inside a tier may favor the preferred model.
    assert_eq!(select(&pool, "清朗阳光的男声"), Some(uncle.clone()));
    let mut facts = crate::voice_binding::assign::CastingFacts::default();
    facts.traits.insert(
        crate::tts_routing::target_key(&target),
        crate::voice_binding::age::Traits {
            actual_age: Some(18),
            ..Default::default()
        },
    );
    facts
        .bindings
        .push(crate::voice_binding::store::BindingView {
            target: target.clone(),
            voice: Some(uncle),
            binding_id: "binding".into(),
            revision: 1,
            clone_route: None,
            updated_at: "1".into(),
            origin: Some(crate::voice_binding::types::BindingOrigin::Automatic {
                run_id: "old".into(),
                basis: crate::voice_binding::types::AutomaticBasis::Matched,
                reason: None,
            }),
        });
    facts.profiles.insert(
        crate::tts_routing::target_key(&target),
        "清朗阳光的青年男声，性格老成".into(),
    );
    let targets = [target];
    let changes = crate::voice_binding::assign::assign(&targets, &facts, &pool, None).unwrap();
    assert_eq!(changes.last().unwrap().voice, &clear);
    let saved = facts.bindings[0].voice.replace(vox("missing"));
    let replacement = crate::voice_binding::assign::assign(&targets, &facts, &pool, None).unwrap();
    assert_eq!(replacement.last().unwrap().voice, &clear);
    facts.bindings[0].voice = saved;
    // No compatible role remains. Ask for a voice instead of using the uncle.
    pool.models.truncate(1);
    assert!(matches!(
        crate::voice_binding::assign::assign(&targets, &facts, &pool, None),
        Err(crate::voice_binding::BindingError::NoMatchingVoice)
    ));
    facts.bindings[0].origin = Some(crate::voice_binding::types::BindingOrigin::Manual);
    assert!(
        crate::voice_binding::assign::assign(&targets, &facts, &pool, None)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn qwen_default_is_a_real_male_role_when_free() {
    use crate::voice_binding::{BindingTarget, VoiceGender};
    let qwen = |id: &str| VoiceRef::Preset {
        backend: "qwen".into(),
        model: super::super::QWEN_MODEL.into(),
        voice: id.into(),
    };
    let male = qwen("uncle_fu");
    let kokoro = voice("1.1-zh-g2pw", "zm_009");
    let mut pool =
        CastingPool::from_voices(&[kokoro.clone(), qwen("ryan"), qwen("eric"), male.clone()]);
    pool.models[0].evidence = Some(CompatibilityEvidence::Compact);
    let m = &mut pool.models[1];
    m.evidence = Some(CompatibilityEvidence::Expressive);
    m.device = InferenceDevice::Metal;
    m.revision = super::super::QWEN_REVISION.into();
    m.default_voice = "uncle_fu".into();
    let target = BindingTarget::Character {
        character_id: "hero".into(),
    };
    let matches = |v: &VoiceRef| super::super::tags::gender(v) == Some(VoiceGender::Male);
    assert_eq!(
        pool.best_role(None, &target, "", None, matches),
        Some(&male)
    );
    assert_eq!(
        pool.best_role(None, &target, "", Some(&kokoro), matches),
        Some(&male)
    );
    pool.preference = SpeechPreference::Speed;
    assert_eq!(
        pool.best_role(None, &target, "", None, matches),
        Some(&kokoro)
    );
    assert!(pool.contains(&qwen("eric")));
}

#[test]
fn chinese_roles_require_evidence_for_new_matches_but_remain_addressable() {
    let narrator = vox("narrator");
    let role = vox("cg-v1-m-clear");
    let mut pool = CastingPool::from_voices(&[role.clone(), narrator.clone()]);
    let target = super::super::types::BindingTarget::Character {
        character_id: "a".into(),
    };
    assert_eq!(pool.default_narrator(), Some(&narrator));
    assert!(pool.contains(&role));
    assert_eq!(
        pool.best_role(Some(&narrator), &target, "", None, |v| v != &narrator),
        None
    );
    assert_eq!(
        pool.best_role(Some(&narrator), &target, "", Some(&role), |_| true),
        Some(&role)
    );
    pool.models[0].evidence = Some(CompatibilityEvidence::Expressive);
    pool.models[0].default_voice = "narrator".into();
    assert_eq!(
        pool.best_role(Some(&narrator), &target, "", None, |_| true),
        Some(&role)
    );
}

#[test]
fn expressive_roles_take_precedence_over_timing_and_only_upgrade_automatic_choices() {
    use super::super::{
        assign::{self, CastingFacts},
        store::BindingView,
        types::{
            AutomaticBasis, BindingOrigin, BindingTarget, EffectiveGender, VoiceGender,
            VoiceGenderSource,
        },
    };
    let old = voice("1.1-zh-g2pw", "zm_009");
    let reserve = voice("1.1-zh-g2pw", "zm_010");
    let clear = vox("cg-v1-m-clear");
    let deep = vox("cg-v1-m-deep");
    let warm = vox("cg-v1-f-warm");
    let narrator = vox("narrator");
    let mut pool = CastingPool::from_voices(&[
        old.clone(),
        reserve.clone(),
        narrator.clone(),
        clear.clone(),
        deep.clone(),
        warm.clone(),
    ]);
    pool.models[0].speed = Some(0.05);
    pool.models[0].evidence = Some(CompatibilityEvidence::Compact);
    pool.models[1].speed = Some(1.7);
    pool.models[1].revision = super::super::VOXCPM_Q8_REVISION.into();
    pool.models[1].evidence = Some(CompatibilityEvidence::Expressive);
    pool.models[1].default_voice = "narrator".into();
    pool.models[1].device = InferenceDevice::Metal;
    let role = |id: &str| BindingTarget::Character {
        character_id: id.into(),
    };
    let targets = [
        BindingTarget::Narrator,
        role("a"),
        role("b"),
        role("c"),
        role("d"),
    ];
    let genders = ["a", "b", "c", "d"]
        .into_iter()
        .map(|id| {
            (
                id.to_owned(),
                EffectiveGender {
                    value: if id == "c" {
                        VoiceGender::Female
                    } else {
                        VoiceGender::Male
                    },
                    source: VoiceGenderSource::Analysis,
                },
            )
        })
        .collect();
    let mut facts = CastingFacts {
        traits: Default::default(),
        profiles: Default::default(),
        genders,
        bindings: vec![BindingView {
            clone_route: None,
            binding_id: "old".into(),
            target: role("a"),
            revision: 1,
            voice: Some(old.clone()),
            origin: Some(BindingOrigin::Automatic {
                run_id: "r".into(),
                basis: AutomaticBasis::Matched,
                reason: None,
            }),
            updated_at: "1".into(),
        }],
    };
    let changes = assign::assign(&targets, &facts, &pool, None).unwrap();
    assert_eq!(
        changes.iter().map(|a| a.voice).collect::<Vec<_>>(),
        [&narrator, &clear, &deep, &warm, &old]
    );
    assert_eq!(changes[1].revision, 1);
    pool.models[0].priority = 0;
    let changes = assign::assign(&targets, &facts, &pool, None).unwrap();
    assert!(changes.iter().all(|a| a.target != &role("a")));
    assert_eq!(changes[0].voice, &reserve);
    pool.models[0].priority = u32::MAX;
    for origin in [
        BindingOrigin::Manual,
        BindingOrigin::Suggestion {
            run_id: "adopted".into(),
        },
    ] {
        facts.bindings[0].origin = Some(origin);
        let changes = assign::assign(&targets, &facts, &pool, None).unwrap();
        assert!(
            changes
                .iter()
                .all(|a| a.target != &role("a") && a.voice != &old)
        );
    }
}
