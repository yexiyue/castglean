//! Read-only attribution tool. All source access and budget checks belong to the draft.
use super::{EmotionSession, SharedDraft, agent_core};
use crate::ai::tool_input::Invocation;
use agent_core::{Code, ReadSource};
use rig_core::tool::{Tool, ToolContext, args_schema};
use serde_json::{Value, json};
use std::{sync::Arc, time::Instant};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

pub(super) struct EmotionTool {
    pub(super) draft: SharedDraft,
    pub(super) session: Arc<EmotionSession>,
    pub(super) token: CancellationToken,
    pub(super) active: watch::Receiver<()>,
}

struct Passage {
    context: String,
    text: String,
}

impl From<agent_core::SourcePassage<'_>> for Passage {
    fn from(passage: agent_core::SourcePassage<'_>) -> Self {
        // The overlap is at most 512 bytes. Bound the owned window before copying it.
        // predict() clips the combined prefix to the classifier's context limit.
        let prefix = EmotionSession::context(passage.prefix);
        Self {
            context: format!("{}{prefix}", passage.before),
            text: passage.text.to_owned(),
        }
    }
}

impl Tool for EmotionTool {
    const NAME: &'static str = "analyze_emotion";
    type Args = Invocation<ReadSource>;
    type Output = Value;
    type Error = Code;

    fn description(&self) -> String {
        "可选。仅在理解台词语气有困难时，查询本窗口连续片段的本地情绪标签。from 和 to 为首尾 pN，含两端，共 1 至 120 字。只作语境参考，不凭情绪判断人物身份，不逐段调用。无标签或不可用时按原文继续归属。".into()
    }

    fn parameters(&self) -> Value {
        args_schema::<ReadSource>()
    }

