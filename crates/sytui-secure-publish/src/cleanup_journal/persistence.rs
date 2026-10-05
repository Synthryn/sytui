#[cfg(test)]
use std::cell::Cell;
#[cfg(test)]
use std::cell::RefCell;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt};
use std::path::{Path, PathBuf};
use std::sync::TryLockError;
use std::sync::atomic::Ordering;

use rustix::fs::{
    AtFlags, FileType, FlockOperation, Mode, OFlags, RenameFlags, flock, fstat, fsync, open,
    openat, renameat_with, statat, unlinkat,
};
use rustix::io::{Errno, FdFlags, fcntl_getfd};
use rustix::process::geteuid;

use super::encoding::{journal_slot_name, lock_header, payload_checksum, preservation_checksum};
use super::model::{
    BeginError, CleanupJournalOutcome, CleanupJournalResult, CleanupJournalTransaction,
    JOURNAL_MAX_BYTES, JOURNAL_SCHEMA, JOURNAL_SLOT_COUNT, JOURNAL_TEMP_PREFIX, JOURNAL_VERSION,
    JournalEnvelope, JournalPayload, LOCK_FILE, LOCK_TEMP_PREFIX, PROCESS_MUTEX, ROOT_PREFIX,
    RootIdentity, SlotProblem, TEMP_SEQUENCE,
};
use super::validation::{
    absolute_normal_path, metadata_matches_root, root_identity, valid_lock_stat, validate_journal,
    validate_replace_target,
};

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum JournalIoFailurePoint {
    TemporaryOpen,
    Write,
    FileSync,
    Rename,
    PublishRootSync,
    BeginRootSync,
    CleanupScan,
    TemporaryCleanupAfterCheck,
}

#[cfg(test)]
type JournalIoHook = (JournalIoFailurePoint, Box<dyn FnOnce()>);

#[cfg(test)]
thread_local! {
    static JOURNAL_IO_FAILURE: Cell<Option<JournalIoFailurePoint>> = const { Cell::new(None) };
    static JOURNAL_IO_HOOK: RefCell<Option<JournalIoHook>> = const { RefCell::new(None) };
}

#[cfg(test)]
pub(super) fn fail_next_journal_io_at(point: JournalIoFailurePoint) {
    JOURNAL_IO_FAILURE.with(|failure| failure.set(Some(point)));
}

#[cfg(test)]
pub(super) fn clear_journal_io_failure() {
    JOURNAL_IO_FAILURE.with(|failure| failure.set(None));
    JOURNAL_IO_HOOK.with(|hook| hook.replace(None));
}

#[cfg(test)]
pub(super) fn journal_io_hook_at(point: JournalIoFailurePoint, action: impl FnOnce() + 'static) {
    JOURNAL_IO_HOOK.with(|hook| hook.replace(Some((point, Box::new(action)))));
}

#[cfg(test)]
pub(super) fn run_journal_io_hook(point: JournalIoFailurePoint) {
    let action = JOURNAL_IO_HOOK.with(|hook| {
        let mut hook = hook.borrow_mut();
        if hook.as_ref().is_some_and(|(hook_point, _)| *hook_point == point) {
            hook.take().map(|(_, action)| action)
        } else {
            None
        }
    });
    if let Some(action) = action {
        action();
    }
}

#[cfg(test)]
fn fail_journal_io_at(point: JournalIoFailurePoint) -> bool {
    JOURNAL_IO_FAILURE.with(|failure| {
        if failure.get() == Some(point) {
            failure.set(None);
            true
        } else {
            false
        }
    })
}

