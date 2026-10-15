use std::os::fd::OwnedFd;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rustix::time::{ClockId, clock_gettime};
use serde::{Deserialize, Serialize};

pub(super) const LOCK_FILE: &str = ".sytui-cleanup-lock";
pub(super) const LOCK_HEADER: &str = "sytui-private-runtime-cleanup-lock-v1";
pub(super) const LOCK_V2_HEADER: &str = "sytui-private-runtime-cleanup-lock-v2";
pub(super) const LOCK_V2_PENDING: u8 = b'P';
pub(super) const LOCK_V2_READY: u8 = b'R';
pub(super) const LOCK_TEMP_PREFIX: &str = ".sytui-cleanup-lock-init-";
pub(super) const JOURNAL_FILE_PREFIX: &str = ".sytui-cleanup-journal-";
pub(super) const JOURNAL_TEMP_PREFIX: &str = ".sytui-cleanup-journal-temp-";
pub(super) const JOURNAL_SCHEMA: &str = "sytui-private-runtime-cleanup-journal";
pub(super) const JOURNAL_VERSION: u32 = 1;
pub(super) const JOURNAL_SLOT_COUNT: usize = 2;
pub(super) const JOURNAL_MAX_BYTES: u64 = 4 * 1024 * 1024;
pub(super) const MAX_BOOTSTRAP_TEMPS: usize = 64;
pub(super) const MAX_STAGE_TRANSACTIONS: usize = 8_192;
pub(super) const MAX_CLEANUP_OPERATIONS: usize = 4_096;
pub(super) const MAX_CLEANUP_TIME: Duration = Duration::from_millis(250);
pub(super) const ROOT_PREFIX: &str = "sytui-private-runtime-";
pub(super) const RUNTIME_PREFIX: &str = "sytui-node-worker-";
pub(super) const QUARANTINE_PREFIX: &str = "sytui-node-worker-quarantine-";
pub(super) const REMOVE_PREFIX: &str = ".sytui-remove-";
pub(super) const OWNERLESS_PREFIX: &str = ".sytui-ownerless-reclaim-";
pub(super) const OWNER_BACKUP_PREFIX: &str = ".sytui-owner-backup-remove-";
pub(super) const TRASH_RECEIPT_FILE: &str = ".sytui-trash-receipt";
pub(super) const TRASH_RECEIPT_STAGE_PREFIX: &str = ".sytui-trash-receipt-retired-";
pub(super) const REMOVE_RECORD: &str = ".sytui-remove-record";
pub(super) const REMOVE_RECORD_TEMP_PREFIX: &str = ".sytui-remove-record-";
pub(super) const REMOVE_RECORD_HEADER: &str = "sytui-private-runtime-remove-v1";
pub(super) const OWNER_FILE: &str = ".sytui-owner";
pub(super) const OWNER_BACKUP_FILE: &str = ".sytui-owner-backup";
pub(super) const TRASH_RECEIPT_HEADER: &str = "sytui-node-worker-trash-v1";

pub(super) static PROCESS_MUTEX: Mutex<()> = Mutex::new(());
pub(super) static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Stable outcomes for the cleanup-stage journal contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CleanupJournalOutcome {
    Disposed,
    Retained,
    Preserved,
    Busy,
    Budget,
    Unknown,
    Cap,
    Unsupported,
    Conflict,
}

impl CleanupJournalOutcome {
    /// Return the stable wire spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Disposed => "disposed",
            Self::Retained => "retained",
            Self::Preserved => "preserved",
            Self::Busy => "busy",
            Self::Budget => "budget",
            Self::Unknown => "unknown",
            Self::Cap => "cap",
            Self::Unsupported => "unsupported",
            Self::Conflict => "conflict",
        }
    }
}

/// Exact cleanup-stage families admitted by the migration boundary.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CleanupStageKind {
    Remove,
    Ownerless,
    OwnerBackup,
    TrashReceipt,
}

impl CleanupStageKind {
    /// Parse a stable stage-family spelling.
    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "remove" => Some(Self::Remove),
            "ownerless" => Some(Self::Ownerless),
            "owner-backup" => Some(Self::OwnerBackup),
            "trash-receipt" => Some(Self::TrashReceipt),
            _ => None,
        }
    }
}

/// One journal operation result.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CleanupJournalResult {
    pub outcome: CleanupJournalOutcome,
    pub reserved: usize,
    pub live: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct RootIdentity {
    pub(super) device: u64,
    pub(super) inode: u64,
    pub(super) uid: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct LiveStage {
    pub(super) kind: CleanupStageKind,
    pub(super) relative_path: String,
    pub(super) device: u64,
    pub(super) inode: u64,
    pub(super) directory: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub(super) preserved: bool,
}

#[expect(
    clippy::trivially_copy_pass_by_ref,
    reason = "Serde skip predicates receive borrowed fields."
)]
fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct CleanupCursor {
    pub(super) device: u64,
    pub(super) inode: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct JournalPayload {
    pub(super) schema: String,
    pub(super) version: u32,
    pub(super) generation: u64,
    pub(super) root: RootIdentity,
    pub(super) reserved: Vec<CleanupStageKind>,
    pub(super) live: Vec<LiveStage>,
    pub(super) cursor: Option<CleanupCursor>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct JournalEnvelope {
    pub(super) payload: JournalPayload,
    pub(super) checksum: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) preservation_checksum: Option<String>,
}

#[derive(Clone, Debug)]
pub(super) struct StageCandidate {
    pub(super) path: PathBuf,
    pub(super) record: LiveStage,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum SlotProblem {
    Missing,
    Corrupt,
    Newer,
    RootMismatch,
    Cap,
}

#[derive(Debug)]
pub(super) enum BeginError {
    Outcome(CleanupJournalOutcome),
    Io,
}

impl From<std::io::Error> for BeginError {
    fn from(_: std::io::Error) -> Self {
        Self::Io
    }
}

pub(super) struct CleanupBudget {
    deadline_ns: i128,
    operations: usize,
}

impl CleanupBudget {
    pub(super) fn new() -> Self {
        Self {
            deadline_ns: monotonic_ns()
                + i128::try_from(MAX_CLEANUP_TIME.as_nanos()).unwrap_or(i128::MAX),
            operations: 0,
        }
    }

    pub(super) fn consume(&mut self) -> Result<(), CleanupJournalOutcome> {
        if self.operations >= MAX_CLEANUP_OPERATIONS || monotonic_ns() >= self.deadline_ns {
            return Err(CleanupJournalOutcome::Budget);
        }
        self.operations += 1;
        Ok(())
    }

    pub(super) fn check_time(&self) -> Result<(), CleanupJournalOutcome> {
        if monotonic_ns() >= self.deadline_ns { Err(CleanupJournalOutcome::Budget) } else { Ok(()) }
    }
}

/// A held process-and-filesystem cleanup transaction.
///
/// Dropping the value releases both the process mutex and the `flock(2)` lock.
pub struct CleanupJournalTransaction {
    pub(super) _process_guard: MutexGuard<'static, ()>,
    pub(super) root_path: PathBuf,
    pub(super) root_fd: OwnedFd,
    pub(super) lock_fd: OwnedFd,
    pub(super) root_identity: RootIdentity,
    pub(super) journal: JournalPayload,
    pub(super) invalidated: bool,
    pub(super) cursor_root: bool,
}

pub(super) fn monotonic_ns() -> i128 {
    let value = clock_gettime(ClockId::Monotonic);
    i128::from(value.tv_sec) * 1_000_000_000 + i128::from(value.tv_nsec)
}
