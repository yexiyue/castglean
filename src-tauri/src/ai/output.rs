//! One stable assistant message per run and producer; turns append text and tool parts.
use super::{
    AiError,
    budget::Charge,
    messages::{MessagePart, MessageParts, SubagentView},
    runs::{self, Lease, MessageState},
};
use crate::database::entity::ai_message;
use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, DatabaseTransaction, EntityTrait,
    QueryFilter, TransactionTrait,
};
use std::sync::Arc;
use tokio::sync::Mutex;

/// A streamed model fragment, before it becomes a message part.
#[derive(Clone, Debug)]
pub(crate) enum Streamed<'a> {
    Reasoning(&'a str),
    Text(&'a str),
    BeginModel(String),
}

impl Streamed<'_> {
    pub(crate) fn text(&self) -> &str {
        match self {
            Streamed::Reasoning(text) | Streamed::Text(text) => text,
            Streamed::BeginModel(_) => "",
        }
    }
    pub(crate) fn is_reasoning(&self) -> bool {
        matches!(self, Streamed::Reasoning(_))
    }
}

#[derive(Clone)]
pub(crate) struct Output {
    db: DatabaseConnection,
    lease: Lease,
    current: Arc<Mutex<Option<String>>>,
}
impl Output {
    #[cfg(test)]
    pub(crate) fn new(db: DatabaseConnection, lease: Lease) -> Self {
        Self {
            db,
            lease,
            current: Arc::new(Mutex::new(None)),
        }
    }
    fn assistant_message(session_id: &str, run_id: &str) -> sea_orm::Select<ai_message::Entity> {
        ai_message::Entity::find()
            .filter(ai_message::Column::RunId.eq(run_id))
            .filter(ai_message::Column::SessionId.eq(session_id))
            .filter(ai_message::Column::Role.eq("assistant"))
    }

    pub(crate) async fn resume(db: DatabaseConnection, lease: Lease) -> Result<Self, AiError> {
        let existing = Self::assistant_message(lease.session_id(), lease.run_id())
            .one(&db)
            .await?;
        Ok(Self {
            db,
            lease,
            current: Arc::new(Mutex::new(existing.map(|m| m.id))),
        })
    }
    pub(crate) async fn id(&self) -> Result<String, AiError> {
        self.current.lock().await.clone().ok_or(AiError::Conflict)
    }

    pub(super) async fn domain_result(
        &self,
        kind: &str,
    ) -> Result<Option<super::messages::ResultReference>, AiError> {
        Self::saved_result(&self.db, self.lease.session_id(), self.lease.run_id(), kind).await
    }

    pub(super) async fn saved_result(
        db: &impl ConnectionTrait,
        session_id: &str,
        run_id: &str,
        kind: &str,
    ) -> Result<Option<super::messages::ResultReference>, AiError> {
        let row = Self::assistant_message(session_id, run_id).one(db).await?;
        Ok(row.and_then(|row| {
            row.parts.parts().iter().find_map(|part| match part {
                MessagePart::Result { reference } if reference.kind == kind => {
                    Some(reference.clone())
                }
                _ => None,
            })
        }))
    }

    pub(super) async fn collaboration_parts(&self) -> Result<Vec<MessagePart>, AiError> {
        let row = Self::assistant_message(self.lease.session_id(), self.lease.run_id())
            .one(&self.db)
            .await?;
        Ok(row.map_or_else(Vec::new, |row| {
            row.parts
                .into_parts()
                .into_iter()
                .filter(|part| {
                    matches!(
                        part,
                        MessagePart::Subagent { .. } | MessagePart::Supervision { .. }
                    )
                })
                .collect()
        }))
    }

    #[cfg(test)]
    pub(super) async fn subagent(&self, view: SubagentView) -> Result<(), AiError> {
        self.append_transcript(&[], [&view]).await
    }

