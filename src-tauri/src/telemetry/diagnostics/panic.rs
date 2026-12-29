//! Bounded receipts are consumed before binding the layer or starting any worker.
//! Payloads, file names and stack frames never enter these receipts.
use super::{Failure, TelemetryState};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

const LIMIT: usize = 8;
const RECORD_BYTES: u64 = 76; // 64 hex digits, colon, u32 and newline.

impl TelemetryState {
    pub(in crate::telemetry) fn clear_panics(&self) {
        if let Some(path) = &self.panic_path {
            super::super::clear_receipt(path);
        }
    }

    pub(super) fn save_panic(&self, line: u32) {
        let Some(path) = &self.panic_path else {
            return;
        };
        // A panic hook must never wait for a lock held by the panicking thread.
        let Ok(inner) = self.inner.try_lock() else {
            return;
        };
        let Some(owner) = self.receipt_owner(&inner) else {
            return;
        };
        let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) else {
            return;
        };
        if file
            .metadata()
            .is_ok_and(|m| m.len() <= (LIMIT as u64 - 1) * RECORD_BYTES)
            && let Err(error) = file.write_all(format!("{owner}:{line:010}\n").as_bytes())
        {
            tracing::warn!(target:"panic", event="panic_receipt_write_failed", kind=?error.kind());
        }
    }

    // The run marker and these receipts share the log directory lock and owner.
    pub(in crate::telemetry) fn recover_panics(&mut self, dir: &Path) -> bool {
        let path = dir.join("panic-pending-v1");
        self.panic_path = Some(path.clone());
        if path.with_extension("cleanup-pending").exists() {
            self.clear_panics();
            return false;
        }
        let Ok(file) = fs::File::open(&path) else {
            return false;
        };
        let mut raw = String::new();
        let read = file
            .take(LIMIT as u64 * RECORD_BYTES)
            .read_to_string(&mut raw);
        if !super::super::clear_receipt(&path) || read.is_err() {
            return false;
        }
        let Some(owner) = self
            .inner
            .lock()
            .ok()
            .and_then(|inner| self.receipt_owner(&inner))
        else {
            return false;
        };
        let mut recovered = false;
        for record in raw.split_inclusive('\n').take(LIMIT) {
            if record.len() == RECORD_BYTES as usize
                && let Some((scope, line)) =
                    record.strip_suffix('\n').and_then(|r| r.split_once(':'))
                && scope == owner
                && let Ok(line) = line.parse::<u32>()
            {
                self.capture(Failure::Panic(line));
                recovered = true;
            }
        }
        recovered
    }
}
