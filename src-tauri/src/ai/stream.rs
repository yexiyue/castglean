//! Bounded AG-UI delivery. Rejoining restores committed facts and never starts work.
use super::{
    AiError,
    protocol::{self, AgentPage},
};
use sea_orm::DatabaseConnection;
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
};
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
    // The last delivery loop releases the cached page. The registry only
    // keeps weak references, so detached sessions do not retain transcripts.
    _session: Arc<Mutex<Buffer>>,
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
#[derive(Default)]
struct Buffer {
    page: Option<AgentPage>,
    subscribers: HashMap<String, Subscriber>,
}

impl Buffer {
    fn update(&mut self, page: AgentPage) -> Result<&AgentPage, AiError> {
        if let Some(previous) = &self.page {
            let cursor = page.session.sequence;
            if cursor <= previous.session.sequence {
                return self.page.as_ref().ok_or(AiError::StorageFailed);
            }
            if !self.subscribers.is_empty() {
                let frame = Arc::new(AgentFrame::Events {
                    cursor,
                    restore: false,
                    events: protocol::update(previous, &page)?,
                    page: Box::new(page.clone()),
                });
                self.subscribers
                    .retain(|_, subscriber| subscriber.deliver(cursor, &frame));
            }
        }
        Ok(self.page.insert(page))
    }
}

impl Subscriber {
    fn deliver(&mut self, cursor: u32, frame: &Arc<AgentFrame>) -> bool {
        if cursor != self.sent.saturating_add(1)
            || self.sent.saturating_sub(self.acknowledged) >= WINDOW
            || self.queue.try_send(Arc::clone(frame)).is_err()
        {
            self.control
                .send_replace(Some(Arc::new(AgentFrame::Reset { cursor })));
            return false;
        }
        self.sent = cursor;
        true
    }
}

pub(crate) struct Hub {
    db: DatabaseConnection,
    sessions: Mutex<HashMap<String, Weak<Mutex<Buffer>>>>,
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
            sessions: Mutex::new(HashMap::new()),
        })
    }
    async fn session(&self, id: &str) -> Option<Arc<Mutex<Buffer>>> {
        self.sessions.lock().await.get(id).and_then(Weak::upgrade)
    }

    async fn register(&self, id: &str) -> Result<Arc<Mutex<Buffer>>, AiError> {
        let mut sessions = self.sessions.lock().await;
        if let Some(buffer) = sessions.get(id).and_then(Weak::upgrade) {
            return Ok(buffer);
        }
        sessions.retain(|_, session| session.strong_count() > 0);
        if sessions.len() >= SESSIONS {
            return Err(AiError::Busy);
        }
        let buffer = Arc::new(Mutex::new(Buffer::default()));
        sessions.insert(id.to_owned(), Arc::downgrade(&buffer));
        Ok(buffer)
    }

    async fn snapshot(&self, id: &str) -> Result<AgentPage, AiError> {
        protocol::snapshot(&self.db, id, None, 20).await
    }

    // Publication follows a successful commit. A failed projection must not
    // turn an accepted command into another attempt. The watcher will retry.
    pub(crate) async fn notify(&self, id: &str) {
        if let Err(error) = self.publish(id).await {
            tracing::warn!(event = "agent_projection_failed", %error);
        }
    }

    pub(crate) async fn publish(&self, id: &str) -> Result<(), AiError> {
        if let Some(session) = self.session(id).await {
            let mut buffer = session.lock().await;
            if !buffer.subscribers.is_empty() {
                buffer.update(self.snapshot(id).await?)?;
            }
        }
        Ok(())
    }

    pub(crate) async fn subscribe(
        &self,
        id: &str,
        subscription: &str,
        after: u32,
    ) -> Result<Subscription, AiError> {
        uuid::Uuid::parse_str(subscription).map_err(|_| AiError::InvalidRequest)?;
        // Serialize snapshot + registration only with publishes for this session.
        let session = self.register(id).await?;
        let mut buffer = session.lock().await;
        if buffer.subscribers.len() >= 8 || buffer.subscribers.contains_key(subscription) {
            return Err(AiError::Busy);
        }
        let page = buffer.update(self.snapshot(id).await?)?;
        let cursor = page.session.sequence;
        if after > cursor {
            return Err(AiError::InvalidRequest);
        }
        let (queue, receiver) = mpsc::channel(WINDOW as usize);
        let (control, controls) = watch::channel(None);
        queue
            .try_send(Arc::new(AgentFrame::Events {
                cursor,
                restore: true,
                events: protocol::restore(page)?,
                page: Box::new(page.clone()),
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
        drop(buffer);
        Ok(Subscription {
            _session: session,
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
        if let Some(session) = self.session(id).await
            && let Some(subscriber) = session.lock().await.subscribers.get_mut(subscription)
        {
            if cursor > subscriber.sent {
                return Err(AiError::InvalidRequest);
            }
            subscriber.acknowledged = subscriber.acknowledged.max(cursor);
        }
        Ok(())
    }
    pub(crate) async fn unsubscribe(&self, id: &str, subscription: &str) {
        if let Some(session) = self.session(id).await {
            session.lock().await.subscribers.remove(subscription);
        }
    }
    pub(crate) async fn watch(self: Arc<Self>) {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let ids: Vec<_> = self
                .sessions
                .lock()
                .await
                .iter()
                .filter(|(_, session)| session.strong_count() > 0)
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                self.notify(&id).await;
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
    async fn idle_publishes_do_not_load_or_retain_pages() {
        let (_root, db, session) = fixture().await;
        let hub = Hub::new(db);
        // No history exists for this ID, so a projection would return NotFound.
        hub.publish("unobserved").await.unwrap();
        assert!(hub.sessions.lock().await.is_empty());
        let id = uuid::Uuid::new_v4().to_string();
        let reader = hub.subscribe(&session.id, &id, 0).await.unwrap();
        assert!(hub.session(&session.id).await.is_some());
        hub.unsubscribe(&session.id, &id).await;
        drop(reader);
        assert!(hub.session(&session.id).await.is_none());
    }

    #[tokio::test]
    async fn another_sessions_projection_cannot_block_acknowledgement_or_teardown() {
        let (_root, db, session) = fixture().await;
        let hub = Hub::new(db);
        let id = uuid::Uuid::new_v4().to_string();
        let mut reader = hub.subscribe(&session.id, &id, 0).await.unwrap();
        let frame = received(&mut reader).await;
        let busy = hub.register("other").await.unwrap();
        let _projecting = busy.lock().await;
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            hub.acknowledge(&session.id, &id, frame.cursor())
                .await
                .unwrap();
            hub.unsubscribe(&session.id, &id).await;
            assert!(reader.next().await.is_none());
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn live_sessions_are_bounded_and_releasing_a_reader_frees_capacity() {
        let (_root, db, _) = fixture().await;
        let hub = Hub::new(db);
        let mut active = Vec::new();
        for i in 0..SESSIONS {
            active.push(hub.register(&i.to_string()).await.unwrap());
        }
        assert!(matches!(hub.register("overflow").await, Err(AiError::Busy)));
        assert!(Arc::ptr_eq(&active[0], &hub.register("0").await.unwrap()));
        active.pop();
        assert!(hub.register("next").await.is_ok());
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