    /// Rig drops the tool future when its turn stops, bypassing its completion hook.
    pub(super) async fn cancel_subagent_calls(&self, ids: &[String]) -> Result<(), AiError> {
        if ids.is_empty() {
            return Ok(());
        }
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
        let row = Self::assistant_message(self.lease.session_id(), self.lease.run_id())
            .one(&tx)
            .await?
            .ok_or(AiError::StorageFailed)?;
        let mut changed = false;
        for part in row.parts.parts() {
            if let MessagePart::Tool {
                id,
                state: super::messages::ToolState::Running,
                ..
            } = part
                && ids.contains(id)
            {
                changed |= super::tools::complete(
                    &tx,
                    &self.lease,
                    &row.id,
                    id,
                    serde_json::json!({"error": "cancelled"}),
                    true,
                    None,
                )
                .await?;
            }
        }
        if changed {
            runs::commit(tx, &self.lease).await?;
        } else {
            tx.commit().await?;
        }
        Ok(())
    }

    pub(crate) async fn start(&self, input_bytes: u32) -> Result<(), AiError> {
        self.start_with_charge(Charge::Request { input_bytes })
            .await
            .map(|_| ())
    }

    pub(super) async fn reserve_request(&self, input_bytes: u32) -> Result<u32, AiError> {
        self.start_with_charge(Charge::Reserve { input_bytes })
            .await
    }

    pub(super) fn wire_accounting(
        &self,
        request: Option<u32>,
        token: tokio_util::sync::CancellationToken,
    ) -> crate::llm::RequestAccounting {
        super::budget::wire_accounting(self.db.clone(), self.lease.clone(), request, token)
    }

