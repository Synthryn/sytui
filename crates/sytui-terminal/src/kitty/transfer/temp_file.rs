//! Temporary files for Kitty `t=t` transmission.
//!
//! The terminal reads the named file and then deletes it, but only when the
//! path lies in a temporary directory and contains `tty-graphics-protocol`
//! (Kitty graphics protocol, "temporary file medium"). The producer writes raw
//! RGBA once with safe `std::fs`, then tracks the path: [`KittyTempFile`]
//! removes it on drop, which is a no-op once the terminal consumed it, and
//! [`KittyTempFileLedger`] keeps a bounded set of unread files alive until the
//! terminal has had time to open them.

use core::fmt;
use std::{
    collections::VecDeque,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

/// Most files whose consumption is still awaited; further images travel in band.
pub const MAX_PENDING_KITTY_TEMP_FILES: usize = 128;

/// Substring Kitty requires in every `t=t` path.
const REQUIRED_NAME_MARKER: &str = "tty-graphics-protocol";
static NEXT_FILE: AtomicU64 = AtomicU64::new(0);

/// Why a temporary file could not be created.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum KittyTempFileError {
    /// An empty payload cannot back a file.
    Empty,
    /// The path is not valid UTF-8, so it cannot be sent as the command payload.
    NonUtf8Path,
    /// The file could not be created or written.
    Io {
        /// Failing step.
        stage: &'static str,
        /// Operating-system error class.
        kind: std::io::ErrorKind,
    },
}

impl fmt::Display for KittyTempFileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("temporary-file payload must not be empty"),
            Self::NonUtf8Path => f.write_str("temporary-file path is not valid UTF-8"),
            Self::Io { stage, kind } => write!(f, "temporary file {stage} failed: {kind}"),
        }
    }
}

impl std::error::Error for KittyTempFileError {}

/// A uniquely named temporary file holding one image payload.
///
/// Dropping removes the file; removing a file the terminal already consumed is
/// harmless.
#[derive(Debug)]
pub struct KittyTempFile {
    path: PathBuf,
    len: usize,
}

impl KittyTempFile {
    /// Create a file containing exactly `bytes` in the system temporary directory.
    ///
    /// # Errors
    ///
    /// Returns [`KittyTempFileError`] when the file cannot be created or written.
    pub fn create(bytes: &[u8]) -> Result<Self, KittyTempFileError> {
        Self::create_in(&std::env::temp_dir(), bytes)
    }

    /// Create a file containing exactly `bytes` inside `directory`.
    ///
    /// The file is created exclusively with owner-only permissions. A name taken
    /// by a leftover of a crashed process with a recycled pid is skipped.
    ///
    /// # Errors
    ///
    /// Returns [`KittyTempFileError`] when the file cannot be created or written.
    pub fn create_in(directory: &Path, bytes: &[u8]) -> Result<Self, KittyTempFileError> {
        if bytes.is_empty() {
            return Err(KittyTempFileError::Empty);
        }
        let mut last = std::io::ErrorKind::AlreadyExists;
        for _ in 0..8 {
            let counter = NEXT_FILE.fetch_add(1, Ordering::Relaxed);
            let path = directory
                .join(format!("{REQUIRED_NAME_MARKER}-sytui-{}-{counter}", std::process::id()));
            if path.to_str().is_none() {
                return Err(KittyTempFileError::NonUtf8Path);
            }
            let mut options = OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let mut file = match options.open(&path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    last = error.kind();
                    continue;
                }
                Err(error) => {
                    return Err(KittyTempFileError::Io { stage: "create", kind: error.kind() });
                }
            };
            if let Err(error) = file.write_all(bytes).and_then(|()| file.flush()) {
                drop(file);
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
                )]
                let _ = fs::remove_file(&path);
                return Err(KittyTempFileError::Io { stage: "write", kind: error.kind() });
            }
            return Ok(Self { path, len: bytes.len() });
        }
        Err(KittyTempFileError::Io { stage: "create", kind: last })
    }

    /// Return the path sent as the base64 payload.
    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Return the UTF-8 path bytes (validated at creation).
    #[must_use]
    pub fn path_bytes(&self) -> &[u8] {
        self.path.to_str().map_or(&[], str::as_bytes)
    }

    /// Return the payload length in bytes.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Return whether the payload is empty (never true for a created file).
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Return whether the file still exists, so the terminal has not consumed it.
    #[must_use]
    pub fn is_linked(&self) -> bool {
        self.path.try_exists().unwrap_or(false)
    }
}

