use super::*;
use sea_orm::ColumnTrait;

async fn fixture_with_character(status: &str) -> (tempfile::TempDir, DatabaseConnection) {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    character::Entity::insert(character::ActiveModel {
        id: Set("hero".into()),
        project_id: Set("project".into()),
        display_name: Set("主角".into()),
        status: Set(status.into()),
        revision: Set(1),
        content: Set(serde_json::json!({
            "formatVersion": 1,
            "id": "hero",
            "projectId": "project",
            "displayName": "主角",
            "status": if status == "confirmed" { "confirmed" } else { "candidate" },
            "revision": 1,
            "origin": {
                "projectId": "project", "chapterId": "chapter", "sourceId": "source",
                "sha256": "0".repeat(64), "start": 0, "end": 4
            },
            "evidence": []
        })),
    })
    .exec(&db)
    .await
    .unwrap();
    (root, db)
}

fn library_voice() -> VoiceRef {
    VoiceRef::Library {
        id: "voice-abc_1".to_owned(),
    }
}

fn catalog() -> CatalogView {
    CatalogView::from_parts(
        ["voice-abc_1".into()],
        [("cpu".into(), "kokoro-zh".into(), "zf_1".into())],
    )
}

#[tokio::test]
async fn automatic_cast_commits_the_full_chapter_and_preserves_existing_choices() {
    let (_root, db) = fixture_with_character("confirmed").await;
    let source = crate::chapter_analysis::analysis_binding(&db, "project", "chapter")
        .await
        .unwrap();
    let preset = |voice: &str| VoiceRef::Preset {
        backend: "kokoro".into(),
        model: "zh".into(),
        voice: voice.into(),
    };
    let targets = vec![
        BindingTarget::Narrator,
        BindingTarget::Character {
            character_id: "hero".into(),
        },
    ];
    let fill =
        |voices| super::super::fill_missing(&db, &source, "listen", targets.clone(), voices, None);
    assert_eq!(fill(&[]).await.unwrap_err(), BindingError::InvalidVoiceRef);
    assert!(bindings(&db, "project").await.unwrap().is_empty());
    fill(&[preset("one")]).await.unwrap();
    assert!(
        bindings(&db, "project")
            .await
            .unwrap()
            .iter()
            .any(|row| matches!(
                row.origin,
                Some(BindingOrigin::Automatic {
                    basis: AutomaticBasis::NarratorFallback,
                    ..
                })
            ))
    );
    let (_root, db) = fixture_with_character("confirmed").await;
    apply(
        &db,
        "project",
        &BindingTarget::Narrator,
        &uuid::Uuid::new_v4().to_string(),
        1,
        0,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    let choices = [preset("two")];
    let only_hero = [targets[1].clone()];
    for _ in 0..2 {
        super::super::fill_missing(&db, &source, "listen", only_hero.to_vec(), &choices, None)
            .await
            .unwrap();
    }
    let rows = bindings(&db, "project").await.unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row.revision == 1));
    assert!(
        rows.iter()
            .any(|row| row.origin == Some(BindingOrigin::Manual)
                && row.voice == Some(library_voice()))
    );
    assert!(rows.iter().any(|row| row.origin
        == Some(BindingOrigin::Automatic {
            run_id: "listen".into(),
            basis: AutomaticBasis::Provisional,
            reason: None,
        })
        && row.voice.as_ref() == choices.first()));
}

#[tokio::test]
async fn single_narration_only_reads_its_own_binding_and_preserves_missing_routes() {
    let (_root, db) = fixture_with_character("confirmed").await;
    let target = BindingTarget::Narrator;
    assert_eq!(narrator_binding(&db, "project").await.unwrap(), None);
    for (expected, edit) in [
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
        BindingEdit::Unbind {
            origin: BindingOrigin::Manual,
        },
    ]
    .into_iter()
    .enumerate()
    {
        apply(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            expected as u32,
            &catalog(),
            edit,
        )
        .await
        .unwrap();
        let current = narrator_binding(&db, "project").await.unwrap().unwrap();
        assert_eq!(current.voice, (expected == 0).then(library_voice));
        assert_eq!(current.clone_route, None);
        assert_eq!(narrator_binding(&db, "another").await.unwrap(), None);
        assert_eq!(bindings(&db, "project").await.unwrap(), [current]);
    }
}