    async fn start_with_charge(&self, charge: Charge) -> Result<u32, AiError> {
        let mut current = self.current.lock().await;
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
        let total = runs::charge(&tx, &self.lease, charge).await?;
        let (id, version, parts) = if let Some(id) = current.as_deref() {
            use sea_orm::{ActiveModelTrait, ActiveValue::Set, IntoActiveModel};
            let row = ai_message::Entity::find_by_id(id)
                .one(&tx)
                .await?
                .ok_or(AiError::StorageFailed)?;
            let version = row.version as u32;
            let mut update = row.into_active_model();
            update.usage = Set(None);
            let parts = update.update(&tx).await?.parts;
            (id.to_owned(), Some(version), parts)
        } else {
            (
                uuid::Uuid::new_v4().to_string(),
                None,
                MessageParts::new(vec![]).map_err(|_| AiError::StorageFailed)?,
            )
        };
        runs::message(
            &tx,
            &self.lease,
            &id,
            version,
            parts,
            MessageState::Streaming,
        )
        .await?;
        runs::commit(tx, &self.lease).await?;
        *current = Some(id);
        Ok(total.requests)
    }
    pub(crate) async fn text(&self, text: &str) -> Result<(), AiError> {
        self.append_all(&[Streamed::Text(text)]).await
    }
    #[cfg(test)]
    pub(crate) async fn reasoning(&self, text: &str) -> Result<(), AiError> {
        self.append_all(&[Streamed::Reasoning(text)]).await
    }
    pub(crate) async fn append_all(&self, fragments: &[Streamed<'_>]) -> Result<(), AiError> {
        self.append_transcript(fragments, []).await
    }

    /// Applies one observation of the root and its children to the same reply.
    /// The lease protects both the ordered transcript and the tool facts that
    /// other writers may have committed in that reply.
    pub(super) async fn append_transcript<'a>(
        &self,
        fragments: &[Streamed<'_>],
        children: impl IntoIterator<Item = &'a SubagentView>,
    ) -> Result<(), AiError> {
        let mut children = children.into_iter().peekable();
        if children.peek().is_none()
            && fragments
                .iter()
                .all(|fragment| matches!(fragment, Streamed::Text("") | Streamed::Reasoning("")))
        {
            return Ok(());
        }
        // A cancelling run still owns observations already emitted by Rig.
        // This path records transcript facts without starting any effect.
        self.update_parts(true, |parts| {
            let mut total: usize = parts
                .iter()
                .filter_map(|p| match p {
                    MessagePart::Text { text } | MessagePart::Reasoning { text } => {
                        Some(text.len())
                    }
                    _ => None,
                })
                .sum();
            for fragment in fragments {
                if let Streamed::BeginModel(anchor) = fragment {
                    if let Some(index) = parts
                        .iter()
                        .rposition(|part| matches!(part, MessagePart::ModelBoundary { .. }))
                    {
                        let replayed = matches!(&parts[index],
                            MessagePart::ModelBoundary { anchor: saved } if saved == anchor);
                        parts.remove(index);
                        if replayed {
                            let mut tail = parts.split_off(index);
                            tail.retain(|part| match part {
                                MessagePart::Text { text } | MessagePart::Reasoning { text } => {
                                    total -= text.len();
                                    false
                                }
                                _ => true,
                            });
                            parts.extend(tail);
                        }
                    }
                    parts.push(MessagePart::ModelBoundary {
                        anchor: anchor.clone(),
                    });
                    continue;
                }
                let text = fragment.text();
                if text.is_empty() {
                    continue;
                }
                total = total.saturating_add(text.len());
                if total > 16 * 1024 * 1024 {
                    return Err(AiError::BudgetExhausted);
                }
                let reasoning = fragment.is_reasoning();
                match parts.last_mut() {
                    Some(MessagePart::Text { text: saved }) if !reasoning => saved.push_str(text),
                    Some(MessagePart::Reasoning { text: saved }) if reasoning => {
                        saved.push_str(text)
                    }
                    _ if reasoning => parts.push(MessagePart::Reasoning { text: text.into() }),
                    _ => parts.push(MessagePart::Text { text: text.into() }),
                }
            }
            for child in children {
                if let Some(MessagePart::Subagent { task }) = parts.iter_mut().find(
                    |part| matches!(part, MessagePart::Subagent { task } if task.id == child.id),
                ) {
                    task.clone_from(child);
                } else {
                    parts.push(MessagePart::Subagent {
                        task: child.clone(),
                    });
                }
            }
            Ok(())
        })
        .await
    }

    pub(super) async fn supervision(
        &self,
        id: String,
        target: Option<String>,
        text: String,
    ) -> Result<(), AiError> {
        self.update_parts(false, |parts| {
            parts.push(MessagePart::Supervision { id, target, text });
            Ok(())
        })
        .await
    }

    pub(crate) async fn result(
        &self,
        reference: super::messages::ResultReference,
    ) -> Result<(), AiError> {
        let mut current = self.current.lock().await;
        let tx = self.db.begin().await?;
        *current = Some(Self::commit_result(tx, &self.lease, reference).await?);
        Ok(())
    }

    /// Publish the domain write and its reference at the same session cursor.
    pub(crate) async fn commit_result(
        tx: DatabaseTransaction,
        lease: &Lease,
        reference: super::messages::ResultReference,
    ) -> Result<String, AiError> {
        runs::lock(&tx, lease, false).await?;
        let row = Self::assistant_message(lease.session_id(), lease.run_id())
            .one(&tx)
            .await?;
        let (saved, mut parts) = Self::unpack(row);
        if parts.iter().any(
            |part| matches!(part, MessagePart::Result { reference: saved } if saved == &reference),
        ) && let Some((id, _)) = saved
        {
            tx.commit().await?;
            return Ok(id);
        }
        parts.push(MessagePart::Result { reference });
        Self::commit_parts(tx, lease, saved, parts, false).await
    }

    async fn update_parts(
        &self,
        allow_cancelling: bool,
        edit: impl FnOnce(&mut Vec<MessagePart>) -> Result<(), AiError>,
    ) -> Result<(), AiError> {
        let mut current = self.current.lock().await;
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, allow_cancelling).await?;
        let row = if let Some(id) = current.as_ref() {
            Some(
                ai_message::Entity::find_by_id(id)
                    .one(&tx)
                    .await?
                    .ok_or(AiError::StorageFailed)?,
            )
        } else {
            None
        };
        let (saved, mut parts) = Self::unpack(row);
        edit(&mut parts)?;
        *current = Some(Self::commit_parts(tx, &self.lease, saved, parts, allow_cancelling).await?);
        Ok(())
    }

