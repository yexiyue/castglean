//! Admission starts before enqueue. The receiver owns the lease even if IPC disconnects.
use std::sync::Arc;
use tokio::sync::{OwnedRwLockReadGuard, RwLock};

pub(super) const BUSY: &str = "模型任务正在运行或已暂停，请先完成或取消任务";
pub(crate) type ModelUse = OwnedRwLockReadGuard<()>;

#[derive(Clone, Default)]
pub(crate) struct ModelGate(Arc<RwLock<()>>);

impl ModelGate {
    pub(crate) fn enter(&self) -> Result<ModelUse, String> {
        self.0
            .clone()
            .try_read_owned()
            .map_err(|_| "正在移除模型，请稍后重试".into())
    }

    pub(in crate::engine) fn remove(
        &self,
    ) -> Result<tokio::sync::OwnedRwLockWriteGuard<()>, String> {
        self.0.clone().try_write_owned().map_err(|_| BUSY.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removal_excludes_queued_and_running_work_in_both_directions() {
        let gate = ModelGate::default();
        let queued = gate.enter().unwrap();
        let running = gate.enter().unwrap();
        drop(running);
        assert!(gate.remove().is_err());
        drop(queued);
        let removal = gate.remove().unwrap();
        assert!(gate.enter().is_err());
        assert!(gate.remove().is_err());
        drop(removal);
        assert!(gate.enter().is_ok());
    }
}
