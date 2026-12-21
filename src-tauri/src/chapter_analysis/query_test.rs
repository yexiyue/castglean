use super::*;
async fn line_issue_fixture() -> (tempfile::TempDir, sea_orm::DatabaseConnection) {
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let mut text = String::from("\u{feff}前言\r\n");
    let chapter_start = text.len() as u32;
    let mut annotations = Vec::new();
    for index in 0..251 {
        let start = text.len() as u32;
        if index < 120 {
            text.push('甲');
            if index == 119 {
                text.push_str("\r\n");
            }
        } else if index < 250 {
            text.push_str("乙😀");
            if index == 249 {
                text.push_str("\n尾\r");
            }
        } else {
            text.push('终');
        }
        let range = ByteRange {
            start,
            end: text.len() as u32,
        };
        annotations.push(Segment {
            id: format!("s{index}"),
            range: range.clone(),
            kind: if index >= 120 {
                SegmentKind::Speech
            } else {
                SegmentKind::Narration
            },
            attribution: if index >= 120 {
                Attribution::Unknown
            } else {
                Attribution::Narrator
            },
            review: ReviewStatus::Unreviewed,
            evidence: vec![Evidence {
                range,
                reason: "证据".into(),
            }],
            reason: if (120..250).contains(&index) {
                "待复核"
            } else {
                "叙述"
            }
            .into(),
            cue: None,
        });
    }
    let source = &mut project.document.project.sources[0];
    source.text = text.clone();
    source.sha256 = crate::project::hash(text.as_bytes());
    source.raw_sha256 = source.sha256.clone();
    crate::project::publish_source(root.path(), source, text.as_bytes()).unwrap();
    let split = annotations[120].range.start;
    let chapter = &mut project.document.project.chapters[0];
    chapter.start = chapter_start;
    chapter.end = split;
    // Keep full source coverage, including the prefix, as required by project storage.
    let mut prefix = chapter.clone();
    prefix.id = "prefix".into();
    prefix.start = 0;
    prefix.end = chapter_start;
    let mut second = chapter.clone();
    second.id = "second".into();
    second.title = "目标章".into();
    second.start = split;
    second.end = text.len() as u32;
    project.document.project.chapters.insert(0, prefix);
    project.document.project.chapters.push(second);
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    for (chapter, segments) in [
        ("chapter", annotations[..120].to_vec()),
        ("second", annotations[120..].to_vec()),
    ] {
        let version = AnalysisVersion {
            voice_facts: Default::default(),
            format_version: 1,
            id: format!("v-{chapter}"),
            parent_id: None,
            run_id: None,
            dependencies: Dependencies {
                source: binding(&db, "project", chapter).await.unwrap(),
                analysis_revision: 0,
                human_revision: 0,
                characters: vec![],
                contexts: vec![],
            },
            segments,
            protections: vec![],
        };
        let tx = sea_orm::TransactionTrait::begin(&db).await.unwrap();
        super::super::store::insert_version(&tx, &version, &text)
            .await
            .unwrap();
        super::super::store::set_current(&tx, &version, 0, false, None)
            .await
            .unwrap();
        tx.commit().await.unwrap();
    }
    (root, db)
}

#[tokio::test]
async fn issue_line_search_filters_before_paging_and_combines_with_type_and_text() {
    let (root, db) = line_issue_fixture().await;
    // Matching annotations begin after a full scan batch. Text/type filters
    // and numeric source lines must apply before the 100 matching-row limit.
    for query in ["3", "3 speech", "3 待复核", "speech 3", "待复核"] {
        let first = issues(&db, root.path(), "project", None, None, query)
            .await
            .unwrap();
        assert_eq!(first.issues.len(), 100, "{query}");
        assert_eq!(first.issues[0].segment.id, "s120", "{query}");
        let cursor = first.next.unwrap();
        assert_eq!(
            cursor.start,
            first.issues.last().unwrap().segment.range.start
        );
        let second = issues(&db, root.path(), "project", None, Some(cursor), query)
            .await
            .unwrap();
        assert_eq!(second.issues.len(), 30, "{query}");
        assert_eq!(second.issues[0].segment.id, "s220", "{query}");
        assert_eq!(second.issues.last().unwrap().segment.id, "s249", "{query}");
        assert!(second.next.is_none(), "{query}");
    }
    assert!(
        issues(&db, root.path(), "project", None, None, "3 narration")
            .await
            .unwrap()
            .issues
            .is_empty()
    );
    assert!(
        issues(&db, root.path(), "project", Some("chapter"), None, "3")
            .await
            .unwrap()
            .issues
            .is_empty()
    );
    assert_eq!(
        issues(
            &db,
            root.path(),
            "project",
            Some("second"),
            None,
            "3 目标章"
        )
        .await
        .unwrap()
        .issues
        .len(),
        100
    );
}

