//! Crash-consistent private-runtime cleanup-stage journal.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, TryLockError};
use std::time::Duration;

use rustix::fs::{
    AtFlags, FileType, FlockOperation, Mode, OFlags, RenameFlags, flock, fstat, fsync, open,
    openat, renameat_with, statat, unlinkat,
};
use rustix::io::{Errno, FdFlags, fcntl_getfd};
use rustix::process::geteuid;
use rustix::time::{ClockId, clock_gettime};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const LOCK_FILE: &str = ".sytui-cleanup-lock";
const LOCK_HEADER: &str = "sytui-private-runtime-cleanup-lock-v1";
const LOCK_TEMP_PREFIX: &str = ".sytui-cleanup-lock-init-";
const JOURNAL_FILE_PREFIX: &str = ".sytui-cleanup-journal-";
const JOURNAL_TEMP_PREFIX: &str = ".sytui-cleanup-journal-temp-";
const JOURNAL_SCHEMA: &str = "sytui-private-runtime-cleanup-journal";
const JOURNAL_VERSION: u32 = 1;
const JOURNAL_SLOT_COUNT: usize = 2;
const JOURNAL_MAX_BYTES: u64 = 4 * 1024 * 1024;
const MAX_BOOTSTRAP_TEMPS: usize = 64;
const MAX_STAGE_TRANSACTIONS: usize = 8_192;
const MAX_CLEANUP_OPERATIONS: usize = 4_096;
const MAX_CLEANUP_TIME: Duration = Duration::from_millis(250);
const ROOT_PREFIX: &str = "sytui-private-runtime-";
const RUNTIME_PREFIX: &str = "sytui-node-worker-";
const QUARANTINE_PREFIX: &str = "sytui-node-worker-quarantine-";
const REMOVE_PREFIX: &str = ".sytui-remove-";
const OWNERLESS_PREFIX: &str = ".sytui-ownerless-reclaim-";
const OWNER_BACKUP_PREFIX: &str = ".sytui-owner-backup-remove-";
const TRASH_RECEIPT_FILE: &str = ".sytui-trash-receipt";
const TRASH_RECEIPT_STAGE_PREFIX: &str = ".sytui-trash-receipt-retired-";
const REMOVE_RECORD: &str = ".sytui-remove-record";
const REMOVE_RECORD_TEMP_PREFIX: &str = ".sytui-remove-record-";
const REMOVE_RECORD_HEADER: &str = "sytui-private-runtime-remove-v1";
const OWNER_FILE: &str = ".sytui-owner";
const OWNER_BACKUP_FILE: &str = ".sytui-owner-backup";
const TRASH_RECEIPT_HEADER: &str = "sytui-node-worker-trash-v1";

