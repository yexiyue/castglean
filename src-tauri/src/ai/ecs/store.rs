//! Rig's native session logs and attachments, isolated by application session ID.
use crate::ai::runs::{self, Lease};
use rig_memory::{Files, LogWriteError, Store, check_log_name, check_name};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait, Value};
use std::io;
use tokio::runtime::Handle;

enum WriteMode {
    Replace,
    Append,
}

enum EntryKind {
    Attachment,
    Log,
}

impl EntryKind {
    fn is_log(&self) -> bool {
        matches!(self, Self::Log)
    }
}

pub(super) struct SessionStore {
    database: DatabaseConnection,
    runtime: Handle,
    lease: Lease,
}

impl SessionStore {
    pub(super) fn session_id(&self) -> &str {
        self.lease.session_id()
    }

    /// The synchronous Store runs on the Rig worker thread. Database work stays
    /// on the application runtime, which must remain live while Rig shuts down.
    pub(super) fn new(database: DatabaseConnection, runtime: Handle, lease: Lease) -> Self {
        Self {
            database,
            runtime,
            lease,
        }
    }

    fn key(&self, kind: EntryKind, name: &str) -> Vec<Value> {
        vec![
            self.lease.session_id().to_owned().into(),
            kind.is_log().into(),
            name.to_owned().into(),
        ]
    }

    fn exec(&self, sql: &str, values: Vec<Value>) -> io::Result<u64> {
        self.runtime.block_on(async {
            let tx = self.database.begin().await.map_err(io::Error::other)?;
            // A fenced worker must not commit a late reply or stop event.
            runs::lock(&tx, &self.lease, true)
                .await
                .map_err(io::Error::other)?;
            let result = tx
                .execute_raw(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    sql,
                    values,
                ))
                .await
                .map_err(io::Error::other)?;
            tx.commit().await.map_err(io::Error::other)?;
            Ok(result.rows_affected())
        })
    }

    fn names(&self, kind: EntryKind) -> io::Result<Vec<String>> {
        self.runtime
            .block_on(self.database.query_all_raw(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT name FROM rig_session_storage WHERE session_id = ? AND is_log = ?",
                [
                    self.lease.session_id().to_owned().into(),
                    kind.is_log().into(),
                ],
            )))
            .map_err(io::Error::other)?
            .into_iter()
            .map(|row| row.try_get("", "name").map_err(io::Error::other))
            .collect()
    }

    fn read(&self, kind: EntryKind, name: &str) -> io::Result<Vec<u8>> {
        self.runtime
            .block_on(self.database.query_one_raw(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT bytes FROM rig_session_storage WHERE session_id = ? AND is_log = ? AND name = ?",
                self.key(kind, name),
            )))
            .map_err(io::Error::other)?
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?
            .try_get("", "bytes")
            .map_err(io::Error::other)
    }

    fn write(
        &self,
        name: &str,
        bytes: &[u8],
        mode: WriteMode,
        expected: Option<u64>,
    ) -> io::Result<u64> {
        let kind = if expected.is_some() {
            EntryKind::Log
        } else {
            EntryKind::Attachment
        };
        let len = expected
            .map(i64::try_from)
            .transpose()
            .map_err(io::Error::other)?;
        let mut values = self.key(kind, name);
        values.extend([
            bytes.to_vec().into(),
            len.into(),
            matches!(mode, WriteMode::Append).into(),
        ]);
        self.exec(
            "INSERT INTO rig_session_storage(session_id, is_log, name, bytes)
             SELECT ?1, ?2, ?3, ?4
             WHERE coalesce(?5, 0) = 0 OR EXISTS(
                 SELECT 1 FROM rig_session_storage WHERE session_id = ?1 AND is_log = ?2 AND name = ?3
             )
             ON CONFLICT(session_id, is_log, name) DO UPDATE SET bytes =
                 CASE WHEN ?6 THEN CAST(rig_session_storage.bytes || excluded.bytes AS BLOB)
                 ELSE excluded.bytes END
             WHERE ?5 IS NULL OR length(rig_session_storage.bytes) = ?5",
            values,
        )
    }

    fn write_log(
        &self,
        name: &str,
        len: u64,
        bytes: &[u8],
        mode: WriteMode,
    ) -> Result<(), LogWriteError> {
        check_log_name(name)?;
        match self.write(name, bytes, mode, Some(len))? {
            1 => Ok(()),
            _ => Err(LogWriteError::Changed),
        }
    }
}

impl Files for SessionStore {
    fn write_file(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        check_name(name)?;
        self.write(name, bytes, WriteMode::Replace, None)
            .map(|_| ())
    }

