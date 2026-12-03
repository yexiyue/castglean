//! Bounded AG-UI delivery. Rejoining restores committed facts and never starts work.
use super::{
    AiError, history,
    protocol::{self, AgentPage},
};
use sea_orm::DatabaseConnection;
use serde::Serialize;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::{Mutex, mpsc, watch};

const SESSIONS: usize = 32;
const WINDOW: u32 = 8;

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum AgentFrame {
    Events {
        cursor: u32,
        restore: bool,
        page: Box<AgentPage>,
        #[specta(type = Vec<specta_typescript::Unknown>)]
        events: Vec<serde_json::Value>,
    },
    Reset {
        cursor: u32,
    },
}
impl AgentFrame {
    #[cfg(test)]
    fn cursor(&self) -> u32 {
        match self {
            Self::Events { cursor, .. } | Self::Reset { cursor } => *cursor,
        }
    }
}
struct Subscriber {
    queue: mpsc::Sender<Arc<AgentFrame>>,
    control: watch::Sender<Option<Arc<AgentFrame>>>,
    acknowledged: u32,
    sent: u32,
}
pub(crate) struct Subscription {
    queue: mpsc::Receiver<Arc<AgentFrame>>,
    control: watch::Receiver<Option<Arc<AgentFrame>>>,
    stopped: bool,
}
impl Subscription {
    pub(crate) async fn next(&mut self) -> Option<Arc<AgentFrame>> {
        if self.stopped {
            return None;
        }
        loop {
            if let Some(event) = self.control.borrow_and_update().clone() {
                self.stopped = true;
                return Some(event);
            }
            tokio::select! {
                biased;
                changed = self.control.changed() => {
                    if changed.is_err() {
                        let event = self.control.borrow().clone();
                        self.stopped = true; return event;
                    }
                }
                event = self.queue.recv() => return event,
            }
        }
    }
}
struct Buffer {
    page: AgentPage,
    subscribers: HashMap<String, Subscriber>,
}
#[derive(Default)]
struct State {
    sessions: HashMap<String, Buffer>,
}
pub(crate) struct Hub {
    db: DatabaseConnection,
    state: Mutex<State>,
}
impl std::fmt::Debug for Hub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AgentHub").finish_non_exhaustive()
    }
}
impl Hub {
    pub(crate) fn new(db: DatabaseConnection) -> Arc<Self> {
        Arc::new(Self {
            db,
            state: Mutex::new(State::default()),
        })
    }
    async fn refresh<'a>(&self, state: &'a mut State, id: &str) -> Result<&'a mut Buffer, AiError> {
        // The delivery lock closes snapshot/subscribe races. Writers notify only after commit.
        let history = history::page(&self.db, id, None, 20).await?;
        let page = protocol::page(&self.db, history).await?;
        if let Some(buffer) = state.sessions.get_mut(id) {
            if page.session.sequence > buffer.page.session.sequence {
                let cursor = page.session.sequence;
                let frame = Arc::new(AgentFrame::Events {
                    cursor,
                    restore: false,
                    events: protocol::update(&buffer.page, &page)?,
                    page: Box::new(page.clone()),
                });
                buffer.subscribers.retain(|_, subscriber| {
                    if cursor != subscriber.sent.saturating_add(1)
                        || subscriber.sent.saturating_sub(subscriber.acknowledged) >= WINDOW
                        || subscriber.queue.try_send(frame.clone()).is_err()
                    {
                        subscriber
                            .control
                            .send_replace(Some(Arc::new(AgentFrame::Reset { cursor })));
                        false
                    } else {
                        subscriber.sent = cursor;
                        true
                    }
                });
                buffer.page = page;
            }
        } else {
            if state.sessions.len() >= SESSIONS {
                let evict = state
                    .sessions
                    .iter()
                    .find(|(_, buffer)| buffer.subscribers.is_empty())
                    .map(|(id, _)| id.clone())
                    .ok_or(AiError::Busy)?;
                state.sessions.remove(&evict);
            }
            state.sessions.insert(
                id.into(),
                Buffer {
                    page,
                    subscribers: HashMap::new(),
                },
            );
        }
        state.sessions.get_mut(id).ok_or(AiError::StorageFailed)
    }
    pub(crate) async fn publish(&self, id: &str) -> Result<(), AiError> {
        let mut state = self.state.lock().await;
        self.refresh(&mut state, id).await.map(|_| ())
    }
    pub(crate) async fn subscribe(
        &self,
        id: &str,
        subscription: &str,
        after: u32,
    ) -> Result<Subscription, AiError> {
        uuid::Uuid::parse_str(subscription).map_err(|_| AiError::InvalidRequest)?;
        let mut state = self.state.lock().await;
        let buffer = self.refresh(&mut state, id).await?;
        let cursor = buffer.page.session.sequence;
        if after > cursor {
            return Err(AiError::InvalidRequest);
        }
        if buffer.subscribers.len() >= 8 || buffer.subscribers.contains_key(subscription) {
            return Err(AiError::Busy);
        }
        let (queue, receiver) = mpsc::channel(WINDOW as usize);
        let (control, controls) = watch::channel(None);
        queue
            .try_send(Arc::new(AgentFrame::Events {
                cursor,
                restore: true,
                events: protocol::restore(&buffer.page)?,
                page: Box::new(buffer.page.clone()),
            }))
            .map_err(|_| AiError::StorageFailed)?;
        buffer.subscribers.insert(
            subscription.into(),
            Subscriber {
                queue,
                control,
                acknowledged: cursor,
                sent: cursor,
            },
        );
        Ok(Subscription {
            queue: receiver,
            control: controls,
            stopped: false,
        })
    }
    pub(crate) async fn acknowledge(
        &self,
        id: &str,
        subscription: &str,
        cursor: u32,
    ) -> Result<(), AiError> {
        let mut state = self.state.lock().await;
        if let Some(subscriber) = state
            .sessions
            .get_mut(id)
            .and_then(|buffer| buffer.subscribers.get_mut(subscription))
        {
            if cursor > subscriber.sent {
                return Err(AiError::InvalidRequest);
            }
            subscriber.acknowledged = subscriber.acknowledged.max(cursor);
        }
        Ok(())
    }
    pub(crate) async fn unsubscribe(&self, id: &str, subscription: &str) {
        if let Some(buffer) = self.state.lock().await.sessions.get_mut(id) {
            buffer.subscribers.remove(subscription);
        }
    }
    pub(crate) async fn watch(self: Arc<Self>) {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let ids: Vec<_> = self
                .state
                .lock()
                .await
                .sessions
                .iter()
                .filter(|(_, buffer)| !buffer.subscribers.is_empty())
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                let _ = self.publish(&id).await;
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        self,
        dispatch::ToolDispatch,
        output::Output,
        runs,
        test_support::{fixture, request},
    };
    use sea_orm::TransactionTrait;

    fn types(events: &[serde_json::Value]) -> Vec<&str> {
        events
            .iter()
            .map(|event| event["type"].as_str().unwrap())
            .collect()
    }

    async fn received(subscription: &mut Subscription) -> Arc<AgentFrame> {
        tokio::time::timeout(std::time::Duration::from_secs(2), subscription.next())
            .await
            .unwrap()
            .unwrap()
    }

    #[tokio::test]
    async fn snapshot_subscribe_race_restores_a_complete_native_boundary_without_starting_work() {
        let (_root, db, session) = fixture().await;
        let before = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let hub = Hub::new(db.clone());
        let mut subscription = hub
            .subscribe(
                &session.id,
                &uuid::Uuid::new_v4().to_string(),
                before.session.sequence,
            )
            .await
            .unwrap();
        let frame = received(&mut subscription).await;
        let AgentFrame::Events {
            restore,
            events,
            page,
            ..
        } = frame.as_ref()
        else {
            panic!("expected native restore")
        };
        assert!(*restore);
        assert_eq!(events[0]["type"], "RUN_STARTED");
        assert_eq!(events[0]["runId"], run.id);
        let wire_page = serde_json::to_value(page).unwrap();
        assert_eq!(wire_page["messages"][0]["role"], "user");
        assert_eq!(page.run.as_ref().unwrap().budget.requests, 0);
        // Rejoining creates no new run and does not issue an LLM request.
        let id = uuid::Uuid::new_v4().to_string();
        let mut rejoined = hub.subscribe(&session.id, &id, 0).await.unwrap();
        assert!(matches!(
            received(&mut rejoined).await.as_ref(),
            AgentFrame::Events { restore: true, .. }
        ));
        assert_eq!(
            ai::history_page(&db, &session.id, None, 20)
                .await
                .unwrap()
                .run
                .unwrap()
                .id,
            run.id
        );
    }

    #[tokio::test]
    async fn committed_unicode_content_and_tool_results_are_native_messages_not_sdk_chunks() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let hub = Hub::new(db.clone());
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap()
            .with_stream(hub.clone());
        let id = uuid::Uuid::new_v4().to_string();
        let mut subscription = hub.subscribe(&session.id, &id, 0).await.unwrap();
        let first = received(&mut subscription).await;
        hub.acknowledge(&session.id, &id, first.cursor())
            .await
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        output.start(10).await.unwrap();
        let frame = received(&mut subscription).await;
        hub.acknowledge(&session.id, &id, frame.cursor())
            .await
            .unwrap();
        let message_id = output.id().await.unwrap();
        let AgentFrame::Events { events, .. } = frame.as_ref() else {
            panic!("expected events")
        };
        // The empty identity event binds interactive prompts to the reply before
        // the snapshot arrives.
        let frame_types = types(events);
        let binder = frame_types
            .iter()
            .position(|kind| *kind == "TEXT_MESSAGE_START")
            .unwrap();
        assert_eq!(events[binder]["messageId"], message_id);
        assert!(
            frame_types[..binder].is_empty(),
            "nothing streams before the reply's id: {frame_types:?}"
        );
        assert_eq!(
            frame_types[binder..],
            [
                "TEXT_MESSAGE_START",
                "TEXT_MESSAGE_END",
                "MESSAGES_SNAPSHOT",
                "STATE_SNAPSHOT"
            ]
        );
        output.text("🙂中文").await.unwrap();
        let frame = received(&mut subscription).await;
        let AgentFrame::Events { events, page, .. } = frame.as_ref() else {
            panic!("expected events")
        };
        assert_eq!(types(events), ["MESSAGES_SNAPSHOT", "STATE_SNAPSHOT"]);
        let snapshot = events
            .iter()
            .find(|event| event["type"] == "MESSAGES_SNAPSHOT")
            .unwrap();
        let wire = snapshot["messages"].as_array().unwrap();
        assert!(
            wire.iter().any(|message| message["content"] == "🙂中文"),
            "the text is a snapshot record: {wire:?}"
        );
        assert_eq!(
            wire.last().unwrap()["content"],
            "",
            "the reply's records end with the empty closing record"
        );
        assert_eq!(
            page.records.last().unwrap().run_id.as_deref(),
            Some(run.id.as_str())
        );
        hub.acknowledge(&session.id, &id, frame.cursor())
            .await
            .unwrap();
        hub.publish(&session.id).await.unwrap();
        assert!(subscription.queue.try_recv().is_err());
        let dispatch = ToolDispatch::new(db.clone(), lease.clone());
        let input = serde_json::json!({"page": 0});
        dispatch
            .begin(&message_id, "wire-test", "directory", input.clone())
            .await
            .unwrap();
        let frame = received(&mut subscription).await;
        let AgentFrame::Events { events, .. } = frame.as_ref() else {
            panic!("expected tool start");
        };
        assert_eq!(types(events), ["MESSAGES_SNAPSHOT", "STATE_SNAPSHOT"]);
        let call = events[0]["messages"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|record| record["toolCalls"].as_array().into_iter().flatten())
            .find(|call| call["function"]["name"] == "directory")
            .unwrap();
        let call_id = call["id"].as_str().unwrap().to_owned();
        hub.acknowledge(&session.id, &id, frame.cursor())
            .await
            .unwrap();
        dispatch
            .complete(
                "wire-test",
                "directory",
                &input,
                serde_json::json!({"count": 1}),
                false,
            )
            .await
            .unwrap();
        let frame = received(&mut subscription).await;
        let AgentFrame::Events { events, .. } = frame.as_ref() else {
            panic!("expected tool result");
        };
        assert_eq!(types(events), ["MESSAGES_SNAPSHOT", "STATE_SNAPSHOT"]);
        let snapshot = events
            .iter()
            .find(|e| e["type"] == "MESSAGES_SNAPSHOT")
            .unwrap();
        let tool = snapshot["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|message| message["role"] == "tool")
            .unwrap();
        assert_eq!(tool["toolCallId"], call_id);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(tool["content"].as_str().unwrap()).unwrap()["output"],
            serde_json::json!({"count": 1})
        );
        hub.acknowledge(&session.id, &id, frame.cursor())
            .await
            .unwrap();
        output.complete().await.unwrap();
        let frame = received(&mut subscription).await;
        hub.acknowledge(&session.id, &id, frame.cursor())
            .await
            .unwrap();
        runs::finish(&db, &lease, ai::RunStatus::Succeeded, None)
            .await
            .unwrap();
        let frame = received(&mut subscription).await;
        let AgentFrame::Events { events, .. } = frame.as_ref() else {
            panic!("expected terminal")
        };
        assert_eq!(events.last().unwrap()["type"], "RUN_FINISHED");
    }

    #[tokio::test]
    async fn slow_reader_is_reset_without_blocking_fast_reader_or_commits() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let hub = Hub::new(db.clone());
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap()
            .with_stream(hub.clone());
        let fast_id = uuid::Uuid::new_v4().to_string();
        let mut fast = hub.subscribe(&session.id, &fast_id, 0).await.unwrap();
        let mut slow = hub
            .subscribe(&session.id, &uuid::Uuid::new_v4().to_string(), 0)
            .await
            .unwrap();
        let frame = received(&mut fast).await;
        hub.acknowledge(&session.id, &fast_id, frame.cursor())
            .await
            .unwrap();
        for _ in 0..12 {
            runs::commit(db.begin().await.unwrap(), &lease)
                .await
                .unwrap();
            let frame = received(&mut fast).await;
            assert!(matches!(frame.as_ref(), AgentFrame::Events { .. }));
            hub.acknowledge(&session.id, &fast_id, frame.cursor())
                .await
                .unwrap();
        }
        assert!(matches!(
            received(&mut slow).await.as_ref(),
            AgentFrame::Reset { .. }
        ));
        assert!(slow.next().await.is_none());
        hub.unsubscribe(&session.id, &fast_id).await;
        runs::finish(&db, &lease, ai::RunStatus::Succeeded, None)
            .await
            .unwrap();
        let mut rejoined = hub
            .subscribe(&session.id, &uuid::Uuid::new_v4().to_string(), 0)
            .await
            .unwrap();
        let frame = received(&mut rejoined).await;
        let AgentFrame::Events { events, .. } = frame.as_ref() else {
            panic!("expected restore")
        };
        assert_eq!(events.first().unwrap()["type"], "RUN_STARTED");
        assert_eq!(events.last().unwrap()["type"], "RUN_FINISHED");
    }

    #[tokio::test]
    async fn professional_lifecycle_and_attribution_survive_an_unsubscribed_completion() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let hub = Hub::new(db.clone());
        let parent = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap()
            .with_stream(hub.clone());
        let output = Output::new(db.clone(), parent.clone());
        output.start(10).await.unwrap();
        output.text("专业任务结果").await.unwrap();
        output.complete().await.unwrap();
        runs::finish(&db, &parent, ai::RunStatus::Succeeded, None)
            .await
            .unwrap();
        let mut subscription = hub
            .subscribe(&session.id, &uuid::Uuid::new_v4().to_string(), 0)
            .await
            .unwrap();
        let frame = received(&mut subscription).await;
        let AgentFrame::Events { events, page, .. } = frame.as_ref() else {
            panic!("expected restore")
        };
        let page = serde_json::to_value(page).unwrap();
        let message = page["messages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|message| message["content"] == "专业任务结果")
            .unwrap();
        assert!(message.get("subagentRunId").is_none());
        assert!(
            events
                .iter()
                .all(|event| !event["type"].as_str().unwrap().starts_with("SUBAGENT"))
        );
        assert_eq!(events.last().unwrap()["type"], "RUN_FINISHED");
    }
}