    async fn call(
        &self,
        _: &mut ToolContext,
        args: Self::Args,
    ) -> std::result::Result<Value, Code> {
        let start = Instant::now();
        let args = args.arguments.ok().filter(|_| args.raw.is_object());
        let (revision, passage) = {
            let mut draft = self.draft.lock().map_err(|_| Code::DraftLock)?;
            (
                draft.revision,
                draft.reserve_emotion(args).map(Passage::from),
            )
        };
        let value = match passage {
            Err(error) => {
                json!({"ok":false, "error":agent_core::code(&error), "hint":"Use exact pN endpoints in order for one nonempty passage of at most 120 characters, or continue without the tool."})
            }
            Ok(passage) => {
                // ECS can drop a stopped turn's tool future. Keep the guard alive in the
                // task that awaits spawn_blocking, so the window cannot settle early.
                let active = self.active.clone();
                let token = self.token.clone();
                let session = self.session.clone();
                let result = tokio::spawn(async move {
                    let _active = active;
                    if token.is_cancelled() {
                        return None;
                    }
                    session.predict(&passage.context, &passage.text).await
                })
                .await
                .ok()
                .flatten();
                match result {
                    Some(prediction) => json!({
                        "ok":true, "available":true,
                        "emotions":prediction.emotions().map(|(label, _)| label).collect::<Vec<_>>(),
                        "tones":prediction.tones().map(|(label, _)| label).collect::<Vec<_>>(),
                    }),
                    None => json!({"ok":true,"available":false}),
                }
            }
        };
        self.draft.lock().map_err(|_| Code::DraftLock)?.record_call(
            Self::NAME,
            &value,
            revision,
            start,
        );
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_core::{Draft, MAX_TOOL_CALLS};
    use rig_core::serve::adapters::ToolAdapter;

    fn args(from: &str, to: &str) -> Option<ReadSource> {
        serde_json::from_value(json!({"from":from, "to":to})).ok()
    }

    #[test]
    fn targets_are_exact_and_cannot_read_following_or_unrelated_text() {
        let draft = Draft::analysis(
            "前句。你好！之后。",
            vec![],
            json!({
                "readOnlyBefore":"雪🌙".repeat(80),"readOnlyAfter":"后文"
            }),
        )
        .unwrap();
        let mut draft = draft.lock().unwrap();
        let passage = Passage::from(draft.reserve_emotion(args("p1", "p1")).unwrap());
        assert_eq!(passage.text, "你好！");
        assert_eq!(
            EmotionSession::context(&passage.context).chars().count(),
            120
        );
        assert!(passage.context.ends_with("🌙前句。"));
        let passage = Passage::from(draft.reserve_emotion(args("p0", "p1")).unwrap());
        assert_eq!(passage.text, "前句。你好！");
        assert_eq!(EmotionSession::context(&passage.context), "雪🌙".repeat(60));
        for (text, from, to) in [
            ("   \n有字。".to_owned(), "p0", "p0"),
            ("水".repeat(121), "p0", "p1"),
        ] {
            let draft = Draft::analysis(&text, vec![], Value::Null).unwrap();
            let mut draft = draft.lock().unwrap();
            assert!(draft.reserve_emotion(args(from, to)).is_err());
        }
    }

    #[tokio::test]
    async fn dropped_turn_waits_for_the_local_task_to_exit() {
        let root = tempfile::tempdir().unwrap();
        let draft = Draft::analysis("Hello!", vec![], Value::Null).unwrap();
        let token = CancellationToken::new();
        let (drain, active) = watch::channel(());
        {
            let tool = ToolAdapter::new(EmotionTool {
                draft: draft.clone(),
                session: EmotionSession::new(root.path()),
                token: token.clone(),
                active,
            });
            // Poll once on the current thread, then drop the tool and its pending call
            // before Tokio can run the spawned task.
            tokio::select! {
                biased;
                _ = tool.run(json!({"from":"p0", "to":"p0"})) => panic!("prediction should be pending"),
                () = std::future::ready(()) => {}
            }
        }
        token.cancel();
        assert_eq!(draft.lock().unwrap().calls, 1);
        assert!(!drain.is_closed());
        drain.closed().await;
    }

    #[tokio::test]
    async fn invalid_calls_are_redacted_and_consume_the_existing_budget() {
        let root = tempfile::tempdir().unwrap();
        let draft = Draft::analysis("雨。雪。", vec![], Value::Null).unwrap();
        let tool = ToolAdapter::new(EmotionTool {
            draft: draft.clone(),
            session: EmotionSession::new(root.path()),
            token: CancellationToken::new(),
            active: watch::channel(()).1,
        });
        for (input, expected) in [
            (
                json!({"from":"p0","to":"p0","text":"private"}),
                "emotion_arguments",
            ),
            (json!(["p0", "p1"]), "emotion_arguments"),
            (json!({"from":"private","to":"p1"}), "unknown_piece"),
            (json!({"from":"p1","to":"p0"}), "reversed_range"),
            (json!({"from":"p0","to":"p2"}), "unknown_piece"),
        ] {
            let output = tool.run(input).await.unwrap();
            let reply = output.as_json().unwrap();
            assert_eq!(reply["error"], expected);
            assert!(!reply.to_string().contains("private"));
        }
        {
            let mut d = draft.lock().unwrap();
            assert_eq!((d.calls, d.revision, d.repair_rounds), (5, 0, 0));
            assert_eq!(d.audit().len(), 5);
            assert_eq!(
                serde_json::to_value(d.audit()).unwrap()[0]["tool"],
                "analyze_emotion"
            );
            assert!(
                !serde_json::to_string(d.audit())
                    .unwrap()
                    .contains("private")
            );
            d.calls = MAX_TOOL_CALLS;
        }
        let rejected = tool.run(json!({"from":"p0","to":"p1"})).await.unwrap();
        assert_eq!(
            rejected.as_json().unwrap()["error"],
            "tool_budget_exhausted"
        );
        assert!(root.path().read_dir().unwrap().next().is_none());
    }
}