    fn unpack(row: Option<ai_message::Model>) -> (Option<(String, u32)>, Vec<MessagePart>) {
        match row {
            Some(row) => (Some((row.id, row.version as u32)), row.parts.into_parts()),
            None => (None, Vec::new()),
        }
    }

    async fn commit_parts(
        tx: DatabaseTransaction,
        lease: &Lease,
        saved: Option<(String, u32)>,
        parts: Vec<MessagePart>,
        allow_cancelling: bool,
    ) -> Result<String, AiError> {
        let (id, version) = match saved {
            Some((id, version)) => (id, Some(version)),
            None => (uuid::Uuid::new_v4().to_string(), None),
        };
        runs::write_message(
            &tx,
            lease,
            &id,
            version,
            MessageParts::new(parts).map_err(|_| AiError::InvalidRequest)?,
            MessageState::Streaming,
            allow_cancelling,
        )
        .await?;
        runs::commit_locked(tx, lease).await?;
        Ok(id)
    }
    pub(crate) async fn usage(&self, usage: &rig_core::completion::Usage) -> Result<(), AiError> {
        use sea_orm::{ActiveModelTrait, ActiveValue::Set, IntoActiveModel};
        let current = self.current.lock().await;
        let id = current.as_deref().ok_or(AiError::Conflict)?;
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
        let row = ai_message::Entity::find_by_id(id)
            .one(&tx)
            .await?
            .ok_or(AiError::StorageFailed)?;
        let version = row.version as u32;
        let mut update = row.into_active_model();
        let value = super::types::TokenUsage {
            input_tokens: usage.input_tokens.and_then(|n| n.try_into().ok()),
            output_tokens: usage.output_tokens.and_then(|n| n.try_into().ok()),
            cached_input_tokens: usage.cached_input_tokens.and_then(|n| n.try_into().ok()),
        };
        update.usage = Set(
            if value.input_tokens.is_some() || value.output_tokens.is_some() {
                Some(super::types::encode(&value)?)
            } else {
                None
            },
        );
        let parts = update.update(&tx).await?.parts;
        runs::message(
            &tx,
            &self.lease,
            id,
            Some(version),
            parts,
            MessageState::Streaming,
        )
        .await?;
        runs::commit(tx, &self.lease).await
    }

