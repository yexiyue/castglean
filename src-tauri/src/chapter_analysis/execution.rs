//! Execute a claimed attribution job against its frozen source.
use super::{agent_runtime::Models, input, jobs::Job, query, store, types::*};
use crate::ai::RunFailure;
use sea_orm::DatabaseConnection;
use std::path::Path;
use tokio_util::sync::CancellationToken;

pub(super) fn failure(e: AnalysisError) -> RunFailure {
    match e {
        AnalysisError::Conflict | AnalysisError::SourceChanged => RunFailure::StaleProject,
        AnalysisError::InvalidData => RunFailure::InvalidResponse,
        AnalysisError::CapacityExceeded => RunFailure::BudgetExhausted,
        _ => RunFailure::StorageFailed,
    }
}

pub(crate) async fn execute(
    db: &DatabaseConnection,
    root: &Path,
    lease: &Job,
    models: Models,
    token: &CancellationToken,
) -> Result<(), RunFailure> {
    let input = input::read(db, lease.id())
        .await
        .map_err(|_| RunFailure::StorageFailed)?;
    let text = query::load_text(root, &input.dependencies.source)
        .await
        .map_err(failure)?;
    store::check_dependencies(
        db,
        &input.dependencies,
        input.dependencies.analysis_revision != 0,
    )
    .await
    .map_err(failure)?;
    super::execution_agent::execute(db, root, lease, models, token, &input, &text).await
}

#[cfg(test)]
#[path = "execution/tests/publication.rs"]
mod tests;