impl CleanupJournalTransaction {
    pub(super) fn publish(&mut self) -> Result<(), CleanupJournalOutcome> {
        if self.invalidated {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let result = (|| {
            self.validate_authority()?;
            self.journal.generation =
                self.journal.generation.checked_add(1).ok_or(CleanupJournalOutcome::Conflict)?;
            self.publish_current()
        })();
        if result.is_err() {
            self.invalidated = true;
        }
        result
    }

    pub(super) fn publish_bootstrap(&mut self) -> Result<(), CleanupJournalOutcome> {
        if self.journal.generation != 0 {
            return Err(CleanupJournalOutcome::Conflict);
        }
        self.validate_authority()?;
        self.publish_current()?;
        self.publish()
    }

    pub(super) fn publish_current(&self) -> Result<(), CleanupJournalOutcome> {
        if self.invalidated {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let slot = usize::try_from(self.journal.generation % JOURNAL_SLOT_COUNT as u64)
            .map_err(|_| CleanupJournalOutcome::Conflict)?;
        let envelope = JournalEnvelope {
            payload: self.journal.clone(),
            checksum: payload_checksum(&self.journal)?,
            preservation_checksum: preservation_checksum(&self.journal)?,
        };
        let mut bytes =
            serde_json::to_vec(&envelope).map_err(|_| CleanupJournalOutcome::Unknown)?;
        bytes.push(b'\n');
        if bytes.len() as u64 > JOURNAL_MAX_BYTES {
            return Err(CleanupJournalOutcome::Cap);
        }
        let temporary = unique_name(JOURNAL_TEMP_PREFIX);
        let slot_name = journal_slot_name(slot);
        #[cfg(test)]
        if fail_journal_io_at(JournalIoFailurePoint::TemporaryOpen) {
            return Err(CleanupJournalOutcome::Unknown);
        }
        let fd = openat(
            &self.root_fd,
            temporary.as_str(),
            OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::RUSR | Mode::WUSR,
        )
        .map_err(|_| CleanupJournalOutcome::Unknown)?;
        let mut file = file_from_owned(fd);
        (|| {
            #[cfg(test)]
            if fail_journal_io_at(JournalIoFailurePoint::Write) {
                return Err(CleanupJournalOutcome::Unknown);
            }
            file.write_all(&bytes).map_err(|_| CleanupJournalOutcome::Unknown)?;
            #[cfg(test)]
            if fail_journal_io_at(JournalIoFailurePoint::FileSync) {
                return Err(CleanupJournalOutcome::Unknown);
            }
            file.sync_all().map_err(|_| CleanupJournalOutcome::Unknown)?;
            validate_replace_target(&self.root_fd, &slot_name, self.root_identity.uid)?;
            #[cfg(test)]
            if fail_journal_io_at(JournalIoFailurePoint::Rename) {
                return Err(CleanupJournalOutcome::Unknown);
            }
            #[cfg(test)]
            run_journal_io_hook(JournalIoFailurePoint::Rename);
            renameat_with(
                &self.root_fd,
                temporary.as_str(),
                &self.root_fd,
                &slot_name,
                RenameFlags::empty(),
            )
            .map_err(|_| CleanupJournalOutcome::Unknown)?;
            #[cfg(test)]
            if fail_journal_io_at(JournalIoFailurePoint::PublishRootSync) {
                return Err(CleanupJournalOutcome::Unknown);
            }
            fsync(&self.root_fd).map_err(|_| CleanupJournalOutcome::Unknown)?;
            self.validate_authority()
        })()
    }

    pub(super) fn validate_authority(&self) -> Result<(), CleanupJournalOutcome> {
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

    pub(super) fn result(&self, outcome: CleanupJournalOutcome) -> CleanupJournalResult {
        CleanupJournalResult {
            outcome: if self.invalidated { CleanupJournalOutcome::Unknown } else { outcome },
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
pub(super) fn begin_cleanup_journal_posix(
    root: &Path,
) -> Result<CleanupJournalTransaction, BeginError> {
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
    #[cfg(test)]
    if fail_journal_io_at(JournalIoFailurePoint::BeginRootSync) {
        return Err(BeginError::Outcome(CleanupJournalOutcome::Unknown));
    }
    fsync(&root_fd).map_err(|_| BeginError::Outcome(CleanupJournalOutcome::Unknown))?;
    let journal = load_journal(&root_fd, root_identity, lock_created)?;
    let mut transaction = CleanupJournalTransaction {
        _process_guard: process_guard,
        root_path,
        root_fd,
        lock_fd,
        root_identity,
        journal,
        invalidated: false,
    };
    if lock_created {
        transaction.publish_bootstrap().map_err(BeginError::Outcome)?;
    }
    Ok(transaction)
}

pub(super) fn open_or_bootstrap_lock(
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

pub(super) fn open_lock(root_fd: &OwnedFd, root: RootIdentity) -> Result<OwnedFd, BeginError> {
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

pub(super) fn validate_lock_descriptor(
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

pub(super) fn load_journal(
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

pub(super) fn read_slot(
    root_fd: &OwnedFd,
    slot: usize,
    root: RootIdentity,
) -> Result<JournalPayload, SlotProblem> {
    let name = journal_slot_name(slot);
    let fd = match openat(
        root_fd,
        name.as_str(),
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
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
    let preservation_checksum =
        preservation_checksum(&envelope.payload).map_err(|_| SlotProblem::Corrupt)?;
    if checksum != envelope.checksum || preservation_checksum != envelope.preservation_checksum {
        return Err(SlotProblem::Corrupt);
    }
    validate_journal(&envelope.payload)?;
    Ok(envelope.payload)
}

pub(super) fn unique_name(prefix: &str) -> String {
    format!("{prefix}{}-{}", std::process::id(), TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed))
}

pub(super) fn read_descriptor(fd: &OwnedFd, limit: usize) -> std::io::Result<Vec<u8>> {
    let cloned = duplicate_read_descriptor(fd)?;
    let mut file = file_from_owned(cloned);
    file.seek(SeekFrom::Start(0))?;
    let mut bytes = Vec::new();
    file.take(limit as u64).read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub(super) fn duplicate_read_descriptor(fd: &OwnedFd) -> std::io::Result<OwnedFd> {
    rustix::io::fcntl_dupfd_cloexec(fd, 0).map_err(std::io::Error::from)
}

pub(super) fn file_from_owned(fd: OwnedFd) -> File {
    File::from(fd)
}

pub(super) fn owned_from_file(file: File) -> OwnedFd {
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