#[tokio::test]
async fn library_only_cast_persists_one_clone_route_for_narration_and_fallback() {
    use crate::voice_binding::{CastingScope, casting_needed, commit_cast, pool::CastingPool};
    let (_root, db) = fixture_with_character("confirmed").await;
    let source = crate::chapter_analysis::analysis_binding(&db, "project", "chapter")
        .await
        .unwrap();
    let scope = CastingScope {
        version_id: None,
        targets: vec![
            BindingTarget::Narrator,
            BindingTarget::Character {
                character_id: "hero".into(),
            },
        ],
    };
    let mut pool = CastingPool::from_voices(&[]);
    for backend in ["qwen", "voxcpm"] {
        pool.add_role(crate::voice_binding::LibraryRole {
            narrator: None,
            description: None,
            id: "voice-abc_1".into(),
            gender: None,
            device: crate::engine::InferenceDevice::Cpu,

            route: crate::voice_binding::CloneRoute {
                versions: None,
                fingerprint: "a".repeat(64),
                backend: backend.into(),
                model: "base".into(),
                revision: "r1".into(),
            },
        });
    }
    commit_cast(&db, &source, "listen", &scope, &pool, None)
        .await
        .unwrap();
    let rows = bindings(&db, "project").await.unwrap();
    assert_eq!(rows.len(), 2);
    let narrator = narrator_binding(&db, "project").await.unwrap().unwrap();
    assert_eq!(narrator.target, BindingTarget::Narrator);
    assert!(rows.contains(&narrator));
    for row in &rows {
        assert_eq!(row.voice, Some(library_voice()));
        assert_eq!(row.clone_route.as_ref().unwrap().backend, "qwen");
    }
    assert!(rows.iter().any(|row| matches!(
        row.origin,
        Some(BindingOrigin::Automatic {
            basis: AutomaticBasis::NarratorFallback,
            ..
        })
    )));
    // The next process starts with no personal casting permissions. Both
    // existing bindings must survive the batch check and any racing commit.
    let empty = CastingPool::from_voices(&[]);
    assert!(
        !casting_needed(&db, "project", &scope, &empty, None)
            .await
            .unwrap()
    );
    commit_cast(&db, &source, "reopened", &scope, &empty, None)
        .await
        .unwrap();
    let restored = bindings(&db, "project").await.unwrap();
    assert_eq!(restored.len(), rows.len());
    for row in &rows {
        let saved = restored.iter().find(|v| v.target == row.target).unwrap();
        assert_eq!(saved.binding_id, row.binding_id);
        assert_eq!(saved.revision, row.revision);
        assert_eq!(saved.clone_route, row.clone_route);
        assert_eq!(saved.origin, row.origin);
    }
}

#[tokio::test]
async fn automatic_cast_rolls_back_every_binding_after_a_late_write_failure() {
    let (_root, db) = fixture_with_character("confirmed").await;
    db.execute_raw(sea_orm::Statement::from_string(
        sea_orm::DbBackend::Sqlite,
        "CREATE TRIGGER reject_character_binding BEFORE INSERT ON voice_bindings
             WHEN NEW.target_kind = 'character' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
    ))
    .await
    .unwrap();
    let source = crate::chapter_analysis::analysis_binding(&db, "project", "chapter")
        .await
        .unwrap();
    let narrator = VoiceRef::Preset {
        backend: "kokoro".into(),
        model: "1.1-zh-g2pw".into(),
        voice: "zf_001".into(),
    };
    let result = super::super::fill_missing(
        &db,
        &source,
        "listen",
        vec![
            BindingTarget::Narrator,
            BindingTarget::Character {
                character_id: "hero".into(),
            },
        ],
        &[narrator],
        None,
    )
    .await;
    assert_eq!(result.unwrap_err(), BindingError::WriteFailed);
    assert!(bindings(&db, "project").await.unwrap().is_empty());
    assert!(
        voice_binding_edit::Entity::find()
            .all(&db)
            .await
            .unwrap()
            .is_empty()
    );
}

