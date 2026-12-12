use std::fs::File;
use std::path::Path;

/// One owner per data directory, acquired before opening the database and
/// held by the running worker for the life of the host.
pub(crate) struct RuntimeOwner {
    _lock: File,
    pub(super) id: String,
}

pub(crate) fn acquire_owner(root: &Path) -> anyhow::Result<RuntimeOwner> {
    std::fs::create_dir_all(root)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("ai-runtime.lock"))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => anyhow::bail!("AI runtime already has an owner"),
        Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
    }
    Ok(RuntimeOwner {
        _lock: lock,
        id: uuid::Uuid::new_v4().to_string(),
    })
}