#[tokio::test]
async fn issue_lines_use_absolute_source_ranges_and_half_open_unicode_boundaries() {
    let (root, db) = line_issue_fixture().await;
    // BOM/CRLF prefix is line one; the first analyzed chapter starts at line two.
    assert!(
        issues(&db, root.path(), "project", None, None, "1")
            .await
            .unwrap()
            .issues
            .is_empty()
    );
    // 异常驱动口径：纯旁白章（第一分析章全为 narration/narrator）没有待检查。
    let line_two = issues(&db, root.path(), "project", None, None, "2")
        .await
        .unwrap();
    assert!(line_two.issues.is_empty());
    // 目录聚合同口径：归属明确但未确认的 120 个片段不进入待检查计数。
    let summary = directory(&db, "project").await.unwrap();
    let chapter = summary.iter().find(|s| s.chapter_id == "chapter").unwrap();
    assert_eq!(chapter.segment_count, 120);
    assert_eq!(chapter.pending_count, 0);
    let line_four = issues(&db, root.path(), "project", None, None, "4")
        .await
        .unwrap();
    assert_eq!(line_four.issues.len(), 1);
    assert_eq!(line_four.issues[0].segment.id, "s249");
    // A multi-line speech segment ends immediately before line five.
    let line_five = issues(&db, root.path(), "project", None, None, "5")
        .await
        .unwrap();
    assert_eq!(line_five.issues.len(), 1);
    assert_eq!(line_five.issues[0].segment.id, "s250");
    assert!(line_five.next.is_none());
    assert!(
        issues(&db, root.path(), "project", None, None, "999")
            .await
            .unwrap()
            .issues
            .is_empty()
    );
}

#[tokio::test]
async fn issue_line_search_reports_missing_or_corrupt_sources_and_database_failure() {
    let (root, db) = line_issue_fixture().await;
    let source = binding(&db, "project", "chapter").await.unwrap();
    let path = root.path().join(format!("{}.txt", source.sha256));
    let original = std::fs::read(&path).unwrap();
    std::fs::write(&path, "损坏").unwrap();
    assert_eq!(
        issues(&db, root.path(), "project", None, None, "3")
            .await
            .unwrap_err(),
        AnalysisError::SourceChanged
    );
    std::fs::remove_file(&path).unwrap();
    assert_eq!(
        issues(&db, root.path(), "project", None, None, "3")
            .await
            .unwrap_err(),
        AnalysisError::SourceChanged
    );
    std::fs::write(path, original).unwrap();
    db.execute_unprepared("DROP TABLE analysis_states")
        .await
        .unwrap();
    assert_eq!(
        issues(&db, root.path(), "project", None, None, "3")
            .await
            .unwrap_err(),
        AnalysisError::ReadFailed
    );
}

