//! Remove expired sessions before reclaiming only the corresponding cache namespace.
use super::{ComparisonState, root};
use crate::tts_routing::store;
use sea_orm::{ConnectionTrait, DatabaseConnection, FromQueryResult};
use std::{
    collections::HashSet,
    path::PathBuf,
    time::{Duration, SystemTime},
};
use tauri::Manager;
use uuid::Uuid;

#[derive(FromQueryResult)]
struct SessionId {
    id: String,
}

pub(crate) async fn reclaim(app: tauri::AppHandle) {
    const RETAIN: Duration = Duration::from_secs(14 * 24 * 60 * 60);
    let generation = app.state::<ComparisonState>();
    let _generation = generation.generation.lock().await;
    let _records = generation.records.lock().await;
    let db = app.state::<DatabaseConnection>();
    if db
        .execute_raw(store::statement(
            "DELETE FROM tts_comparisons WHERE started_at < unixepoch() - ?",
            [(RETAIN.as_secs() as i64).into()],
        ))
        .await
        .is_err()
    {
        tracing::warn!("expired comparison records could not be deleted");
        return;
    }
    let Ok(rows) =
        SessionId::find_by_statement(store::statement("SELECT id FROM tts_comparisons", []))
            .all(db.inner())
            .await
    else {
        tracing::warn!("live comparison cache owners unavailable");
        return;
    };
    let live = rows
        .into_iter()
        .filter_map(|row| Uuid::parse_str(&row.id).ok())
        .collect();
    if let Err(error) = reclaim_cache(root(&app), SystemTime::now() - RETAIN, &live).await {
        tracing::warn!(kind = ?error.kind(), "comparison cache scan failed");
    }
}

async fn reclaim_cache(
    root: PathBuf,
    cutoff: SystemTime,
    live: &HashSet<Uuid>,
) -> std::io::Result<()> {
    let mut entries = match tokio::fs::read_dir(root).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name();
        if name
            .to_str()
            .and_then(|name| Uuid::parse_str(name).ok())
            .is_none_or(|id| live.contains(&id))
        {
            continue;
        }
        if let Err(error) = remove_expired(&entry, cutoff).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(kind = ?error.kind(), "comparison cache entry cleanup failed");
        }
    }
    Ok(())
}

async fn remove_expired(entry: &tokio::fs::DirEntry, cutoff: SystemTime) -> std::io::Result<()> {
    if entry.file_type().await?.is_dir() && entry.metadata().await?.modified()? < cutoff {
        tokio::fs::remove_dir_all(entry.path()).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cleanup_only_removes_expired_comparison_directories() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("comparisons");
        let expired = root.join(Uuid::new_v4().simple().to_string());
        let unrelated = root.join("other");
        let file = root.join(Uuid::new_v4().to_string());
        let id = Uuid::new_v4();
        let active = root.join(id.simple().to_string());
        let live = HashSet::from([id]);
        reclaim_cache(root.clone(), SystemTime::now(), &live).await?;
        tokio::fs::create_dir_all(&active).await?;
        tokio::fs::create_dir_all(&expired).await?;
        tokio::fs::create_dir_all(&unrelated).await?;
        tokio::fs::write(&file, b"test").await?;
        let modified = tokio::fs::metadata(&expired).await?.modified()?;
        reclaim_cache(root.clone(), modified, &live).await?;
        assert!(expired.exists());
        reclaim_cache(root, modified + Duration::from_secs(1), &live).await?;
        assert!(!expired.exists());
        assert!(active.exists() && unrelated.exists() && file.exists());
        Ok(())
    }
}
