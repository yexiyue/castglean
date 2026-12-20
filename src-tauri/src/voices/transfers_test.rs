use super::*;

fn inspected(preview: ImportPreview) -> InspectedImport {
    InspectedImport {
        preview,
        packages: Default::default(),
    }
}

/// Explicit fixture for isolated native acceptance; never touches user libraries.
#[test]
#[ignore = "creates public synthetic voice packages in an explicitly supplied empty directory"]
fn create_native_acceptance_packages() {
    let root =
        PathBuf::from(std::env::var_os("CASTGLEAN_VOICE_FIXTURE_DIR").expect("fixture directory"));
    assert!(root.is_absolute() && root.is_dir());
    assert_eq!(
        std::fs::read_dir(&root).unwrap().count(),
        0,
        "fixture directory must be empty"
    );
    let library = talechime::VoiceLibrary::open(root.join("source-library")).unwrap();
    for (id, sample) in [("public-one", 100_i16), ("public-two", 200_i16)] {
        let mut wav = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut wav,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..24000 {
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();
        library
            .create(
                id,
                id,
                wav.get_ref(),
                "公开测试短句",
                Some("公开测试音色"),
                talechime::VoiceSource::Imported,
            )
            .unwrap();
        library
            .export_bundle(
                &[id.parse().unwrap()],
                &root.join(format!("{id}.voice")),
                talechime::ExportTarget::CreateNew,
                TransferLimits::default(),
                &TransferControl::default(),
            )
            .unwrap();
    }
    std::fs::write(root.join("broken.voice"), b"public invalid package").unwrap();
}
#[test]
fn missing_description_keeps_real_package_preview_for_correction() {
    let root = tempfile::tempdir().unwrap();
    let source = talechime::VoiceLibrary::open(root.path().join("source")).unwrap();
    let target = talechime::VoiceLibrary::open(root.path().join("target")).unwrap();
    let mut wav = std::io::Cursor::new(Vec::new());
    {
        let mut writer = hound::WavWriter::new(
            &mut wav,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..2400 {
            writer.write_sample(100_i16).unwrap();
        }
        writer.finalize().unwrap();
    }
    source
        .create(
            "fixture",
            "公开音色",
            wav.get_ref(),
            "公开短句",
            None,
            talechime::VoiceSource::Imported,
        )
        .unwrap();
    let package = root.path().join("fixture.voice");
    source
        .export_bundle(
            &["fixture".parse().unwrap()],
            &package,
            talechime::ExportTarget::CreateNew,
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    let preview = target
        .inspect_import(
            &[package],
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    let mut registry = Transfers::default();
    registry.previews.insert(
        1,
        PreviewSlot {
            ready: Some(inspected(preview)),
            submitted: None,
            filenames: vec!["fixture.voice".into()],
        },
    );
    let mut decision = VoiceImportDecision {
        entry: 0,
        action: VoiceImportAction::Import,
        description: None,
    };
    let error = registry
        .validate_import_decisions(1, &[decision.clone()])
        .unwrap_err();
    assert_eq!(error.code, VoiceFailure::MissingDescription);
    assert_eq!(error.input_index, Some(0));
    assert!(registry.previews.get(&1).unwrap().ready.is_some());
    assert!(target.inventory().unwrap().assets.is_empty());
    decision.description = Some("公开描述".into());
    for invalid in [
        vec![],
        vec![VoiceImportDecision {
            entry: 2,
            ..decision.clone()
        }],
        vec![decision.clone(), decision.clone()],
    ] {
        assert_eq!(
            registry
                .validate_import_decisions(1, &invalid)
                .unwrap_err()
                .code,
            VoiceFailure::InvalidPackage
        );
        assert!(registry.previews.get(&1).unwrap().ready.is_some());
    }
    registry.validate_import_decisions(1, &[decision]).unwrap();
    let preview = registry
        .previews
        .get_mut(&1)
        .unwrap()
        .ready
        .take()
        .unwrap()
        .preview;
    let plan = target
        .plan_import(
            preview,
            vec![talechime::ImportDecision {
                entry: 0,
                action: talechime::ImportAction::Import,
            }],
        )
        .unwrap();
    let report = target.import_selected(plan, &TransferControl::default());
    assert_eq!(report.items.len(), 1);
    assert_eq!(target.inventory().unwrap().assets.len(), 1);
}
#[test]
fn identity_conflict_keeps_preview_for_import_as_new() {
    let root = tempfile::tempdir().unwrap();
    let source = talechime::VoiceLibrary::open(root.path().join("source")).unwrap();
    let target = talechime::VoiceLibrary::open(root.path().join("target")).unwrap();
    for (library, sample) in [(&source, 100_i16), (&target, 200_i16)] {
        let mut wav = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut wav,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..2400 {
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();
        library
            .create(
                "fixture",
                "公开音色",
                wav.get_ref(),
                "公开短句",
                Some("公开描述"),
                talechime::VoiceSource::Imported,
            )
            .unwrap();
    }
    let package = root.path().join("fixture.voice");
    source
        .export_bundle(
            &["fixture".parse().unwrap()],
            &package,
            talechime::ExportTarget::CreateNew,
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    let preview = target
        .inspect_import(
            &[package],
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    assert!(
        preview.entries()[0]
            .conflicts
            .contains(&talechime::ImportConflict::IdentityConflict)
    );
    let mut registry = Transfers::default();
    registry.previews.insert(
        1,
        PreviewSlot {
            ready: Some(inspected(preview)),
            submitted: None,
            filenames: vec!["fixture.voice".into()],
        },
    );
    let mut decision = VoiceImportDecision {
        entry: 0,
        action: VoiceImportAction::Import,
        description: None,
    };
    assert_eq!(
        registry
            .validate_import_decisions(1, &[decision.clone()])
            .unwrap_err()
            .code,
        VoiceFailure::Conflict
    );
    assert!(registry.previews.get(&1).unwrap().ready.is_some());
    decision.action = VoiceImportAction::ImportAsNew;
    registry.validate_import_decisions(1, &[decision]).unwrap();
    assert_eq!(target.inventory().unwrap().assets.len(), 1);
}
fn slot(id: u32) -> TaskSlot {
    TaskSlot {
        snapshot: VoiceTaskSnapshot {
            id,
            sequence: 0,
            kind: VoiceTaskKind::Import,
            state: VoiceTaskState::Running,
            stage: VoiceTaskStage::Committing,
            completed: 0,
            total: 2,
            bytes: 0.0,
            preview: None,
            items: Vec::new(),
            error: None,
            filename: None,
        },
        control: Some(TransferControl::default()),
        export_path: None,
        filenames: Vec::new(),
    }
}
#[test]
fn file_selection_resolves_only_chosen_session_indices() {
    let mut registry = Transfers::default();
    let selection = registry
        .select(vec![
            PathBuf::from("/private/a.voice"),
            PathBuf::from("/private/b.voice"),
        ])
        .unwrap();
    assert_eq!(selection.files[0].name, "a.voice");
    assert_eq!(
        registry.selected_paths(selection.id, vec![1]).unwrap(),
        vec![PathBuf::from("/private/b.voice")]
    );
    for indices in [vec![], vec![2], vec![0, 0]] {
        assert_eq!(
            registry
                .selected_paths(selection.id, indices)
                .unwrap_err()
                .code,
            VoiceFailure::InvalidPackage
        );
    }
    registry.release_selection(selection.id);
    assert_eq!(
        registry
            .selected_paths(selection.id, vec![0])
            .unwrap_err()
            .code,
        VoiceFailure::StalePreview
    );
}
#[test]
fn duplicate_submission_returns_original_task_and_rejects_changed_decisions() {
    let mut registry = Transfers::default();
    let decisions = vec![VoiceImportDecision {
        description: None,
        entry: 0,
        action: VoiceImportAction::ImportAsNew,
    }];
    registry.previews.insert(
        1,
        PreviewSlot {
            ready: None,
            submitted: Some((decisions.clone(), 2)),
            filenames: Vec::new(),
        },
    );
    assert_eq!(registry.submitted(1, &decisions).unwrap(), Some(2));
    assert_eq!(
        registry.submitted(1, &[]).unwrap_err().code,
        VoiceFailure::Conflict
    );
}
#[test]
fn cancellation_is_cooperative_and_does_not_release_running_job() {
    let mut registry = Transfers::default();
    registry.tasks.insert(1, slot(1));
    let control = registry.tasks[&1].control.clone().unwrap();
    assert_eq!(
        registry.cancel(1).unwrap().state,
        VoiceTaskState::Cancelling
    );
    assert!(control.is_cancelled());
    assert_eq!(registry.dismiss(1).unwrap_err().code, VoiceFailure::Busy);
    assert_eq!(
        registry.ensure_available().unwrap_err().code,
        VoiceFailure::Busy
    );
    let snapshot = registry
        .finish(1, Err(VoiceError::new(VoiceFailure::Cancelled)))
        .unwrap();
    assert_eq!(snapshot.state, VoiceTaskState::Cancelled);
    assert_eq!(snapshot.sequence, 2);
    assert!(registry.ensure_available().is_ok());
    registry.dismiss(1).unwrap();
    assert!(registry.snapshots().is_empty());
}
#[test]
fn partial_report_survives_cancellation_and_page_snapshot_queries() {
    let mut registry = Transfers::default();
    registry.tasks.insert(1, slot(1));
    registry.tasks.get_mut(&1).unwrap().filenames = vec!["一.voice".into(), "二.voice".into()];
    let report = talechime::ImportReport {
        items: vec![
            talechime::ImportItemResult {
                name: "声音".into(),
                entry: 0,
                sources: vec![talechime::ImportSource {
                    package_index: 1,
                    voice_id: "hero".parse().unwrap(),
                }],
                local_id: Some("hero".into()),
                status: talechime::ImportStatus::Imported,
                error: None,
            },
            talechime::ImportItemResult {
                name: "声音".into(),
                entry: 1,
                sources: vec![talechime::ImportSource {
                    package_index: 0,
                    voice_id: "hero".parse().unwrap(),
                }],
                local_id: None,
                status: talechime::ImportStatus::Cancelled,
                error: None,
            },
        ],
    };
    registry.finish(1, Ok(JobResult::Import(report))).unwrap();
    let snapshots = registry.snapshots();
    assert_eq!(snapshots[0].state, VoiceTaskState::Cancelled);
    assert_eq!(snapshots[0].items[0].local_id.as_deref(), Some("hero"));
    assert_eq!(snapshots[0].items[0].files, ["二.voice"]);
    assert_eq!(snapshots[0].items[1].files, ["一.voice"]);
    assert_eq!(snapshots[0].items.len(), 2);
    assert!(registry.ensure_available().is_ok());
}
#[test]
fn a_late_cancel_request_does_not_reverse_published_export() {
    let mut registry = Transfers::default();
    let mut export = slot(1);
    export.snapshot.kind = VoiceTaskKind::Export;
    registry.tasks.insert(1, export);
    registry.cancel(1).unwrap();
    assert!(registry.export_path(1).is_err());
    assert!(registry.export_path(2).is_err());
    registry
        .finish(
            1,
            Ok(JobResult::Export {
                voices: 2,
                bytes: 300.0,
                path: "/chosen/voices.voice".into(),
            }),
        )
        .unwrap();
    assert_eq!(registry.cancel(1).unwrap().state, VoiceTaskState::Completed);
    assert_eq!(
        registry.export_path(1).unwrap(),
        PathBuf::from("/chosen/voices.voice")
    );
    assert_eq!(
        registry.snapshots()[0].filename.as_deref(),
        Some("voices.voice")
    );
}
#[test]
fn nested_package_errors_preserve_kind_and_index_without_private_path() {
    let error = VoiceError::from(talechime::VoiceLibraryError::Input {
        index: 2,
        error: Box::new(talechime::VoiceLibraryError::InvalidPackage(
            "private diagnostic".into(),
        )),
    });
    assert_eq!(error.code, VoiceFailure::InvalidPackage);
    assert_eq!(error.input_index, Some(2));
    assert!(
        !serde_json::to_string(&error)
            .unwrap()
            .contains("private diagnostic")
    );
}
#[test]
fn corrupt_package_can_be_excluded_before_partial_import() {
    let root = tempfile::tempdir().unwrap();
    let source = talechime::VoiceLibrary::open(root.path().join("source")).unwrap();
    for (id, sample) in [("one", 100_i16), ("two", 200_i16)] {
        let mut wav = std::io::Cursor::new(Vec::new());
        {
            let mut writer = hound::WavWriter::new(
                &mut wav,
                hound::WavSpec {
                    channels: 1,
                    sample_rate: 24000,
                    bits_per_sample: 16,
                    sample_format: hound::SampleFormat::Int,
                },
            )
            .unwrap();
            for _ in 0..24000 {
                writer.write_sample(sample).unwrap();
            }
            writer.finalize().unwrap();
        }
        source
            .create(
                id,
                id,
                wav.get_ref(),
                "公开参考文本",
                Some("公开描述"),
                talechime::VoiceSource::Imported,
            )
            .unwrap();
    }
    let paths = [
        root.path().join("one.voice"),
        root.path().join("broken.voice"),
        root.path().join("two.voice"),
    ];
    for (id, path) in [("one", &paths[0]), ("two", &paths[2])] {
        source
            .export_bundle(
                &[id.parse().unwrap()],
                path,
                talechime::ExportTarget::CreateNew,
                TransferLimits::default(),
                &TransferControl::default(),
            )
            .unwrap();
    }
    std::fs::write(&paths[1], b"invalid voice package").unwrap();
    let target = talechime::VoiceLibrary::open(root.path().join("target")).unwrap();
    let error = VoiceError::from(
        target
            .inspect_import(
                &paths,
                TransferLimits::default(),
                &TransferControl::default(),
            )
            .err()
            .expect("corrupt package must fail inspection"),
    );
    assert_eq!(error.input_index, Some(1));
    assert!(target.inventory().unwrap().assets.is_empty());
    let preview = target
        .inspect_import(
            &[paths[0].clone(), paths[2].clone()],
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    assert_eq!(preview.entries().len(), 2);
    let selected = preview
        .entries()
        .iter()
        .find(|entry| entry.asset.id() == "two")
        .unwrap()
        .index;
    let plan = target
        .plan_import(
            preview,
            vec![talechime::ImportDecision {
                entry: selected,
                action: talechime::ImportAction::Import,
            }],
        )
        .unwrap();
    let report = target.import_selected(plan, &TransferControl::default());
    let mut registry = Transfers::default();
    registry.tasks.insert(1, slot(1));
    registry.tasks.get_mut(&1).unwrap().filenames = vec!["one.voice".into(), "two.voice".into()];
    let snapshot = registry.finish(1, Ok(JobResult::Import(report))).unwrap();
    assert_eq!(snapshot.items.len(), 1);
    assert!(matches!(
        snapshot.items[0].status,
        VoiceItemStatus::Imported
    ));
    assert_eq!(snapshot.items[0].files, ["two.voice"]);
    let assets = target.inventory().unwrap().assets;
    assert_eq!(assets.len(), 1);
    assert_eq!(assets[0].id().to_string(), "two");
}
#[test]
fn late_inspection_cancel_releases_preview_instead_of_publishing_it() {
    let root = tempfile::tempdir().unwrap();
    let library = talechime::VoiceLibrary::open(root.path().join("source")).unwrap();
    let mut data = std::io::Cursor::new(Vec::new());
    // Use a tiny prevalidated WAV fixture without adding an audio crate to the host.
    std::io::Write::write_all(
        &mut data,
        &[
            82, 73, 70, 70, 44, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1,
            0, 192, 93, 0, 0, 128, 187, 0, 0, 2, 0, 16, 0, 100, 97, 116, 97, 8, 0, 0, 0, 100, 0,
            156, 255, 100, 0, 156, 255,
        ],
    )
    .unwrap();
    library
        .create(
            "voice",
            "声音",
            data.get_ref(),
            "你好",
            None,
            talechime::VoiceSource::Imported,
        )
        .unwrap();
    let package = root.path().join("one.voice");
    library
        .export_bundle(
            &["voice".parse().unwrap()],
            &package,
            talechime::ExportTarget::CreateNew,
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    let target = talechime::VoiceLibrary::open(root.path().join("dest")).unwrap();
    let preview = target
        .inspect_import(
            &[package],
            TransferLimits::default(),
            &TransferControl::default(),
        )
        .unwrap();
    let mut registry = Transfers::default();
    registry.tasks.insert(1, slot(1));
    registry.cancel(1).unwrap();
    let snapshot = registry
        .finish(1, Ok(JobResult::Preview(inspected(preview))))
        .unwrap();
    assert_eq!(snapshot.state, VoiceTaskState::Cancelled);
    assert!(snapshot.preview.is_none());
    assert!(registry.previews.is_empty());
    assert!(!target.root().exists());
}
