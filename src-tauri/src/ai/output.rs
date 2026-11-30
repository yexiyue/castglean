//! One stable assistant message per run and producer; turns append text and tool parts.
use super::{
    AiError,
    budget::Charge,
    messages::{MessagePart, MessageParts},
    runs::{self, Lease, MessageState},
};
use crate::database::entity::ai_message;
use sea_orm::{
    ColumnTrait, DatabaseConnection, DatabaseTransaction, EntityTrait, QueryFilter,
    TransactionTrait,
};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Clone, Copy, serde::Serialize, serde::Deserialize)]
pub(super) struct Cursor {
    parts: usize,
    trailing_text_bytes: usize,
}

fn trailing_text(parts: &[MessagePart]) -> Option<&str> {
    match parts.last() {
        Some(MessagePart::Text { text } | MessagePart::Reasoning { text }) => Some(text),
        _ => None,
    }
}

#[derive(Clone)]
pub(crate) struct Output {
    db: DatabaseConnection,
    lease: Lease,
    current: Arc<Mutex<Option<String>>>,
}
impl Output {
    pub(crate) fn new(db: DatabaseConnection, lease: Lease) -> Self {
        Self {
            db,
            lease,
            current: Arc::new(Mutex::new(None)),
        }
    }
    fn assistant_message(lease: &Lease) -> sea_orm::Select<ai_message::Entity> {
        ai_message::Entity::find()
            .filter(ai_message::Column::RunId.eq(lease.run_id()))
            .filter(ai_message::Column::SessionId.eq(lease.session_id()))
            .filter(ai_message::Column::Role.eq("assistant"))
    }

    pub(crate) async fn resume(db: DatabaseConnection, lease: Lease) -> Result<Self, AiError> {
        let existing = Self::assistant_message(&lease).one(&db).await?;
        Ok(Self {
            db,
            lease,
            current: Arc::new(Mutex::new(existing.map(|m| m.id))),
        })
    }
    pub(crate) async fn id(&self) -> Result<String, AiError> {
        self.current.lock().await.clone().ok_or(AiError::Conflict)
    }
    pub(super) async fn cursor(&self) -> Result<Cursor, AiError> {
        let id = self.current.lock().await.clone();
        let Some(id) = id else {
            return Ok(Cursor {
                parts: 0,
                trailing_text_bytes: 0,
            });
        };
        let row = ai_message::Entity::find_by_id(id)
            .one(&self.db)
            .await?
            .ok_or(AiError::StorageFailed)?;
        let parts = row.parts.parts();
        Ok(Cursor {
            parts: parts.len(),
            trailing_text_bytes: trailing_text(parts).map_or(0, str::len),
        })
    }

    pub(super) async fn rewind(&self, cursor: Cursor) -> Result<(), AiError> {
        let current = self.current.lock().await;
        let Some(id) = current.as_deref() else {
            return if cursor.parts == 0 {
                Ok(())
            } else {
                Err(AiError::StorageFailed)
            };
        };
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
        let row = ai_message::Entity::find_by_id(id)
            .one(&tx)
            .await?
            .ok_or(AiError::StorageFailed)?;
        let mut parts = row
            .parts
            .parts()
            .get(..cursor.parts)
            .ok_or(AiError::StorageFailed)?
            .to_vec();
        if let Some(MessagePart::Text { text } | MessagePart::Reasoning { text }) = parts.last_mut()
        {
            if !text.is_char_boundary(cursor.trailing_text_bytes) {
                return Err(AiError::StorageFailed);
            }
            text.truncate(cursor.trailing_text_bytes);
        }
        runs::message(
            &tx,
            &self.lease,
            id,
            Some(row.version as u32),
            MessageParts::new(parts).map_err(|_| AiError::StorageFailed)?,
            MessageState::Streaming,
        )
        .await?;
        runs::commit(tx, &self.lease).await
    }

    pub(crate) async fn start(&self, input_bytes: u32) -> Result<(), AiError> {
        let mut current = self.current.lock().await;
        let tx = self.db.begin().await?;
        runs::lock(&tx, &self.lease, false).await?;
        runs::charge(&tx, &self.lease, Charge::Request { input_bytes }).await?;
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
        Ok(())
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
        let row = Self::assistant_message(lease).one(&tx).await?;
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
mod tests;
