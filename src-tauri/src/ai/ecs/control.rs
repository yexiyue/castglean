//! Route desktop input to the one Rig world that owns an active run.
use crate::ai::{
    AiError, RunFailure,
    messages::{MessagePart, SubagentView},
};
use bevy_ecs::prelude::Resource;
use rig_core::conversation::{Author, Change, RequestId};
use rig_ecs::{
    inbox::{DeliveryMode, Incoming},
    tasks::Wake,
};
use rig_memory::{LogRecord, Store};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
};
use tokio::sync::{mpsc, oneshot};

#[derive(serde::Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum AgentControl {
    Message { text: String },
    Stop,
}

pub(super) struct Request {
    pub target: Option<String>,
    pub action: AgentControl,
    pub supervised: oneshot::Sender<Result<(), AiError>>,
}

#[derive(Resource)]
pub(super) struct Inbox(pub Mutex<mpsc::Receiver<Request>>);

#[derive(Clone)]
struct Endpoint {
    session: String,
    sender: mpsc::Sender<Request>,
    wake: Wake,
}

#[derive(Default)]
pub(crate) struct Controls(Mutex<HashMap<String, Endpoint>>);

pub(super) struct Registration {
    owner: Arc<Controls>,
    run: String,
}

impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut endpoints) = self.owner.0.lock() {
            endpoints.remove(&self.run);
        }
    }
}

impl Controls {
    pub(super) fn register(
        self: &Arc<Self>,
        session: String,
        run: String,
        wake: Wake,
    ) -> Result<(Registration, Inbox), AiError> {
        let mut endpoints = self.0.lock().map_err(|_| AiError::StorageFailed)?;
        if endpoints.contains_key(&run) {
            return Err(AiError::Busy);
        }
        let (sender, receiver) = mpsc::channel(16);
        endpoints.insert(
            run.clone(),
            Endpoint {
                session,
                sender,
                wake,
            },
        );
        Ok((
            Registration {
                owner: self.clone(),
                run,
            },
            Inbox(Mutex::new(receiver)),
        ))
    }

    pub(crate) async fn send(
        &self,
        session: &str,
        run: &str,
        target: Option<String>,
        action: AgentControl,
    ) -> Result<(), AiError> {
        match &action {
            AgentControl::Message { text } if text.trim().is_empty() || text.len() > 64 * 1024 => {
                return Err(AiError::InvalidRequest);
            }
            AgentControl::Stop if target.is_none() => return Err(AiError::InvalidRequest),
            _ => {}
        }
        let route = self
            .0
            .lock()
            .map_err(|_| AiError::StorageFailed)?
            .get(run)
            .filter(|endpoint| endpoint.session == session)
            .cloned()
            .ok_or(AiError::NotFound)?;
        let (supervised, result) = oneshot::channel();
        route
            .sender
            .try_send(Request {
                target,
                action,
                supervised,
            })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => AiError::Busy,
                mpsc::error::TrySendError::Closed(_) => AiError::NotFound,
            })?;
        route.wake.wake();
        result.await.map_err(|_| AiError::NotFound)?
    }
}

pub(super) fn supervision_message(id: &str, text: String) -> Incoming {
    let mut author = Author::user();
    author.request = Some(RequestId(format!("supervision/{id}")));
    Incoming::new(text, DeliveryMode::Steer)
        .literal()
        .with_author(author)
}

/// Application notes are committed before Rig accepts them. Its journal also remembers
/// messages already consumed or compacted, so a restart replays only the missing deliveries.
#[derive(Default)]
pub(super) struct Collaboration {
    pub children: HashMap<String, SubagentView>,
    pub pending: Vec<(String, Incoming)>,
}

impl Collaboration {
    pub(super) fn restore(parts: Vec<MessagePart>, store: &dyn Store) -> Result<Self, RunFailure> {
        let mut state = Self::default();
        let mut notes = Vec::new();
        for part in parts {
            match part {
                MessagePart::Subagent { task } => {
                    state.children.insert(task.agent.clone(), task);
                }
                MessagePart::Supervision { id, target, text } => {
                    notes.push((target, supervision_message(&id, text)))
                }
                _ => {}
            }
        }
        let mut journals = HashMap::new();
        for (target, message) in notes {
            let agent = match target {
                None => super::runner::ROOT,
                Some(id) => {
                    &state
                        .children
                        .values()
                        .find(|child| child.id == id)
                        .ok_or(RunFailure::StorageFailed)?
                        .agent
                }
            };
            let delivered = match journals.entry(agent) {
                std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::hash_map::Entry::Vacant(entry) => {
                    entry.insert(delivered_requests(store, agent)?)
                }
            };
            if message
                .author
                .request
                .as_ref()
                .is_some_and(|id| !delivered.contains(id))
            {
                state.pending.push((agent.to_owned(), message));
            }
        }
        Ok(state)
    }
}

fn delivered_requests(store: &dyn Store, agent: &str) -> Result<HashSet<RequestId>, RunFailure> {
    let mut delivered = HashSet::new();
    for (_, record) in rig_memory::history(store, agent).map_err(|_| RunFailure::StorageFailed)? {
        let LogRecord::Change(record) = record else {
            continue;
        };
        match record.change {
            Change::Push { entries } => {
                delivered.extend(
                    entries
                        .into_iter()
                        .filter_map(|entry| entry.author?.request),
                );
            }
            Change::Aside {
                aside: Some(aside), ..
            } => {
                if let Some(id) = aside
                    .read::<Incoming>("rig.inbox")
                    .and_then(|message| message.author.request)
                {
                    delivered.insert(id);
                }
            }
            _ => {}
        }
    }
    Ok(delivered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rig_core::{
        conversation::{Aside, Conversation, Entry},
        message::Message,
    };
    use rig_memory::MemoryStore;

    #[test]
    fn recovery_delivers_only_notes_missing_from_the_native_journal() {
        let store = MemoryStore::default();
        let mut conversation = Conversation::new();
        let delivered = supervision_message("first", "read".into());
        conversation.push(Entry::new(Message::user("read")).by(delivered.author));
        let queued = supervision_message("second", "waiting".into());
        conversation.add_aside(Aside::new(
            "rig.inbox",
            Author::rig(),
            serde_json::json!(queued),
        ));
        rig_memory::save(&store, super::super::runner::ROOT, &mut conversation).unwrap();
        let notes = ["first", "second", "third"]
            .into_iter()
            .map(|id| MessagePart::Supervision {
                id: id.to_owned(),
                target: None,
                text: id.to_owned(),
            })
            .collect();
        let restored = Collaboration::restore(notes, &store).unwrap();
        assert_eq!(restored.pending.len(), 1);
        assert_eq!(restored.pending[0].1.text(), "third");
    }
}