    pub(crate) async fn complete(&self) -> Result<(), AiError> {
        let mut current = self.current.lock().await;
        let Some(id) = current.as_deref() else {
            return Ok(());
        };
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
        let row = ai_message::Entity::find_by_id(id)
            .one(&tx)
            .await?
            .ok_or(AiError::StorageFailed)?;
        if row.status == "complete" {
            tx.commit().await?;
            *current = None;
            return Ok(());
        }
        runs::message(
            &tx,
            &self.lease,
            id,
            Some(row.version as u32),
            row.parts,
            MessageState::Complete,
        )
        .await?;
        runs::commit(tx, &self.lease).await?;
        *current = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{
        self,
        test_support::{fixture, request},
    };

    #[tokio::test]
    async fn latest_request_usage_is_persisted_versioned_and_not_accumulated() {
        let (root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease);
        output.start(100).await.unwrap();
        let mut usage = rig_core::completion::Usage::default();
        usage.input_tokens = Some(1000);
        usage.output_tokens = Some(100);
        usage.cached_input_tokens = Some(400);
        output.usage(&usage).await.unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let message = page.messages.last().unwrap();
        assert_eq!(message.usage.as_ref().unwrap().input_tokens, Some(1000));
        let version = message.version;
        output.start(200).await.unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        assert!(page.messages.last().unwrap().usage.is_none());
        assert!(page.messages.last().unwrap().version > version);
        usage.input_tokens = Some(2000);
        usage.output_tokens = Some(50);
        output.usage(&usage).await.unwrap();
        output.complete().await.unwrap();
        let restored = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();
        let page = ai::history_page(&restored, &session.id, None, 20)
            .await
            .unwrap();
        let saved = page.messages.last().unwrap().usage.as_ref().unwrap();
        assert_eq!(saved.input_tokens, Some(2000));
        assert_eq!(saved.output_tokens, Some(50));
        assert_eq!(saved.cached_input_tokens, Some(400));
    }

    #[tokio::test]
    async fn absent_usage_does_not_turn_into_zero_or_reuse_previous_values() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease);
        output.start(100).await.unwrap();
        let mut usage = rig_core::completion::Usage::default();
        usage.input_tokens = Some(0);
        output.usage(&usage).await.unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        assert_eq!(
            page.messages
                .last()
                .unwrap()
                .usage
                .as_ref()
                .unwrap()
                .input_tokens,
            Some(0)
        );
        output
            .usage(&rig_core::completion::Usage::default())
            .await
            .unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        assert!(page.messages.last().unwrap().usage.is_none());
    }
    #[tokio::test]
    async fn fragments_keep_their_order_and_touching_ones_of_a_kind_merge() {
        let (_root, db, session) = fixture().await;
        let run = ai::start_run(&db, request(&session), None).await.unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease);
        output.start(100).await.unwrap();
        let shape = |output: &Output| {
            let db = output.db.clone();
            let session = session.id.clone();
            async move {
                ai::history_page(&db, &session, None, 20)
                    .await
                    .unwrap()
                    .messages
                    .last()
                    .unwrap()
                    .parts
                    .parts()
                    .iter()
                    .filter_map(|part| match part {
                        MessagePart::Text { text } => Some(("text", text.clone())),
                        MessagePart::Reasoning { text } => Some(("reasoning", text.clone())),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
            }
        };
        output
            .append_all(&[
                Streamed::Text("先看"),
                Streamed::Reasoning("想想"),
                Streamed::Text("目录"),
            ])
            .await
            .unwrap();
        // A later batch continues the part the last fragment left open.
        output
            .append_all(&[Streamed::Text("有两章")])
            .await
            .unwrap();
        output
            .append_all(&[Streamed::Reasoning(""), Streamed::Text("")])
            .await
            .unwrap();
        assert_eq!(
            shape(&output).await,
            [
                ("text", "先看".into()),
                ("reasoning", "想想".into()),
                ("text", "目录有两章".into()),
            ]
        );
        // Anything that lands between two fragments ends the passage: what the
        // model says after a tool call is a new passage, after it.
        let id = output.id().await.unwrap();
        let tx = db.begin().await.unwrap();
        super::super::tools::begin(
            &tx,
            &output.lease,
            &id,
            "directory",
            "directory",
            serde_json::json!({}),
        )
        .await
        .unwrap();
        runs::commit(tx, &output.lease).await.unwrap();
        output
            .append_all(&[Streamed::Text("看完了")])
            .await
            .unwrap();
        let page = ai::history_page(&db, &session.id, None, 20).await.unwrap();
        let parts = page.messages.last().unwrap().parts.parts();
        assert_eq!(
            parts
                .iter()
                .map(|part| match part {
                    MessagePart::Text { text } => ("text", Some(text.as_str())),
                    MessagePart::Reasoning { text } => ("reasoning", Some(text.as_str())),
                    MessagePart::Tool { .. } => ("tool", None),
                    MessagePart::Result { .. } => ("result", None),
                    _ => ("other", None),
                })
                .collect::<Vec<_>>(),
            [
                ("text", Some("先看")),
                ("reasoning", Some("想想")),
                ("text", Some("目录有两章")),
                ("tool", None),
                ("text", Some("看完了")),
            ]
        );
    }
}
