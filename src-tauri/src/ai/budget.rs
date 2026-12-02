//! Persisted observational counters. Attempts retain totals without product quotas.
use super::{AiError, Budget, runs};
use sea_orm::{DatabaseConnection, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Ledger {
    version: u32,
    total: Budget,
    turn_requests: u32,
    request_input_bytes: Option<u32>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pending_requests: BTreeMap<u32, u32>,
}

pub(crate) enum Charge {
    Request { input_bytes: u32 },
    Reserve { input_bytes: u32 },
    Wire { input_bytes: u32 },
    Reconcile { request: u32, input_bytes: u32 },
    ToolAttempt,
    ToolOutput { bytes: u32 },
}

impl Ledger {
    pub(crate) fn new(total: Budget) -> Self {
        Self {
            version: 2,
            total,
            turn_requests: 0,
            request_input_bytes: None,
            pending_requests: BTreeMap::new(),
        }
    }

    pub(crate) fn total(&self) -> Result<Budget, AiError> {
        if !matches!(self.version, 1 | 2) {
            return Err(AiError::StorageFailed);
        }
        Ok(self.total.clone())
    }

    pub(crate) fn charge(&mut self, charge: Charge) -> Result<Budget, AiError> {
        self.total()?;
        let mut next = self.clone();
        next.version = 2;
        match charge {
            Charge::Request { input_bytes } | Charge::Reserve { input_bytes } => {
                next.total.requests = next
                    .total
                    .requests
                    .checked_add(1)
                    .ok_or(AiError::BudgetExhausted)?;
                next.turn_requests = next
                    .turn_requests
                    .checked_add(1)
                    .ok_or(AiError::BudgetExhausted)?;
                next.total.input_bytes = next
                    .total
                    .input_bytes
                    .checked_add(input_bytes)
                    .ok_or(AiError::BudgetExhausted)?;
                if matches!(charge, Charge::Reserve { .. }) {
                    next.pending_requests
                        .insert(next.total.requests, input_bytes);
                } else {
                    next.request_input_bytes = Some(input_bytes);
                }
            }
            Charge::Wire { input_bytes } | Charge::Reconcile { input_bytes, .. } => {
                let reserved = match charge {
                    Charge::Reconcile { request, .. } => {
                        if request > next.total.requests
                            || request <= next.total.requests.saturating_sub(next.turn_requests)
                        {
                            return Err(AiError::Conflict);
                        }
                        let Some(reserved) = next.pending_requests.remove(&request) else {
                            // This run already reconciled the request.
                            return self.total();
                        };
                        reserved
                    }
                    _ => next
                        .request_input_bytes
                        .replace(input_bytes)
                        .ok_or(AiError::Conflict)?,
                };
                next.total.input_bytes = next
                    .total
                    .input_bytes
                    .checked_sub(reserved)
                    .ok_or(AiError::StorageFailed)?
                    .checked_add(input_bytes)
                    .ok_or(AiError::BudgetExhausted)?;
            }
            Charge::ToolAttempt => {
                next.total.tool_calls = next
                    .total
                    .tool_calls
                    .checked_add(1)
                    .ok_or(AiError::BudgetExhausted)?;
            }
            Charge::ToolOutput { bytes } => {
                next.total.tool_bytes = next
                    .total
                    .tool_bytes
                    .checked_add(bytes)
                    .ok_or(AiError::BudgetExhausted)?;
            }
        }
        *self = next;
        self.total()
    }
}

/// The transport invokes this on a blocking worker before it sends the HTTP body.
pub(crate) fn wire_accounting(
    db: DatabaseConnection,
    lease: runs::Lease,
    request: Option<u32>,
    token: tokio_util::sync::CancellationToken,
) -> crate::llm::RequestAccounting {
    Arc::new(move |bytes| {
        let input_bytes = u32::try_from(bytes).map_err(|_| crate::llm::LlmError::TooLarge)?;
        if token.is_cancelled() {
            return Err(crate::llm::LlmError::TooLarge);
        }
        let charge = match request {
            Some(request) => Charge::Reconcile {
                request,
                input_bytes,
            },
            None => Charge::Wire { input_bytes },
        };
        tokio::runtime::Handle::current()
            .block_on(async {
                let tx = db.begin().await?;
                runs::charge(&tx, &lease, charge).await?;
                runs::commit(tx, &lease).await
            })
            .map_err(|_: AiError| crate::llm::LlmError::TooLarge)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{self, output::Output, test_support};

    #[tokio::test]
    async fn outstanding_reservations_survive_reopen_and_reconcile_out_of_order_once() {
        let (root, db, session) = test_support::fixture().await;
        let run = ai::start_run(&db, test_support::request(&session), None)
            .await
            .unwrap();
        let lease = runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let output = Output::new(db.clone(), lease.clone());
        let a = output.reserve_request(100).await.unwrap();
        let b = output.reserve_request(250).await.unwrap();
        drop(output);
        db.close().await.unwrap();
        let db = crate::database::open(&root.path().join("app.sqlite3"))
            .await
            .unwrap();

        for (request, bytes, expected) in [(b, 190, 290), (a, 145, 335), (b, 190, 335)] {
            let account =
                wire_accounting(db.clone(), lease.clone(), Some(request), Default::default());
            tokio::task::spawn_blocking(move || account(bytes))
                .await
                .unwrap()
                .unwrap();
            let total = ai::history_page(&db, &session.id, None, 10)
                .await
                .unwrap()
                .session
                .budget;
            assert_eq!((total.requests, total.input_bytes), (2, expected));
        }
    }

    #[test]
    fn version_one_totals_are_preserved_when_reserving_a_new_request() {
        let mut ledger: Ledger = serde_json::from_value(serde_json::json!({
            "version": 1, "total": {"requests": 3, "inputBytes": 100, "toolCalls": 0, "toolBytes": 0},
            "turnRequests": 2, "requestInputBytes": 40,
        })).unwrap();
        let next = ledger.charge(Charge::Reserve { input_bytes: 20 }).unwrap();
        assert_eq!(next.requests, 4);
        assert_eq!(ledger.version, 2);
        assert_eq!(
            ledger
                .charge(Charge::Reconcile {
                    request: 4,
                    input_bytes: 25
                })
                .unwrap()
                .input_bytes,
            125
        );
    }
}
