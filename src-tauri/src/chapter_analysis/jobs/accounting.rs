//! The job counts its own model work, even when there is no assistant transcript.
use super::{Col, Entity, Job};
use crate::ai::{
    AiError, RunFailure,
    budget::{Charge, Ledger},
};
use sea_orm::{
    ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, TransactionTrait, sea_query::Expr,
};
use std::sync::Arc;

impl Job {
    async fn charge(&self, db: &DatabaseConnection, charge: Charge) -> Result<u32, AiError> {
        let tx = db.begin().await?;
        self.lock(&tx).await?;
        let row = Entity::find_by_id(&self.id)
            .one(&tx)
            .await?
            .ok_or(AiError::NotFound)?;
        let mut ledger: Ledger =
            serde_json::from_value(row.budget).map_err(|_| AiError::StorageFailed)?;
        let total = ledger.charge(charge)?;
        Entity::update_many()
            .col_expr(Col::Budget, Expr::value(serde_json::json!(ledger)))
            .filter(Col::Id.eq(&self.id))
            .exec(&tx)
            .await?;
        tx.commit().await?;
        Ok(total.requests)
    }

    pub(in crate::chapter_analysis) async fn reserve(
        &self,
        db: &DatabaseConnection,
        bytes: usize,
    ) -> Result<Option<crate::llm::RequestAccounting>, RunFailure> {
        let input_bytes = bytes.try_into().map_err(|_| RunFailure::BudgetExhausted)?;
        let standalone = self.stream_owner().is_none();
        // Interactive requests already reconcile transport bytes on the parent ledger.
        let charge = if standalone {
            Charge::Reserve { input_bytes }
        } else {
            Charge::Request { input_bytes }
        };
        let request = self
            .charge(db, charge)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        if !standalone {
            return Ok(None);
        }
        let db = db.clone();
        let job = self.clone();
        Ok(Some(Arc::new(move |bytes| {
            let input_bytes = bytes
                .try_into()
                .map_err(|_| crate::llm::LlmError::TooLarge)?;
            tokio::runtime::Handle::current()
                .block_on(job.charge(
                    &db,
                    Charge::Reconcile {
                        request,
                        input_bytes,
                    },
                ))
                .map(|_| ())
                .map_err(|_| crate::llm::LlmError::TooLarge)
        })))
    }
}