static PROCESS_MUTEX: Mutex<()> = Mutex::new(());
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Stable outcomes for the cleanup-stage journal contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CleanupJournalOutcome {
    Disposed,
    Retained,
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
struct RootIdentity {
    device: u64,
    inode: u64,
    uid: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct LiveStage {
    kind: CleanupStageKind,
    relative_path: String,
    device: u64,
    inode: u64,
    directory: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct CleanupCursor {
    device: u64,
    inode: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct JournalPayload {
    schema: String,
    version: u32,
    generation: u64,
    root: RootIdentity,
    reserved: Vec<CleanupStageKind>,
    live: Vec<LiveStage>,
    cursor: Option<CleanupCursor>,
}

#[derive(Deserialize, Serialize)]
struct JournalEnvelope {
    payload: JournalPayload,
    checksum: String,
}

#[derive(Clone, Debug)]
struct StageCandidate {
    path: PathBuf,
    record: LiveStage,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SlotProblem {
    Missing,
    Corrupt,
    Newer,
    RootMismatch,
    Cap,
}

#[derive(Debug)]
enum BeginError {
    Outcome(CleanupJournalOutcome),
    Io,
}

impl From<std::io::Error> for BeginError {
    fn from(_: std::io::Error) -> Self {
        Self::Io
    }
}

struct CleanupBudget {
    deadline_ns: i128,
    operations: usize,
}

impl CleanupBudget {
    fn new() -> Self {
        Self {
            deadline_ns: monotonic_ns()
                + i128::try_from(MAX_CLEANUP_TIME.as_nanos()).unwrap_or(i128::MAX),
            operations: 0,
        }
    }

    fn consume(&mut self) -> Result<(), CleanupJournalOutcome> {
        if self.operations >= MAX_CLEANUP_OPERATIONS || monotonic_ns() >= self.deadline_ns {
            return Err(CleanupJournalOutcome::Budget);
        }
        self.operations += 1;
        Ok(())
    }

    fn check_time(&self) -> Result<(), CleanupJournalOutcome> {
        if monotonic_ns() >= self.deadline_ns { Err(CleanupJournalOutcome::Budget) } else { Ok(()) }
    }
}

/// A held process-and-filesystem cleanup transaction.
///
/// Dropping the value releases both the process mutex and the `flock(2)` lock.
pub struct CleanupJournalTransaction {
    _process_guard: MutexGuard<'static, ()>,
    root_path: PathBuf,
    root_fd: OwnedFd,
    lock_fd: OwnedFd,
    root_identity: RootIdentity,
    journal: JournalPayload,
}

impl CleanupJournalTransaction {
    /// Return the attested root used by this transaction.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root_path
    }

    /// Reconcile crash residue and finish recorded stages within the fixed budget.
    pub fn reconcile(&mut self) -> CleanupJournalResult {
        let outcome = self.reconcile_inner();
        self.result(outcome)
    }

    /// Reserve capacity before one recognized stage is created.
    pub fn reserve(&mut self, kind: CleanupStageKind) -> CleanupJournalResult {
        let reconciled = self.reconcile_inner();
        if !matches!(reconciled, CleanupJournalOutcome::Disposed | CleanupJournalOutcome::Retained)
        {
            return self.result(reconciled);
        }
        let Some(total) = self.journal.reserved.len().checked_add(self.journal.live.len()) else {
            return self.result(CleanupJournalOutcome::Cap);
        };
        if total >= MAX_STAGE_TRANSACTIONS {
            return self.result(CleanupJournalOutcome::Cap);
        }
        self.journal.reserved.push(kind);
        match self.publish() {
            Ok(()) => self.result(CleanupJournalOutcome::Retained),
            Err(outcome) => self.result(outcome),
        }
    }

    /// Transition one durable recognized stage from reserved to live.
    pub fn commit(
        &mut self,
        kind: CleanupStageKind,
        device: u64,
        inode: u64,
    ) -> CleanupJournalResult {
        let mut budget = CleanupBudget::new();
        let candidates = match self.scan_candidates(&budget) {
            Ok(candidates) => candidates,
            Err(outcome) => return self.result(outcome),
        };
        let mut matches = candidates
            .into_iter()
            .filter(|candidate| {
                candidate.record.kind == kind
                    && candidate.record.device == device
                    && candidate.record.inode == inode
            })
            .collect::<Vec<_>>();
        if matches.len() != 1 {
            return self.result(if matches.is_empty() {
                CleanupJournalOutcome::Unknown
            } else {
                CleanupJournalOutcome::Conflict
            });
        }
        let Some(candidate) = matches.pop() else {
            return self.result(CleanupJournalOutcome::Unknown);
        };
        if self.journal.live.iter().any(|stage| {
            stage.device == device
                && stage.inode == inode
                && stage.relative_path != candidate.record.relative_path
        }) {
            return self.result(CleanupJournalOutcome::Conflict);
        }
        if self.journal.live.iter().any(|stage| stage.device == device && stage.inode == inode) {
            return self.result(CleanupJournalOutcome::Retained);
        }
        let Some(reservation) = self.journal.reserved.iter().position(|value| *value == kind)
        else {
            return self.result(CleanupJournalOutcome::Conflict);
        };
        if budget.consume().is_err() {
            return self.result(CleanupJournalOutcome::Budget);
        }
        self.journal.reserved.remove(reservation);
        self.journal.live.push(candidate.record);
        match self.publish() {
            Ok(()) => self.result(CleanupJournalOutcome::Retained),
            Err(outcome) => self.result(outcome),
        }
    }

    /// Finish one exact recorded stage. Missing stages are finalized durably.
    pub fn finalize(&mut self, device: u64, inode: u64) -> CleanupJournalResult {
        let Some(index) = self
            .journal
            .live
            .iter()
            .position(|stage| stage.device == device && stage.inode == inode)
        else {
            return self.result(CleanupJournalOutcome::Conflict);
        };
        let mut budget = CleanupBudget::new();
        let outcome = self.finish_stage(index, &mut budget);
        self.result(outcome)
    }

    fn reconcile_inner(&mut self) -> CleanupJournalOutcome {
        if self.validate_authority().is_err() {
            return CleanupJournalOutcome::Unknown;
        }
        let mut budget = CleanupBudget::new();
        if let Err(outcome) = self.cleanup_temporary_files(&mut budget) {
            return outcome;
        }
        let candidates = match self.scan_candidates(&budget) {
            Ok(candidates) => candidates,
            Err(outcome) => return outcome,
        };
        let live_keys = self
            .journal
            .live
            .iter()
            .map(|stage| (stage.device, stage.inode))
            .collect::<HashSet<_>>();
        let untracked = candidates
            .iter()
            .filter(|candidate| {
                !live_keys.contains(&(candidate.record.device, candidate.record.inode))
            })
            .collect::<Vec<_>>();
        if untracked.len() > 1 {
            // Migrate one exact legacy stage per durable transaction.
            return self.migrate_candidate(untracked[0], &mut budget, true);
        }
        if let Some(candidate) = untracked.first() {
            return self.migrate_candidate(candidate, &mut budget, false);
        }
        if !self.journal.reserved.is_empty() {
            self.journal.reserved.clear();
            if let Err(outcome) = self.publish() {
                return outcome;
            }
        }
        let mut changed = false;
        while !self.journal.live.is_empty() {
            let index = self
                .journal
                .live
                .iter()
                .enumerate()
                .max_by_key(|(_, stage)| Path::new(&stage.relative_path).components().count())
                .map_or(0, |(index, _)| index);
            if let Err(outcome) = budget.consume() {
                return if changed { self.publish().err().unwrap_or(outcome) } else { outcome };
            }
            let stage = self.journal.live[index].clone();
            let path = self.root_path.join(&stage.relative_path);
            match fs::symlink_metadata(&path) {
                Ok(metadata) => {
                    if !metadata_matches_stage(&metadata, &stage) {
                        return CleanupJournalOutcome::Conflict;
                    }
                    if let Err(outcome) = validate_stage_contents(&path, &stage, &budget) {
                        return outcome;
                    }
                    self.journal.cursor =
                        Some(CleanupCursor { device: stage.device, inode: stage.inode });
                    if changed && self.publish().is_err() {
                        return CleanupJournalOutcome::Retained;
                    }
                    return CleanupJournalOutcome::Retained;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    self.journal.live.remove(index);
                    self.journal.cursor = None;
                    changed = true;
                }
                Err(_) => return CleanupJournalOutcome::Retained,
            }
        }
        if changed {
            match self.publish() {
                Ok(()) => CleanupJournalOutcome::Disposed,
                Err(outcome) => outcome,
            }
        } else {
            CleanupJournalOutcome::Disposed
        }
    }

    fn migrate_candidate(
        &mut self,
        candidate: &StageCandidate,
        budget: &mut CleanupBudget,
        more_pending: bool,
    ) -> CleanupJournalOutcome {
        let Some(total) = self.journal.reserved.len().checked_add(self.journal.live.len()) else {
            return CleanupJournalOutcome::Cap;
        };
        if total >= MAX_STAGE_TRANSACTIONS {
            return CleanupJournalOutcome::Cap;
        }
        if budget.consume().is_err() {
            return CleanupJournalOutcome::Budget;
        }
        if let Some(reservation) =
            self.journal.reserved.iter().position(|kind| *kind == candidate.record.kind)
        {
            self.journal.reserved.remove(reservation);
        }
        self.journal.live.push(candidate.record.clone());
        match self.publish() {
            Ok(()) if more_pending => CleanupJournalOutcome::Budget,
            Ok(()) => CleanupJournalOutcome::Retained,
            Err(outcome) => outcome,
        }
    }

    fn finish_stage(&mut self, index: usize, budget: &mut CleanupBudget) -> CleanupJournalOutcome {
        let Some(stage) = self.journal.live.get(index).cloned() else {
            return CleanupJournalOutcome::Conflict;
        };
        self.journal.cursor = Some(CleanupCursor { device: stage.device, inode: stage.inode });
        if let Err(outcome) = self.publish() {
            return outcome;
        }
        let path = self.root_path.join(&stage.relative_path);
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if !metadata_matches_stage(&metadata, &stage) {
                    return CleanupJournalOutcome::Conflict;
                }
                if let Err(outcome) = validate_stage_contents(&path, &stage, budget) {
                    return outcome;
                }
                return CleanupJournalOutcome::Retained;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return CleanupJournalOutcome::Retained,
        }
        self.journal.live.remove(index);
        self.journal.cursor = None;
        match self.publish() {
            Ok(()) => CleanupJournalOutcome::Disposed,
            Err(outcome) => outcome,
        }
    }

    fn cleanup_temporary_files(
        &self,
        budget: &mut CleanupBudget,
    ) -> Result<(), CleanupJournalOutcome> {
        let mut temporaries = Vec::new();
        for entry in fs::read_dir(&self.root_path).map_err(|_| CleanupJournalOutcome::Unknown)? {
            budget.check_time()?;
            let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                return Err(CleanupJournalOutcome::Unknown);
            };
            if name.starts_with(LOCK_TEMP_PREFIX) || name.starts_with(JOURNAL_TEMP_PREFIX) {
                if !valid_protocol_temp_name(name) {
                    return Err(CleanupJournalOutcome::Unknown);
                }
                temporaries.push(entry.path());
            }
        }
        if temporaries.len() > MAX_BOOTSTRAP_TEMPS {
            return Err(CleanupJournalOutcome::Budget);
        }
        for path in temporaries {
            budget.consume()?;
            let metadata =
                fs::symlink_metadata(&path).map_err(|_| CleanupJournalOutcome::Unknown)?;
            if !metadata.file_type().is_file()
                || metadata.uid() != self.root_identity.uid
                || metadata.nlink() != 1
            {
                return Err(CleanupJournalOutcome::Unknown);
            }
            fs::remove_file(path).map_err(|_| CleanupJournalOutcome::Retained)?;
            fsync(&self.root_fd).map_err(|_| CleanupJournalOutcome::Retained)?;
        }
        Ok(())
    }

    fn scan_candidates(
        &self,
        budget: &CleanupBudget,
    ) -> Result<Vec<StageCandidate>, CleanupJournalOutcome> {
        let mut candidates = Vec::new();
        for entry in fs::read_dir(&self.root_path).map_err(|_| CleanupJournalOutcome::Unknown)? {
            budget.check_time()?;
            let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                return Err(CleanupJournalOutcome::Unknown);
            };
            if protocol_root_entry(name) {
                continue;
            }
            if let Some(kind) = root_stage_kind(name)? {
                let candidate = stage_candidate(&self.root_path, &entry.path(), kind)?;
                admit_candidate(candidate.clone(), budget, &mut candidates)?;
                if kind == CleanupStageKind::Ownerless {
                    scan_ownerless_nested_removals(
                        &self.root_path,
                        &candidate.path,
                        budget,
                        &mut candidates,
                    )?;
                }
                continue;
            }
            if name.starts_with(RUNTIME_PREFIX)
                && entry.file_type().map_err(|_| CleanupJournalOutcome::Unknown)?.is_dir()
            {
                scan_nested_stages(
                    &self.root_path,
                    &entry.path(),
                    budget,
                    &mut candidates,
                    0,
                    name.starts_with(QUARANTINE_PREFIX),
                )?;
            }
        }
        let mut identities = HashSet::new();
        let mut paths = HashSet::new();
        for candidate in &candidates {
            if !identities.insert((candidate.record.device, candidate.record.inode))
                || !paths.insert(candidate.record.relative_path.clone())
            {
                return Err(CleanupJournalOutcome::Conflict);
            }
        }
        Ok(candidates)
    }

    fn publish(&mut self) -> Result<(), CleanupJournalOutcome> {
        self.validate_authority()?;
        self.journal.generation =
            self.journal.generation.checked_add(1).ok_or(CleanupJournalOutcome::Conflict)?;
        self.publish_current()
    }

    fn publish_bootstrap(&mut self) -> Result<(), CleanupJournalOutcome> {
        if self.journal.generation != 0 {
            return Err(CleanupJournalOutcome::Conflict);
        }
        self.validate_authority()?;
        self.publish_current()?;
        self.publish()
    }

    fn publish_current(&self) -> Result<(), CleanupJournalOutcome> {
        let slot = usize::try_from(self.journal.generation % JOURNAL_SLOT_COUNT as u64)
            .map_err(|_| CleanupJournalOutcome::Conflict)?;
        let envelope = JournalEnvelope {
            payload: self.journal.clone(),
            checksum: payload_checksum(&self.journal)?,
        };
        let mut bytes =
            serde_json::to_vec(&envelope).map_err(|_| CleanupJournalOutcome::Unknown)?;
        bytes.push(b'\n');
        if bytes.len() as u64 > JOURNAL_MAX_BYTES {
            return Err(CleanupJournalOutcome::Cap);
        }
        let temporary = unique_name(JOURNAL_TEMP_PREFIX);
        let slot_name = journal_slot_name(slot);
        let fd = openat(
            &self.root_fd,
            temporary.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|_| CleanupJournalOutcome::Retained)?;
        let mut file = file_from_owned(fd);
        let result = (|| {
            file.write_all(&bytes).map_err(|_| CleanupJournalOutcome::Retained)?;
            file.sync_all().map_err(|_| CleanupJournalOutcome::Retained)?;
            validate_replace_target(&self.root_fd, &slot_name, self.root_identity.uid)?;
            fs::rename(self.root_path.join(&temporary), self.root_path.join(&slot_name))
                .map_err(|_| CleanupJournalOutcome::Retained)?;
            fsync(&self.root_fd).map_err(|_| CleanupJournalOutcome::Retained)?;
            self.validate_authority()
        })();
        if result.is_err() {
            let _ = fs::remove_file(self.root_path.join(&temporary));
        }
        result
    }

    fn validate_authority(&self) -> Result<(), CleanupJournalOutcome> {
        let root = fstat(&self.root_fd).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if root_identity(&root).ok_or(CleanupJournalOutcome::Unknown)? != self.root_identity {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let path =
            fs::symlink_metadata(&self.root_path).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if !metadata_matches_root(&path, self.root_identity) {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let lock = fstat(&self.lock_fd).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if !valid_lock_stat(&lock, self.root_identity.uid) {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let path_lock = statat(&self.root_fd, LOCK_FILE, AtFlags::SYMLINK_NOFOLLOW)
            .map_err(|_| CleanupJournalOutcome::Unknown)?;
        if path_lock.st_dev != lock.st_dev || path_lock.st_ino != lock.st_ino {
            return Err(CleanupJournalOutcome::Unknown);
        }
        Ok(())
    }

    fn result(&self, outcome: CleanupJournalOutcome) -> CleanupJournalResult {
        CleanupJournalResult {
            outcome,
            reserved: self.journal.reserved.len(),
            live: self.journal.live.len(),
        }
    }
}

/// Return the deterministic current-user private-runtime root.
///
/// # Errors
///
/// Returns `unsupported` when the platform or canonical temporary parent is unavailable.
pub fn private_runtime_journal_root() -> Result<PathBuf, CleanupJournalOutcome> {
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        return Err(CleanupJournalOutcome::Unsupported);
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        #[expect(
            clippy::disallowed_methods,
            reason = "the private Node test root is an explicit test-only filesystem boundary"
        )]
        if std::env::var_os("NODE_ENV").as_deref() == Some(std::ffi::OsStr::new("test")) {
            #[expect(
                clippy::disallowed_methods,
                reason = "the private Node test root is an explicit test-only filesystem boundary"
            )]
            if let Some(root) = std::env::var_os("SYTUI_TEST_PRIVATE_RUNTIME_ROOT") {
                let root = PathBuf::from(root);
                if absolute_normal_path(&root).is_some() {
                    return Ok(root);
                }
                return Err(CleanupJournalOutcome::Unsupported);
            }
        }
        let parent =
            fs::canonicalize(std::env::temp_dir()).map_err(|_| CleanupJournalOutcome::Unknown)?;
        let uid = geteuid().as_raw();
        Ok(parent.join(format!("{ROOT_PREFIX}{uid}")))
    }
}

