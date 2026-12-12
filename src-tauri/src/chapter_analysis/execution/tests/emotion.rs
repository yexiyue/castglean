//! Exercise the real attribution agent, its optional tool, review and publication.
use super::*;
use crate::engine::{EmotionSession, EngineState};
use serde_json::{Value, json};
use std::sync::Arc;

#[tokio::test]
async fn unavailable_emotion_model_does_not_block_attribution() {
    let empty = tempfile::tempdir().unwrap();
    round_trip(EmotionSession::new(empty.path()), false).await;
    assert!(empty.path().read_dir().unwrap().next().is_none());
}

#[tokio::test]
#[ignore = "requires the offline Liudev snapshot in CASTGLEAN_HUB_CACHE"]
async fn local_emotion_tool_returns_labels_to_the_attribution_agent() {
    let root = tempfile::tempdir().unwrap();
    let cache = std::env::var_os("CASTGLEAN_HUB_CACHE").expect("set CASTGLEAN_HUB_CACHE");
    let engine = EngineState::new(
        root.path().join("settings.json"),
        cache.into(),
        root.path().join("data"),
        root.path().join("cache"),
    );
    let session = engine.analysis_session().expect("missing local snapshot");
    assert!(Arc::ptr_eq(&session, &engine.analysis_session().unwrap()));
    let released = Arc::downgrade(&session);
    round_trip(session, true).await;
    assert!(released.upgrade().is_none());
}

async fn round_trip(emotion: Arc<EmotionSession>, available: bool) {
    let source = "第一章 喜讯\n小林高兴地说：“我好开心啊！”\n第二章 清晨\n天空放晴了。";
    let (root, db, session) = imported_fixture_with_text(Some(source)).await;
    let (job, _) = start(&db, &session).await;
    let server = crate::llm::test_support::Fixture::new(move |index, _, body| {
        if index == 2 {
            // Only finish_analysis is exposed in independent review.
            return (200, crate::chapter_analysis::fixture_response(body, index));
        }
        let tools = body["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 4);
        assert!(
            tools
                .iter()
                .any(|t| t["function"]["name"] == "analyze_emotion")
        );
        let messages = body["messages"].as_array().unwrap();
        let prompt: Value = serde_json::from_str(
            messages.iter().find(|m| m["role"] == "user").unwrap()["content"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        let pieces = prompt["pieces"].as_array().unwrap();
        let target = pieces.iter().position(|p| p[1] == "我好开心啊！").unwrap();
        let id = format!("p{target}");
        let (name, args) = if index == 0 {
            ("analyze_emotion", json!({"from":id,"to":id}))
        } else {
            assert_eq!(index, 1);
            let response = messages.iter().find(|m| m["role"] == "tool").unwrap();
            let wire = response["content"].to_string();
            assert!(wire.contains("available"));
            assert!(!wire.contains("我好开心") && !wire.contains("score"));
            if available {
                assert!(wire.contains("joy"), "expected local joy label");
            } else {
                assert!(wire.contains("false") && !wire.contains("emotions"));
            }
            (
                "finish_analysis",
                json!({
                    "operationId":"finish","expectedRevision":0,
                    "characters":[{"ref":"new:lin","name":"小林","evidence":[id]}],
                    "runs":[
                        {"end":target-1,"kind":"n","speaker":"narrator"},
                        {"end":target,"kind":"s","speaker":"new:lin"},
                        {"end":pieces.len()-1,"kind":"n","speaker":"narrator"}
                    ]
                }),
            )
        };
        (
            200,
            json!({"id":"fixture","object":"chat.completion","model":"test",
            "choices":[{"index":0,"message":{"role":"assistant","content":null,
            "tool_calls":[{"id":format!("call-{index}"),"type":"function",
            "function":{"name":name,"arguments":args.to_string()}}]},"finish_reason":"tool_calls"}],
            "usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}}),
        )
    });
    let (_settings, llm, selection, _) = crate::llm::test_support::configured(&server.endpoint);
    let connection = llm.acquire_for_run(&selection).unwrap();
    let model = crate::llm::configured_model(&connection, None, None).unwrap();
    execute(
        &db,
        root.path(),
        &job,
        Models::fixture(model, None, Some(emotion)),
        &CancellationToken::new(),
    )
    .await
    .unwrap();

    let row = analysis_window::Entity::find()
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        row.content.emotion_revision.as_deref(),
        Some(castglean_emotion::REVISION)
    );
    assert!(row.content.outcome.is_some());
    let checkpoint = serde_json::to_string(&row.content).unwrap();
    assert!(!checkpoint.contains("我好开心") && !checkpoint.contains("emotions"));
    let snapshot = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let version = query::version(&db, "project", &snapshot.version_id.unwrap())
        .await
        .unwrap();
    assert!(version.segments.iter().any(|segment| {
        let range = &segment.range;
        &source[range.start as usize..range.end as usize] == "我好开心啊！"
            && matches!(segment.attribution, Attribution::Resolved { .. })
    }));
    let history = ai::history_page(&db, &session, None, 100).await.unwrap();
    let logged = history
        .messages
        .iter()
        .flat_map(|m| m.parts.parts())
        .find(|part| matches!(part, MessagePart::Tool { name, .. } if name == "analyze_emotion"))
        .unwrap();
    let logged = serde_json::to_string(logged).unwrap();
    assert!(logged.contains("sha256"));
    assert!(
        !logged.contains("我好开心") && !logged.contains("emotions") && !logged.contains("joy")
    );
}
