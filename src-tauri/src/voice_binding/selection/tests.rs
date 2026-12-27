use super::*;
use crate::{engine, tts_routing::Language};
use suggest::auditions::{Preview, PreviewStatus};
use talechime::{Registry, VoiceLibrary, VoiceSource};

fn library_voice() -> VoiceRef {
    VoiceRef::Library { id: "test".into() }
}

fn clip() -> Artifact {
    Artifact {
        id: "casting:one".into(),
        project: "book".into(),
        target: "narrator".into(),
        language: Language::Chinese,
        backend: "qwen".into(),
        model: "1.7b-base".into(),
        revision: "fixture".into(),
        voice: library_voice().key(),
        reference_fingerprint: None,
    }
}

#[test]
fn explicit_preview_needs_its_own_completed_feedback() {
    let preview = Preview {
        id: "one".into(),
        target: BindingTarget::Narrator,
        voice: Some(library_voice()),
        design: None,
        candidate: None,
        status: PreviewStatus::Available,
        text: Some("试听".into()),
        feedback: Some(clip()),
    };
    let read = |p| preview_artifact(vec![p], "one", &BindingTarget::Narrator, &library_voice());
    assert_eq!(read(preview.clone()), Ok(clip()));
    assert!(
        read(Preview {
            feedback: None,
            ..preview.clone()
        })
        .is_err()
    );
    assert!(
        read(Preview {
            feedback: Some(Artifact {
                id: "casting:two".into(),
                ..clip()
            }),
            ..preview.clone()
        })
        .is_err()
    );
    assert!(
        read(Preview {
            status: PreviewStatus::Failed,
            ..preview.clone()
        })
        .is_err()
    );
    assert!(
        read(Preview {
            voice: None,
            ..preview
        })
        .is_err()
    );
}

#[test]
fn manual_and_adopted_routes_validate_the_recording_and_exact_model() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let registry = Registry::with_downloads(
        Some(root.path().join("engine")),
        &talechime::DownloadConfig {
            cache_dir: root.path().join("hf"),
            endpoint: None,
            token: None,
        },
    )?;
    let library = VoiceLibrary::open(root.path().join("voices"))?;
    let recording = |id: &str, frames| {
        let wav = engine::encode_wav(&talechime::Pcm {
            channels: 1,
            sample_rate: 24000,
            samples: vec![0.1; frames],
        })
        .unwrap();
        library
            .create(id, id, &wav, "试听", None, VoiceSource::Imported)
            .unwrap()
    };
    let asset = recording("test", 24000);
    let expected = CloneRoute::confirm(&registry, &asset, "qwen", "1.7b-base").unwrap();
    let clip = Artifact {
        revision: expected.revision.clone(),
        reference_fingerprint: Some(asset.fingerprint().into()),
        ..clip()
    };
    let select = |clip: &Artifact| {
        approved_route(
            &registry,
            "book",
            &BindingTarget::Narrator,
            &library_voice(),
            Some(&asset),
            clip,
        )
    };
    assert_eq!(select(&clip), Ok(Some(expected.clone())));
    let catalog = CatalogView::from_snapshot(&crate::voice_binding::types::CatalogSnapshot {
        library: vec![crate::voice_binding::types::CatalogVoice {
            id: "test".into(),
            name: "same name".into(),
            fingerprint: Some(asset.fingerprint().into()),
            recording_hint: None,
            gender: None,
            narrator: None,
            description: None,
        }],
        presets: vec![],
    });
    let manual = BindingEdit::Bind {
        voice: library_voice(),
        origin: BindingOrigin::Manual,
        clone_route: None,
    };
    let suggestion = BindingEdit::Bind {
        voice: library_voice(),
        origin: BindingOrigin::Suggestion {
            run_id: "one".into(),
        },
        clone_route: select(&clip).unwrap().map(Box::new),
    };
    assert_eq!(
        application(&catalog, &manual),
        Some(("test".into(), asset.fingerprint(), false))
    );
    assert_eq!(
        application(&catalog, &suggestion),
        Some(("test".into(), asset.fingerprint(), true))
    );
    assert_eq!(application(&CatalogView::default(), &suggestion), None);
    assert_eq!(
        application(
            &catalog,
            &BindingEdit::Unbind {
                origin: BindingOrigin::Manual
            }
        ),
        None
    );
    let edited = library.describe("test", Some("新说明"))?;
    assert!(expected.matches_reference(&edited));
    for bad in [
        Artifact {
            project: "other".into(),
            ..clip.clone()
        },
        Artifact {
            target: "character:other".into(),
            ..clip.clone()
        },
        Artifact {
            voice: "library:other".into(),
            ..clip.clone()
        },
        Artifact {
            revision: "unknown".into(),
            ..clip.clone()
        },
        Artifact {
            model: crate::voice_binding::QWEN_MODEL.into(),
            ..clip.clone()
        },
        Artifact {
            reference_fingerprint: None,
            ..clip.clone()
        },
        Artifact {
            reference_fingerprint: Some("c".repeat(64)),
            ..clip.clone()
        },
    ] {
        assert!(select(&bad).is_err());
    }
    for (name, frames) in [("short", 23999), ("long", 360001)] {
        let invalid = recording(name, frames);
        assert!(CloneRoute::confirm(&registry, &invalid, "qwen", "1.7b-base").is_err());
    }
    let preset = Artifact {
        model: crate::voice_binding::QWEN_MODEL.into(),
        revision: crate::voice_binding::QWEN_REVISION.into(),
        voice: "ryan".into(),
        reference_fingerprint: None,
        ..clip
    };
    let voice = VoiceRef::Preset {
        backend: preset.backend.clone(),
        model: preset.model.clone(),
        voice: preset.voice.clone(),
    };
    let adopt_preset = |artifact: &Artifact| {
        approved_route(
            &registry,
            "book",
            &BindingTarget::Narrator,
            &voice,
            None,
            artifact,
        )
    };
    assert_eq!(adopt_preset(&preset), Ok(None));
    assert!(
        adopt_preset(&Artifact {
            voice: "other".into(),
            ..preset
        })
        .is_err()
    );
    Ok(())
}