/// Begin a nonblocking cleanup journal transaction on an exact private root.
///
/// # Errors
///
/// Returns a stable fail-closed outcome for contention, unsupported platforms,
/// malformed authority, journal conflicts, or capacity exhaustion.
pub fn begin_cleanup_journal(
    root: &Path,
) -> Result<CleanupJournalTransaction, CleanupJournalOutcome> {
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = root;
        return Err(CleanupJournalOutcome::Unsupported);
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        begin_cleanup_journal_posix(root).map_err(|error| match error {
            BeginError::Outcome(outcome) => outcome,
            BeginError::Io => CleanupJournalOutcome::Unknown,
        })
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn begin_cleanup_journal_posix(root: &Path) -> Result<CleanupJournalTransaction, BeginError> {
    let process_guard = match PROCESS_MUTEX.try_lock() {
        Ok(guard) => guard,
        Err(TryLockError::WouldBlock) => {
            return Err(BeginError::Outcome(CleanupJournalOutcome::Busy));
        }
        Err(TryLockError::Poisoned(_)) => {
            return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
        }
    };
    let root_path =
        absolute_normal_path(root).ok_or(BeginError::Outcome(CleanupJournalOutcome::Unknown))?;
    let root_fd = open(
        &root_path,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|_| BeginError::Outcome(CleanupJournalOutcome::Unknown))?;
    let root_stat = fstat(&root_fd).map_err(|_| BeginError::Io)?;
    let root_identity =
        root_identity(&root_stat).ok_or(BeginError::Outcome(CleanupJournalOutcome::Unknown))?;
    let (lock_created, lock_fd) = open_or_bootstrap_lock(&root_fd, root_identity)?;
    match flock(&lock_fd, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => {}
        Err(error) if error == Errno::AGAIN || error == Errno::WOULDBLOCK => {
            return Err(BeginError::Outcome(CleanupJournalOutcome::Busy));
        }
        Err(_) => return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown)),
    }
    validate_lock_descriptor(&root_fd, &lock_fd, root_identity)?;
    let journal = load_journal(&root_fd, root_identity, lock_created)?;
    let mut transaction = CleanupJournalTransaction {
        _process_guard: process_guard,
        root_path,
        root_fd,
        lock_fd,
        root_identity,
        journal,
    };
    if lock_created {
        transaction.publish_bootstrap().map_err(BeginError::Outcome)?;
    }
    Ok(transaction)
}

fn open_or_bootstrap_lock(
    root_fd: &OwnedFd,
    root: RootIdentity,
) -> Result<(bool, OwnedFd), BeginError> {
    match open_lock(root_fd, root) {
        Ok(fd) => return Ok((false, fd)),
        Err(BeginError::Outcome(CleanupJournalOutcome::Unknown)) => {
            if statat(root_fd, LOCK_FILE, AtFlags::SYMLINK_NOFOLLOW).is_ok() {
                return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
            }
        }
        Err(error) => return Err(error),
    }
    let temporary = unique_name(LOCK_TEMP_PREFIX);
    let temporary_fd = openat(
        root_fd,
        temporary.as_str(),
        OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )
    .map_err(|_| BeginError::Io)?;
    let mut file = file_from_owned(temporary_fd);
    file.write_all(lock_header(root).as_bytes())?;
    file.sync_all()?;
    let temporary_fd = owned_from_file(file);
    let published =
        renameat_with(root_fd, temporary.as_str(), root_fd, LOCK_FILE, RenameFlags::NOREPLACE);
    let created = match published {
        Ok(()) => {
            fsync(root_fd).map_err(|_| BeginError::Io)?;
            true
        }
        Err(error) if error == Errno::EXIST => {
            unlinkat(root_fd, temporary.as_str(), AtFlags::empty()).map_err(|_| BeginError::Io)?;
            false
        }
        Err(_) => {
            let _ = unlinkat(root_fd, temporary.as_str(), AtFlags::empty());
            return Err(BeginError::Io);
        }
    };
    drop(temporary_fd);
    Ok((created, open_lock(root_fd, root)?))
}

fn open_lock(root_fd: &OwnedFd, root: RootIdentity) -> Result<OwnedFd, BeginError> {
    let fd = openat(
        root_fd,
        LOCK_FILE,
        OFlags::RDWR | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|_| BeginError::Outcome(CleanupJournalOutcome::Unknown))?;
    let stat = fstat(&fd).map_err(|_| BeginError::Io)?;
    if !valid_lock_stat(&stat, root.uid)
        || !fcntl_getfd(&fd).map_err(|_| BeginError::Io)?.contains(FdFlags::CLOEXEC)
    {
        return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
    }
    let bytes = read_descriptor(&fd, 512).map_err(|_| BeginError::Io)?;
    if bytes != lock_header(root).as_bytes() {
        return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
    }
    Ok(fd)
}

fn validate_lock_descriptor(
    root_fd: &OwnedFd,
    lock_fd: &OwnedFd,
    root: RootIdentity,
) -> Result<(), BeginError> {
    let descriptor = fstat(lock_fd).map_err(|_| BeginError::Io)?;
    let path = statat(root_fd, LOCK_FILE, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|_| BeginError::Outcome(CleanupJournalOutcome::Unknown))?;
    if !valid_lock_stat(&descriptor, root.uid)
        || descriptor.st_dev != path.st_dev
        || descriptor.st_ino != path.st_ino
    {
        return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
    }
    Ok(())
}

