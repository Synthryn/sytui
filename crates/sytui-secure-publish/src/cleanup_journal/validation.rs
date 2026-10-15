#[cfg(test)]
use std::cell::RefCell;
use std::collections::HashSet;
use std::fs;
use std::os::fd::OwnedFd;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

use rustix::fs::{AtFlags, FileType, Mode, OFlags, fstat, open, statat};
use rustix::io::Errno;
use rustix::process::geteuid;

use super::model::{
    CleanupBudget, CleanupJournalOutcome, CleanupStageKind, JOURNAL_TEMP_PREFIX, JournalPayload,
    LOCK_TEMP_PREFIX, LiveStage, MAX_STAGE_TRANSACTIONS, OWNER_BACKUP_FILE, OWNER_BACKUP_PREFIX,
    OWNER_FILE, OWNERLESS_PREFIX, QUARANTINE_PREFIX, REMOVE_PREFIX, REMOVE_RECORD,
    REMOVE_RECORD_HEADER, REMOVE_RECORD_TEMP_PREFIX, RUNTIME_PREFIX, RootIdentity, SlotProblem,
    TRASH_RECEIPT_FILE, TRASH_RECEIPT_HEADER, TRASH_RECEIPT_STAGE_PREFIX,
};
use super::persistence::read_descriptor;

#[cfg(test)]
thread_local! {
    static AFTER_FILE_STAT: RefCell<Option<Box<dyn FnOnce()>>> = const { RefCell::new(None) };
}

#[cfg(test)]
pub(super) fn after_file_stat_for_test(action: impl FnOnce() + 'static) {
    AFTER_FILE_STAT.with(|hook| hook.replace(Some(Box::new(action))));
}

#[cfg(test)]
fn run_after_file_stat_hook() {
    let action = AFTER_FILE_STAT.with(|hook| hook.borrow_mut().take());
    if let Some(action) = action {
        action();
    }
}

