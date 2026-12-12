use super::*;

#[tokio::test]
async fn real_pipeline_loop_streams_tools_and_candidate_into_shared_history() {
    for limit in [None, Some(32_768u32)] {
        let fixture = crate::llm::test_support::Fixture::raw(move |index, _, body| {
            assert_eq!(
                body.get("max_tokens").and_then(|v| v.as_u64()),
                limit.map(u64::from)
            );
            let delta = if index == 0 {
                json!({"role":"assistant", "content":"检查标题", "tool_calls":[{"index":0,"id":"provider-1","type":"function","function":{"name":"finish_splitting","arguments":serde_json::to_string(&json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}})).unwrap()}}]})
            } else {
                assert_eq!(index, 1);
                assert!(
                    body["messages"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|m| m["role"] == "tool")
                );
                json!({"role":"assistant","content":"已生成方案，请审阅。"})
            };
            let first = json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":delta,"finish_reason":null}]});
            let end = json!({"id":"test","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{},"finish_reason":if index == 0 {"tool_calls"} else {"stop"}}]});
            (
                200,
                "text/event-stream",
                format!("data: {first}\n\ndata: {end}\n\ndata: [DONE]\n\n").into_bytes(),
            )
        });
        let (root, db, state, lease) = fixture_saved().await;
        let context = tool_context(root.path(), &db, &lease);
        let model = rig_core::providers::openai::OpenAIConfig::new("test")
            .with_base_url(format!("{}/v1", fixture.endpoint))
            .connect(crate::llm::TestHttp::new(&fixture.endpoint).unwrap())
            .chat("test")
            .erase();
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            crate::novel_import::splitting::test_support::run_assistant(
                context, model, limit, None,
            ),
        )
        .await
        .unwrap()
        .unwrap();
        let page = ai::history_page(&db, lease.session_id(), None, 20)
            .await
            .unwrap();
        assert_eq!(page.session.budget.requests, 2);
        assert_eq!(page.session.budget.tool_calls, 1);
        assert_eq!(page.messages.len(), 2);
        assert!(page.messages.iter().all(|m| m.status == "complete"));
        let text: Vec<_> = page
            .messages
            .iter()
            .flat_map(|m| m.parts.parts())
            .filter_map(|p| match p {
                MessagePart::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text[0], "检查分章");
        assert_eq!(text[1..].concat(), "检查标题已生成方案，请审阅。");
        let refs: Vec<_> = page
            .messages
            .iter()
            .flat_map(|m| m.parts.parts())
            .filter_map(|p| match p {
                MessagePart::Tool {
                    result: Some(r), ..
                } => Some(r),
                _ => None,
            })
            .collect();
        assert_eq!(refs.len(), 1);
        assert_eq!(
            query(&db, &refs[0].id).await.unwrap().status,
            ProposalStatus::Pending
        );
        assert_eq!(
            projects::read(&db, root.path(), &state.document.project.id)
                .await
                .unwrap()
                .document
                .project
                .revision,
            state.document.project.revision
        );
    }
}