fn load_journal(
    root_fd: &OwnedFd,
    root: RootIdentity,
    lock_created: bool,
) -> Result<JournalPayload, BeginError> {
    let slots = [read_slot(root_fd, 0, root), read_slot(root_fd, 1, root)];
    for slot in &slots {
        if let Err(SlotProblem::Corrupt | SlotProblem::Newer | SlotProblem::RootMismatch) = slot {
            return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
        }
        if let Err(SlotProblem::Cap) = slot {
            return Err(BeginError::Outcome(CleanupJournalOutcome::Cap));
        }
    }
    let mut valid = slots.into_iter().filter_map(Result::ok).collect::<Vec<_>>();
    if valid.is_empty() {
        if !lock_created {
            return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
        }
        return Ok(JournalPayload {
            schema: JOURNAL_SCHEMA.to_owned(),
            version: JOURNAL_VERSION,
            generation: 0,
            root,
            reserved: Vec::new(),
            live: Vec::new(),
            cursor: None,
        });
    }
    if valid.len() != JOURNAL_SLOT_COUNT {
        return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
    }
    valid.sort_by_key(|journal| journal.generation);
    if valid[0].generation.checked_add(1) != Some(valid[1].generation) {
        return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
    }
    valid.pop().ok_or(BeginError::Outcome(CleanupJournalOutcome::Unknown))
}

fn read_slot(
    root_fd: &OwnedFd,
    slot: usize,
    root: RootIdentity,
) -> Result<JournalPayload, SlotProblem> {
    let name = journal_slot_name(slot);
    let fd = match openat(
        root_fd,
        name.as_str(),
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    ) {
        Ok(fd) => fd,
        Err(error) if error == Errno::NOENT => return Err(SlotProblem::Missing),
        Err(_) => return Err(SlotProblem::Corrupt),
    };
    let stat = fstat(&fd).map_err(|_| SlotProblem::Corrupt)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
        || stat.st_uid != root.uid
        || stat.st_nlink != 1
        || stat.st_mode & 0o777 != 0o600
        || stat.st_size < 0
        || u64::try_from(stat.st_size).map_or(true, |size| size > JOURNAL_MAX_BYTES)
    {
        return Err(SlotProblem::Corrupt);
    }
    let limit = usize::try_from(stat.st_size).map_err(|_| SlotProblem::Corrupt)?;
    let bytes = read_descriptor(&fd, limit.saturating_add(1)).map_err(|_| SlotProblem::Corrupt)?;
    if bytes.len() != limit || bytes.is_empty() {
        return Err(SlotProblem::Corrupt);
    }
    let envelope: JournalEnvelope =
        serde_json::from_slice(&bytes).map_err(|_| SlotProblem::Corrupt)?;
    if envelope.payload.schema != JOURNAL_SCHEMA {
        return Err(SlotProblem::Corrupt);
    }
    if envelope.payload.version > JOURNAL_VERSION {
        return Err(SlotProblem::Newer);
    }
    if envelope.payload.version != JOURNAL_VERSION {
        return Err(SlotProblem::Corrupt);
    }
    if envelope.payload.generation % JOURNAL_SLOT_COUNT as u64 != slot as u64 {
        return Err(SlotProblem::Corrupt);
    }
    if envelope.payload.root != root {
        return Err(SlotProblem::RootMismatch);
    }
    let checksum = payload_checksum(&envelope.payload).map_err(|_| SlotProblem::Corrupt)?;
    if checksum != envelope.checksum {
        return Err(SlotProblem::Corrupt);
    }
    validate_journal(&envelope.payload)?;
    Ok(envelope.payload)
}

fn validate_journal(journal: &JournalPayload) -> Result<(), SlotProblem> {
    if journal.generation == 0
        && (!journal.reserved.is_empty() || !journal.live.is_empty() || journal.cursor.is_some())
    {
        return Err(SlotProblem::Corrupt);
    }
    let total = journal.reserved.len().checked_add(journal.live.len()).ok_or(SlotProblem::Cap)?;
    if total > MAX_STAGE_TRANSACTIONS {
        return Err(SlotProblem::Cap);
    }
    let mut identities = HashSet::new();
    let mut paths = HashSet::new();
    for stage in &journal.live {
        if !valid_relative_stage_path(&stage.relative_path, stage.kind)
            || !identities.insert((stage.device, stage.inode))
            || !paths.insert(&stage.relative_path)
        {
            return Err(SlotProblem::Corrupt);
        }
    }
    if let Some(cursor) = &journal.cursor {
        if !journal
            .live
            .iter()
            .any(|stage| stage.device == cursor.device && stage.inode == cursor.inode)
        {
            return Err(SlotProblem::Corrupt);
        }
    }
    Ok(())
}

fn scan_nested_stages(
    root: &Path,
    directory: &Path,
    budget: &CleanupBudget,
    candidates: &mut Vec<StageCandidate>,
    depth: usize,
    quarantine: bool,
) -> Result<(), CleanupJournalOutcome> {
    if depth > 64 {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let metadata = fs::symlink_metadata(directory).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if !metadata.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    for entry in fs::read_dir(directory).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        if let Some(kind) = nested_stage_kind(name, quarantine && depth == 0)? {
            admit_candidate(stage_candidate(root, &entry.path(), kind)?, budget, candidates)?;
        } else if name.starts_with(TRASH_RECEIPT_STAGE_PREFIX) {
            if !quarantine || depth != 0 || !valid_trash_stage_name(name) {
                return Err(CleanupJournalOutcome::Unknown);
            }
            admit_candidate(
                stage_candidate(root, &entry.path(), CleanupStageKind::TrashReceipt)?,
                budget,
                candidates,
            )?;
        } else {
            let entry_metadata =
                fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
            if depth == 0 && entry_metadata.is_dir() && matches!(name, "payload" | ".sytui-trash") {
                scan_nested_stages(root, &entry.path(), budget, candidates, depth + 1, quarantine)?;
            }
        }
    }
    Ok(())
}

fn scan_ownerless_nested_removals(
    root: &Path,
    ownerless: &Path,
    budget: &CleanupBudget,
    candidates: &mut Vec<StageCandidate>,
) -> Result<(), CleanupJournalOutcome> {
    let directory = ownerless.join("directory");
    let metadata = match fs::symlink_metadata(&directory) {
        Ok(metadata) if metadata.is_dir() => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(_) | Err(_) => return Err(CleanupJournalOutcome::Unknown),
    };
    if metadata.uid() != geteuid().as_raw() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    for entry in fs::read_dir(&directory).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        let Some(kind) = nested_stage_kind(name, false)? else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        if kind != CleanupStageKind::Remove {
            return Err(CleanupJournalOutcome::Unknown);
        }
        admit_candidate(stage_candidate(root, &entry.path(), kind)?, budget, candidates)?;
    }
    Ok(())
}

