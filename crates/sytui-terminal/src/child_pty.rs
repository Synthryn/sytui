//! Bounded ownership of one child process attached to its own PTY: a POSIX one, or a Windows pseudo
//! console. A reader thread hands bounded chunks to the owner, which alone advances the child VT
//! model. No child bytes are ever written to the parent terminal.

use std::time::Duration;

#[cfg(any(windows, test))]
mod command_line;
#[cfg(windows)]
mod conpty;
#[cfg(windows)]
mod conpty_api;
#[cfg(any(unix, windows))]
mod environment;
mod io;
mod lifecycle;
mod output;
#[cfg(unix)]
mod process;
#[cfg(any(windows, test))]
mod queued_writer;
mod shutdown;
mod validation;

const CHILD_PTY_POLL_INTERVAL: Duration = Duration::from_millis(10);
const CHILD_PTY_CLEANUP_CHECKS: usize = 8;
/// Shorter than the reader's: the child may take the whole grace period, and `close()` does not.
const CHILD_PTY_WAITER_CHECKS: usize = 2;
/// Output events one poll consumes at most, so a child that never stops writing cannot hold the
/// caller; the bounded channel then stalls the child until the next poll.
const CHILD_PTY_POLL_EVENTS: usize = 32;
/// The most output one poll takes in; the host's thread draws and reads input between polls.
const CHILD_PTY_POLL_BYTES: usize = 256 * 1024;
/// How long one poll applies output. It ends at most one operation later: at the largest pane one
/// move of 131,072 cells, 1 KiB of text in insert mode, or one look for unused styles.
const CHILD_PTY_POLL_TIME: Duration = Duration::from_millis(8);
/// The most terminal questions one poll answers.
const CHILD_PTY_POLL_REPLIES: usize = 64;
/// Replies are dropped once this much input waits for a child that does not read it.
const MAX_CHILD_PTY_QUEUED_REPLY_BYTES: usize = 4 * 1024;
/// Polls (10 ms apart) a child that was told to go gets before it is killed.
#[cfg(any(unix, windows))]
const CHILD_PTY_HANGUP_CHECKS: u32 = 25;

#[cfg(test)]
use std::cell::Cell;
#[cfg(test)]
use std::sync::{Mutex, MutexGuard};

#[cfg(test)]
static TEST_CONSTRUCTION_SERIAL: Mutex<()> = Mutex::new(());

#[cfg(test)]
thread_local! {
    static TASK_SPAWN_FAILURES_REMAINING: Cell<usize> = const { Cell::new(0) };
    static CLEANUP_TASK_SPAWN_FAILURES_REMAINING: Cell<usize> = const { Cell::new(0) };
    static TEST_CONSTRUCTION_SERIAL_HELD: Cell<bool> = const { Cell::new(false) };
}

#[cfg(test)]
pub(super) fn fail_task_spawns_after(count: usize) {
    TASK_SPAWN_FAILURES_REMAINING.with(|remaining| remaining.set(count));
}

#[cfg(test)]
pub(super) fn fail_cleanup_task_spawns_after(count: usize) {
    CLEANUP_TASK_SPAWN_FAILURES_REMAINING.with(|remaining| remaining.set(count));
}

#[cfg(test)]
pub(super) struct TestConstructionSerialGuard {
    _guard: MutexGuard<'static, ()>,
}

#[cfg(test)]
impl Drop for TestConstructionSerialGuard {
    fn drop(&mut self) {
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(false));
    }
}

#[cfg(test)]
pub(super) fn hold_test_construction_serial() -> TestConstructionSerialGuard {
    let guard = match TEST_CONSTRUCTION_SERIAL.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
    TestConstructionSerialGuard { _guard: guard }
}

#[cfg(windows)]
pub use conpty::ConptyChildPtySpawner;
pub use io::{
    ChildPtyKiller, ChildPtyParts, ChildPtyProcess, ChildPtyReader, ChildPtyReaderControl,
    ChildPtyResizer, ChildPtySpawner,
};
pub use lifecycle::ChildPty;
#[cfg(unix)]
pub use process::PosixChildPtySpawner;
pub use validation::{
    ChildPtyCommand, ChildPtyError, ChildPtyExit, ChildPtyLimits, ChildPtyOptions, ChildPtyPoll,
    ChildPtySnapshot, ChildPtyState, ChildPtyStopReason,
    DEFAULT_CHILD_PTY_MAX_BUFFERED_OUTPUT_BYTES, DEFAULT_CHILD_PTY_MAX_INPUT_BYTES,
    DEFAULT_CHILD_PTY_READ_BYTES, MAX_CHILD_PTY_ARGUMENT_BYTES, MAX_CHILD_PTY_ARGUMENTS,
    MAX_CHILD_PTY_BUFFERED_OUTPUT_BYTES, MAX_CHILD_PTY_DIAGNOSTICS, MAX_CHILD_PTY_EXECUTABLE_BYTES,
    MAX_CHILD_PTY_INPUT_BYTES, MAX_CHILD_PTY_INTERRUPTED_WRITES, MAX_CHILD_PTY_READ_BYTES,
};

#[cfg(test)]
mod tests;
