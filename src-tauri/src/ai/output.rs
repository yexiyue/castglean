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
                .parts()
                .iter()
                .filter(|part| {
                    matches!(
                        part,
                        MessagePart::Subagent { .. } | MessagePart::Supervision { .. }
                    )
                })
                .cloned()
                .collect()
        }))
    }

    pub(super) async fn subagent(&self, view: SubagentView) -> Result<(), AiError> {
        self.update_parts(move |parts| {
            if let Some(MessagePart::Subagent { task }) = parts
                .iter_mut()
                .find(|part| matches!(part, MessagePart::Subagent { task } if task.id == view.id))
            {
                *task = view;
            } else {
                parts.push(MessagePart::Subagent { task: view });
            }
            Ok(())
        })
        .await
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

    pub(super) async fn restore_reply(&self, restored: Vec<MessagePart>) -> Result<(), AiError> {
        let Some(row) = Self::assistant_message(self.lease.session_id(), self.lease.run_id())
            .one(&self.db)
            .await?
        else {
            return Ok(());
        };
        if row.status != "streaming" {
            return Ok(());
        }
        let is_reply = |part: &MessagePart| {
            matches!(
                part,
                MessagePart::Text { .. } | MessagePart::Reasoning { .. }
            )
        };
        if row
            .parts
            .parts()
            .iter()
            .filter(|part| is_reply(part))
            .eq(restored.iter())
        {
            return Ok(());
        }
        self.update_parts(move |parts| {
            parts.retain(|part| !is_reply(part));
            parts.extend(restored);
            Ok(())
        })
        .await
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
            let parts = row.parts.clone();
            let mut update = row.into_active_model();
            update.usage = Set(None);
            update.update(&tx).await?;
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
        self.append(text, false).await
    }
    pub(crate) async fn reasoning(&self, text: &str) -> Result<(), AiError> {
        self.append(text, true).await
    }
    async fn append(&self, text: &str, reasoning: bool) -> Result<(), AiError> {
        if text.is_empty() {
            return Ok(());
        }
        self.update_parts(|parts| {
            let total: usize = parts
                .iter()
                .filter_map(|p| match p {
                    MessagePart::Text { text } | MessagePart::Reasoning { text } => {
                        Some(text.len())
                    }
                    _ => None,
                })
                .sum();
            if total.saturating_add(text.len()) > 16 * 1024 * 1024 {
                return Err(AiError::BudgetExhausted);
            }
            match parts.last_mut() {
                Some(MessagePart::Text { text: saved }) if !reasoning => saved.push_str(text),
                Some(MessagePart::Reasoning { text: saved }) if reasoning => saved.push_str(text),
                _ if reasoning => parts.push(MessagePart::Reasoning { text: text.into() }),
                _ => parts.push(MessagePart::Text { text: text.into() }),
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
        self.update_parts(|parts| {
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
        let mut parts = row
            .as_ref()
            .map_or_else(Vec::new, |row| row.parts.parts().to_vec());
        if let Some(existing) = &row
            && parts.iter().any(|part| matches!(part, MessagePart::Result { reference: saved } if saved == &reference))
        {
            tx.commit().await?;
            return Ok(existing.id.clone());
        }
        parts.push(MessagePart::Result { reference });
        Self::commit_parts(tx, lease, row, parts).await
    }

    async fn update_parts(
        &self,
        edit: impl FnOnce(&mut Vec<MessagePart>) -> Result<(), AiError>,
    ) -> Result<(), AiError> {
        let mut current = self.current.lock().await;
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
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
        let mut parts = row
            .as_ref()
            .map_or_else(Vec::new, |row| row.parts.parts().to_vec());
        edit(&mut parts)?;
        *current = Some(Self::commit_parts(tx, &self.lease, row, parts).await?);
        Ok(())
    }

    async fn commit_parts(
        tx: DatabaseTransaction,
        lease: &Lease,
        row: Option<ai_message::Model>,
        parts: Vec<MessagePart>,
    ) -> Result<String, AiError> {
        let version = row.as_ref().map(|row| row.version as u32);
        let id = row.map_or_else(|| uuid::Uuid::new_v4().to_string(), |row| row.id);
        runs::message(
            &tx,
            lease,
            &id,
            version,
            MessageParts::new(parts).map_err(|_| AiError::InvalidRequest)?,
            MessageState::Streaming,
        )
        .await?;
        runs::commit(tx, lease).await?;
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
        let parts = row.parts.clone();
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
        update.update(&tx).await?;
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
}