impl Drop for KittyTempFile {
    fn drop(&mut self) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = fs::remove_file(&self.path);
    }
}

/// Prefix of every file this crate creates; the pid and a counter follow.
fn own_name_prefix() -> String {
    format!("{REQUIRED_NAME_MARKER}-sytui-")
}

/// Remove `tty-graphics-protocol-sytui-<pid>-<n>` files in `directory` whose
/// process is gone (a crash before the terminal read them), returning how many
/// were removed. Other names, live pids and this process's own files stay.
fn sweep_stale_in(directory: &Path, is_alive: impl Fn(u32) -> bool) -> usize {
    let Ok(entries) = fs::read_dir(directory) else {
        return 0;
    };
    let prefix = own_name_prefix();
    let own = std::process::id();
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|name| name.strip_prefix(prefix.as_str())) else {
            continue;
        };
        let Some((pid, counter)) = rest.split_once('-') else {
            continue;
        };
        let (Ok(pid), true) = (pid.parse::<u32>(), counter.bytes().all(|b| b.is_ascii_digit()))
        else {
            continue;
        };
        let is_file = entry.file_type().is_ok_and(|kind| kind.is_file());
        if is_file && pid != own && !is_alive(pid) && fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// Whether `pid` names a running process; `EPERM` still means it exists.
#[cfg(unix)]
fn process_is_alive(pid: u32) -> bool {
    let Some(pid) = i32::try_from(pid).ok().and_then(rustix::process::Pid::from_raw) else {
        return true;
    };
    match rustix::process::test_kill_process(pid) {
        Ok(()) => true,
        Err(error) => error != rustix::io::Errno::SRCH,
    }
}

#[cfg(windows)]
fn process_is_alive(pid: u32) -> bool {
    crate::platform::process_is_alive(pid)
}

/// Without a portable liveness probe nothing is treated as stale.
#[cfg(not(any(unix, windows)))]
const fn process_is_alive(_pid: u32) -> bool {
    true
}

/// Remove stale temp files of dead processes from the system temporary
/// directory, once per process. Call before the first file is created.
pub(crate) fn sweep_stale_kitty_temp_files() {
    static SWEPT: std::sync::Once = std::sync::Once::new();
    SWEPT.call_once(|| {
        sweep_stale_in(&std::env::temp_dir(), process_is_alive);
    });
}

/// Bounded owner of files the terminal has been told about but may not have read.
#[derive(Debug, Default)]
pub struct KittyTempFileLedger {
    pending: VecDeque<KittyTempFile>,
}

impl KittyTempFileLedger {
    /// Create an empty ledger.
    #[must_use]
    pub const fn new() -> Self {
        Self { pending: VecDeque::new() }
    }

    /// Return the number of files still awaiting consumption.
    #[must_use]
    pub fn len(&self) -> usize {
        self.pending.len()
    }

    /// Return whether no file awaits consumption.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// Drop files the terminal already consumed.
    pub fn sweep(&mut self) {
        self.pending.retain(KittyTempFile::is_linked);
    }

    /// Paths still tracked, for lifetime assertions.
    #[cfg(test)]
    pub(crate) fn paths(&self) -> Vec<PathBuf> {
        self.pending.iter().map(|file| file.path().to_owned()).collect()
    }

    /// How many more files may be handed to the terminal.
    ///
    /// A file is never removed to make room: the terminal reads it some time
    /// after the command naming it, and a missing file is a refused image.
    pub fn room(&mut self) -> usize {
        self.sweep();
        MAX_PENDING_KITTY_TEMP_FILES.saturating_sub(self.pending.len())
    }