#[tokio::test]
async fn actual_sdk_tool_requires_dispatch_identity_and_publishes_shared_fact() {
    let (root, db, state, lease) = fixture_saved().await;
    let context = tool_context(root.path(), &db, &lease);
    let args = json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}});
    // The SDK tool cannot be invoked directly with forged/absent hook state.
    assert_eq!(
        context
            .run_tool("finish_splitting", args.clone())
            .await
            .unwrap()
            .as_json()
            .unwrap()["ok"],
        false
    );
    context
        .dispatch
        .begin(
            "assistant",
            "provider-call",
            "finish_splitting",
            args.clone(),
        )
        .await
        .unwrap();
    assert!(
        context
            .dispatch
            .begin("other", "concurrent", "directory", json!({}))
            .await
            .is_err()
    );
    assert_eq!(
        context
            .run_tool(
                "finish_splitting",
                json!({"plan":{"kind":"rules","rules":[]}})
            )
            .await
            .unwrap()
            .as_json()
            .unwrap()["ok"],
        false
    );
    let output: Value = serde_json::from_str(
        &context
            .run_tool("finish_splitting", args.clone())
            .await
            .unwrap()
            .render(),
    )
    .unwrap();
    let id = output["proposal_id"].as_str().unwrap().to_owned();
    assert_eq!(
        query(&db, &id).await.unwrap().status,
        ProposalStatus::Pending
    );
    let budget = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap()
        .session
        .budget;
    assert_eq!(budget.tool_calls, 1);
    context
        .dispatch
        .complete("provider-call", "finish_splitting", &args, output, false)
        .await
        .unwrap();
    let page = ai::history_page(&db, lease.session_id(), None, 10)
        .await
        .unwrap();
    assert_eq!(page.session.budget, budget);
    assert!(
        page.messages
            .iter()
            .flat_map(|m| m.parts.parts())
            .any(|p| matches!(p, MessagePart::Tool { result: Some(r), .. } if r.id == id))
    );
    assert!(
        context
            .dispatch
            .begin("assistant", "provider-call", "finish_splitting", args)
            .await
            .is_err()
    );
    assert_eq!(
        projects::read(&db, root.path(), &state.document.project.id)
            .await
            .unwrap()
            .document
            .project
            .revision,
        state.document.project.revision
    );
}

#[tokio::test]
async fn sdk_tools_reject_stale_or_cancelled_work_without_publishing() {
    let (root, db, state, lease) = fixture_saved().await;
    let context = tool_context(root.path(), &db, &lease);
    let args = json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}});
    context
        .dispatch
        .begin(
            "assistant",
            "provider-call",
            "finish_splitting",
            args.clone(),
        )
        .await
        .unwrap();
    let mut edited = projects::read(&db, root.path(), &state.document.project.id)
        .await
        .unwrap();
    edited.document.project.revision += 1;
    projects::save(
        &db,
        root.path(),
        &edited,
        Some(state.document.project.revision),
    )
    .await
    .unwrap();
    assert_eq!(
        context
            .run_tool("finish_splitting", args.clone())
            .await
            .unwrap()
            .as_json()
            .unwrap()["ok"],
        false
    );
    context.token.cancel();
    assert_eq!(
        context
            .run_tool("finish_splitting", args)
            .await
            .unwrap()
            .as_json()
            .unwrap()["ok"],
        false
    );
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 0);
    assert_eq!(
        ai::history_page(&db, lease.session_id(), None, 10)
            .await
            .unwrap()
            .session
            .budget
            .tool_calls,
        1
    );
}

#[tokio::test]
async fn sdk_inspection_uses_published_source_and_never_adopts() {
    let (root, db, state, lease) = fixture_saved().await;
    let context = tool_context(root.path(), &db, &lease);
    for (index, args) in [
        (0, json!({"page":0})),
        (1, json!({"source_id":"source","pattern":"章","page":0})),
        (2, json!({"source_id":"source","line":0,"count":3})),
    ] {
        context
            .dispatch
            .begin(
                "assistant",
                &format!("call-{index}"),
                ["directory", "search_headings", "read_context"][index],
                args.clone(),
            )
            .await
            .unwrap();
        let value: Value = serde_json::from_str(
            &context
                .run_tool(
                    ["directory", "search_headings", "read_context"][index],
                    args.clone(),
                )
                .await
                .unwrap()
                .render(),
        )
        .unwrap();
        assert!(serde_json::to_vec(&value).unwrap().len() <= 8192);
        context
            .dispatch
            .complete(
                &format!("call-{index}"),
                ["directory", "search_headings", "read_context"][index],
                &args,
                value,
                false,
            )
            .await
            .unwrap();
    }
    assert_eq!(
        projects::read(&db, root.path(), &state.document.project.id)
            .await
            .unwrap()
            .document
            .project
            .revision,
        state.document.project.revision
    );
    assert_eq!(split_proposal::Entity::find().count(&db).await.unwrap(), 0);
}