    fn append_file(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        check_name(name)?;
        self.write(name, bytes, WriteMode::Append, None).map(|_| ())
    }

    fn read_file(&self, name: &str) -> io::Result<Vec<u8>> {
        check_name(name)?;
        self.read(EntryKind::Attachment, name)
    }

    fn remove_file(&self, name: &str) -> io::Result<()> {
        check_name(name)?;
        self.exec(
            "DELETE FROM rig_session_storage WHERE session_id = ? AND is_log = ? AND name = ?",
            self.key(EntryKind::Attachment, name),
        )
        .map(|_| ())
    }

    fn files(&self) -> io::Result<Vec<String>> {
        self.names(EntryKind::Attachment)
    }
}

impl Store for SessionStore {
    fn logs(&self) -> io::Result<Vec<String>> {
        self.names(EntryKind::Log)
    }

    fn read_log(&self, name: &str) -> io::Result<Vec<u8>> {
        check_log_name(name)?;
        self.read(EntryKind::Log, name)
    }

    fn append_log(&self, name: &str, len: u64, bytes: &[u8]) -> Result<(), LogWriteError> {
        self.write_log(name, len, bytes, WriteMode::Append)
    }

    fn replace_log(&self, name: &str, len: u64, bytes: &[u8]) -> Result<(), LogWriteError> {
        self.write_log(name, len, bytes, WriteMode::Replace)
    }

    fn destroy(&self) -> io::Result<()> {
        self.exec(
            "DELETE FROM rig_session_storage WHERE session_id = ?",
            vec![self.lease.session_id().to_owned().into()],
        )
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::{CreateSession, create_session, start_run, test_support};
    use std::sync::{Arc, Barrier};

    #[tokio::test]
    async fn session_logs_survive_reopen_and_compare_lengths_atomically() {
        let (dir, db, first) = test_support::fixture().await;
        let second = create_session(
            &db,
            CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: first.project_id.clone(),
                task_kind: "chapter_splitting".into(),
                chapter_id: None,
                title: "分章".into(),
            },
        )
        .await
        .unwrap();
        let lease = async |session: &crate::ai::SessionInfo| {
            let run = start_run(&db, test_support::request(session), None)
                .await
                .unwrap();
            runs::claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
                .await
                .unwrap()
                .unwrap()
        };
        let first = lease(&first).await;
        let second = lease(&second).await;
        let runtime = Handle::current();
        let barrier = Arc::new(Barrier::new(2));
        let mut writers = Vec::new();
        for bytes in [b"x", b"y"] {
            let writer = SessionStore::new(db.clone(), runtime.clone(), first.clone());
            let start = barrier.clone();
            writers.push(tokio::task::spawn_blocking(move || {
                start.wait();
                writer.append_log("root", 0, bytes)
            }));
        }
        let left = writers.remove(0).await.unwrap();
        let right = writers.remove(0).await.unwrap();
        assert!(matches!(
            (left, right),
            (Ok(()), Err(LogWriteError::Changed)) | (Err(LogWriteError::Changed), Ok(()))
        ));
        db.close().await.unwrap();

        let reopened = crate::database::open(&dir.path().join("app.sqlite3"))
            .await
            .unwrap();
        tokio::task::spawn_blocking(move || {
            let store = SessionStore::new(reopened.clone(), runtime.clone(), first);
            let other = SessionStore::new(reopened, runtime, second);
            assert_eq!(store.read_log("root").unwrap().len(), 1);
            store.append_log("root", 1, &[0, 255]).unwrap();
            assert_eq!(store.read_log("root").unwrap()[1..], [0, 255]);
            assert!(matches!(
                store.replace_log("root", 1, b""),
                Err(LogWriteError::Changed)
            ));
            assert!(matches!(
                store.append_log("missing", 1, b"x"),
                Err(LogWriteError::Changed)
            ));
            store.replace_log("root", 3, b"new").unwrap();
            store.append_log("child", 0, b"child").unwrap();
            store.write_file("blobs/sample", &[0, 255]).unwrap();
            assert_eq!(store.read_file("blobs/sample").unwrap(), [0, 255]);
            other.append_log("root", 0, b"other").unwrap();
            assert_eq!(store.read_log("root").unwrap(), b"new");
            assert_eq!(store.logs().unwrap().len(), 2);
            store.destroy().unwrap();
            assert!(store.logs().unwrap().is_empty());
            assert!(store.files().unwrap().is_empty());
            assert_eq!(other.read_log("root").unwrap(), b"other");
        })
        .await
        .unwrap();
    }
}
