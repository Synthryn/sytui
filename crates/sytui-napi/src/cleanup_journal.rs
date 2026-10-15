//! Narrow Node-API adapter for the private-runtime cleanup journal.

use napi_derive::napi;
use sytui_secure_publish::{
    CleanupJournalOutcome, CleanupJournalResult, CleanupJournalTransaction, CleanupStageKind,
    ExpectedIdentity, begin_cleanup_journal, begin_scavenge_cursor_cleanup_journal,
    ensure_private_runtime_journal_root,
};

/// Stable private-runtime cleanup journal result.
#[derive(Debug)]
#[napi(object)]
pub struct NativeCleanupJournalResult {
    pub outcome: String,
    pub reserved: u32,
    pub live: u32,
}

/// One held cleanup transaction. The native lock is released by `close` or drop.
#[napi]
pub struct NativeCleanupJournalTransaction {
    inner: Option<CleanupJournalTransaction>,
    initial: CleanupJournalOutcome,
    root: Option<String>,
}

#[napi]
impl NativeCleanupJournalTransaction {
    /// Open the fixed cursor root only when its retained identity still matches.
    #[napi(factory)]
    pub fn for_scavenge_cursor(device: String, inode: String) -> Self {
        let (Ok(device), Ok(inode)) = (device.parse::<u64>(), inode.parse::<u64>()) else {
            return Self { inner: None, initial: CleanupJournalOutcome::Unknown, root: None };
        };
        match begin_scavenge_cursor_cleanup_journal(ExpectedIdentity { device, inode }) {
            Ok(transaction) => {
                let root = transaction.root().to_str().map(str::to_owned);
                Self { inner: Some(transaction), initial: CleanupJournalOutcome::Retained, root }
            }
            Err(outcome) => Self { inner: None, initial: outcome, root: None },
        }
    }

    /// Open the fixed current-user cleanup journal without waiting for contention.
    #[napi(constructor)]
    pub fn new() -> Self {
        let root = match ensure_private_runtime_journal_root() {
            Ok(root) => root,
            Err(outcome) => {
                return Self { inner: None, initial: outcome, root: None };
            }
        };
        let root_text = root.to_str().map(str::to_owned);
        match begin_cleanup_journal(&root) {
            Ok(transaction) => Self {
                inner: Some(transaction),
                initial: CleanupJournalOutcome::Retained,
                root: root_text,
            },
            Err(outcome) => Self { inner: None, initial: outcome, root: root_text },
        }
    }

    /// Return the stable acquisition outcome.
    #[napi(getter)]
    pub fn outcome(&self) -> String {
        self.initial.as_str().to_owned()
    }

    /// Return the exact attested private root, when available.
    #[napi(getter)]
    pub fn root(&self) -> Option<String> {
        self.root.clone()
    }

    /// Reconcile journaled and recognized legacy stages.
    #[napi]
    pub fn reconcile(&mut self) -> NativeCleanupJournalResult {
        match self.inner.as_mut() {
            Some(transaction) => native_result(transaction.reconcile()),
            None => inactive_result(self.initial),
        }
    }

    /// Durably reserve capacity for one exact stage family.
    #[napi]
    pub fn reserve(&mut self, kind: String) -> NativeCleanupJournalResult {
        let Some(kind) = CleanupStageKind::parse(&kind) else {
            return inactive_result(CleanupJournalOutcome::Unknown);
        };
        match self.inner.as_mut() {
            Some(transaction) => native_result(transaction.reserve(kind)),
            None => inactive_result(self.initial),
        }
    }

    /// Commit one exact stage identity discovered below the attested root.
    #[napi]
    pub fn commit(
        &mut self,
        kind: String,
        device: String,
        inode: String,
    ) -> NativeCleanupJournalResult {
        let Some(kind) = CleanupStageKind::parse(&kind) else {
            return inactive_result(CleanupJournalOutcome::Unknown);
        };
        let (Ok(device), Ok(inode)) = (device.parse::<u64>(), inode.parse::<u64>()) else {
            return inactive_result(CleanupJournalOutcome::Unknown);
        };
        match self.inner.as_mut() {
            Some(transaction) => native_result(transaction.commit(kind, device, inode)),
            None => inactive_result(self.initial),
        }
    }

    /// Finish one journaled stage identity within the fixed budget.
    #[napi]
    pub fn finalize(&mut self, device: String, inode: String) -> NativeCleanupJournalResult {
        let (Ok(device), Ok(inode)) = (device.parse::<u64>(), inode.parse::<u64>()) else {
            return inactive_result(CleanupJournalOutcome::Unknown);
        };
        match self.inner.as_mut() {
            Some(transaction) => native_result(transaction.finalize(device, inode)),
            None => inactive_result(self.initial),
        }
    }

    /// Preserve one ambiguous stage for explicit manual recovery.
    #[napi]
    pub fn preserve(&mut self, device: String, inode: String) -> NativeCleanupJournalResult {
        let (Ok(device), Ok(inode)) = (device.parse::<u64>(), inode.parse::<u64>()) else {
            return inactive_result(CleanupJournalOutcome::Unknown);
        };
        match self.inner.as_mut() {
            Some(transaction) => native_result(transaction.preserve(device, inode)),
            None => inactive_result(self.initial),
        }
    }

    /// Re-attest a stage before accepting its durable manual-recovery marker.
    #[napi]
    pub fn attest_preserved(&self, device: String, inode: String) -> NativeCleanupJournalResult {
        let (Ok(device), Ok(inode)) = (device.parse::<u64>(), inode.parse::<u64>()) else {
            return inactive_result(CleanupJournalOutcome::Unknown);
        };
        match self.inner.as_ref() {
            Some(transaction) => native_result(transaction.attest_preserved(device, inode)),
            None => inactive_result(self.initial),
        }
    }

    /// Release the held process and filesystem locks.
    #[napi]
    pub fn close(&mut self) {
        self.inner = None;
    }
}

impl Default for NativeCleanupJournalTransaction {
    fn default() -> Self {
        Self::new()
    }
}

fn native_result(result: CleanupJournalResult) -> NativeCleanupJournalResult {
    NativeCleanupJournalResult {
        outcome: result.outcome.as_str().to_owned(),
        reserved: u32::try_from(result.reserved).unwrap_or(u32::MAX),
        live: u32::try_from(result.live).unwrap_or(u32::MAX),
    }
}

fn inactive_result(outcome: CleanupJournalOutcome) -> NativeCleanupJournalResult {
    NativeCleanupJournalResult { outcome: outcome.as_str().to_owned(), reserved: 0, live: 0 }
}
