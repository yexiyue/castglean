//! Identity bridge for Rig's tool dispatch. Call IDs come from hooks,
//! never from model arguments; tool callbacks receive only the accepted call.
use super::{
    AiError,
    messages::{MessagePart, ToolState},
    runs::{self, Lease},
    tools,
};
use sea_orm::{DatabaseConnection, TransactionTrait};
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Mutex;

#[derive(Clone)]
pub(crate) struct ToolDispatch {
    db: DatabaseConnection,
    lease: Lease,
    agent_id: String,
    active: Arc<Mutex<HashMap<String, Call>>>,
}

#[derive(Clone)]
pub(crate) struct Call {
    pub message_id: String,
    pub id: String,
    pub name: String,
    pub input: Value,
    pub delegated: bool,
}

pub(super) struct EcsCall {
    pub position: String,
    pub delegated: bool,
}

tokio::task_local! {
    pub(super) static ECS_CALL: EcsCall;
}

const CONVERSATION: &str = "project-assistant";

pub(super) fn conversation_call_id(run_id: &str, position: &str) -> Result<String, AiError> {
    call_id(run_id, CONVERSATION, position)
}

fn call_id(run_id: &str, agent_id: &str, provider_id: &str) -> Result<String, AiError> {
    if provider_id.is_empty() || provider_id.len() > 256 {
        return Err(AiError::InvalidRequest);
    }
    Ok(crate::project::hash(
        &serde_json::to_vec(&(run_id, agent_id, provider_id))
            .map_err(|_| AiError::InvalidRequest)?,
    ))
}
impl ToolDispatch {
    fn identity(&self, provider_id: &str) -> Result<String, AiError> {
        call_id(self.lease.run_id(), &self.agent_id, provider_id)
    }

    pub(crate) fn new(db: DatabaseConnection, lease: Lease) -> Self {
        Self {
            db,
            lease,
            agent_id: uuid::Uuid::new_v4().to_string(),
            active: Arc::default(),
        }
    }

    /// Independent agents may reuse provider call IDs in the same application run.
    /// Clones within one agent share identity; a new execution never aliases it.
    pub(crate) fn for_agent(&self) -> Self {
        Self::new(self.db.clone(), self.lease.clone())
    }

    /// The persisted root run owns this namespace across process lifetimes.
    pub(super) fn for_conversation(&self) -> Self {
        let mut dispatch = self.for_agent();
        dispatch.agent_id = CONVERSATION.into();
        dispatch
    }

    /// A terminal fact is the receipt. A running fact re-enters the tool,
    /// which can recover a committed intent or domain result by the same ID.
    pub(super) async fn begin_or_replay(
        &self,
        message_id: &str,
        provider_id: &str,
        name: &str,
        input: Value,
    ) -> Result<Option<(Value, bool)>, AiError> {
        let id = self.identity(provider_id)?;
        let mut active = self.active.lock().await;
        if active.contains_key(&id) {
            return Err(AiError::Busy);
        }
        let tx = self.db.begin().await?;
        let fact = tools::fact(&tx, &self.lease, message_id, &id).await?;
        match fact {
            None => {
                tools::begin(&tx, &self.lease, message_id, &id, name, input.clone()).await?;
                runs::commit(tx, &self.lease).await?;
            }
            Some(MessagePart::Tool {
                name: saved_name,
                input: saved_input,
                state,
                output,
                ..
            }) if saved_name == name && saved_input == input => {
                tx.commit().await?;
                match state {
                    ToolState::Completed | ToolState::Failed => {
                        return Ok(Some((
                            output.ok_or(AiError::StorageFailed)?,
                            state == ToolState::Failed,
                        )));
                    }
                    ToolState::Running if output.is_none() => {}
                    _ => return Err(AiError::Conflict),
                }
            }
            _ => return Err(AiError::Conflict),
        }
        let delegated = ECS_CALL.try_with(|call| call.delegated).unwrap_or(false);
        active.insert(
            id.clone(),
            Call {
                message_id: message_id.into(),
                id,
                name: name.into(),
                input,
                delegated,
            },
        );
        Ok(None)
    }

    /// Called before Rig executes a tool. A duplicate is refused rather than
    /// silently repeating a side effect. The runner must use tool_concurrency(1).
    #[cfg(test)]
    pub(crate) async fn begin(
        &self,
        message_id: &str,
        provider_id: &str,
        name: &str,
        input: Value,
    ) -> Result<(), AiError> {
        let id = self.identity(provider_id)?;
        let mut active = self.active.lock().await;
        if !active.is_empty() {
            return Err(AiError::Busy);
        }
        let tx = self.db.begin().await?;
        if !tools::begin(&tx, &self.lease, message_id, &id, name, input.clone()).await? {
            return Err(AiError::Conflict);
        }
        runs::commit(tx, &self.lease).await?;
        active.insert(
            id.clone(),
            Call {
                message_id: message_id.into(),
                id,
                name: name.into(),
                input,
                delegated: false,
            },
        );
        Ok(())
    }

    pub(crate) async fn accepted(&self, name: &str, input: &Value) -> Result<Call, AiError> {
        let active = self.active.lock().await;
        let call = match ECS_CALL.try_with(|call| self.identity(&call.position)) {
            Ok(id) => active.get(&id?),
            Err(_) if active.len() == 1 => active.values().next(),
            Err(_) => None,
        };
        call.filter(|call| call.name == name && call.input == *input)
            .cloned()
            .ok_or(AiError::Conflict)
    }

    /// Called on the SDK outcome, including tool failures. Candidate tools have
    /// already atomically completed their fact; this preserves their reference.
    pub(crate) async fn complete(
        &self,
        provider_id: &str,
        name: &str,
        input: &Value,
        output: Value,
        failed: bool,
    ) -> Result<(), AiError> {
        let id = self.identity(provider_id)?;
        let mut active = self.active.lock().await;
        let call = active
            .get(&id)
            .filter(|c| c.name == name && c.input == *input)
            .ok_or(AiError::Conflict)?;
        let tx = self.db.begin().await?;
        if tools::complete(
            &tx,
            &self.lease,
            &call.message_id,
            &call.id,
            output,
            failed,
            None,
        )
        .await?
        {
            runs::commit(tx, &self.lease).await?;
        } else {
            tx.commit().await?;
        }
        active.remove(&id);
        Ok(())
    }
}