#[tokio::test]
async fn large_annotation_and_issue_queries_are_paged_without_source_bodies() {
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let text = "甲".repeat(1100);
    let source = &mut project.document.project.sources[0];
    source.text = text.clone();
    source.sha256 = crate::project::hash(text.as_bytes());
    source.raw_sha256 = source.sha256.clone();
    crate::project::publish_source(root.path(), source, text.as_bytes()).unwrap();
    project.document.project.chapters[0].end = text.len() as u32;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let source = binding(&db, "project", "chapter").await.unwrap();
    let annotations = (0..1100)
        .map(|i| Segment {
            id: format!("s{i}"),
            range: ByteRange {
                start: i * 3,
                end: (i + 1) * 3,
            },
            kind: SegmentKind::Speech,
            attribution: Attribution::Unknown,
            review: ReviewStatus::Unreviewed,
            evidence: vec![Evidence {
                range: ByteRange {
                    start: i * 3,
                    end: (i + 1) * 3,
                },
                reason: "证据".into(),
            }],
            reason: "旁白".into(),
            cue: None,
        })
        .collect();
    let v = AnalysisVersion {
        voice_facts: Default::default(),
        format_version: 1,
        id: "version".into(),
        parent_id: None,
        run_id: None,
        dependencies: Dependencies {
            source: source.clone(),
            analysis_revision: 0,
            human_revision: 0,
            characters: vec![],
            contexts: vec![],
        },
        segments: annotations,
        protections: vec![],
    };
    let tx = sea_orm::TransactionTrait::begin(&db).await.unwrap();
    super::super::store::insert_version(&tx, &v, &text)
        .await
        .unwrap();
    super::super::store::set_current(&tx, &v, 0, false, None)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let mut after = None;
    let mut count = 0;
    loop {
        let page = segments(
            &db,
            root.path(),
            "project",
            "version",
            ByteRange {
                start: 0,
                end: text.len() as u32,
            },
            after,
        )
        .await
        .unwrap();
        assert!(page.segments.len() <= 500);
        count += page.segments.len();
        after = page.next_start;
        if after.is_none() {
            break;
        }
    }
    assert_eq!(count, 1100);
    let mut cursor = None;
    let mut count = 0;
    loop {
        let page = issues(&db, root.path(), "project", None, cursor, "")
            .await
            .unwrap();
        assert!(page.issues.len() <= 100);
        count += page.issues.len();
        cursor = page.next;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(count, 1100);
    assert!(
        issues(&db, root.path(), "other", None, None, "")
            .await
            .unwrap()
            .issues
            .is_empty()
    );
    let summary = directory(&db, "project").await.unwrap();
    assert_eq!(summary[0].pending_count, 1100);
    assert!(!serde_json::to_string(&summary).unwrap().contains(&text));
    // Historical versions remain readable when the current chapter is removed.
    for index in 0..32 {
        let mut historical = v.clone();
        historical.id = format!("history-{index:02}");
        super::super::store::insert_version(&db, &historical, &text)
            .await
            .unwrap();
    }
    project.document.project.chapters[0].id = "replacement-chapter".into();
    let previous_revision = project.document.project.revision;
    project.document.project.revision += 1;
    crate::project::store::save(&db, root.path(), &project, Some(previous_revision))
        .await
        .unwrap();
    let page = super::super::history::list(&db, "project", None)
        .await
        .unwrap();
    assert_eq!(page.versions.len(), 30);
    let second = super::super::history::list(&db, "project", page.next)
        .await
        .unwrap();
    assert_eq!(second.versions.len(), 3);
    assert!(second.next.is_none());
    let mut ids: std::collections::HashSet<_> = page.versions.iter().map(|v| &v.id).collect();
    ids.extend(second.versions.iter().map(|v| &v.id));
    assert_eq!(ids.len(), 33);
    assert!(
        super::super::history::list(&db, "other", None)
            .await
            .unwrap()
            .versions
            .is_empty()
    );
    let excerpt = super::super::history::excerpt(
        &db,
        root.path(),
        "project",
        "version",
        ByteRange { start: 0, end: 3 },
    )
    .await
    .unwrap();
    assert_eq!(excerpt.text, "甲");
    assert_eq!(
        super::super::history::excerpt(
            &db,
            root.path(),
            "other",
            "version",
            ByteRange { start: 0, end: 3 }
        )
        .await
        .unwrap_err(),
        AnalysisError::NotFound
    );
    std::fs::write(root.path().join(format!("{}.txt", source.sha256)), "损坏").unwrap();
    assert_eq!(
        super::super::history::excerpt(
            &db,
            root.path(),
            "project",
            "version",
            ByteRange { start: 0, end: 3 }
        )
        .await
        .unwrap_err(),
        AnalysisError::SourceChanged
    );
}