    /// Track a file whose path was just handed to the terminal.
    pub fn retain(&mut self, file: KittyTempFile) {
        self.pending.push_back(file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_holds_exact_bytes_and_is_removed_on_drop() {
        let file = KittyTempFile::create(&[1, 2, 3, 4, 5]).expect("create");
        let path = file.path().to_owned();
        let name = path.file_name().and_then(|name| name.to_str()).expect("name");
        assert!(name.contains("tty-graphics-protocol"), "{name}");
        assert_eq!(fs::read(&path).expect("read"), [1, 2, 3, 4, 5]);
        assert_eq!(file.len(), 5);
        assert!(file.is_linked());
        drop(file);
        assert!(!path.exists(), "drop must remove an unread file");
    }

    #[cfg(unix)]
    #[test]
    fn file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let file = KittyTempFile::create(b"pixels").expect("create");
        let mode = fs::metadata(file.path()).expect("metadata").permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn terminal_removal_is_observed_and_drop_tolerates_it() {
        let file = KittyTempFile::create(b"pixels").expect("create");
        fs::remove_file(file.path()).expect("terminal removes");
        assert!(!file.is_linked());
    }

    #[test]
    fn empty_payloads_and_missing_directories_are_refused() {
        assert_eq!(KittyTempFile::create(&[]).err(), Some(KittyTempFileError::Empty));
        let missing = std::env::temp_dir().join("sytui-no-such-directory-for-tty-test");
        assert!(matches!(
            KittyTempFile::create_in(&missing, b"x").err(),
            Some(KittyTempFileError::Io { stage: "create", .. })
        ));
    }

    #[test]
    fn ledger_reclaims_consumed_files_and_never_removes_an_unread_one() {
        let mut ledger = KittyTempFileLedger::new();
        let consumed = KittyTempFile::create(b"a").expect("create");
        fs::remove_file(consumed.path()).expect("terminal removes");
        ledger.retain(consumed);
        assert_eq!(ledger.room(), MAX_PENDING_KITTY_TEMP_FILES);
        assert!(ledger.is_empty(), "the consumed file left the ledger");
        let first = KittyTempFile::create(b"b").expect("create");
        let first_path = first.path().to_owned();
        ledger.retain(first);
        for _ in 1..MAX_PENDING_KITTY_TEMP_FILES {
            assert_ne!(ledger.room(), 0);
            ledger.retain(KittyTempFile::create(b"c").expect("create"));
        }
        assert_eq!(ledger.room(), 0, "a full ledger refuses another file");
        assert!(first_path.exists(), "the terminal has not read the oldest file yet");
        fs::remove_file(&first_path).expect("terminal removes");
        assert_eq!(ledger.room(), 1, "a consumed file makes room");
        let survivors = ledger.paths();
        drop(ledger);
        assert!(survivors.iter().all(|path| !path.exists()), "dropping the ledger cleans up");
    }

    #[cfg(unix)]
    #[test]
    fn sweep_removes_only_our_files_of_dead_pids() {
        let directory =
            std::env::temp_dir().join(format!("sytui-sweep-test-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("directory");
        let mut child = std::process::Command::new("true").spawn().expect("spawn");
        let dead = child.id();
        child.wait().expect("reap");
        let own = std::process::id();
        let parent = std::os::unix::process::parent_id();
        let name = |pid: u32| format!("{REQUIRED_NAME_MARKER}-sytui-{pid}-0");
        let stale = directory.join(name(dead));
        let keep = [
            directory.join(name(own)),
            directory.join(name(parent)),
            directory.join(format!("{REQUIRED_NAME_MARKER}-other-{dead}-0")),
            directory.join(format!("{REQUIRED_NAME_MARKER}-sytui-{dead}-x")),
            directory.join(format!("unrelated-{dead}")),
        ];
        for path in keep.iter().chain([&stale]) {
            fs::write(path, b"x").expect("write");
        }
        assert_eq!(sweep_stale_in(&directory, process_is_alive), 1);
        assert!(!stale.exists(), "a dead pid's file is removed");
        assert!(keep.iter().all(|path| path.exists()), "everything else stays");
        fs::remove_dir_all(&directory).expect("cleanup");
    }
}