#[test]
fn v1_automatic_bindings_read_as_provisional() {
    let stored: StoredBinding = serde_json::from_value(serde_json::json!({
        "formatVersion": 1, "voice": null, "updatedAt": "1",
        "origin": {"origin": "automatic", "run_id": "listen"}
    }))
    .unwrap();
    assert_eq!(
        stored.origin,
        Some(BindingOrigin::Automatic {
            run_id: "listen".into(),
            basis: AutomaticBasis::Provisional,
            reason: None
        })
    );
}

#[tokio::test]
async fn casting_needed_reports_missing_and_rematchable_bindings() {
    use super::super::{CastingScope, pool::CastingPool};
    let preset = |voice: &str| VoiceRef::Preset {
        backend: "kokoro".into(),
        model: "zh".into(),
        voice: voice.into(),
    };
    let (_root, db) = fixture_with_character("confirmed").await;
    let hero = BindingTarget::Character {
        character_id: "hero".into(),
    };
    let two = CastingPool::from_voices(&[preset("one"), preset("two")]);
    async fn needed(
        db: &DatabaseConnection,
        pool: &CastingPool,
        targets: &[BindingTarget],
    ) -> bool {
        super::super::casting_needed(
            db,
            "project",
            &CastingScope {
                version_id: None,
                targets: targets.to_vec(),
            },
            pool,
            None,
        )
        .await
        .unwrap()
    }
    async fn cast(db: &DatabaseConnection, voices: &[VoiceRef]) {
        super::super::fill_missing(
            db,
            &crate::chapter_analysis::analysis_binding(db, "project", "chapter")
                .await
                .unwrap(),
            "listen",
            vec![BindingTarget::Character {
                character_id: "hero".into(),
            }],
            voices,
            None,
        )
        .await
        .unwrap();
    }
    let hero_only = std::slice::from_ref(&hero);
    assert!(!needed(&db, &two, &[]).await);
    assert!(needed(&db, &two, hero_only).await);

    // With a single voice narration takes it and the part falls back to
    // narration, so a second voice later makes the binding worth revisiting.
    cast(&db, &[preset("one")]).await;
    assert!(needed(&db, &two, hero_only).await);

    cast(&db, &[preset("one"), preset("two")]).await;
    assert!(!needed(&db, &two, hero_only).await);
}

#[tokio::test]
async fn book_narrator_replaces_only_automatic_choices_and_reserves_its_voice_first() {
    let preferred = VoiceRef::Preset {
        backend: "cpu".into(),
        model: "kokoro-zh".into(),
        voice: "zf_2".into(),
    };
    let old = VoiceRef::Preset {
        backend: "cpu".into(),
        model: "kokoro-zh".into(),
        voice: "zf_1".into(),
    };
    let choices = [preferred.clone(), old.clone()];
    let hero = BindingTarget::Character {
        character_id: "hero".into(),
    };
    for origin in [
        BindingOrigin::Automatic {
            run_id: "earlier".into(),
            basis: AutomaticBasis::Provisional,
            reason: None,
        },
        BindingOrigin::Manual,
        BindingOrigin::Suggestion {
            run_id: "adopted".into(),
        },
    ] {
        let (_root, db) = fixture_with_character("confirmed").await;
        let source = crate::chapter_analysis::analysis_binding(&db, "project", "chapter")
            .await
            .unwrap();
        apply(
            &db,
            "project",
            &BindingTarget::Narrator,
            &uuid::Uuid::new_v4().to_string(),
            1,
            0,
            &catalog(),
            BindingEdit::Bind {
                clone_route: None,
                voice: old.clone(),
                origin: origin.clone(),
            },
        )
        .await
        .unwrap();
        for _ in 0..2 {
            super::super::fill_missing(
                &db,
                &source,
                "listen",
                vec![hero.clone(), BindingTarget::Narrator],
                &choices,
                Some(&preferred),
            )
            .await
            .unwrap();
        }
        let rows = bindings(&db, "project").await.unwrap();
        let narrator = rows
            .iter()
            .find(|b| b.target == BindingTarget::Narrator)
            .unwrap();
        let character = rows.iter().find(|b| b.target == hero).unwrap();
        assert_eq!(character.revision, 1);
        if matches!(origin, BindingOrigin::Automatic { .. }) {
            assert_eq!(narrator.voice.as_ref(), Some(&preferred));
            assert_eq!(
                narrator.origin,
                Some(BindingOrigin::Automatic {
                    run_id: "listen".into(),
                    basis: AutomaticBasis::Narrator,
                    reason: None,
                })
            );
            assert_eq!(narrator.revision, 2);
            assert_eq!(character.voice.as_ref(), Some(&old));
        } else {
            assert_eq!(narrator.voice.as_ref(), Some(&old));
            assert_eq!(narrator.origin, Some(origin));
            assert_eq!(narrator.revision, 1);
            assert_eq!(character.voice.as_ref(), Some(&preferred));
        }
    }
}

