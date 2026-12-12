//! The root checklist is session-scoped. Child checklists travel with their tool receipts.
use super::AiError;
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PlanStatus {
    Pending,
    Active,
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize, schemars::JsonSchema, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct PlanItem {
    pub id: String,
    pub text: String,
    pub status: PlanStatus,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct UpdatePlan {
    #[schemars(length(max = 64))]
    pub items: Vec<PlanItem>,
}

impl UpdatePlan {
    pub(super) fn validate(&self) -> Result<(), AiError> {
        let mut ids = std::collections::HashSet::new();
        if self.items.len() > 64
            || self.items.iter().any(|item| {
                item.id.trim().is_empty()
                    || item.id.len() > 128
                    || item.text.trim().is_empty()
                    || item.text.len() > 1024
                    || !ids.insert(&item.id)
            })
        {
            return Err(AiError::InvalidRequest);
        }
        Ok(())
    }
    pub(super) async fn store(&self, db: &impl ConnectionTrait, id: &str) -> Result<(), AiError> {
        let items = serde_json::to_string(&self.items).map_err(|_| AiError::StorageFailed)?;
        db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite,
            "INSERT INTO ai_plans VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET items = excluded.items",
            [id.into(), items.into()])).await?;
        Ok(())
    }
}

pub(super) async fn read(db: &impl ConnectionTrait, id: &str) -> Result<Vec<PlanItem>, AiError> {
    let row = db
        .query_one_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT items FROM ai_plans WHERE session_id = ?",
            [id.into()],
        ))
        .await?;
    match row {
        None => Ok(Vec::new()),
        Some(row) => serde_json::from_str(&row.try_get::<String>("", "items")?)
            .map_err(|_| AiError::StorageFailed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::test_support::fixture;

    #[tokio::test]
    async fn plan_replaces_in_order_and_can_be_cleared_after_reopening() {
        let (dir, db, session) = fixture().await;
        let plan:UpdatePlan=serde_json::from_value(serde_json::json!({"items":[
            {"id":"b","text":"读目录","status":"done"},{"id":"a","text":"检查正文","status":"active"}]})).unwrap();
        plan.validate().unwrap();
        plan.store(&db, &session.id).await.unwrap();
        db.close().await.unwrap();
        let db = crate::database::open(&dir.path().join("app.sqlite3"))
            .await
            .unwrap();
        let restored = crate::ai::history_page(&db, &session.id, None, 1)
            .await
            .unwrap();
        assert_eq!(
            restored
                .plan
                .iter()
                .map(|i| i.id.as_str())
                .collect::<Vec<_>>(),
            ["b", "a"]
        );
        assert!(
            UpdatePlan {
                items: vec![plan.items[0].clone(), plan.items[0].clone()]
            }
            .validate()
            .is_err()
        );
        UpdatePlan { items: vec![] }
            .store(&db, &session.id)
            .await
            .unwrap();
        assert!(read(&db, &session.id).await.unwrap().is_empty());
    }
}