fn stage_candidate(
    root: &Path,
    path: &Path,
    kind: CleanupStageKind,
) -> Result<StageCandidate, CleanupJournalOutcome> {
    let metadata = fs::symlink_metadata(path).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let directory = metadata.file_type().is_dir();
    if !directory && !metadata.file_type().is_file() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    if metadata.uid() != geteuid().as_raw() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let relative = path.strip_prefix(root).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let relative_path = relative.to_str().ok_or(CleanupJournalOutcome::Unknown)?.to_owned();
    if !valid_relative_stage_path(&relative_path, kind) {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(StageCandidate {
        path: path.to_path_buf(),
        record: LiveStage {
            kind,
            relative_path,
            device: metadata.dev(),
            inode: metadata.ino(),
            directory,
        },
    })
}

fn admit_candidate(
    candidate: StageCandidate,
    budget: &CleanupBudget,
    candidates: &mut Vec<StageCandidate>,
) -> Result<(), CleanupJournalOutcome> {
    match validate_stage_contents(&candidate.path, &candidate.record, budget) {
        Ok(()) => candidates.push(candidate),
        Err(CleanupJournalOutcome::Retained) => {}
        Err(outcome) => return Err(outcome),
    }
    Ok(())
}

fn validate_stage_contents(
    path: &Path,
    stage: &LiveStage,
    budget: &CleanupBudget,
) -> Result<(), CleanupJournalOutcome> {
    budget.check_time()?;
    match stage.kind {
        CleanupStageKind::Remove => validate_remove_stage(path, budget),
        CleanupStageKind::Ownerless => validate_ownerless_stage(path),
        CleanupStageKind::OwnerBackup => validate_owner_backup_stage(path),
        CleanupStageKind::TrashReceipt => validate_trash_receipt_stage(path),
    }
}

fn validate_remove_stage(path: &Path, budget: &CleanupBudget) -> Result<(), CleanupJournalOutcome> {
    if !path.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let mut entry_identity = None;
    let mut record_identity = None;
    for entry in fs::read_dir(path).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        let metadata =
            fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if name == "entry" {
            if !metadata.is_dir() {
                return Err(CleanupJournalOutcome::Unknown);
            }
            entry_identity = Some((metadata.dev(), metadata.ino()));
        } else if name == REMOVE_RECORD || name.starts_with(REMOVE_RECORD_TEMP_PREFIX) {
            if name != REMOVE_RECORD
                && !name.strip_prefix(REMOVE_RECORD_TEMP_PREFIX).is_some_and(valid_pid_sequence)
            {
                return Err(CleanupJournalOutcome::Unknown);
            }
            if !metadata.is_file() || metadata.len() > 1_024 {
                return Err(CleanupJournalOutcome::Unknown);
            }
            let bytes = fs::read(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
            if name == REMOVE_RECORD {
                record_identity = Some(parse_remove_record(&bytes)?);
            }
        } else {
            return Err(CleanupJournalOutcome::Unknown);
        }
    }
    match (entry_identity, record_identity) {
        (Some(entry), Some(record)) if entry == record => Ok(()),
        (Some(_), None) | (None, Some(_)) => Ok(()),
        (Some(_), Some(_)) => Err(CleanupJournalOutcome::Conflict),
        (None, None) => Err(CleanupJournalOutcome::Retained),
    }
}

fn parse_remove_record(bytes: &[u8]) -> Result<(u64, u64), CleanupJournalOutcome> {
    let value = std::str::from_utf8(bytes).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let lines = value.split('\n').collect::<Vec<_>>();
    if lines.len() != 12
        || !lines[11].is_empty()
        || lines[0] != REMOVE_RECORD_HEADER
        || !matches!(lines[1], "state=prepared" | "state=moved" | "state=removed")
        || !lines[2].strip_prefix("owner-pid=").is_some_and(valid_canonical_number)
        || !lines[3].strip_prefix("owner-start=").is_some_and(valid_token_with_hyphen)
        || !lines[4].strip_prefix("parent-dev=").is_some_and(valid_canonical_number)
        || !lines[5].strip_prefix("parent-ino=").is_some_and(valid_canonical_number)
        || !lines[6].strip_prefix("source-name=").is_some_and(valid_stage_source_name)
        || !lines[9]
            .strip_prefix("source-owner=")
            .is_some_and(|value| matches!(value, "required" | "detached"))
        || !lines[10].strip_prefix("source-lock=").is_some_and(valid_source_lock)
    {
        return Err(CleanupJournalOutcome::Unknown);
    }
    if lines[1] == "state=prepared" {
        return Err(CleanupJournalOutcome::Retained);
    }
    let device = lines[7]
        .strip_prefix("source-dev=")
        .filter(|value| valid_canonical_number(value))
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or(CleanupJournalOutcome::Unknown)?;
    let inode = lines[8]
        .strip_prefix("source-ino=")
        .filter(|value| valid_canonical_number(value))
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or(CleanupJournalOutcome::Unknown)?;
    Ok((device, inode))
}

fn validate_ownerless_stage(path: &Path) -> Result<(), CleanupJournalOutcome> {
    if !path.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let name =
        path.file_name().and_then(|name| name.to_str()).ok_or(CleanupJournalOutcome::Unknown)?;
    let expected = identity_from_stage_name(name, OWNERLESS_PREFIX)?;
    let mut seen = false;
    for entry in fs::read_dir(path).map_err(|_| CleanupJournalOutcome::Unknown)? {
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let metadata =
            fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if entry.file_name() != "directory" || !metadata.is_dir() {
            return Err(CleanupJournalOutcome::Unknown);
        }
        if (metadata.dev(), metadata.ino()) != expected {
            return Err(CleanupJournalOutcome::Conflict);
        }
        seen = true;
    }
    if seen { Ok(()) } else { Err(CleanupJournalOutcome::Retained) }
}

fn validate_owner_backup_stage(path: &Path) -> Result<(), CleanupJournalOutcome> {
    if !path.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let name =
        path.file_name().and_then(|name| name.to_str()).ok_or(CleanupJournalOutcome::Unknown)?;
    let expected = identity_from_stage_name(name, OWNER_BACKUP_PREFIX)?;
    let mut seen = false;
    for entry in fs::read_dir(path).map_err(|_| CleanupJournalOutcome::Unknown)? {
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let name = entry.file_name();
        if name != "entry" && name != OWNER_FILE && name != OWNER_BACKUP_FILE {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let metadata =
            fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if !metadata.is_file() {
            return Err(CleanupJournalOutcome::Unknown);
        }
        if (metadata.dev(), metadata.ino()) != expected {
            return Err(CleanupJournalOutcome::Conflict);
        }
        seen = true;
    }
    if seen { Ok(()) } else { Err(CleanupJournalOutcome::Retained) }
}

fn validate_trash_receipt_stage(path: &Path) -> Result<(), CleanupJournalOutcome> {
    let metadata = fs::symlink_metadata(path).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if metadata.is_file() {
        return validate_receipt_file(path);
    }
    if !metadata.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let name =
        path.file_name().and_then(|name| name.to_str()).ok_or(CleanupJournalOutcome::Unknown)?;
    let expected = trash_identity_from_stage_name(name)?;
    let mut seen = false;
    for entry in fs::read_dir(path).map_err(|_| CleanupJournalOutcome::Unknown)? {
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        if entry.file_name() != TRASH_RECEIPT_FILE {
            return Err(CleanupJournalOutcome::Unknown);
        }
        validate_receipt_file(&entry.path())?;
        let metadata =
            fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if (metadata.dev(), metadata.ino()) != expected {
            return Err(CleanupJournalOutcome::Conflict);
        }
        seen = true;
    }
    if seen { Ok(()) } else { Err(CleanupJournalOutcome::Retained) }
}

fn validate_receipt_file(path: &Path) -> Result<(), CleanupJournalOutcome> {
    let metadata = fs::symlink_metadata(path).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if !metadata.is_file() || metadata.len() >= 256 {
        return Err(CleanupJournalOutcome::Unknown);
    }
    if metadata.len() == 0 {
        return Ok(());
    }
    let bytes = fs::read(path).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if !bytes.starts_with(format!("{TRASH_RECEIPT_HEADER}\n").as_bytes()) {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(())
}

fn root_stage_kind(name: &str) -> Result<Option<CleanupStageKind>, CleanupJournalOutcome> {
    if name.starts_with(REMOVE_PREFIX) {
        return valid_simple_suffix(name, REMOVE_PREFIX)
            .then_some(Some(CleanupStageKind::Remove))
            .ok_or(CleanupJournalOutcome::Unknown);
    }
    if name.starts_with(OWNERLESS_PREFIX) {
        return valid_identity_stage_name(name, OWNERLESS_PREFIX)
            .then_some(Some(CleanupStageKind::Ownerless))
            .ok_or(CleanupJournalOutcome::Unknown);
    }
    if name.starts_with(OWNER_BACKUP_PREFIX) {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(None)
}

fn nested_stage_kind(
    name: &str,
    allow_owner_backup: bool,
) -> Result<Option<CleanupStageKind>, CleanupJournalOutcome> {
    if name.starts_with(REMOVE_PREFIX) {
        return valid_simple_suffix(name, REMOVE_PREFIX)
            .then_some(Some(CleanupStageKind::Remove))
            .ok_or(CleanupJournalOutcome::Unknown);
    }
    if name.starts_with(OWNER_BACKUP_PREFIX) {
        return (allow_owner_backup && valid_identity_stage_name(name, OWNER_BACKUP_PREFIX))
            .then_some(Some(CleanupStageKind::OwnerBackup))
            .ok_or(CleanupJournalOutcome::Unknown);
    }
    if name.starts_with(OWNERLESS_PREFIX) {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(None)
}

fn protocol_root_entry(name: &str) -> bool {
    name == LOCK_FILE
        || name == journal_slot_name(0)
        || name == journal_slot_name(1)
        || valid_protocol_temp_name(name)
}

fn valid_protocol_temp_name(name: &str) -> bool {
    let suffix =
        name.strip_prefix(LOCK_TEMP_PREFIX).or_else(|| name.strip_prefix(JOURNAL_TEMP_PREFIX));
    suffix.is_some_and(valid_pid_sequence)
}

fn valid_runtime_name(name: &str) -> bool {
    if valid_quarantine_name(name) {
        return true;
    }
    let Some(suffix) = name.strip_prefix(RUNTIME_PREFIX) else {
        return false;
    };
    let mut fields = suffix.split('-');
    fields.next().is_some_and(valid_decimal)
        && fields.next().is_some_and(valid_token)
        && fields.next().is_none()
}

fn valid_quarantine_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(QUARANTINE_PREFIX) else {
        return false;
    };
    let fields = suffix.split('-').collect::<Vec<_>>();
    fields.len() >= 2
        && fields.first().is_some_and(|value| valid_canonical_number(value))
        && fields[1..].iter().all(|value| valid_token(value))
}

fn valid_relative_stage_path(path: &str, kind: CleanupStageKind) -> bool {
    let components = Path::new(path)
        .components()
        .map(|component| match component {
            Component::Normal(value) => value.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>();
    let Some(components) = components else {
        return false;
    };
    let Some(name) = components.last() else { return false };
    match kind {
        CleanupStageKind::Remove => {
            valid_simple_suffix(name, REMOVE_PREFIX)
                && match components.as_slice() {
                    [_] => true,
                    [parent, _] => valid_runtime_name(parent),
                    [parent, structural, _] => {
                        (valid_runtime_name(parent)
                            && matches!(*structural, "payload" | ".sytui-trash"))
                            || (valid_identity_stage_name(parent, OWNERLESS_PREFIX)
                                && *structural == "directory")
                    }
                    _ => false,
                }
        }
        CleanupStageKind::Ownerless => {
            components.len() == 1 && valid_identity_stage_name(name, OWNERLESS_PREFIX)
        }
        CleanupStageKind::OwnerBackup => {
            components.len() == 2
                && valid_quarantine_name(components[0])
                && valid_identity_stage_name(name, OWNER_BACKUP_PREFIX)
        }
        CleanupStageKind::TrashReceipt => {
            components.len() == 2
                && valid_quarantine_name(components[0])
                && valid_trash_stage_name(name)
        }
    }
}

fn valid_simple_suffix(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix).is_some_and(valid_token)
}

fn valid_identity_stage_name(name: &str, prefix: &str) -> bool {
    let Some(suffix) = name.strip_prefix(prefix) else {
        return false;
    };
    let fields = suffix.split('-').collect::<Vec<_>>();
    fields.len() == 3
        && valid_canonical_number(fields[0])
        && valid_canonical_number(fields[1])
        && valid_token(fields[2])
}

fn valid_trash_stage_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(TRASH_RECEIPT_STAGE_PREFIX) else {
        return false;
    };
    let fields = suffix.split('-').collect::<Vec<_>>();
    fields.len() == 4
        && valid_canonical_number(fields[0])
        && valid_canonical_number(fields[1])
        && valid_canonical_number(fields[2])
        && valid_token(fields[3])
}

fn valid_pid_sequence(value: &str) -> bool {
    let mut fields = value.split('-');
    fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_none()
}

fn valid_decimal(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn valid_token(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn valid_token_with_hyphen(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn valid_stage_source_name(value: &str) -> bool {
    value != "."
        && value != ".."
        && !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

fn valid_source_lock(value: &str) -> bool {
    if value == "none" {
        return true;
    }
    let mut fields = value.split(',');
    fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_none()
}

fn valid_canonical_number(value: &str) -> bool {
    const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    valid_decimal(value)
        && (value == "0" || !value.starts_with('0'))
        && value.parse::<u64>().is_ok_and(|number| number <= MAX_SAFE_INTEGER)
}

fn identity_from_stage_name(name: &str, prefix: &str) -> Result<(u64, u64), CleanupJournalOutcome> {
    let mut fields = name.strip_prefix(prefix).ok_or(CleanupJournalOutcome::Unknown)?.split('-');
    let device = fields
        .next()
        .filter(|value| valid_canonical_number(value))
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or(CleanupJournalOutcome::Unknown)?;
    let inode = fields
        .next()
        .filter(|value| valid_canonical_number(value))
        .and_then(|value| value.parse::<u64>().ok())
        .ok_or(CleanupJournalOutcome::Unknown)?;
    Ok((device, inode))
}

fn trash_identity_from_stage_name(name: &str) -> Result<(u64, u64), CleanupJournalOutcome> {
    identity_from_stage_name(name, TRASH_RECEIPT_STAGE_PREFIX)
}

fn validate_replace_target(
    root_fd: &OwnedFd,
    name: &str,
    uid: u32,
) -> Result<(), CleanupJournalOutcome> {
    match statat(root_fd, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat)
            if FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile
                && stat.st_uid == uid
                && stat.st_nlink == 1
                && stat.st_mode & 0o777 == 0o600 =>
        {
            Ok(())
        }
        Err(error) if error == Errno::NOENT => Ok(()),
        Ok(_) | Err(_) => Err(CleanupJournalOutcome::Unknown),
    }
}

fn payload_checksum(payload: &JournalPayload) -> Result<String, CleanupJournalOutcome> {
    let bytes = serde_json::to_vec(payload).map_err(|_| CleanupJournalOutcome::Unknown)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn journal_slot_name(slot: usize) -> String {
    format!("{JOURNAL_FILE_PREFIX}{slot}")
}

fn monotonic_ns() -> i128 {
    let value = clock_gettime(ClockId::Monotonic);
    i128::from(value.tv_sec) * 1_000_000_000 + i128::from(value.tv_nsec)
}

fn unique_name(prefix: &str) -> String {
    format!("{prefix}{}-{}", std::process::id(), TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed))
}

fn lock_header(root: RootIdentity) -> String {
    format!("{LOCK_HEADER}\nroot-dev={}\nroot-ino={}\nuid={}\n", root.device, root.inode, root.uid)
}

fn root_identity(stat: &rustix::fs::Stat) -> Option<RootIdentity> {
    let uid = geteuid().as_raw();
    #[cfg(target_os = "linux")]
    let device = stat.st_dev;
    #[cfg(target_os = "macos")]
    let device = u64::try_from(stat.st_dev).ok()?;
    let inode = stat.st_ino;
    (FileType::from_raw_mode(stat.st_mode) == FileType::Directory
        && stat.st_uid == uid
        && stat.st_mode & 0o777 == 0o700)
        .then_some(RootIdentity { device, inode, uid })
}

fn metadata_matches_root(metadata: &fs::Metadata, root: RootIdentity) -> bool {
    metadata.is_dir()
        && metadata.uid() == root.uid
        && metadata.mode() & 0o777 == 0o700
        && metadata.dev() == root.device
        && metadata.ino() == root.inode
}

fn valid_lock_stat(stat: &rustix::fs::Stat, uid: u32) -> bool {
    FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile
        && stat.st_uid == uid
        && stat.st_mode & 0o777 == 0o600
        && stat.st_nlink == 1
}

fn metadata_matches_stage(metadata: &fs::Metadata, stage: &LiveStage) -> bool {
    metadata.uid() == geteuid().as_raw()
        && metadata.dev() == stage.device
        && metadata.ino() == stage.inode
        && metadata.is_dir() == stage.directory
        && (metadata.is_dir() || metadata.is_file())
}

fn absolute_normal_path(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return None;
    }
    Some(path.to_path_buf())
}

fn read_descriptor(fd: &OwnedFd, limit: usize) -> std::io::Result<Vec<u8>> {
    let cloned = rustix::io::dup(fd).map_err(std::io::Error::from)?;
    let mut file = file_from_owned(cloned);
    file.seek(SeekFrom::Start(0))?;
    let mut bytes = Vec::new();
    file.take(limit as u64).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn file_from_owned(fd: OwnedFd) -> File {
    File::from(fd)
}

fn owned_from_file(file: File) -> OwnedFd {
    OwnedFd::from(file)
}

/// Create and attest the deterministic private root used by the Node binding.
///
/// # Errors
///
/// Returns `unknown` when the supported host cannot create and attest the fixed root.
pub fn ensure_private_runtime_journal_root() -> Result<PathBuf, CleanupJournalOutcome> {
    let root = private_runtime_journal_root()?;
    let mut builder = fs::DirBuilder::new();
    builder.mode(0o700);
    match builder.create(&root) {
        Ok(()) => {
            if let Some(parent) = root.parent() {
                let parent_fd = open(
                    parent,
                    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
                    Mode::empty(),
                )
                .map_err(|_| CleanupJournalOutcome::Unknown)?;
                fsync(&parent_fd).map_err(|_| CleanupJournalOutcome::Unknown)?;
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(CleanupJournalOutcome::Unknown),
    }
    let metadata = fs::symlink_metadata(&root).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let uid = geteuid().as_raw();
    if !metadata.is_dir() || metadata.uid() != uid || metadata.mode() & 0o7777 != 0o700 {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(root)
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        clippy::unwrap_used,
        reason = "focused filesystem contract tests require concise setup assertions"
    )]

    use std::fs;
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    static CASE: AtomicUsize = AtomicUsize::new(0);
    static TEST_MUTEX: Mutex<()> = Mutex::new(());

    struct Case {
        _guard: MutexGuard<'static, ()>,
        root: PathBuf,
    }

    impl Case {
        fn new(label: &str) -> Self {
            let guard = TEST_MUTEX.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            let root = std::env::temp_dir().join(format!(
                "sytui-cleanup-journal-{label}-{}-{}",
                std::process::id(),
                CASE.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).expect("create case root");
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))
                .expect("set case root mode");
            Self { _guard: guard, root }
        }

        fn remove_stage(&self, suffix: &str) -> PathBuf {
            let stage = self.root.join(format!("{REMOVE_PREFIX}{suffix}"));
            fs::create_dir(&stage).expect("create removal stage");
            let entry = stage.join("entry");
            fs::create_dir(&entry).expect("create removal entry");
            let identity = fs::metadata(&entry).expect("removal entry identity");
            fs::write(stage.join(REMOVE_RECORD), terminal_remove_record(&identity))
                .expect("write removal record");
            stage
        }
    }

    fn terminal_remove_record(identity: &fs::Metadata) -> String {
        format!(
            "{REMOVE_RECORD_HEADER}\nstate=moved\nowner-pid=1\nowner-start=test\nparent-dev=1\nparent-ino=1\nsource-name=source\nsource-dev={}\nsource-ino={}\nsource-owner=detached\nsource-lock=none\n",
            identity.dev(),
            identity.ino()
        )
    }

    impl Drop for Case {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn spawn_helper(mode: &str, root: &Path) -> (Child, BufReader<std::process::ChildStdout>) {
        let mut child = Command::new(std::env::current_exe().expect("current test executable"))
            .args(["--exact", "cleanup_journal::tests::subprocess_lock_helper", "--nocapture"])
            .env("SYTUI_CLEANUP_JOURNAL_HELPER", mode)
            .env("SYTUI_CLEANUP_JOURNAL_ROOT", root)
            .stdout(Stdio::piped())
            .spawn()
            .expect("spawn cleanup journal helper");
        let stdout = child.stdout.take().expect("helper stdout");
        (child, BufReader::new(stdout))
    }

    fn read_marker(reader: &mut impl BufRead, marker: &str) {
        let mut line = String::new();
        for _ in 0..16 {
            line.clear();
            let count = reader.read_line(&mut line).expect("read helper output");
            assert_ne!(count, 0, "helper exited before marker {marker}");
            if line.contains(marker) {
                return;
            }
        }
        panic!("helper did not emit marker {marker}");
    }

    #[test]
    #[expect(
        clippy::disallowed_methods,
        reason = "the subprocess fixture must publish synchronization markers"
    )]
    fn subprocess_lock_helper() {
        let Some(mode) = std::env::var_os("SYTUI_CLEANUP_JOURNAL_HELPER") else {
            return;
        };
        let root =
            PathBuf::from(std::env::var_os("SYTUI_CLEANUP_JOURNAL_ROOT").expect("helper root"));
        if mode == "try" {
            let outcome = begin_cleanup_journal(&root)
                .err()
                .map_or("acquired", CleanupJournalOutcome::as_str);
            println!("OUTCOME:{outcome}");
            return;
        }
        let transaction = begin_cleanup_journal(&root).expect("helper transaction");
        if mode == "exec" {
            println!("EXEC");
            std::io::stdout().flush().expect("flush exec marker");
            let error = Command::new("/bin/sleep").arg("2").exec();
            panic!("exec failed: {error}");
        }
        println!("HELD");
        std::io::stdout().flush().expect("flush held marker");
        std::thread::sleep(Duration::from_secs(30));
        drop(transaction);
    }

    #[test]
    fn same_process_transaction_is_nonblocking_and_reopens_after_drop() {
        let case = Case::new("same-process");
        let first = begin_cleanup_journal(&case.root).expect("open first transaction");
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Busy));
        drop(first);
        let reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
        assert_eq!(reopened.journal.generation, 1);
    }

    #[test]
    fn two_and_three_process_contention_releases_after_crash() {
        let case = Case::new("processes");
        let (mut holder, mut holder_output) = spawn_helper("hold", &case.root);
        read_marker(&mut holder_output, "HELD");
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Busy));
        let (mut contender, mut contender_output) = spawn_helper("try", &case.root);
        read_marker(&mut contender_output, "OUTCOME:busy");
        assert!(contender.wait().expect("wait contender").success());
        holder.kill().expect("crash lock holder");
        let _ = holder.wait().expect("wait crashed holder");
        let reopened = begin_cleanup_journal(&case.root).expect("lock released after crash");
        drop(reopened);
    }

    #[test]
    fn close_on_exec_prevents_child_lock_inheritance() {
        let case = Case::new("cloexec");
        let (mut child, mut output) = spawn_helper("exec", &case.root);
        read_marker(&mut output, "EXEC");
        let mut acquired = None;
        for _ in 0..100_000 {
            match begin_cleanup_journal(&case.root) {
                Ok(transaction) => {
                    acquired = Some(transaction);
                    break;
                }
                Err(CleanupJournalOutcome::Busy) => {
                    std::thread::yield_now();
                }
                Err(outcome) => panic!("unexpected exec contention outcome: {outcome:?}"),
            }
        }
        assert!(acquired.is_some(), "exec child inherited the cleanup lock");
        drop(acquired);
        assert!(child.wait().expect("wait exec child").success());
    }

    #[test]
    fn reserve_commit_and_finalize_are_durable() {
        let case = Case::new("lifecycle");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        assert_eq!(
            transaction.reserve(CleanupStageKind::Remove).outcome,
            CleanupJournalOutcome::Retained
        );
        let stage = case.remove_stage("lifecycle");
        let identity = fs::metadata(&stage).expect("stage metadata");
        assert_eq!(
            transaction.commit(CleanupStageKind::Remove, identity.dev(), identity.ino()).outcome,
            CleanupJournalOutcome::Retained
        );
        assert_eq!(
            transaction.finalize(identity.dev(), identity.ino()).outcome,
            CleanupJournalOutcome::Retained
        );
        fs::remove_dir(stage.join("entry")).expect("family finalizer removes entry");
        fs::remove_file(stage.join(REMOVE_RECORD)).expect("family finalizer removes record");
        fs::remove_dir(&stage).expect("family finalizer removes stage");
        assert_eq!(
            transaction.finalize(identity.dev(), identity.ino()).outcome,
            CleanupJournalOutcome::Disposed
        );
        assert!(!stage.exists());
        drop(transaction);
        let mut reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
        assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Disposed);
        assert_eq!(reopened.journal.live.len(), 0);
    }

    #[test]
    fn migrates_one_recognized_stage_per_durable_pass() {
        let case = Case::new("migration");
        let first = case.remove_stage("first");
        let second = case.remove_stage("second");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Budget);
        assert_eq!(transaction.journal.live.len(), 1);
        drop(transaction);
        fs::remove_dir_all(&first).expect("first family finalizer");
        fs::remove_dir_all(&second).expect("second family finalizer");
        for _ in 0..4 {
            let mut pass = begin_cleanup_journal(&case.root).expect("resume transaction");
            let outcome = pass.reconcile().outcome;
            drop(pass);
            if outcome == CleanupJournalOutcome::Disposed {
                break;
            }
        }
        assert!(!first.exists());
        assert!(!second.exists());
    }

    #[test]
    fn rejects_malformed_or_foreign_entries_without_mutation() {
        let case = Case::new("foreign");
        let malformed = case.root.join(format!("{REMOVE_PREFIX}bad-name"));
        fs::create_dir(&malformed).expect("create malformed stage");
        fs::write(case.root.join("foreign"), b"preserve").expect("write foreign entry");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
        assert!(malformed.exists());
        assert!(case.root.join("foreign").exists());
    }

    #[test]
    fn leaves_stage_shaped_content_outside_exact_legacy_locations_untouched() {
        let case = Case::new("nested-malicious");
        let nested = case
            .root
            .join("sytui-node-worker-2000000000-runtime")
            .join("payload")
            .join("user")
            .join(format!("{REMOVE_PREFIX}malicious"));
        fs::create_dir_all(&nested).expect("create nested stage-shaped content");
        fs::write(nested.join("marker"), b"preserve").expect("write nested marker");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Disposed);
        assert_eq!(fs::read(nested.join("marker")).expect("read nested marker"), b"preserve");
    }

    #[test]
    fn rejects_symlinked_stage_entries_without_following_them() {
        let case = Case::new("symlink-stage");
        let target = case.root.join("target");
        fs::create_dir(&target).expect("create symlink target");
        let target_identity = fs::metadata(&target).expect("target identity");
        let stage = case.root.join(format!("{REMOVE_PREFIX}symlink"));
        fs::create_dir(&stage).expect("create symlink stage");
        symlink(&target, stage.join("entry")).expect("create staged symlink");
        fs::write(stage.join(REMOVE_RECORD), terminal_remove_record(&target_identity))
            .expect("write symlink record");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
        assert!(
            stage
                .join("entry")
                .symlink_metadata()
                .expect("symlink metadata")
                .file_type()
                .is_symlink()
        );
        assert!(target.exists());
    }

    #[test]
    fn rejects_malformed_temporary_and_unterminated_records() {
        let malformed = Case::new("malformed-temp");
        let stage = malformed.remove_stage("temporary");
        fs::write(stage.join(format!("{REMOVE_RECORD_TEMP_PREFIX}bad")), b"residue")
            .expect("write malformed temporary");
        let mut transaction = begin_cleanup_journal(&malformed.root).expect("open transaction");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
        drop(transaction);
        drop(malformed);

        let unterminated = Case::new("unterminated-record");
        let stage = unterminated.remove_stage("unterminated");
        let record = fs::read_to_string(stage.join(REMOVE_RECORD)).expect("read record");
        fs::write(stage.join(REMOVE_RECORD), record.trim_end()).expect("truncate record newline");
        let mut transaction =
            begin_cleanup_journal(&unterminated.root).expect("open unterminated transaction");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
    }

    #[test]
    fn resumes_nested_ownerless_removal_before_finalizing_its_container() {
        let case = Case::new("ownerless-crash");
        let source = case.root.join("source");
        fs::create_dir(&source).expect("create ownerless source");
        let source_identity = fs::metadata(&source).expect("ownerless source identity");
        let ownerless = case.root.join(format!(
            "{OWNERLESS_PREFIX}{}-{}-crash",
            source_identity.dev(),
            source_identity.ino()
        ));
        let mut ownerless_transaction =
            begin_cleanup_journal(&case.root).expect("open ownerless transaction");
        assert_eq!(
            ownerless_transaction.reserve(CleanupStageKind::Ownerless).outcome,
            CleanupJournalOutcome::Retained
        );
        fs::create_dir(&ownerless).expect("create ownerless stage");
        fs::rename(&source, ownerless.join("directory")).expect("stage ownerless directory");
        let ownerless_identity = fs::metadata(&ownerless).expect("ownerless stage identity");
        assert_eq!(
            ownerless_transaction
                .commit(
                    CleanupStageKind::Ownerless,
                    ownerless_identity.dev(),
                    ownerless_identity.ino(),
                )
                .outcome,
            CleanupJournalOutcome::Retained
        );
        drop(ownerless_transaction);

        let mut removal_transaction =
            begin_cleanup_journal(&case.root).expect("open nested removal transaction");
        assert_eq!(
            removal_transaction.reserve(CleanupStageKind::Remove).outcome,
            CleanupJournalOutcome::Retained
        );
        let nested = ownerless.join("directory").join(format!("{REMOVE_PREFIX}nested"));
        fs::create_dir(&nested).expect("create nested removal stage");
        let nested_entry = nested.join("entry");
        fs::create_dir(&nested_entry).expect("create nested removal entry");
        let nested_source = fs::metadata(&nested_entry).expect("nested source identity");
        fs::write(nested.join(REMOVE_RECORD), terminal_remove_record(&nested_source))
            .expect("write nested removal record");
        let nested_identity = fs::metadata(&nested).expect("nested stage identity");
        assert_eq!(
            removal_transaction
                .commit(CleanupStageKind::Remove, nested_identity.dev(), nested_identity.ino(),)
                .outcome,
            CleanupJournalOutcome::Retained
        );
        drop(removal_transaction);

        let mut resumed = begin_cleanup_journal(&case.root).expect("resume crashed transaction");
        assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Retained);
        assert_eq!(
            resumed.journal.cursor,
            Some(CleanupCursor { device: nested_identity.dev(), inode: nested_identity.ino() })
        );
        fs::remove_dir(&nested_entry).expect("finalize nested entry");
        fs::remove_file(nested.join(REMOVE_RECORD)).expect("finalize nested record");
        fs::remove_dir(&nested).expect("finalize nested stage");
        assert_eq!(
            resumed.finalize(nested_identity.dev(), nested_identity.ino()).outcome,
            CleanupJournalOutcome::Disposed
        );
        fs::remove_dir(ownerless.join("directory")).expect("finalize ownerless payload");
        fs::remove_dir(&ownerless).expect("finalize ownerless container");
        assert_eq!(
            resumed.finalize(ownerless_identity.dev(), ownerless_identity.ino()).outcome,
            CleanupJournalOutcome::Disposed
        );
    }

    #[test]
    fn resumes_a_journal_larger_than_one_operation_budget() {
        let case = Case::new("budget");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        transaction.journal.live = (0..(MAX_CLEANUP_OPERATIONS + 32))
            .map(|index| LiveStage {
                kind: CleanupStageKind::Remove,
                relative_path: format!("{REMOVE_PREFIX}missing{index}"),
                device: index as u64 + 1,
                inode: index as u64 + 1,
                directory: true,
            })
            .collect();
        transaction.publish().expect("publish oversized journal");
        drop(transaction);
        let mut outcome = CleanupJournalOutcome::Budget;
        for _ in 0..4 {
            let mut resumed = begin_cleanup_journal(&case.root).expect("resume transaction");
            outcome = resumed.reconcile().outcome;
            drop(resumed);
            if outcome == CleanupJournalOutcome::Disposed {
                break;
            }
        }
        assert_eq!(outcome, CleanupJournalOutcome::Disposed);
    }

    #[test]
    fn rejects_any_existing_corrupt_generation() {
        let case = Case::new("corruption");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        transaction.journal.reserved.push(CleanupStageKind::Remove);
        transaction.publish().expect("publish second generation");
        let newest = transaction.journal.generation;
        drop(transaction);
        fs::write(case.root.join(journal_slot_name((newest % 2) as usize)), b"corrupt\n")
            .expect("corrupt newest slot");
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    }

    #[test]
    fn accepts_a_new_dual_slot_bootstrap_on_reopen() {
        let case = Case::new("dual-slot-bootstrap");
        let transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
        assert!(case.root.join(journal_slot_name(0)).exists());
        assert!(case.root.join(journal_slot_name(1)).exists());
        drop(transaction);
        let reopened = begin_cleanup_journal(&case.root).expect("reopen dual-slot bootstrap");
        assert_eq!(reopened.journal.generation, 1);
    }

    #[test]
    fn rejects_either_missing_slot_after_second_generation() {
        for slot in 0..JOURNAL_SLOT_COUNT {
            let case = Case::new(&format!("missing-slot-after-second-{slot}"));
            let mut transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
            transaction.publish().expect("publish second generation");
            assert_eq!(transaction.journal.generation, 2);
            drop(transaction);

            fs::remove_file(case.root.join(journal_slot_name(slot))).expect("remove journal slot");
            assert_eq!(
                begin_cleanup_journal(&case.root).err(),
                Some(CleanupJournalOutcome::Unknown)
            );
        }
    }

    #[test]
    fn rejects_a_legacy_sole_generation_one_slot() {
        let case = Case::new("legacy-sole-generation-one");
        let transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
        drop(transaction);
        fs::remove_file(case.root.join(journal_slot_name(0))).expect("remove bootstrap slot");
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    }

    #[test]
    fn rejects_newer_schema_and_root_mismatch() {
        let case = Case::new("schema");
        let transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        let mut newer = transaction.journal.clone();
        newer.version = JOURNAL_VERSION + 1;
        let envelope = JournalEnvelope {
            checksum: payload_checksum(&newer).expect("checksum newer journal"),
            payload: newer,
        };
        let newer_path = case.root.join(journal_slot_name(0));
        fs::write(&newer_path, serde_json::to_vec(&envelope).expect("serialize newer journal"))
            .expect("write newer journal");
        fs::set_permissions(&newer_path, fs::Permissions::from_mode(0o600))
            .expect("set newer journal mode");
        drop(transaction);
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    }

    #[test]
    fn enforces_checked_reserved_and_live_capacity() {
        let case = Case::new("capacity");
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        transaction.journal.reserved = vec![CleanupStageKind::Remove; MAX_STAGE_TRANSACTIONS - 1];
        assert_eq!(validate_journal(&transaction.journal), Ok(()));
        transaction.journal.reserved.push(CleanupStageKind::Ownerless);
        assert_eq!(validate_journal(&transaction.journal), Ok(()));
        transaction.journal.reserved.push(CleanupStageKind::OwnerBackup);
        assert_eq!(validate_journal(&transaction.journal), Err(SlotProblem::Cap));
    }

    #[test]
    fn lock_and_journal_files_have_fixed_private_modes() {
        let case = Case::new("modes");
        let transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        let lock = fs::symlink_metadata(case.root.join(LOCK_FILE)).expect("lock metadata");
        let slot =
            fs::symlink_metadata(case.root.join(journal_slot_name(1))).expect("journal metadata");
        assert_eq!(lock.mode() & 0o777, 0o600);
        assert_eq!(lock.nlink(), 1);
        assert_eq!(slot.mode() & 0o777, 0o600);
        assert_eq!(slot.nlink(), 1);
        assert_eq!(lock.uid(), geteuid().as_raw());
        drop(transaction);
    }

    #[test]
    fn recovers_bounded_bootstrap_temps_only_after_lock_acquisition() {
        let case = Case::new("bootstrap-temp");
        let temporary = case.root.join(format!("{LOCK_TEMP_PREFIX}999-1"));
        fs::write(&temporary, b"interrupted bootstrap").expect("write bootstrap temp");
        fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
            .expect("set bootstrap temp mode");
        let mut transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
        assert!(temporary.exists(), "begin must not mutate residue before reconcile");
        assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Disposed);
        assert!(!temporary.exists());
    }

    #[test]
    fn never_reinitializes_an_existing_lock_after_both_slots_disappear() {
        let case = Case::new("missing-slots");
        let transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
        drop(transaction);
        for slot in 0..JOURNAL_SLOT_COUNT {
            let path = case.root.join(journal_slot_name(slot));
            if path.exists() {
                fs::remove_file(path).expect("remove journal slot");
            }
        }
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    }
}