#[tokio::test]
async fn missing_catalog_entries_are_rejected_but_receipts_survive_catalog_changes() {
    let (_root, db) = fixture_with_character("confirmed").await;
    let target = BindingTarget::Narrator;
    let empty = CatalogView::default();
    for voice in [
        library_voice(),
        VoiceRef::Preset {
            backend: "cpu".into(),
            model: "kokoro-zh".into(),
            voice: "zf_1".into(),
        },
    ] {
        assert_eq!(
            apply(
                &db,
                "project",
                &target,
                &uuid::Uuid::new_v4().to_string(),
                1,
                0,
                &empty,
                BindingEdit::Bind {
                    clone_route: None,
                    voice,
                    origin: BindingOrigin::Manual
                }
            )
            .await
            .unwrap_err(),
            BindingError::InvalidVoiceRef
        );
    }
    assert!(bindings(&db, "project").await.unwrap().is_empty());
    assert!(
        voice_binding_edit::Entity::find()
            .all(&db)
            .await
            .unwrap()
            .is_empty()
    );
    let command = uuid::Uuid::new_v4().to_string();
    let edit = BindingEdit::Bind {
        clone_route: None,
        voice: library_voice(),
        origin: BindingOrigin::Manual,
    };
    let first = apply(
        &db,
        "project",
        &target,
        &command,
        1,
        0,
        &catalog(),
        edit.clone(),
    )
    .await
    .unwrap();
    let replay = apply(&db, "project", &target, &command, 1, 0, &empty, edit)
        .await
        .unwrap();
    assert_eq!(first, replay);
}

