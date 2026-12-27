use super::*;
use crate::tts_routing::test_support::model;

fn setup() -> (ClonePolicy, Vec<ModelEntry>) {
    let mut models = vec![
        model("moss", "nano-candle", ResourceState::Ready),
        model("voxcpm", "2b-q8_0", ResourceState::Ready),
        model("qwen", "1.7b-base", ResourceState::Ready),
    ];
    for entry in &mut models {
        entry.capabilities.reference_cloning = true;
        entry.available_devices = vec![InferenceDevice::Metal, InferenceDevice::Cpu];
    }
    let mut policy = ClonePolicy::fixture(&models, "local");
    for (index, revision) in [(1, VOXCPM_Q8_REVISION), (2, BASE)] {
        let entry = &models[index];
        policy.revisions.insert(
            (entry.backend.clone(), entry.model.clone()),
            revision.into(),
        );
    }
    (policy, models)
}

fn choose<'a>(policy: &ClonePolicy, models: &'a [ModelEntry]) -> Option<&'a str> {
    policy
        .library(models, "local", false)
        .map(|m| m.backend.as_str())
}

#[test]
fn trial_coverage_not_registry_order_selects_the_clone() {
    let (mut policy, mut models) = setup();
    let mut preset = model(
        "qwen",
        crate::voice_binding::QWEN_MODEL,
        ResourceState::Ready,
    );
    preset.capabilities.preset = true;
    models.insert(0, preset);
    for _ in 0..models.len() {
        assert_eq!(choose(&policy, &models), Some("qwen"));
        models.rotate_left(1);
    }
    policy.preferences.preference = Some(SpeechPreference::Speed);
    assert_eq!(choose(&policy, &models), Some("voxcpm"));
    policy.preferences.preference = Some(SpeechPreference::Quality);
    assert_eq!(choose(&policy, &models), Some("qwen"));
    policy.preferences.model_priority.push(SpeechModelKey {
        backend: "moss".into(),
        model: "nano-candle".into(),
    });
    assert_eq!(choose(&policy, &models), Some("moss"));
    models[1].resource = ResourceState::Missing {
        missing_bytes: 400.0,
    };
    assert_eq!(
        policy.library(&models, "local", true).unwrap().backend,
        "qwen"
    );
    assert!(policy.library(&models, "gone", true).is_none());
}

#[test]
fn memory_duration_revision_device_and_preparation_are_independent() {
    let (mut policy, mut models) = setup();
    for (memory, expected) in [
        (12, Some("qwen")),
        (11, Some("voxcpm")),
        (5, Some("moss")),
        (2, None),
    ] {
        policy.memory = Some(memory << 30);
        assert_eq!(choose(&policy, &models), expected);
    }
    policy.memory = None;
    assert_eq!(choose(&policy, &models), None);
    policy.memory = Some(16 << 30);
    for duration in [0.0, 0.99, 30.01, f64::NAN, f64::INFINITY] {
        assert!(policy.choose(&models, duration, true).is_none());
    }
    for duration in [1.0, 15.0] {
        assert_eq!(
            policy.choose(&models, duration, false).unwrap().backend,
            "qwen"
        );
    }
    for duration in [15.01, 30.0] {
        assert_eq!(
            policy.choose(&models, duration, false).unwrap().backend,
            "voxcpm"
        );
    }
    models[2].available_devices = vec![InferenceDevice::Cpu];
    assert_eq!(choose(&policy, &models), Some("voxcpm"));
    models[2].available_devices = vec![InferenceDevice::Metal];
    policy
        .revisions
        .insert(("qwen".into(), "1.7b-base".into()), "changed".into());
    assert_eq!(choose(&policy, &models), Some("voxcpm"));
    models[1].available_devices.clear();
    models[2].capabilities.reference_cloning = false;
    models[0].resource = ResourceState::Missing {
        missing_bytes: 40.0,
    };
    assert_eq!(choose(&policy, &models), None);
    assert_eq!(
        policy.library(&models, "local", true).unwrap().backend,
        "moss"
    );
}

#[test]
fn automatic_dedup_uses_the_same_choice_as_audition() {
    let (mut policy, models) = setup();
    let mut routes: Vec<_> = models
        .iter()
        .map(|model| voices::CloneModel {
            backend: model.backend.clone(),
            model: model.model.clone(),
            revision: policy.revisions[&(model.backend.clone(), model.model.clone())].clone(),
            device: model.available_devices[0],
        })
        .collect();
    let quality = |m: &voices::CloneModel| evidence(&m.backend, &m.model, &m.revision, m.device);
    for saved in [None, Some(SpeechPreference::Speed)] {
        policy.preferences.preference = saved;
        order_models(&mut routes, &policy.preferences);
        assert_eq!(Some(routes[0].backend.as_str()), choose(&policy, &models));
        assert_eq!(
            quality(&routes[0]),
            policy::CompatibilityEvidence::Expressive
        );
        assert_eq!(quality(&routes[2]), policy::CompatibilityEvidence::Standard);
    }
}