fn read_regular_file(
    path: &Path,
    expected: &fs::Metadata,
    max_size: u64,
) -> Result<Vec<u8>, CleanupJournalOutcome> {
    #[cfg(test)]
    run_after_file_stat_hook();

    let fd = open(
        path,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .map_err(|_| CleanupJournalOutcome::Unknown)?;
    let stat = fstat(&fd).map_err(|_| CleanupJournalOutcome::Unknown)?;
    #[cfg(target_os = "linux")]
    let device = stat.st_dev;
    #[cfg(target_os = "macos")]
    let device = u64::try_from(stat.st_dev).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let identity = (device, stat.st_ino);
    let size = u64::try_from(stat.st_size).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
        || identity != (expected.dev(), expected.ino())
        || size != expected.len()
        || size > max_size
    {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let limit = usize::try_from(size).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let bytes = read_descriptor(&fd, limit.saturating_add(1))
        .map_err(|_| CleanupJournalOutcome::Unknown)?;
    if bytes.len() != limit {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(bytes)
}

pub(super) fn validate_journal(journal: &JournalPayload) -> Result<(), SlotProblem> {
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

pub(super) fn validate_stage_contents(
    path: &Path,
    stage: &LiveStage,
    budget: &CleanupBudget,
) -> Result<(), CleanupJournalOutcome> {
    budget.check_time()?;
    match stage.kind {
        CleanupStageKind::Remove => validate_remove_stage(path, budget),
        CleanupStageKind::Ownerless => validate_ownerless_stage(path, budget),
        CleanupStageKind::OwnerBackup => validate_owner_backup_stage(path),
        CleanupStageKind::TrashReceipt => validate_trash_receipt_stage(path),
    }
}

pub(super) fn validate_remove_stage(
    path: &Path,
    budget: &CleanupBudget,
) -> Result<(), CleanupJournalOutcome> {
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
            let bytes = read_regular_file(&entry.path(), &metadata, 1_024)?;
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

pub(super) fn parse_remove_record(bytes: &[u8]) -> Result<(u64, u64), CleanupJournalOutcome> {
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

pub(super) fn validate_ownerless_stage(
    path: &Path,
    budget: &CleanupBudget,
) -> Result<(), CleanupJournalOutcome> {
    if !path.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let name =
        path.file_name().and_then(|name| name.to_str()).ok_or(CleanupJournalOutcome::Unknown)?;
    let expected = identity_from_stage_name(name, OWNERLESS_PREFIX)?;
    let mut seen = false;
    for entry in fs::read_dir(path).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let metadata =
            fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
        if !metadata.is_dir() {
            return Err(CleanupJournalOutcome::Unknown);
        }
        if entry.file_name() == "directory" {
            if (metadata.dev(), metadata.ino()) != expected {
                return Err(CleanupJournalOutcome::Conflict);
            }
            seen = true;
        } else if entry
            .file_name()
            .to_str()
            .is_some_and(|name| valid_simple_suffix(name, REMOVE_PREFIX))
        {
            match validate_remove_stage(&entry.path(), budget) {
                Ok(()) | Err(CleanupJournalOutcome::Retained) => {}
                Err(outcome) => return Err(outcome),
            }
        } else {
            return Err(CleanupJournalOutcome::Unknown);
        }
    }
    if seen { Ok(()) } else { Err(CleanupJournalOutcome::Retained) }
}

pub(super) fn validate_owner_backup_stage(path: &Path) -> Result<(), CleanupJournalOutcome> {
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
            return Err(CleanupJournalOutcome::Conflict);
        }
        if (metadata.dev(), metadata.ino()) != expected {
            return Err(CleanupJournalOutcome::Conflict);
        }
        seen = true;
    }
    if seen { Ok(()) } else { Err(CleanupJournalOutcome::Retained) }
}

pub(super) fn validate_trash_receipt_stage(path: &Path) -> Result<(), CleanupJournalOutcome> {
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

pub(super) fn validate_receipt_file(path: &Path) -> Result<(), CleanupJournalOutcome> {
    let metadata = fs::symlink_metadata(path).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if !metadata.is_file() || metadata.len() >= 256 {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let bytes = read_regular_file(path, &metadata, 255)?;
    if bytes.is_empty() {
        return Ok(());
    }
    if !bytes.starts_with(format!("{TRASH_RECEIPT_HEADER}\n").as_bytes()) {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(())
}

pub(super) fn root_stage_kind(
    name: &str,
) -> Result<Option<CleanupStageKind>, CleanupJournalOutcome> {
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

pub(super) fn nested_stage_kind(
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

pub(super) fn valid_protocol_temp_name(name: &str) -> bool {
    let suffix =
        name.strip_prefix(LOCK_TEMP_PREFIX).or_else(|| name.strip_prefix(JOURNAL_TEMP_PREFIX));
    suffix.is_some_and(valid_pid_sequence)
}

pub(super) fn valid_runtime_name(name: &str) -> bool {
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

pub(super) fn valid_quarantine_name(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix(QUARANTINE_PREFIX) else {
        return false;
    };
    let fields = suffix.split('-').collect::<Vec<_>>();
    fields.len() >= 2
        && fields.first().is_some_and(|value| valid_canonical_number(value))
        && fields[1..].iter().all(|value| valid_token(value))
}

pub(super) fn valid_relative_stage_path(path: &str, kind: CleanupStageKind) -> bool {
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
                    [parent, _] => {
                        valid_runtime_name(parent)
                            || valid_identity_stage_name(parent, OWNERLESS_PREFIX)
                    }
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

pub(super) fn valid_simple_suffix(name: &str, prefix: &str) -> bool {
    name.strip_prefix(prefix).is_some_and(valid_token)
}

pub(super) fn valid_identity_stage_name(name: &str, prefix: &str) -> bool {
    let Some(suffix) = name.strip_prefix(prefix) else {
        return false;
    };
    let fields = suffix.split('-').collect::<Vec<_>>();
    fields.len() == 3
        && valid_canonical_number(fields[0])
        && valid_canonical_number(fields[1])
        && valid_token(fields[2])
}

pub(super) fn valid_trash_stage_name(name: &str) -> bool {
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

pub(super) fn valid_pid_sequence(value: &str) -> bool {
    let mut fields = value.split('-');
    fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_none()
}

pub(super) fn valid_decimal(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

pub(super) fn valid_token(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub(super) fn valid_token_with_hyphen(value: &str) -> bool {
    !value.is_empty()
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

pub(super) fn valid_stage_source_name(value: &str) -> bool {
    value != "."
        && value != ".."
        && !value.is_empty()
        && value.len() <= 255
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

pub(super) fn valid_source_lock(value: &str) -> bool {
    if value == "none" {
        return true;
    }
    let mut fields = value.split(',');
    fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_some_and(valid_canonical_number)
        && fields.next().is_none()
}

pub(super) fn valid_canonical_number(value: &str) -> bool {
    const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
    valid_decimal(value)
        && (value == "0" || !value.starts_with('0'))
        && value.parse::<u64>().is_ok_and(|number| number <= MAX_SAFE_INTEGER)
}

pub(super) fn identity_from_stage_name(
    name: &str,
    prefix: &str,
) -> Result<(u64, u64), CleanupJournalOutcome> {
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

pub(super) fn trash_identity_from_stage_name(
    name: &str,
) -> Result<(u64, u64), CleanupJournalOutcome> {
    identity_from_stage_name(name, TRASH_RECEIPT_STAGE_PREFIX)
}

pub(super) fn validate_replace_target(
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

pub(super) fn root_identity(stat: &rustix::fs::Stat) -> Option<RootIdentity> {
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

pub(super) fn metadata_matches_root(metadata: &fs::Metadata, root: RootIdentity) -> bool {
    metadata.is_dir()
        && metadata.uid() == root.uid
        && metadata.mode() & 0o777 == 0o700
        && metadata.dev() == root.device
        && metadata.ino() == root.inode
}

pub(super) fn valid_lock_stat(stat: &rustix::fs::Stat, uid: u32) -> bool {
    FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile
        && stat.st_uid == uid
        && stat.st_mode & 0o777 == 0o600
        && stat.st_nlink == 1
}

pub(super) fn metadata_matches_stage(metadata: &fs::Metadata, stage: &LiveStage) -> bool {
    metadata.uid() == geteuid().as_raw()
        && metadata.dev() == stage.device
        && metadata.ino() == stage.inode
        && metadata.is_dir() == stage.directory
        && (metadata.is_dir() || metadata.is_file())
}

pub(super) fn absolute_normal_path(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return None;
    }
    Some(path.to_path_buf())
}