#[tokio::test]
async fn bind_unbind_rebind_with_revisions_audit_and_replay() {
    let (_root, db) = fixture_with_character("confirmed").await;
    let target = BindingTarget::Character {
        character_id: "hero".into(),
    };
    let first = apply(
        &db,
        "project",
        &target,
        &uuid::Uuid::new_v4().to_string(),
        1,
        0,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    assert_eq!(first.revision, 1);
    let bound = bindings(&db, "project").await.unwrap();
    assert_eq!(bound.len(), 1);
    assert_eq!(bound[0].target, target);
    assert_eq!(narrator_binding(&db, "project").await.unwrap(), None);
    assert_eq!(bound[0].voice, Some(library_voice()));
    // Wrong expected binding revision is rejected without changes.
    let stale = apply(
        &db,
        "project",
        &target,
        &uuid::Uuid::new_v4().to_string(),
        1,
        0,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
    )
    .await;
    assert_eq!(stale.unwrap_err(), BindingError::Conflict);
    // Rebind advances the revision and keeps the audit trail.
    let second = apply(
        &db,
        "project",
        &target,
        &uuid::Uuid::new_v4().to_string(),
        1,
        1,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: VoiceRef::Preset {
                backend: "cpu".into(),
                model: "kokoro-zh".into(),
                voice: "zf_1".into(),
            },
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    assert_eq!(second.revision, 2);
    let unbind = apply(
        &db,
        "project",
        &target,
        &uuid::Uuid::new_v4().to_string(),
        1,
        2,
        &catalog(),
        BindingEdit::Unbind {
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    assert_eq!(unbind.revision, 3);
    let bound = bindings(&db, "project").await.unwrap();
    assert_eq!(bound[0].voice, None);
    // The row survives unbinding; another unbind is a conflict.
    assert_eq!(
        apply(
            &db,
            "project",
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            3,
            &catalog(),
            BindingEdit::Unbind {
                origin: BindingOrigin::Manual
            }
        )
        .await
        .unwrap_err(),
        BindingError::Conflict
    );
    let audits = voice_binding_edit::Entity::find()
        .filter(voice_binding_edit::Column::ProjectId.eq("project"))
        .all(&db)
        .await
        .unwrap();
    let operations: Vec<&str> = audits.iter().map(|a| a.operation.as_str()).collect();
    assert_eq!(operations, vec!["bind", "rebind", "unbind"]);
    assert!(audits[0].before.is_none() && audits[1].before.is_some());
}

#[tokio::test]
async fn command_replay_returns_original_receipt_once() {
    let (_root, db) = fixture_with_character("confirmed").await;
    let target = BindingTarget::Narrator;
    let command_id = uuid::Uuid::new_v4().to_string();
    let first = apply(
        &db,
        "project",
        &target,
        &command_id,
        1,
        0,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    let replayed = apply(
        &db,
        "project",
        &target,
        &command_id,
        1,
        0,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    assert_eq!(first, replayed);
    assert_eq!(bindings(&db, "project").await.unwrap()[0].revision, 1);
    // Same command id with different content is a conflict.
    assert_eq!(
        apply(
            &db,
            "project",
            &target,
            &command_id,
            1,
            0,
            &catalog(),
            BindingEdit::Bind {
                clone_route: None,
                voice: VoiceRef::Library {
                    id: "voice-other".into()
                },
                origin: BindingOrigin::Manual
            }
        )
        .await
        .unwrap_err(),
        BindingError::Conflict
    );
}

#[tokio::test]
async fn project_revision_and_target_guards_reject_stale_commands() {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    // Stale project revision.
    assert_eq!(
        apply(
            &db,
            "project",
            &BindingTarget::Narrator,
            &uuid::Uuid::new_v4().to_string(),
            7,
            0,
            &catalog(),
            BindingEdit::Bind {
                clone_route: None,
                voice: library_voice(),
                origin: BindingOrigin::Manual
            }
        )
        .await
        .unwrap_err(),
        BindingError::Conflict
    );
    // AI identities are immediately bindable, without changing their provenance.
    character::Entity::insert(character::ActiveModel {
        id: Set("cand".into()),
        project_id: Set("project".into()),
        display_name: Set("候选".into()),
        status: Set("candidate".into()),
        revision: Set(1),
        content: Set(serde_json::json!({})),
    })
    .exec(&db)
    .await
    .unwrap();
    let tx = db.begin().await.unwrap();
    ensure_target(
        &tx,
        "project",
        &BindingTarget::Character {
            character_id: "cand".into(),
        },
    )
    .await
    .unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(
        apply(
            &db,
            "project",
            &BindingTarget::Character {
                character_id: "missing".into()
            },
            &uuid::Uuid::new_v4().to_string(),
            1,
            0,
            &catalog(),
            BindingEdit::Bind {
                clone_route: None,
                voice: library_voice(),
                origin: BindingOrigin::Manual
            }
        )
        .await
        .unwrap_err(),
        BindingError::InvalidTarget
    );
    apply(
        &db,
        "project",
        &BindingTarget::Narrator,
        &uuid::Uuid::new_v4().to_string(),
        1,
        0,
        &catalog(),
        BindingEdit::Bind {
            clone_route: None,
            voice: library_voice(),
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn invalid_voice_refs_are_rejected_before_any_write() {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    assert_eq!(
        apply(
            &db,
            "project",
            &BindingTarget::Narrator,
            &uuid::Uuid::new_v4().to_string(),
            1,
            0,
            &catalog(),
            BindingEdit::Bind {
                clone_route: None,
                voice: VoiceRef::Library { id: String::new() },
                origin: BindingOrigin::Manual
            }
        )
        .await
        .unwrap_err(),
        BindingError::InvalidVoiceRef
    );
    assert!(bindings(&db, "project").await.unwrap().is_empty());
}

#[tokio::test]
async fn references_span_projects_and_match_exact_voices() {
    let (root, db, project) = crate::project::test_support::fixture().await;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    // A second project row binds the same voice through a character target.
    crate::database::entity::project::Entity::insert(
        crate::database::entity::project::ActiveModel {
            id: Set("p2".into()),
            title: Set("第二工程".into()),
            description: Set(String::new()),
            revision: Set(1),
            stage: Set("importing".into()),
            created_at: Set("1".into()),
            updated_at: Set("1".into()),
        },
    )
    .exec(&db)
    .await
    .unwrap();
    character::Entity::insert(character::ActiveModel {
        id: Set("hero2".into()),
        project_id: Set("p2".into()),
        display_name: Set("主角二".into()),
        status: Set("confirmed".into()),
        revision: Set(1),
        content: Set(serde_json::json!({})),
    })
    .exec(&db)
    .await
    .unwrap();
    let voice = library_voice();
    for (project_id, target) in [
        ("project", BindingTarget::Narrator),
        (
            "p2",
            BindingTarget::Character {
                character_id: "hero2".into(),
            },
        ),
    ] {
        apply(
            &db,
            project_id,
            &target,
            &uuid::Uuid::new_v4().to_string(),
            1,
            0,
            &catalog(),
            BindingEdit::Bind {
                clone_route: None,
                voice: voice.clone(),
                origin: BindingOrigin::Manual,
            },
        )
        .await
        .unwrap();
    }
    let found = references(&db, &voice).await.unwrap();
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].project_id, "p2");
    assert_eq!(
        found[0].target,
        BindingTarget::Character {
            character_id: "hero2".into()
        }
    );
    assert_eq!(found[1].project_id, "project");
    assert_eq!(found[1].target, BindingTarget::Narrator);
    // A different library voice and unbound rows are not referenced.
    assert!(
        references(
            &db,
            &VoiceRef::Library {
                id: "voice-other".into()
            }
        )
        .await
        .unwrap()
        .is_empty()
    );
    apply(
        &db,
        "project",
        &BindingTarget::Narrator,
        &uuid::Uuid::new_v4().to_string(),
        1,
        1,
        &catalog(),
        BindingEdit::Unbind {
            origin: BindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    let after_unbind = references(&db, &voice).await.unwrap();
    assert_eq!(after_unbind.len(), 1);
    assert_eq!(after_unbind[0].project_id, "p2");
}

#[tokio::test]
async fn library_route_is_explicit_persistent_and_revision_guarded() -> anyhow::Result<()> {
    let (root, db) = fixture_with_character("confirmed").await;
    let route = CloneRoute {
        versions: None,
        fingerprint: "c".repeat(64),
        backend: "qwen".into(),
        model: "1.7b-base".into(),
        revision: "frozen-revision".into(),
    };
    let edit = |clone_route: Option<CloneRoute>| BindingEdit::Bind {
        voice: library_voice(),
        origin: BindingOrigin::Manual,
        clone_route: clone_route.map(Box::new),
    };
    let target = BindingTarget::Narrator;
    let command = || uuid::Uuid::new_v4().to_string();
    apply(
        &db,
        "project",
        &target,
        &command(),
        1,
        0,
        &catalog(),
        edit(None),
    )
    .await?;
    let old = bindings(&db, "project").await?.remove(0);
    assert_eq!(old.clone_route, None);
    let confirm = command();
    apply(
        &db,
        "project",
        &target,
        &confirm,
        1,
        1,
        &catalog(),
        edit(Some(route.clone())),
    )
    .await?;
    assert_eq!(
        apply(
            &db,
            "project",
            &target,
            &confirm,
            1,
            1,
            &catalog(),
            edit(None)
        )
        .await
        .unwrap_err(),
        BindingError::Conflict
    );
    db.close().await?;
    let db = crate::database::open(&root.path().join("app.sqlite3")).await?;
    let current = bindings(&db, "project").await?.remove(0);
    assert_eq!(current.voice, old.voice);
    assert_eq!(current.clone_route, Some(route));
    assert_eq!(current.origin, Some(BindingOrigin::Manual));
    assert_eq!(current.revision, 2);
    apply(
        &db,
        "project",
        &target,
        &command(),
        1,
        2,
        &catalog(),
        BindingEdit::Unbind {
            origin: BindingOrigin::Manual,
        },
    )
    .await?;
    assert!(bindings(&db, "project").await?[0].clone_route.is_none());
    Ok(())
}

#[tokio::test]
async fn binding_rows_use_one_format_and_reverse_queries_reject_corrupt_routes()
-> anyhow::Result<()> {
    let (_root, db) = fixture_with_character("confirmed").await;
    let command = uuid::Uuid::new_v4().to_string();
    let target = BindingTarget::Narrator;
    let write = BindingWrite::new("project", &target, &command, 1, 0, &("manual", "test"))?;
    let result = write
        .apply(
            &db,
            &catalog(),
            BindingEdit::Bind {
                voice: library_voice(),
                origin: BindingOrigin::Manual,
                clone_route: None,
            },
        )
        .await?;
    assert_eq!(write.replay(&db).await?, Some(result));
    let different = BindingWrite::new("project", &target, &command, 1, 0, &("suggestion", "test"))?;
    assert_eq!(
        different.replay(&db).await.unwrap_err(),
        BindingError::Conflict
    );
    let row = find_row(&db, "project", &target).await?.unwrap();
    assert_eq!(row.content["formatVersion"], 3);
    assert!(row.content.get("cloneRoute").is_none());
    assert_eq!(references(&db, &library_voice()).await?.len(), 1);
    for invalid in [
        serde_json::json!({"formatVersion": 4}),
        serde_json::json!({"formatVersion": 2, "cloneRoute": {
            "fingerprint": "a".repeat(64), "backend": "qwen", "model": "1.7b-base", "revision": "r"
        }}),
        serde_json::json!({"cloneRoute": {
            "fingerprint":"broken", "backend":"qwen", "model":"1.7b-base", "revision":"r"
        }}),
        serde_json::json!({"voice": {"kind":"library", "id":"../file"}}),
    ] {
        let mut data = row.content.clone();
        data.as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        let mut update = row.clone().into_active_model();
        update.content = Set(data);
        update.update(&db).await?;
        assert_eq!(
            bindings(&db, "project").await.unwrap_err(),
            BindingError::InvalidData
        );
        assert_eq!(
            references(&db, &library_voice()).await.unwrap_err(),
            BindingError::InvalidData
        );
    }
    Ok(())
}

#[tokio::test]
async fn reference_versions_survive_binding_replay_reopen_and_v3_downgrade_guard()
-> anyhow::Result<()> {
    use crate::voices::versions::{FrozenVersions, ReferenceMapping};
    let (root, db) = fixture_with_character("confirmed").await;
    let frozen = FrozenVersions {
        revision: 5,
        default_version: "a".repeat(64),
        mappings: vec![ReferenceMapping {
            cue: crate::chapter_audio::NarrationCue::Anger,
            version: "b".repeat(64),
        }],
    };
    let route = CloneRoute {
        versions: Some(frozen),
        fingerprint: "c".repeat(64),
        backend: "qwen".into(),
        model: "1.7b-base".into(),
        revision: "fixed".into(),
    };
    let command = uuid::Uuid::new_v4().to_string();
    for _ in 0..2 {
        apply(
            &db,
            "project",
            &BindingTarget::Narrator,
            &command,
            1,
            0,
            &catalog(),
            BindingEdit::Bind {
                voice: library_voice(),
                origin: BindingOrigin::Manual,
                clone_route: Some(Box::new(route.clone())),
            },
        )
        .await?;
    }
    db.close().await?;
    let db = crate::database::open(&root.path().join("app.sqlite3")).await?;
    let saved = bindings(&db, "project").await?.remove(0);
    assert_eq!(saved.revision, 1);
    assert_eq!(saved.clone_route, Some(route.clone()));
    let mut invalid = route;
    invalid
        .versions
        .as_mut()
        .unwrap()
        .mappings
        .push(ReferenceMapping {
            cue: crate::chapter_audio::NarrationCue::Anger,
            version: "d".repeat(64),
        });
    assert!(invalid.validate(Some(&library_voice())).is_err());
    Ok(())
}
