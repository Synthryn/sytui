//! Bounded ownership of one child process attached to a POSIX PTY.
//!
//! The reader task is the only task that reads the PTY. It sends bounded raw
//! chunks to the owner, which is the only code that advances the child VT
//! parser and model. No child bytes are ever written to the parent terminal.

use core::fmt;
#[cfg(test)]
use std::cell::Cell;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError, TrySendError};
use std::sync::{Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crate::{
    ChildVtCellFrame, ChildVtDiagnostic, ChildVtFeed, ChildVtLimits, ChildVtModel,
    ChildVtModelError, ChildVtModelLimits, ChildVtParser, ChildVtParserState, TerminalSize,
};

/// Default aggregate output budget for one child PTY generation.
pub const DEFAULT_CHILD_PTY_MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
/// Default unread output budget retained by the child PTY reader task.
pub const DEFAULT_CHILD_PTY_MAX_BUFFERED_OUTPUT_BYTES: usize = 64 * 1024;
/// Default raw read size used by the child PTY reader task.
pub const DEFAULT_CHILD_PTY_READ_BYTES: usize = 16 * 1024;
/// Default maximum bytes admitted by one child PTY input handoff.
pub const DEFAULT_CHILD_PTY_MAX_INPUT_BYTES: usize = 64 * 1024;
/// Maximum aggregate output admitted by one child PTY generation.
pub const MAX_CHILD_PTY_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
/// Maximum unread output retained by one child PTY reader task.
pub const MAX_CHILD_PTY_BUFFERED_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
/// Maximum raw bytes read in one child PTY reader operation.
pub const MAX_CHILD_PTY_READ_BYTES: usize = 64 * 1024;
/// Maximum input bytes admitted by one child PTY handoff.
pub const MAX_CHILD_PTY_INPUT_BYTES: usize = 4 * 1024 * 1024;
/// Maximum number of interrupted write attempts retried for one input record.
pub const MAX_CHILD_PTY_INTERRUPTED_WRITES: usize = 8;
/// Maximum executable bytes accepted by the direct child command boundary.
pub const MAX_CHILD_PTY_EXECUTABLE_BYTES: usize = 4 * 1024;
/// Maximum number of arguments accepted by the direct child command boundary.
pub const MAX_CHILD_PTY_ARGUMENTS: usize = 256;
/// Maximum bytes accepted for one direct child command argument.
pub const MAX_CHILD_PTY_ARGUMENT_BYTES: usize = 64 * 1024;
/// Maximum diagnostics retained by a child PTY owner.
pub const MAX_CHILD_PTY_DIAGNOSTICS: usize = 256;

const CHILD_PTY_POLL_INTERVAL: Duration = Duration::from_millis(10);
const CHILD_PTY_CLEANUP_CHECKS: usize = 8;
const MAX_PENDING_CONSTRUCTION_CLEANUP: usize = 8;
static NEXT_CHILD_PTY_IDENTITY: AtomicU64 = AtomicU64::new(1);
static PENDING_CONSTRUCTION_CLEANUP: OnceLock<Mutex<ConstructionRegistry>> = OnceLock::new();

#[cfg(test)]
static TEST_CONSTRUCTION_SERIAL: Mutex<()> = Mutex::new(());

#[cfg(test)]
thread_local! {
    static TASK_SPAWN_FAILURES_REMAINING: Cell<usize> = const { Cell::new(0) };
    static CLEANUP_TASK_SPAWN_FAILURES_REMAINING: Cell<usize> = const { Cell::new(0) };
    static TEST_CONSTRUCTION_SERIAL_HELD: Cell<bool> = const { Cell::new(false) };
}

#[cfg(test)]
fn fail_task_spawns_after(count: usize) {
    TASK_SPAWN_FAILURES_REMAINING.with(|remaining| remaining.set(count));
}

#[cfg(test)]
fn fail_cleanup_task_spawns_after(count: usize) {
    CLEANUP_TASK_SPAWN_FAILURES_REMAINING.with(|remaining| remaining.set(count));
}

#[cfg(test)]
struct TestConstructionSerialGuard {
    _guard: std::sync::MutexGuard<'static, ()>,
}

#[cfg(test)]
impl Drop for TestConstructionSerialGuard {
    fn drop(&mut self) {
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(false));
    }
}

#[cfg(test)]
fn hold_test_construction_serial() -> TestConstructionSerialGuard {
    let guard = match TEST_CONSTRUCTION_SERIAL.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
    TestConstructionSerialGuard { _guard: guard }
}

enum PendingConstructionCleanup {
    // A constructor owns one slot before spawning any child resources.
    Reserved,
    Task(JoinHandle<()>),
    // Keep the process slot when a reaper thread cannot be started; pruning
    // retries the kill/reaper handoff before admitting another construction.
    Process(ConstructionProcessSlot),
    Reaping,
}

type ConstructionProcessSlot = Arc<Mutex<Option<Box<dyn ChildPtyProcess>>>>;

struct ConstructionRegistry {
    next_id: u64,
    entries: Vec<(u64, PendingConstructionCleanup)>,
}

struct ConstructionPermit {
    slot_id: Option<u64>,
}

impl Drop for ConstructionPermit {
    fn drop(&mut self) {
        let Some(slot_id) = self.slot_id.take() else {
            return;
        };
        let Some(pending) = PENDING_CONSTRUCTION_CLEANUP.get() else {
            return;
        };
        let mut pending = match pending.lock() {
            Ok(pending) => pending,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(index) = pending.entries.iter().position(|(id, cleanup)| {
            *id == slot_id && matches!(cleanup, PendingConstructionCleanup::Reserved)
        }) {
            pending.entries.remove(index);
        }
    }
}

/// Output and reader bounds for one child PTY generation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildPtyLimits {
    /// Maximum aggregate PTY bytes admitted before the child is stopped.
    pub max_output_bytes: usize,
    /// Maximum unread bytes retained in the reader channel.
    pub max_buffered_output_bytes: usize,
    /// Maximum bytes returned by one reader task operation.
    pub max_read_bytes: usize,
}

impl ChildPtyLimits {
    /// Conservative defaults for an isolated child terminal.
    pub const DEFAULT: Self = Self {
        max_output_bytes: DEFAULT_CHILD_PTY_MAX_OUTPUT_BYTES,
        max_buffered_output_bytes: DEFAULT_CHILD_PTY_MAX_BUFFERED_OUTPUT_BYTES,
        max_read_bytes: DEFAULT_CHILD_PTY_READ_BYTES,
    };

    /// Validate this limit set against the implementation caps.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::InvalidConfiguration`] when a value is zero,
    /// exceeds its hard cap, or cannot fit in the bounded reader channel.
    pub fn validate(self) -> Result<(), ChildPtyError> {
        if self.max_output_bytes == 0
            || self.max_output_bytes > MAX_CHILD_PTY_OUTPUT_BYTES
            || self.max_buffered_output_bytes == 0
            || self.max_buffered_output_bytes > MAX_CHILD_PTY_BUFFERED_OUTPUT_BYTES
            || self.max_buffered_output_bytes > self.max_output_bytes
            || self.max_read_bytes == 0
            || self.max_read_bytes > MAX_CHILD_PTY_READ_BYTES
            || self.max_read_bytes > self.max_buffered_output_bytes
        {
            return Err(ChildPtyError::InvalidConfiguration);
        }
        Ok(())
    }
}

impl Default for ChildPtyLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// A direct executable and argument list for one child PTY.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildPtyCommand {
    /// Executable path or name. It is never passed through a shell.
    pub executable: String,
    /// Direct argument vector, excluding [`Self::executable`].
    pub args: Vec<String>,
    /// Optional working directory for the child.
    pub cwd: Option<PathBuf>,
}

impl ChildPtyCommand {
    /// Construct a command with no arguments or working-directory override.
    #[must_use]
    pub fn new(executable: impl Into<String>) -> Self {
        Self { executable: executable.into(), args: Vec::new(), cwd: None }
    }

    /// Append one direct argument.
    #[must_use]
    pub fn arg(mut self, argument: impl Into<String>) -> Self {
        self.args.push(argument.into());
        self
    }

    /// Set the child working directory.
    #[must_use]
    pub fn current_dir(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    fn validate(&self) -> Result<(), ChildPtyError> {
        if self.executable.is_empty()
            || self.executable.len() > MAX_CHILD_PTY_EXECUTABLE_BYTES
            || self.executable.as_bytes().contains(&0)
            || self.args.len() > MAX_CHILD_PTY_ARGUMENTS
            || self.args.iter().any(|argument| {
                argument.len() > MAX_CHILD_PTY_ARGUMENT_BYTES || argument.as_bytes().contains(&0)
            })
        {
            return Err(ChildPtyError::InvalidCommand);
        }
        if self.cwd.as_ref().is_some_and(|cwd| cwd.as_os_str().to_string_lossy().contains('\0')) {
            return Err(ChildPtyError::InvalidCommand);
        }
        Ok(())
    }
}

/// Configuration used to open one isolated child PTY.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildPtyOptions {
    /// Direct executable and arguments to launch.
    pub command: ChildPtyCommand,
    /// Initial child viewport dimensions.
    pub size: TerminalSize,
    /// Reader/output bounds.
    pub limits: ChildPtyLimits,
    /// Incremental child VT parser bounds.
    pub parser_limits: ChildVtLimits,
    /// Child VT cell-model bounds.
    pub model_limits: ChildVtModelLimits,
}

impl ChildPtyOptions {
    /// Construct options using the parser/model/reader defaults.
    #[must_use]
    pub fn new(executable: impl Into<String>, size: TerminalSize) -> Self {
        Self {
            command: ChildPtyCommand::new(executable),
            size,
            limits: ChildPtyLimits::DEFAULT,
            parser_limits: ChildVtLimits::DEFAULT,
            model_limits: ChildVtModelLimits::DEFAULT,
        }
    }

    fn validate(&self) -> Result<(), ChildPtyError> {
        self.command.validate()?;
        self.limits.validate()?;
        if !self.size.is_valid()
            || usize::from(self.size.columns) > self.model_limits.max_columns
            || usize::from(self.size.rows) > self.model_limits.max_rows
        {
            return Err(ChildPtyError::InvalidDimensions(self.size));
        }
        self.parser_limits.validate().map_err(ChildPtyError::ParserConfiguration)?;
        self.model_limits.validate().map_err(ChildPtyError::ModelConfiguration)?;
        if self.limits.max_read_bytes > self.parser_limits.max_input_bytes {
            return Err(ChildPtyError::InvalidConfiguration);
        }
        Ok(())
    }
}

/// Lifecycle state for one child PTY owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildPtyState {
    /// No child resources have been acquired.
    Idle,
    /// The PTY and child are being attached to reader/waiter tasks.
    Starting,
    /// The child and PTY reader are active.
    Running,
    /// Cancellation or failure cleanup is in progress.
    Stopping,
    /// The child exited and all owned resources were released.
    Exited,
    /// The child or one owned task failed.
    Failed,
    /// The owner was explicitly closed.
    Closed,
}

impl Default for ChildPtyState {
    fn default() -> Self {
        Self::Idle
    }
}

/// Why an active child PTY was stopped.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildPtyStopReason {
    /// The caller requested cancellation.
    Cancelled,
    /// A reader/process/model failure required teardown.
    Failed,
    /// The parent owner requested shutdown.
    Shutdown,
}

/// Normalized process exit information.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildPtyExit {
    /// Process exit code, when the OS supplied one.
    pub code: Option<i32>,
    /// POSIX signal number, when the process was signal-terminated.
    pub signal: Option<i32>,
}

impl ChildPtyExit {
    /// Return whether the process exited successfully without a signal.
    #[must_use]
    pub fn success(&self) -> bool {
        self.signal.is_none() && self.code == Some(0)
    }
}

/// Errors observed by a child PTY owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildPtyError {
    /// The current target has no admitted child PTY implementation.
    UnsupportedPlatform {
        /// Target platform family.
        platform: &'static str,
        /// Missing platform primitive.
        capability: &'static str,
    },
    /// The direct command is empty, oversized, or contains a NUL byte.
    InvalidCommand,
    /// The requested dimensions are zero or outside model bounds.
    InvalidDimensions(TerminalSize),
    /// A reader/output/model limit is invalid.
    InvalidConfiguration,
    /// The child VT parser limits are invalid.
    ParserConfiguration(crate::ChildVtError),
    /// The child VT model limits are invalid.
    ModelConfiguration(ChildVtModelError),
    /// A PTY or child process could not be spawned.
    Spawn(io::ErrorKind),
    /// The PTY reader failed.
    Read(io::ErrorKind),
    /// The child wait task failed.
    Process(io::ErrorKind),
    /// The child process could not be terminated.
    Kill(io::ErrorKind),
    /// The child exited unsuccessfully without another recorded failure.
    ProcessExit(ChildPtyExit),
    /// The child emitted more bytes than its aggregate budget.
    OutputLimit { actual: usize, maximum: usize },
    /// The input handoff exceeded its bounded payload budget.
    InputLimit { actual: usize, maximum: usize },
    /// An earlier input record has an unwritten suffix that must drain first.
    InputBackpressure { pending: usize },
    /// Input was poisoned after a partial or post-write failure.
    InputPoisoned,
    /// The child PTY writer rejected input.
    Write(io::ErrorKind),
    /// The child PTY could not be resized.
    Resize(io::ErrorKind),
    /// The model rejected a parsed child operation.
    Model(ChildVtModelError),
    /// A child task could not be joined during cleanup.
    Cleanup(&'static str),
    /// A child task disappeared before reporting its lifecycle event.
    EventChannelClosed,
    /// The operation requires a live child PTY.
    Closed,
}

impl fmt::Display for ChildPtyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedPlatform { platform, capability } => {
                write!(
                    formatter,
                    "child PTY is unsupported on {platform}: {capability} unavailable"
                )
            }
            Self::InvalidCommand => formatter.write_str("child PTY command is invalid"),
            Self::InvalidDimensions(size) => {
                write!(formatter, "invalid child PTY dimensions {}x{}", size.columns, size.rows)
            }
            Self::InvalidConfiguration => formatter.write_str("child PTY configuration is invalid"),
            Self::ParserConfiguration(_) => {
                formatter.write_str("child PTY parser configuration is invalid")
            }
            Self::ModelConfiguration(_) => {
                formatter.write_str("child PTY model configuration is invalid")
            }
            Self::Spawn(kind) => write!(formatter, "child PTY spawn failed: {kind:?}"),
            Self::Read(kind) => write!(formatter, "child PTY read failed: {kind:?}"),
            Self::Process(kind) => write!(formatter, "child PTY process wait failed: {kind:?}"),
            Self::Kill(kind) => write!(formatter, "child PTY termination failed: {kind:?}"),
            Self::ProcessExit(exit) => write!(
                formatter,
                "child PTY exited with code {:?} signal {:?}",
                exit.code, exit.signal
            ),
            Self::OutputLimit { actual, maximum } => {
                write!(formatter, "child PTY output exceeded {maximum} bytes (got {actual})")
            }
            Self::InputLimit { actual, maximum } => {
                write!(formatter, "child PTY input exceeded {maximum} bytes (got {actual})")
            }
            Self::InputBackpressure { pending } => {
                write!(formatter, "child PTY input has {pending} bytes pending")
            }
            Self::InputPoisoned => formatter.write_str("child PTY input is poisoned"),
            Self::Write(kind) => write!(formatter, "child PTY input write failed: {kind:?}"),
            Self::Resize(kind) => write!(formatter, "child PTY resize failed: {kind:?}"),
            Self::Model(error) => write!(formatter, "child PTY model rejected output: {error}"),
            Self::Cleanup(operation) => write!(formatter, "child PTY cleanup failed: {operation}"),
            Self::EventChannelClosed => {
                formatter.write_str("child PTY task channel closed unexpectedly")
            }
            Self::Closed => formatter.write_str("child PTY is closed"),
        }
    }
}

impl std::error::Error for ChildPtyError {}

/// A snapshot of child PTY lifecycle and bounded output state.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The snapshot reports independent reader, child, backpressure, and cleanup state."
)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildPtySnapshot {
    /// Current lifecycle state.
    pub state: ChildPtyState,
    /// Initial/current child viewport dimensions.
    pub size: TerminalSize,
    /// Aggregate bytes admitted to the parser.
    pub output_bytes: usize,
    /// Bytes still resident in the bounded reader channel.
    pub buffered_output_bytes: usize,
    /// Whether the reader is blocked by the bounded channel.
    pub backpressured: bool,
    /// Whether the reader task remains active.
    pub reader_active: bool,
    /// Whether the process wait task remains active.
    pub child_active: bool,
    /// Whether any child resource/task still needs cleanup.
    pub cleanup_pending: bool,
    /// Why cancellation/teardown was requested.
    pub stop_reason: Option<ChildPtyStopReason>,
    /// Observed process exit, when reported.
    pub exit: Option<ChildPtyExit>,
    /// Primary lifecycle or model failure.
    pub error: Option<ChildPtyError>,
    /// Number of parser diagnostics observed, capped at the public counter's
    /// representable maximum.
    pub diagnostics: usize,
    /// Current incremental parser state.
    pub parser_state: ChildVtParserState,
    /// Bytes retained by the incremental parser for a split record.
    pub parser_pending_bytes: usize,
    /// Bytes retained from an input record that has not reached the child.
    pub input_pending_bytes: usize,
    /// Whether input is waiting for the child PTY to accept more bytes.
    pub input_backpressured: bool,
    /// Whether an input write failure permanently fenced later input.
    pub input_poisoned: bool,
}

/// Progress made by one non-blocking [`ChildPty::poll`] call.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ChildPtyPoll {
    /// Number of task events consumed.
    pub events: usize,
    /// Output bytes consumed by the parser.
    pub output_bytes: usize,
    /// Typed operations applied to the model.
    pub operations: usize,
    /// Parser diagnostics observed.
    pub diagnostics: usize,
    /// Snapshot state after the poll.
    pub state: ChildPtyState,
}

/// Control contract supplied by a PTY backend for interrupting its reader.
pub trait ChildPtyReaderControl: Send + Sync {
    /// Interrupt a read that may currently be blocked.
    ///
    /// The implementation must wake the reader and return once the wakeup has
    /// been issued. It must not depend on the owner joining the reader task;
    /// cleanup waits for that task only after requesting this interruption.
    fn interrupt(&self);
}

struct NoopReaderControl;

impl ChildPtyReaderControl for NoopReaderControl {
    fn interrupt(&self) {}
}

/// A child PTY reader with an explicit cancellation/wakeup contract.
pub struct ChildPtyReader {
    reader: Box<dyn Read + Send>,
    control: Arc<dyn ChildPtyReaderControl>,
}

impl ChildPtyReader {
    /// Wrap a reader that is guaranteed not to block after cancellation.
    ///
    /// Cancellation is supplied by the owner task flag and reader-thread
    /// wakeup. Use [`Self::with_control`] when the reader can block in
    /// [`Read::read`].
    #[must_use]
    pub fn nonblocking(reader: impl Read + Send + 'static) -> Self {
        Self { reader: Box::new(reader), control: Arc::new(NoopReaderControl) }
    }

    /// Wrap a reader with a control handle that interrupts blocked reads.
    ///
    /// The control handle is part of the reader's ownership contract. It must
    /// make an active [`Read::read`] return and must not require the reader
    /// task to be joined before returning.
    #[must_use]
    pub fn with_control(
        reader: impl Read + Send + 'static,
        control: Arc<dyn ChildPtyReaderControl>,
    ) -> Self {
        Self { reader: Box::new(reader), control }
    }

    fn control(&self) -> Arc<dyn ChildPtyReaderControl> {
        Arc::clone(&self.control)
    }
}

impl Read for ChildPtyReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.reader.read(buffer)
    }
}

/// A reader/writer/process bundle supplied by a PTY backend.
pub struct ChildPtyParts {
    /// Reader carrying the required interruption contract.
    pub reader: ChildPtyReader,
    /// PTY master writer retained until owner cleanup.
    pub writer: Box<dyn Write + Send>,
    /// Child process wait handle.
    pub process: Box<dyn ChildPtyProcess>,
}

/// Process operations needed by the bounded child PTY owner.
pub trait ChildPtyProcess: Send {
    /// Poll for a completed and reaped child.
    ///
    /// The default implementation preserves compatibility for injected
    /// blocking process seams; native implementations should override it.
    ///
    /// # Errors
    ///
    /// Returns the underlying process-wait error.
    fn try_wait(&mut self) -> io::Result<Option<ChildPtyExit>> {
        self.wait().map(Some)
    }

    /// Wait for and reap the child process.
    ///
    /// # Errors
    ///
    /// Returns the underlying process-wait error.
    fn wait(&mut self) -> io::Result<ChildPtyExit>;
    /// Return a signal handle that can be used while `wait` runs elsewhere.
    fn killer(&self) -> Box<dyn ChildPtyKiller>;
    /// Return a PTY resize handle that remains valid while `wait` runs elsewhere.
    fn resizer(&self) -> Box<dyn ChildPtyResizer> {
        Box::new(UnavailableChildPtyResizer)
    }
}

/// Concurrent child termination operation.
pub trait ChildPtyKiller: Send + Sync {
    /// Terminate the child process or process group.
    ///
    /// # Errors
    ///
    /// Returns the underlying termination error.
    fn kill(&self) -> io::Result<()>;
}

/// Platform operation used to update the child PTY window size.
pub trait ChildPtyResizer: Send + Sync {
    /// Apply rows and columns to the child PTY.
    ///
    /// # Errors
    ///
    /// Returns the underlying platform error when the PTY cannot be resized.
    fn resize(&self, size: TerminalSize) -> io::Result<()>;
}

struct UnavailableChildPtyResizer;

impl ChildPtyResizer for UnavailableChildPtyResizer {
    fn resize(&self, _size: TerminalSize) -> io::Result<()> {
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }
}

/// Injectable PTY backend used by deterministic tests and host adapters.
pub trait ChildPtySpawner: Send + Sync {
    /// Open one PTY, attach the direct command, and return owned resources.
    ///
    /// # Errors
    ///
    /// Returns a platform or process-spawn error.
    fn spawn(
        &self,
        command: &ChildPtyCommand,
        size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError>;
}

fn spawn_child_pty_task<F>(name: &'static str, task: F) -> io::Result<JoinHandle<()>>
where
    F: FnOnce() + Send + 'static,
{
    #[cfg(test)]
    if TASK_SPAWN_FAILURES_REMAINING.with(|remaining| {
        let count = remaining.get();
        if count == 0 {
            false
        } else {
            remaining.set(count - 1);
            count == 1
        }
    }) {
        return Err(io::Error::from(io::ErrorKind::WouldBlock));
    }
    thread::Builder::new().name(name.into()).spawn(task)
}

fn spawn_construction_cleanup_task<F>(task: F) -> io::Result<JoinHandle<()>>
where
    F: FnOnce() + Send + 'static,
{
    #[cfg(test)]
    if CLEANUP_TASK_SPAWN_FAILURES_REMAINING.with(|remaining| {
        let count = remaining.get();
        if count == 0 {
            false
        } else {
            remaining.set(count - 1);
            count == 1
        }
    }) {
        return Err(io::Error::from(io::ErrorKind::WouldBlock));
    }
    thread::Builder::new().name("sytui-child-pty-construction-cleanup".into()).spawn(task)
}

fn construction_registry() -> &'static Mutex<ConstructionRegistry> {
    PENDING_CONSTRUCTION_CLEANUP
        .get_or_init(|| Mutex::new(ConstructionRegistry { next_id: 1, entries: Vec::new() }))
}

fn next_construction_slot_id(registry: &mut ConstructionRegistry) -> u64 {
    let mut candidate = registry.next_id.max(1);
    loop {
        let used = registry.entries.iter().any(|(id, _)| *id == candidate);
        let next = candidate.wrapping_add(1);
        registry.next_id = if next == 0 { 1 } else { next };
        if !used {
            return candidate;
        }
        candidate = registry.next_id;
    }
}

fn take_finished_construction_task() -> Option<JoinHandle<()>> {
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    let index = registry.entries.iter().position(|(_, cleanup)| {
        matches!(cleanup, PendingConstructionCleanup::Task(task) if task.is_finished())
    })?;
    match registry.entries.remove(index).1 {
        PendingConstructionCleanup::Task(task) => Some(task),
        _ => None,
    }
}

fn take_process_for_reaping() -> Option<(u64, ConstructionProcessSlot)> {
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    let index = registry
        .entries
        .iter()
        .position(|(_, cleanup)| matches!(cleanup, PendingConstructionCleanup::Process(_)))?;
    let slot_id = registry.entries[index].0;
    let cleanup = &mut registry.entries[index].1;
    let cleanup = std::mem::replace(cleanup, PendingConstructionCleanup::Reserved);
    let PendingConstructionCleanup::Process(process_slot) = cleanup else {
        return None;
    };
    registry.entries[index].1 = PendingConstructionCleanup::Reaping;
    Some((slot_id, process_slot))
}

fn finish_process_reaping(slot_id: u64, task: Result<JoinHandle<()>, ConstructionProcessSlot>) {
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    let Some((_, cleanup)) = registry.entries.iter_mut().find(|(id, _)| *id == slot_id) else {
        return;
    };
    *cleanup = match task {
        Ok(task) => PendingConstructionCleanup::Task(task),
        Err(process_slot) => PendingConstructionCleanup::Process(process_slot),
    };
}

fn prune_pending_construction_cleanup() {
    for _ in 0..MAX_PENDING_CONSTRUCTION_CLEANUP {
        if let Some(task) = take_finished_construction_task() {
            let _ = task.join();
            continue;
        }
        let Some((slot_id, process_slot)) = take_process_for_reaping() else {
            break;
        };
        let killer = match process_slot.lock() {
            Ok(slot) => slot.as_ref().map(|process| process.killer()),
            Err(poisoned) => poisoned.into_inner().as_ref().map(|process| process.killer()),
        };
        if let Some(killer) = killer {
            let _ = killer.kill();
        }
        let task = spawn_process_cleanup_task(Arc::clone(&process_slot));
        let retry = task.is_err();
        finish_process_reaping(slot_id, task);
        if retry {
            break;
        }
    }
}

#[cfg(test)]
fn pending_construction_cleanup_len() -> usize {
    let registry = construction_registry();
    let pending = match registry.lock() {
        Ok(pending) => pending,
        Err(poisoned) => poisoned.into_inner(),
    };
    pending.entries.len()
}

fn acquire_construction_permit() -> Result<ConstructionPermit, ChildPtyError> {
    prune_pending_construction_cleanup();
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    if registry.entries.len() >= MAX_PENDING_CONSTRUCTION_CLEANUP {
        return Err(ChildPtyError::Cleanup("construction-cleanup-capacity"));
    }
    let slot_id = next_construction_slot_id(&mut registry);
    registry.entries.push((slot_id, PendingConstructionCleanup::Reserved));
    Ok(ConstructionPermit { slot_id: Some(slot_id) })
}

fn remember_construction_cleanup(
    permit: &mut ConstructionPermit,
    cleanup: PendingConstructionCleanup,
) {
    let Some(slot_id) = permit.slot_id.take() else {
        debug_assert!(false, "construction cleanup slot already consumed");
        return;
    };
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some((_, slot)) = registry.entries.iter_mut().find(|(id, _)| *id == slot_id) {
        debug_assert!(matches!(slot, PendingConstructionCleanup::Reserved));
        *slot = cleanup;
    }
}

fn finish_construction_cleanup(
    task: JoinHandle<()>,
    operation: &'static str,
    permit: &mut ConstructionPermit,
) -> Result<(), ChildPtyError> {
    for _ in 0..CHILD_PTY_CLEANUP_CHECKS {
        if task.is_finished() {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    if !task.is_finished() {
        remember_construction_cleanup(permit, PendingConstructionCleanup::Task(task));
        return Err(ChildPtyError::Cleanup(operation));
    }
    task.join().map_err(|_| ChildPtyError::Cleanup(operation))
}

fn spawn_process_cleanup_task(
    process_slot: ConstructionProcessSlot,
) -> Result<JoinHandle<()>, ConstructionProcessSlot> {
    let cleanup_slot = Arc::clone(&process_slot);
    let task = spawn_construction_cleanup_task(move || {
        let process = match cleanup_slot.lock() {
            Ok(mut slot) => slot.take(),
            Err(poisoned) => poisoned.into_inner().take(),
        };
        if let Some(mut process) = process {
            let _ = process.wait();
        }
    });
    match task {
        Ok(task) => Ok(task),
        Err(_) => Err(process_slot),
    }
}

fn spawn_process_cleanup(
    process: Box<dyn ChildPtyProcess>,
    operation: &'static str,
    permit: &mut ConstructionPermit,
) -> Result<(), ChildPtyError> {
    let process_slot = Arc::new(Mutex::new(Some(process)));
    let task = match spawn_process_cleanup_task(Arc::clone(&process_slot)) {
        Ok(task) => task,
        Err(process_slot) => {
            remember_construction_cleanup(
                permit,
                PendingConstructionCleanup::Process(process_slot),
            );
            return Err(ChildPtyError::Cleanup(operation));
        }
    };
    finish_construction_cleanup(task, operation, permit)
}

enum ChildPtyEvent {
    Output(Vec<u8>),
    ReaderClosed,
    ReaderFailed(io::ErrorKind),
    Exited(ChildPtyExit),
    ProcessFailed(io::ErrorKind),
}

/// Owns one bounded child PTY process and its isolated parser/model.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The owner tracks independent lifecycle, reader, child, and input state."
)]
pub struct ChildPty {
    identity: u64,
    options: ChildPtyOptions,
    parser: ChildVtParser,
    model: ChildVtModel,
    receiver: Option<Receiver<ChildPtyEvent>>,
    reader_task: Option<JoinHandle<()>>,
    reader_wake: Option<thread::Thread>,
    reader_control: Option<Arc<dyn ChildPtyReaderControl>>,
    waiter_task: Option<JoinHandle<()>>,
    writer: Option<Box<dyn Write + Send>>,
    resizer: Option<Box<dyn ChildPtyResizer>>,
    killer: Option<Box<dyn ChildPtyKiller>>,
    cancelled: Arc<AtomicBool>,
    reader_active: Arc<AtomicBool>,
    child_active: Arc<AtomicBool>,
    exit_slot: Arc<std::sync::Mutex<Option<ChildPtyExit>>>,
    backpressured: Arc<AtomicBool>,
    buffered_output_bytes: Arc<AtomicUsize>,
    state: ChildPtyState,
    stop_reason: Option<ChildPtyStopReason>,
    exit: Option<ChildPtyExit>,
    error: Option<ChildPtyError>,
    output_bytes: usize,
    diagnostics: usize,
    last_diagnostic: Option<ChildVtDiagnostic>,
    reader_closed: bool,
    close_requested: bool,
    input_pending: Vec<u8>,
    input_backpressured: bool,
    input_poisoned: bool,
}

impl ChildPty {
    /// Open a native child PTY on the current platform.
    ///
    /// On Windows, ConPTY is intentionally not guessed or emulated by this
    /// boundary; callers receive [`ChildPtyError::UnsupportedPlatform`] before
    /// any PTY or child ownership is established.
    ///
    /// # Errors
    ///
    /// Returns a validation, platform, PTY, or process-spawn error.
    pub fn spawn(options: ChildPtyOptions) -> Result<Self, ChildPtyError> {
        #[cfg(unix)]
        {
            let spawner = PosixChildPtySpawner;
            Self::spawn_with(options, &spawner)
        }
        #[cfg(not(unix))]
        {
            let _ = options;
            Err(ChildPtyError::UnsupportedPlatform {
                platform: unsupported_platform_name(),
                capability: "POSIX PTY (ConPTY is not admitted)",
            })
        }
    }

    /// Open a child PTY through an injected backend.
    ///
    /// This is the deterministic seam for hosts that own a PTY primitive and
    /// for tests that need to exercise lifecycle transitions without a real
    /// process.
    ///
    /// # Errors
    ///
    /// Returns a validation, backend, parser, model, or task-spawn error.
    pub fn spawn_with<S: ChildPtySpawner + ?Sized>(
        options: ChildPtyOptions,
        spawner: &S,
    ) -> Result<Self, ChildPtyError> {
        #[cfg(test)]
        let _test_serial = TEST_CONSTRUCTION_SERIAL_HELD
            .with(|held| if held.get() { None } else { Some(hold_test_construction_serial()) });
        options.validate()?;
        let parser = ChildVtParser::with_limits(options.parser_limits)
            .map_err(ChildPtyError::ParserConfiguration)?;
        let model = ChildVtModel::with_limits(
            usize::from(options.size.columns),
            usize::from(options.size.rows),
            options.model_limits,
        )
        .map_err(ChildPtyError::ModelConfiguration)?;
        let mut permit = acquire_construction_permit()?;
        let parts = spawner.spawn(&options.command, options.size)?;
        Self::from_parts(options, parser, model, parts, &mut permit)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Resource acquisition keeps the reader and waiter ownership paths together."
    )]
    fn from_parts(
        options: ChildPtyOptions,
        parser: ChildVtParser,
        model: ChildVtModel,
        parts: ChildPtyParts,
        permit: &mut ConstructionPermit,
    ) -> Result<Self, ChildPtyError> {
        let ChildPtyParts { reader, writer, process } = parts;
        let reader_interrupt = reader.control();
        let resizer = process.resizer();
        let killer = process.killer();
        let channel_capacity =
            options.limits.max_buffered_output_bytes.div_ceil(options.limits.max_read_bytes).max(1);
        let (sender, receiver) = mpsc::sync_channel(channel_capacity);
        let cancelled = Arc::new(AtomicBool::new(false));
        let reader_active = Arc::new(AtomicBool::new(true));
        let child_active = Arc::new(AtomicBool::new(true));
        let exit_slot = Arc::new(std::sync::Mutex::new(None));
        let backpressured = Arc::new(AtomicBool::new(false));
        let buffered_output_bytes = Arc::new(AtomicUsize::new(0));

        let process_slot = Arc::new(std::sync::Mutex::new(Some(process)));
        let waiter_sender = sender.clone();
        let waiter_slot = Arc::clone(&process_slot);
        let waiter_active = Arc::clone(&child_active);
        let waiter_exit_slot = Arc::clone(&exit_slot);
        let Ok(waiter_task) = spawn_child_pty_task("sytui-child-pty-wait", move || {
            let process = waiter_slot.lock().ok().and_then(|mut slot| slot.take());
            let Some(mut process) = process else {
                waiter_active.store(false, Ordering::Release);
                let _ =
                    waiter_sender.send(ChildPtyEvent::ProcessFailed(io::ErrorKind::InvalidData));
                return;
            };
            let event = loop {
                match process.try_wait() {
                    Ok(Some(exit)) => {
                        if let Ok(mut slot) = waiter_exit_slot.lock() {
                            *slot = Some(exit);
                        }
                        break ChildPtyEvent::Exited(exit);
                    }
                    Ok(None) => thread::park_timeout(CHILD_PTY_POLL_INTERVAL),
                    Err(error) => break ChildPtyEvent::ProcessFailed(error.kind()),
                }
            };
            waiter_active.store(false, Ordering::Release);
            let _ = waiter_sender.send(event);
        }) else {
            let process = match process_slot.lock() {
                Ok(mut slot) => slot.take(),
                Err(poisoned) => poisoned.into_inner().take(),
            }
            .ok_or(ChildPtyError::Cleanup("process-slot"))?;
            let _ = process.killer().kill();
            let _ = spawn_process_cleanup(process, "waiter-task", permit);
            return Err(ChildPtyError::Cleanup("waiter-task"));
        };

        let reader_control = ReaderControl {
            sender,
            cancelled: Arc::clone(&cancelled),
            reader_active: Arc::clone(&reader_active),
            backpressured: Arc::clone(&backpressured),
            buffered_output_bytes: Arc::clone(&buffered_output_bytes),
            maximum_buffered_output_bytes: options.limits.max_buffered_output_bytes,
        };
        let read_bytes = options.limits.max_read_bytes;
        let Ok(reader_task) = spawn_child_pty_task("sytui-child-pty-read", move || {
            read_child_pty(reader, &reader_control, read_bytes);
        }) else {
            cancelled.store(true, Ordering::Release);
            let _ = killer.kill();
            drop(receiver);
            drop(writer);
            let _ = finish_construction_cleanup(waiter_task, "reader-task", permit);
            return Err(ChildPtyError::Cleanup("reader-task"));
        };
        let reader_wake = Some(reader_task.thread().clone());

        Ok(Self {
            identity: NEXT_CHILD_PTY_IDENTITY.fetch_add(1, Ordering::Relaxed),
            options,
            parser,
            model,
            receiver: Some(receiver),
            reader_task: Some(reader_task),
            reader_wake,
            reader_control: Some(reader_interrupt),
            waiter_task: Some(waiter_task),
            writer: Some(writer),
            resizer: Some(resizer),
            killer: Some(killer),
            cancelled,
            reader_active,
            child_active,
            exit_slot,
            backpressured,
            buffered_output_bytes,
            state: ChildPtyState::Running,
            stop_reason: None,
            exit: None,
            error: None,
            output_bytes: 0,
            diagnostics: 0,
            last_diagnostic: None,
            reader_closed: false,
            close_requested: false,
            input_pending: Vec::new(),
            input_backpressured: false,
            input_poisoned: false,
        })
    }

    /// Return the current child lifecycle snapshot.
    #[must_use]
    pub fn snapshot(&self) -> ChildPtySnapshot {
        ChildPtySnapshot {
            state: self.state,
            size: self.options.size,
            output_bytes: self.output_bytes,
            buffered_output_bytes: self.buffered_output_bytes.load(Ordering::Acquire),
            backpressured: self.backpressured.load(Ordering::Acquire),
            reader_active: self.reader_active.load(Ordering::Acquire),
            child_active: self.child_active.load(Ordering::Acquire),
            cleanup_pending: self.cleanup_pending(),
            stop_reason: self.stop_reason,
            exit: self.exit,
            error: self.error,
            diagnostics: self.diagnostics,
            parser_state: self.parser.state(),
            parser_pending_bytes: self.parser.pending_len(),
            input_pending_bytes: self.input_pending.len(),
            input_backpressured: self.input_backpressured,
            input_poisoned: self.input_poisoned,
        }
    }

    fn cleanup_pending(&self) -> bool {
        self.receiver.is_some()
            || self.reader_task.is_some()
            || self.reader_control.is_some()
            || self.waiter_task.is_some()
            || self.writer.is_some()
            || self.resizer.is_some()
            || self.killer.is_some()
    }

    fn finish_pending_cleanup(&mut self) -> Result<(), ChildPtyError> {
        let mut cleanup_error = None;
        if let Some(task) = self.reader_task.take() {
            if task.is_finished() {
                self.reader_wake = None;
                self.reader_active.store(false, Ordering::Release);
                if task.join().is_err() {
                    let error = ChildPtyError::Cleanup("reader-task");
                    self.error.get_or_insert(error);
                    cleanup_error = Some(error);
                }
                self.reader_control = None;
            } else {
                self.reader_task = Some(task);
            }
        } else {
            self.reader_wake = None;
            self.reader_control = None;
            self.reader_active.store(false, Ordering::Release);
        }
        if let Some(task) = self.waiter_task.take() {
            if !task.is_finished() {
                self.waiter_task = Some(task);
            } else if task.join().is_err() {
                let error = ChildPtyError::Cleanup("waiter-task");
                self.error.get_or_insert(error);
                cleanup_error.get_or_insert(error);
            } else {
                self.killer = None;
                self.child_active.store(false, Ordering::Release);
                if self.exit.is_none() {
                    if let Ok(mut slot) = self.exit_slot.lock() {
                        self.exit = slot.take();
                    }
                }
            }
        } else {
            self.killer = None;
            self.child_active.store(false, Ordering::Release);
        }
        cleanup_error.map_or(Ok(()), Err)
    }

    /// Return the isolated child VT parser.
    #[must_use]
    pub const fn parser(&self) -> &ChildVtParser {
        &self.parser
    }

    /// Return the isolated child VT model.
    #[must_use]
    pub const fn model(&self) -> &ChildVtModel {
        &self.model
    }

    /// Return a detached frame of the isolated child model.
    #[must_use]
    pub fn frame(&self) -> ChildVtCellFrame {
        self.model.frame()
    }

    /// Return the authoritative child PTY dimensions.
    #[must_use]
    pub const fn size(&self) -> TerminalSize {
        self.options.size
    }

    pub(crate) const fn identity(&self) -> u64 {
        self.identity
    }

    /// Return the number of input bytes retained for a retry.
    #[must_use]
    pub fn pending_input_bytes(&self) -> usize {
        self.input_pending.len()
    }

    /// Return whether an input failure permanently fences later records.
    #[must_use]
    pub const fn input_poisoned(&self) -> bool {
        self.input_poisoned
    }

    /// Write one bounded, already-encoded input record to the child PTY.
    ///
    /// A short or backpressured write retains its unwritten suffix and blocks
    /// later records until [`Self::drain_input`] succeeds. Unrecoverable
    /// mid-record and flush failures poison the input boundary so a caller
    /// cannot accidentally reorder bytes after an ambiguous write.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::Closed`] when the child is no longer live,
    /// [`ChildPtyError::InputLimit`] when the record is oversized, or
    /// [`ChildPtyError::Write`] when the PTY rejects a write or flush.
    pub(crate) fn write_input(&mut self, bytes: &[u8]) -> Result<usize, ChildPtyError> {
        self.ensure_live_input()?;
        if self.input_poisoned {
            return Err(ChildPtyError::InputPoisoned);
        }
        if !self.input_pending.is_empty() {
            return Err(ChildPtyError::InputBackpressure { pending: self.input_pending.len() });
        }
        if bytes.len() > MAX_CHILD_PTY_INPUT_BYTES {
            return Err(ChildPtyError::InputLimit {
                actual: bytes.len(),
                maximum: MAX_CHILD_PTY_INPUT_BYTES,
            });
        }
        if bytes.is_empty() {
            return Ok(0);
        }
        self.write_input_record(bytes)
    }

    /// Retry the retained suffix of a backpressured input record.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::InputBackpressure`] when the PTY still cannot
    /// accept the suffix, [`ChildPtyError::InputPoisoned`] after an
    /// unrecoverable earlier failure, or the same lifecycle/write errors as
    /// [`Self::write_input`].
    pub(crate) fn drain_input(&mut self) -> Result<usize, ChildPtyError> {
        self.ensure_live_input()?;
        if self.input_poisoned {
            return Err(ChildPtyError::InputPoisoned);
        }
        if self.input_pending.is_empty() {
            return Ok(0);
        }
        let pending = std::mem::take(&mut self.input_pending);
        self.write_input_record(&pending)
    }

    fn write_input_record(&mut self, bytes: &[u8]) -> Result<usize, ChildPtyError> {
        let Some(_) = self.writer.as_ref() else {
            return Err(ChildPtyError::Closed);
        };
        let mut offset = 0;
        let mut interrupted: usize = 0;
        while offset < bytes.len() {
            let remaining = bytes.len() - offset;
            let result = self.writer.as_mut().map(|writer| writer.write(&bytes[offset..]));
            let result = result.ok_or(ChildPtyError::Closed)?;
            match result {
                Ok(0) => {
                    self.input_backpressured = true;
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    return Err(ChildPtyError::Write(io::ErrorKind::WouldBlock));
                }
                Ok(written) if written <= remaining => {
                    offset += written;
                    interrupted = 0;
                }
                Ok(_) => {
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(io::ErrorKind::InvalidData));
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                    interrupted = interrupted.saturating_add(1);
                    if interrupted <= MAX_CHILD_PTY_INTERRUPTED_WRITES {
                        continue;
                    }
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(io::ErrorKind::Interrupted));
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    self.input_backpressured = true;
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    return Err(ChildPtyError::Write(error.kind()));
                }
                Err(error) => {
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(error.kind()));
                }
            }
        }
        let mut interrupted: usize = 0;
        loop {
            let result = self.writer.as_mut().map(Write::flush).ok_or(ChildPtyError::Closed)?;
            match result {
                Ok(()) => break,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                    interrupted = interrupted.saturating_add(1);
                    if interrupted <= MAX_CHILD_PTY_INTERRUPTED_WRITES {
                        continue;
                    }
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(io::ErrorKind::Interrupted));
                }
                Err(error) => {
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(error.kind()));
                }
            }
        }
        self.input_backpressured = false;
        Ok(offset)
    }

    /// Resize the PTY and both nested child screens as one ordered update.
    ///
    /// The model validates the dimensions before the platform ioctl runs, so
    /// an invalid request cannot leave the PTY and its nested model divergent.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::Closed`] when the child is no longer live,
    /// [`ChildPtyError::InvalidDimensions`] when the request exceeds model
    /// bounds, [`ChildPtyError::Resize`] when the PTY ioctl fails, or
    /// [`ChildPtyError::Model`] when the model rejects the update.
    pub(crate) fn resize(&mut self, size: TerminalSize) -> Result<TerminalSize, ChildPtyError> {
        self.ensure_live_input()?;
        if !size.is_valid()
            || usize::from(size.columns) > self.options.model_limits.max_columns
            || usize::from(size.rows) > self.options.model_limits.max_rows
        {
            return Err(ChildPtyError::InvalidDimensions(size));
        }
        if size == self.options.size {
            return Ok(size);
        }

        let mut model = self.model.clone();
        model
            .resize(usize::from(size.columns), usize::from(size.rows))
            .map_err(ChildPtyError::Model)?;
        let Some(resizer) = self.resizer.as_ref() else {
            return Err(ChildPtyError::Resize(io::ErrorKind::Unsupported));
        };
        resizer.resize(size).map_err(|error| ChildPtyError::Resize(error.kind()))?;
        self.model = model;
        self.options.size = size;
        Ok(size)
    }

    fn ensure_live_input(&self) -> Result<(), ChildPtyError> {
        if self.state != ChildPtyState::Running
            || !self.child_active.load(Ordering::Acquire)
            || self.reader_closed
        {
            return Err(ChildPtyError::Closed);
        }
        Ok(())
    }

    /// Return the number of parser diagnostics observed by this owner.
    #[must_use]
    pub const fn diagnostic_count(&self) -> usize {
        self.diagnostics
    }

    /// Return the most recent parser diagnostic, if one was observed.
    #[must_use]
    pub const fn last_diagnostic(&self) -> Option<ChildVtDiagnostic> {
        self.last_diagnostic
    }

    /// Consume currently available reader/process events without blocking.
    ///
    /// # Errors
    ///
    /// Returns a parser-model, output-limit, task, or cleanup error. The
    /// owner still transitions to a terminal failed state before returning.
    pub fn poll(&mut self) -> Result<ChildPtyPoll, ChildPtyError> {
        if self.receiver.is_none() {
            self.finish_pending_cleanup()?;
            return Ok(ChildPtyPoll { state: self.state, ..ChildPtyPoll::default() });
        }
        let mut progress = ChildPtyPoll { state: self.state, ..ChildPtyPoll::default() };
        loop {
            let event = self.receiver.as_ref().map(Receiver::try_recv);
            let Some(event) = event else { break };
            match event {
                Ok(event) => {
                    progress.events = progress.events.saturating_add(1);
                    self.handle_event(event, &mut progress)?;
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.reader_closed = true;
                    if self.exit.is_none() {
                        let error = ChildPtyError::EventChannelClosed;
                        let _ = self.fail_and_cleanup(error);
                        return Err(error);
                    }
                    break;
                }
            }
        }
        self.finish_if_ready()?;
        progress.state = self.state;
        Ok(progress)
    }

    /// Block while consuming child events until the child and reader finish.
    ///
    /// # Errors
    ///
    /// Returns the first parser-model, output-limit, task, or cleanup error.
    pub fn wait(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        loop {
            if self.receiver.is_none() {
                self.finish_pending_cleanup()?;
                return Ok(self.snapshot());
            }
            self.poll()?;
            if !self.snapshot().cleanup_pending {
                return Ok(self.snapshot());
            }
            let event = match self.receiver.as_ref() {
                Some(receiver) => receiver.recv(),
                None => return Ok(self.snapshot()),
            };
            if let Ok(event) = event {
                let mut progress = ChildPtyPoll::default();
                self.handle_event(event, &mut progress)?;
                self.finish_if_ready()?;
            } else {
                self.reader_closed = true;
                let error = ChildPtyError::EventChannelClosed;
                let _ = self.fail_and_cleanup(error);
                return Err(error);
            }
        }
    }

    /// Stop the child and synchronously release its PTY/task ownership.
    ///
    /// # Errors
    ///
    /// Returns a termination or task-cleanup error while still releasing all
    /// resources that can be released safely.
    pub fn cancel(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        if self.state == ChildPtyState::Closed && !self.cleanup_pending() {
            return Ok(self.snapshot());
        }
        if self.receiver.is_none() {
            self.finish_pending_cleanup()?;
            if !self.cleanup_pending() {
                return Ok(self.snapshot());
            }
        }
        self.stop_reason = Some(ChildPtyStopReason::Cancelled);
        self.state = ChildPtyState::Stopping;
        if let Err(error) = self.terminate_resources(true) {
            self.state = ChildPtyState::Failed;
            return Err(error);
        }
        if self.error.is_none() {
            self.state = ChildPtyState::Exited;
        } else {
            self.state = ChildPtyState::Failed;
        }
        Ok(self.snapshot())
    }

    /// Close the owner, stopping an active child first.
    ///
    /// # Errors
    ///
    /// Returns a termination or task-cleanup error while still finalizing the
    /// owner as closed.
    pub fn close(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        if self.state == ChildPtyState::Closed && !self.cleanup_pending() {
            return Ok(self.snapshot());
        }
        self.close_requested = true;
        if self.receiver.is_some() {
            self.stop_reason = Some(ChildPtyStopReason::Shutdown);
            self.state = ChildPtyState::Stopping;
            if let Err(error) = self.terminate_resources(true) {
                self.state = ChildPtyState::Closed;
                return Err(error);
            }
        } else {
            if let Err(error) = self.finish_pending_cleanup() {
                self.state = ChildPtyState::Closed;
                return Err(error);
            }
            if self.cleanup_pending() {
                self.stop_reason = Some(ChildPtyStopReason::Shutdown);
                self.state = ChildPtyState::Stopping;
                if let Err(error) = self.terminate_resources(true) {
                    self.state = ChildPtyState::Closed;
                    return Err(error);
                }
            }
        }
        self.state = ChildPtyState::Closed;
        Ok(self.snapshot())
    }

    /// Alias for [`Self::close`], useful for parent-shutdown hooks.
    ///
    /// # Errors
    ///
    /// Returns a termination or task-cleanup error while still finalizing the
    /// owner as closed.
    pub fn shutdown(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        self.close()
    }

    fn handle_event(
        &mut self,
        event: ChildPtyEvent,
        progress: &mut ChildPtyPoll,
    ) -> Result<(), ChildPtyError> {
        match event {
            ChildPtyEvent::Output(bytes) => {
                decrement_buffered(
                    &self.buffered_output_bytes,
                    bytes.len(),
                    self.reader_wake.as_ref(),
                );
                if self.state != ChildPtyState::Running {
                    return Ok(());
                }
                let actual = self.output_bytes.saturating_add(bytes.len());
                if actual > self.options.limits.max_output_bytes {
                    let error = ChildPtyError::OutputLimit {
                        actual,
                        maximum: self.options.limits.max_output_bytes,
                    };
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
                self.output_bytes = actual;
                let feed = self.parser.feed(&bytes);
                self.record_feed(&feed, progress);
                if let Err(error) = self.model.apply_feed(&feed) {
                    let error = ChildPtyError::Model(error);
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
            }
            ChildPtyEvent::ReaderClosed => {
                self.reader_closed = true;
                self.reader_active.store(false, Ordering::Release);
                let feed = self.parser.end_of_stream();
                self.record_feed(&feed, progress);
                if let Err(error) = self.model.apply_feed(&feed) {
                    let error = ChildPtyError::Model(error);
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
            }
            ChildPtyEvent::ReaderFailed(kind) => {
                self.reader_closed = true;
                let error = ChildPtyError::Read(kind);
                let _ = self.fail_and_cleanup(error);
                return Err(error);
            }
            ChildPtyEvent::Exited(exit) => {
                self.exit = Some(exit);
                self.child_active.store(false, Ordering::Release);
            }
            ChildPtyEvent::ProcessFailed(kind) => {
                let error = ChildPtyError::Process(kind);
                let _ = self.fail_and_cleanup(error);
                return Err(error);
            }
        }
        Ok(())
    }

    fn record_feed(&mut self, feed: &ChildVtFeed, progress: &mut ChildPtyPoll) {
        progress.output_bytes = progress.output_bytes.saturating_add(feed.accepted_bytes);
        progress.operations = progress.operations.saturating_add(feed.operations.len());
        progress.diagnostics = progress.diagnostics.saturating_add(feed.diagnostics.len());
        self.diagnostics =
            self.diagnostics.saturating_add(feed.diagnostics.len()).min(MAX_CHILD_PTY_DIAGNOSTICS);
        self.last_diagnostic = feed.diagnostics.last().copied();
    }

    fn finish_if_ready(&mut self) -> Result<(), ChildPtyError> {
        if self.exit.is_none() || !self.reader_closed || self.receiver.is_none() {
            return Ok(());
        }
        if self.error.is_none()
            && !self.stop_reason.is_some_and(|reason| reason == ChildPtyStopReason::Failed)
        {
            if let Some(exit) = self.exit {
                if !exit.success() {
                    self.error = Some(ChildPtyError::ProcessExit(exit));
                }
            }
        }
        let cleanup_error = self.terminate_resources(false).err();
        self.state = if self.close_requested {
            ChildPtyState::Closed
        } else if self.error.is_some() {
            ChildPtyState::Failed
        } else {
            ChildPtyState::Exited
        };
        cleanup_error.map_or(Ok(()), Err)
    }

    fn fail_and_cleanup(&mut self, error: ChildPtyError) -> Result<(), ChildPtyError> {
        if self.error.is_none() {
            self.error = Some(error);
        }
        self.stop_reason = Some(ChildPtyStopReason::Failed);
        self.state = ChildPtyState::Stopping;
        let result = self.terminate_resources(true);
        self.state = ChildPtyState::Failed;
        result
    }

    fn terminate_resources(&mut self, kill: bool) -> Result<(), ChildPtyError> {
        self.cancelled.store(true, Ordering::Release);
        let reader_wake = self.reader_wake.take();
        if let Some(reader_wake) = reader_wake.as_ref() {
            reader_wake.unpark();
        }
        self.writer = None;
        self.resizer = None;
        self.input_pending.clear();
        self.input_backpressured = false;
        self.input_poisoned = true;
        self.receiver = None;
        self.backpressured.store(false, Ordering::Release);
        self.buffered_output_bytes.store(0, Ordering::Release);
        let mut cleanup_error = None;
        let mut kill_failed = false;
        if let Some(reader_control) = self.reader_control.as_ref() {
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| reader_control.interrupt()))
                .is_err()
            {
                let failure = ChildPtyError::Cleanup("reader-control");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            }
        }
        if kill {
            if let Some(killer) = self.killer.as_ref() {
                if let Err(error) = killer.kill() {
                    if error.kind() != io::ErrorKind::NotFound {
                        kill_failed = true;
                        let failure = ChildPtyError::Kill(error.kind());
                        self.error.get_or_insert(failure);
                        cleanup_error = Some(failure);
                    }
                }
            }
        }
        if let Some(task) = self.reader_task.take() {
            for _ in 0..CHILD_PTY_CLEANUP_CHECKS {
                if task.is_finished() {
                    break;
                }
                thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
            }
            if !task.is_finished() {
                self.reader_task = Some(task);
                self.reader_wake = reader_wake;
                let failure = ChildPtyError::Cleanup("reader-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            } else if task.join().is_err() {
                let failure = ChildPtyError::Cleanup("reader-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            } else {
                self.reader_control = None;
            }
        } else {
            self.reader_control = None;
        }
        if let Some(task) = self.waiter_task.take() {
            if kill_failed {
                for _ in 0..CHILD_PTY_CLEANUP_CHECKS {
                    if task.is_finished() {
                        break;
                    }
                    thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
                }
            }
            if kill_failed && !task.is_finished() {
                self.waiter_task = Some(task);
            } else if task.join().is_err() {
                let failure = ChildPtyError::Cleanup("waiter-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            }
        }
        if self.waiter_task.is_none() {
            self.killer = None;
        }
        if self.exit.is_none() && self.waiter_task.is_none() {
            if let Ok(mut slot) = self.exit_slot.lock() {
                self.exit = slot.take();
            }
        }
        if self.reader_task.is_none() {
            self.reader_active.store(false, Ordering::Release);
        }
        if self.waiter_task.is_none() {
            self.child_active.store(false, Ordering::Release);
        }
        if let Some(error) = cleanup_error { Err(error) } else { Ok(()) }
    }
}

impl Drop for ChildPty {
    fn drop(&mut self) {
        if self.cleanup_pending() {
            self.stop_reason.get_or_insert(ChildPtyStopReason::Shutdown);
            self.state = ChildPtyState::Stopping;
            let _ = self.terminate_resources(true);
            self.state = ChildPtyState::Closed;
        }
    }
}

/// Alias naming the child PTY owner as a session.
pub type ChildPtySession = ChildPty;

struct ReaderControl {
    sender: SyncSender<ChildPtyEvent>,
    cancelled: Arc<AtomicBool>,
    reader_active: Arc<AtomicBool>,
    backpressured: Arc<AtomicBool>,
    buffered_output_bytes: Arc<AtomicUsize>,
    maximum_buffered_output_bytes: usize,
}

fn read_child_pty(mut reader: ChildPtyReader, control: &ReaderControl, read_bytes: usize) {
    let mut buffer = vec![0_u8; read_bytes];
    loop {
        if control.cancelled.load(Ordering::Acquire) {
            break;
        }
        match reader.read(&mut buffer) {
            Ok(0) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderClosed,
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
            Ok(count) if count <= buffer.len() => {
                let bytes = buffer[..count].to_vec();
                if !send_event(
                    &control.sender,
                    ChildPtyEvent::Output(bytes),
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    count,
                    control.maximum_buffered_output_bytes,
                ) {
                    break;
                }
            }
            Ok(_) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderFailed(io::ErrorKind::InvalidData),
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if !control.cancelled.load(Ordering::Acquire) {
                    thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
                }
            }
            Err(error) if pty_eof(&error) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderClosed,
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
            Err(error) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderFailed(error.kind()),
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
        }
    }
    control.reader_active.store(false, Ordering::Release);
}

fn send_event(
    sender: &SyncSender<ChildPtyEvent>,
    event: ChildPtyEvent,
    cancelled: &AtomicBool,
    backpressured: &AtomicBool,
    buffered_output_bytes: &AtomicUsize,
    output_bytes: usize,
    maximum_buffered_output_bytes: usize,
) -> bool {
    if output_bytes != 0
        && !reserve_buffered(
            buffered_output_bytes,
            output_bytes,
            maximum_buffered_output_bytes,
            cancelled,
            backpressured,
        )
    {
        return false;
    }
    match sender.try_send(event) {
        Ok(()) => {
            backpressured.store(false, Ordering::Release);
            true
        }
        Err(TrySendError::Disconnected(_)) => {
            release_buffered(buffered_output_bytes, output_bytes);
            false
        }
        Err(TrySendError::Full(event)) => {
            backpressured.store(true, Ordering::Release);
            if cancelled.load(Ordering::Acquire) {
                release_buffered(buffered_output_bytes, output_bytes);
                return false;
            }
            if sender.send(event).is_ok() {
                backpressured.store(false, Ordering::Release);
                true
            } else {
                release_buffered(buffered_output_bytes, output_bytes);
                false
            }
        }
    }
}

fn reserve_buffered(
    buffered: &AtomicUsize,
    amount: usize,
    maximum: usize,
    cancelled: &AtomicBool,
    backpressured: &AtomicBool,
) -> bool {
    if amount > maximum {
        return false;
    }
    loop {
        if cancelled.load(Ordering::Acquire) {
            return false;
        }
        let current = buffered.load(Ordering::Acquire);
        let Some(next) = current.checked_add(amount) else {
            return false;
        };
        if next > maximum {
            backpressured.store(true, Ordering::Release);
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
            continue;
        }
        if buffered.compare_exchange(current, next, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            return true;
        }
    }
}

fn release_buffered(buffered: &AtomicUsize, amount: usize) {
    if amount == 0 {
        return;
    }
    let previous = buffered.fetch_sub(amount, Ordering::AcqRel);
    if previous < amount {
        buffered.store(0, Ordering::Release);
    }
}

fn decrement_buffered(buffered: &AtomicUsize, amount: usize, reader_wake: Option<&thread::Thread>) {
    release_buffered(buffered, amount);
    if let Some(reader_wake) = reader_wake {
        reader_wake.unpark();
    }
}

#[cfg(unix)]
fn pty_eof(error: &io::Error) -> bool {
    error.raw_os_error() == Some(rustix::io::Errno::IO.raw_os_error())
}

#[cfg(not(unix))]
const fn pty_eof(_error: &io::Error) -> bool {
    false
}

#[cfg(all(not(unix), not(windows)))]
const fn unsupported_platform_name() -> &'static str {
    "unsupported"
}

#[cfg(windows)]
const fn unsupported_platform_name() -> &'static str {
    "windows"
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug, Default)]
pub struct PosixChildPtySpawner;

#[cfg(unix)]
impl ChildPtySpawner for PosixChildPtySpawner {
    fn spawn(
        &self,
        command: &ChildPtyCommand,
        size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        spawn_posix(command, size)
    }
}

#[cfg(unix)]
#[expect(
    unsafe_code,
    reason = "std::process::Command::pre_exec is the POSIX child-session boundary."
)]
fn spawn_posix(
    command: &ChildPtyCommand,
    size: TerminalSize,
) -> Result<ChildPtyParts, ChildPtyError> {
    use std::fs::File;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    use rustix::fs::{Mode, OFlags, open};
    use rustix::process::{ioctl_tiocsctty, setsid};
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
    use rustix::termios::{Winsize, tcsetwinsize};

    let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)
        .map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    mark_cloexec(&master).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    grantpt(&master).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    unlockpt(&master).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let slave_name =
        ptsname(&master, Vec::new()).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let slave = open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())
        .map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let window = Winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 };
    tcsetwinsize(&master, window)
        .or_else(|_| tcsetwinsize(&slave, window))
        .map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let slave = File::from(slave);
    let ctty = slave.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    mark_cloexec(&ctty).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let stdin = slave.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let stdout = slave.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let stderr = slave;
    let master = File::from(master);
    let reader = master.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    set_nonblocking(&reader).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let resize_master = master.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let writer = master;

    let mut process = Command::new(&command.executable);
    process.args(&command.args);
    if let Some(cwd) = &command.cwd {
        process.current_dir(cwd);
    }
    process.stdin(Stdio::from(stdin)).stdout(Stdio::from(stdout)).stderr(Stdio::from(stderr));
    // SAFETY: the closure only invokes async-signal-safe POSIX setup before
    // exec. It owns the cloned slave descriptor and does not touch parent
    // state.
    unsafe {
        process.pre_exec(move || {
            setsid().map_err(io::Error::from)?;
            ioctl_tiocsctty(&ctty).map_err(io::Error::from)?;
            Ok(())
        });
    }
    let child = process.spawn().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let pid = rustix::process::Pid::from_child(&child);
    let process = PosixChildProcess {
        state: Arc::new(Mutex::new(PosixChildState { child, pid, reaped: false })),
        resize_master: Arc::new(resize_master),
    };
    Ok(ChildPtyParts {
        reader: ChildPtyReader::nonblocking(reader),
        writer: Box::new(writer),
        process: Box::new(process),
    })
}

#[cfg(unix)]
fn mark_cloexec<Fd: rustix::fd::AsFd>(fd: Fd) -> io::Result<()> {
    let mut flags = rustix::io::fcntl_getfd(&fd)?;
    flags.insert(rustix::io::FdFlags::CLOEXEC);
    Ok(rustix::io::fcntl_setfd(&fd, flags)?)
}

#[cfg(unix)]
fn set_nonblocking<Fd: rustix::fd::AsFd>(fd: Fd) -> io::Result<()> {
    let mut flags = rustix::fs::fcntl_getfl(&fd)?;
    flags.insert(rustix::fs::OFlags::NONBLOCK);
    Ok(rustix::fs::fcntl_setfl(&fd, flags)?)
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildProcess {
    state: Arc<Mutex<PosixChildState>>,
    resize_master: Arc<std::fs::File>,
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildState {
    child: std::process::Child,
    pid: rustix::process::Pid,
    reaped: bool,
}

#[cfg(unix)]
impl ChildPtyProcess for PosixChildProcess {
    fn try_wait(&mut self) -> io::Result<Option<ChildPtyExit>> {
        use std::os::unix::process::ExitStatusExt;

        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("child PTY process state lock poisoned"))?;
        if state.reaped {
            return Err(io::Error::from(io::ErrorKind::NotFound));
        }
        let status = match state.child.try_wait() {
            Ok(status) => status,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => return Ok(None),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                state.reaped = true;
                return Err(error);
            }
            Err(error) => return Err(error),
        };
        let Some(status) = status else { return Ok(None) };
        state.reaped = true;
        Ok(Some(ChildPtyExit { code: status.code(), signal: status.signal() }))
    }

    fn wait(&mut self) -> io::Result<ChildPtyExit> {
        loop {
            if let Some(exit) = self.try_wait()? {
                return Ok(exit);
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
    }

    fn killer(&self) -> Box<dyn ChildPtyKiller> {
        Box::new(PosixChildKiller { state: Arc::clone(&self.state) })
    }

    fn resizer(&self) -> Box<dyn ChildPtyResizer> {
        Box::new(PosixChildPtyResizer { master: Arc::clone(&self.resize_master) })
    }
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildPtyResizer {
    master: Arc<std::fs::File>,
}

#[cfg(unix)]
impl ChildPtyResizer for PosixChildPtyResizer {
    fn resize(&self, size: TerminalSize) -> io::Result<()> {
        use rustix::termios::{Winsize, tcsetwinsize};

        let window =
            Winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 };
        tcsetwinsize(self.master.as_ref(), window).map_err(io::Error::from)
    }
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildKiller {
    state: Arc<Mutex<PosixChildState>>,
}

#[cfg(unix)]
impl ChildPtyKiller for PosixChildKiller {
    fn kill(&self) -> io::Result<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("child PTY process state lock poisoned"))?;
        if state.reaped {
            return Err(io::Error::from(io::ErrorKind::NotFound));
        }
        match rustix::process::kill_process_group(state.pid, rustix::process::Signal::KILL) {
            Ok(()) => Ok(()),
            Err(group_error) => state.child.kill().map_err(|_| io::Error::from(group_error)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ChildVtMode, ChildVtOperation};
    use std::collections::VecDeque;
    use std::io::Cursor;
    use std::sync::Barrier;

    #[cfg(unix)]
    #[test]
    fn local_posix_child_output_enters_only_the_child_model() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
        options.command.args = vec![String::from("-c"), String::from("printf 'child\\n'")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        let snapshot = child.wait().expect("child PTY wait");
        assert_eq!(snapshot.state, ChildPtyState::Exited);
        assert_eq!(snapshot.exit, Some(ChildPtyExit { code: Some(0), signal: None }));
        assert!(!snapshot.child_active);
        assert!(!snapshot.reader_active);
        assert!(!snapshot.cleanup_pending);
        assert!(child.model().text().contains("child"));
        assert!(child.parser().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn local_nonzero_exit_is_failed_and_reaped() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
        options.command.args = vec![String::from("-c"), String::from("exit 7")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        let snapshot = child.wait().expect("child PTY wait");
        assert_eq!(snapshot.state, ChildPtyState::Failed);
        assert_eq!(snapshot.exit.map(|exit| exit.code), Some(Some(7)));
        assert!(
            matches!(snapshot.error, Some(ChildPtyError::ProcessExit(exit)) if exit.code == Some(7))
        );
        assert!(!snapshot.child_active);
        assert!(!snapshot.reader_active);
        assert!(!snapshot.cleanup_pending);
    }

    #[cfg(unix)]
    #[test]
    fn signal_exit_is_reported_as_a_child_failure() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
        options.command.args = vec![String::from("-c"), String::from("kill -TERM $$")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        let snapshot = child.wait().expect("child PTY wait");
        assert_eq!(snapshot.state, ChildPtyState::Failed);
        assert_eq!(snapshot.exit.map(|exit| exit.signal), Some(Some(15)));
        assert!(matches!(snapshot.error, Some(ChildPtyError::ProcessExit(_))));
        assert!(!snapshot.cleanup_pending);
    }

    #[cfg(unix)]
    #[test]
    fn cancel_closes_a_running_child_and_all_tasks() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
        options.command.args = vec![String::from("-c"), String::from("sleep 60")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        let snapshot = child.cancel().expect("cancel child PTY");
        assert_eq!(snapshot.state, ChildPtyState::Exited);
        assert_eq!(snapshot.stop_reason, Some(ChildPtyStopReason::Cancelled));
        assert!(snapshot.exit.is_some());
        assert!(!snapshot.child_active);
        assert!(!snapshot.reader_active);
        assert!(!snapshot.cleanup_pending);
        child.close().expect("close cancelled child PTY");
    }

    #[test]
    fn first_task_spawn_failure_keeps_ineffectively_killed_process_owned() {
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::waiting_without_release(
            ChildPtyExit { code: None, signal: Some(9) },
            true,
        );
        let spawner = WouldBlockSpawner { process: process.clone() };
        let error = spawn_with_injected_task_failure(options, spawner, 1, &process);
        assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
        assert_eq!(process.kill_count(), 1);
        assert!(!process.reaped());

        process.release.store(true, Ordering::Release);
        for _ in 0..128 {
            if process.reaped() {
                break;
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        assert!(process.reaped());
    }

    #[test]
    fn second_task_spawn_failure_bounds_cleanup_without_dropping_the_waiter() {
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::waiting_without_release(
            ChildPtyExit { code: None, signal: Some(9) },
            true,
        );
        let spawner = WouldBlockSpawner { process: process.clone() };
        let error = spawn_with_injected_task_failure(options, spawner, 2, &process);
        assert_eq!(error, ChildPtyError::Cleanup("reader-task"));
        assert_eq!(process.kill_count(), 1);
        assert!(!process.reaped());

        process.release.store(true, Ordering::Release);
        for _ in 0..128 {
            if process.reaped() {
                break;
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        assert!(process.reaped());
    }

    #[test]
    fn cleanup_thread_spawn_failure_is_retried_and_reaped() {
        let _serial = hold_test_construction_serial();
        wait_for_pending_construction_cleanup(&[]);
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::waiting_without_release(
            ChildPtyExit { code: None, signal: Some(9) },
            true,
        );
        let spawner = WouldBlockSpawner { process: process.clone() };
        let error = spawn_with_injected_task_failures_current(options, spawner, 1, 1);
        assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
        assert_eq!(pending_construction_cleanup_len(), 1);
        assert!(!process.reaped());

        prune_pending_construction_cleanup();
        assert_eq!(pending_construction_cleanup_len(), 1);
        assert_eq!(process.kill_count(), 2);
        process.release.store(true, Ordering::Release);
        wait_for_pending_construction_cleanup(std::slice::from_ref(&process));
    }

    #[test]
    fn successful_kill_reaps_construction_cleanup_without_registry_residue() {
        let _serial = hold_test_construction_serial();
        wait_for_pending_construction_cleanup(&[]);
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = WouldBlockSpawner { process: process.clone() };
        let error = spawn_with_injected_task_failures_current(options, spawner, 1, 0);
        assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
        assert!(process.reaped());
        assert_eq!(pending_construction_cleanup_len(), 0);
    }

    #[test]
    fn construction_cleanup_registry_is_bounded_and_recovers_after_release() {
        let _serial = hold_test_construction_serial();
        wait_for_pending_construction_cleanup(&[]);
        let mut processes = Vec::new();
        for _ in 0..MAX_PENDING_CONSTRUCTION_CLEANUP {
            let process = FakeProcess::waiting_without_release(
                ChildPtyExit { code: None, signal: Some(9) },
                true,
            );
            let spawner = WouldBlockSpawner { process: process.clone() };
            let error = spawn_with_injected_task_failures_current(
                ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
                spawner,
                1,
                0,
            );
            assert_eq!(error, ChildPtyError::Cleanup("waiter-task"));
            processes.push(process);
        }
        assert_eq!(pending_construction_cleanup_len(), MAX_PENDING_CONSTRUCTION_CLEANUP);

        let probe = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let rejected = ChildPty::spawn_with(
            ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
            &WouldBlockSpawner { process: probe.clone() },
        );
        assert!(matches!(rejected, Err(ChildPtyError::Cleanup("construction-cleanup-capacity"))));
        assert_eq!(probe.kill_count(), 0);

        for process in &processes {
            process.release.store(true, Ordering::Release);
        }
        wait_for_pending_construction_cleanup(&processes);

        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(Vec::new(), process);
        let mut child =
            ChildPty::spawn_with(ChildPtyOptions::new("fake", TerminalSize::new(12, 3)), &spawner)
                .expect("construction cleanup capacity should recover");
        assert_eq!(child.wait().expect("recovered child").state, ChildPtyState::Exited);
    }

    #[test]
    fn concurrent_construction_does_not_wait_on_a_slow_spawner() {
        let _serial = hold_test_construction_serial();
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let first_spawner = SlowSpawner {
            entered: Arc::clone(&entered),
            release: Arc::clone(&release),
            process: FakeProcess::new(ChildPtyExit { code: Some(0), signal: None }),
        };
        let (first_sender, first_receiver) = mpsc::channel();
        let first = thread::spawn(move || {
            TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
            let result = ChildPty::spawn_with(
                ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
                &first_spawner,
            )
            .and_then(|mut child| child.wait().map(|_| ()));
            let _ = first_sender.send(result);
        });
        entered.wait();

        let (second_sender, second_receiver) = mpsc::channel();
        let second = thread::spawn(move || {
            TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
            let spawner = FakeSpawner::new(
                Vec::new(),
                FakeProcess::new(ChildPtyExit { code: Some(0), signal: None }),
            );
            let result = ChildPty::spawn_with(
                ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
                &spawner,
            )
            .and_then(|mut child| child.wait().map(|_| ()));
            let _ = second_sender.send(result);
        });
        let second_result = second_receiver
            .recv_timeout(Duration::from_millis(250))
            .expect("a slow spawner must not block another construction");
        assert!(second_result.is_ok());
        release.wait();
        assert!(
            first_receiver
                .recv_timeout(Duration::from_secs(1))
                .expect("slow construction result")
                .is_ok()
        );
        first.join().expect("slow construction thread");
        second.join().expect("concurrent construction thread");
    }

    #[test]
    fn reentrant_spawner_can_construct_a_nested_child() {
        let _serial = hold_test_construction_serial();
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
        let nested_done = Arc::new(AtomicBool::new(false));
        let spawner = ReentrantSpawner {
            process: FakeProcess::new(ChildPtyExit { code: Some(0), signal: None }),
            nested_done: Arc::clone(&nested_done),
        };
        let result =
            ChildPty::spawn_with(ChildPtyOptions::new("fake", TerminalSize::new(12, 3)), &spawner)
                .and_then(|mut child| child.wait().map(|_| ()));
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(false));
        assert!(result.is_ok(), "reentrant construction failed: {result:?}");
        assert!(nested_done.load(Ordering::Acquire));
    }

    #[cfg(unix)]
    #[test]
    fn close_does_not_wait_for_a_detached_slave_holder() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(40, 8));
        options.command.args =
            vec![String::from("-c"), String::from("setsid sh -c 'sleep 1' & exit 0")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        for _ in 0..128 {
            child.poll().expect("poll detached child");
            if !child.snapshot().child_active {
                break;
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        assert!(!child.snapshot().child_active);
        let snapshot = child.close().expect("close detached child");
        assert_eq!(snapshot.state, ChildPtyState::Closed);
        assert!(!snapshot.reader_active);
        assert!(!snapshot.cleanup_pending);
    }

    #[test]
    fn reader_control_interrupts_a_read_blocked_inside_the_reader() {
        let (mut cancelled, entered, release, cancelled_process) = blocked_child();
        entered.wait();
        let cancelled_snapshot =
            bounded_cleanup(&release, move || cancelled.cancel()).expect("cancel blocked child");
        assert!(!cancelled_snapshot.cleanup_pending);
        assert!(!cancelled_snapshot.reader_active);
        assert!(!cancelled_snapshot.child_active);
        assert_eq!(cancelled_process.kill_count(), 1);
        assert!(cancelled_process.reaped());

        let (mut closed, entered, release, closed_process) = blocked_child();
        entered.wait();
        let closed_snapshot =
            bounded_cleanup(&release, move || closed.close()).expect("close blocked child");
        assert_eq!(closed_snapshot.state, ChildPtyState::Closed);
        assert!(!closed_snapshot.cleanup_pending);
        assert!(!closed_snapshot.reader_active);
        assert!(!closed_snapshot.child_active);
        assert_eq!(closed_process.kill_count(), 1);
        assert!(closed_process.reaped());

        let (dropped, entered, release, dropped_process) = blocked_child();
        entered.wait();
        bounded_cleanup(&release, move || drop(dropped));
        assert_eq!(dropped_process.kill_count(), 1);
        assert!(dropped_process.reaped());
    }

    #[test]
    fn injected_output_is_incrementally_parsed_and_bounded() {
        let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        options.limits = ChildPtyLimits {
            max_output_bytes: 32,
            max_buffered_output_bytes: 16,
            max_read_bytes: 8,
        };
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(b"hi\n".to_vec(), process.clone());
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        let snapshot = child.wait().expect("fake PTY wait");
        assert_eq!(snapshot.state, ChildPtyState::Exited);
        assert_eq!(child.model().text_at(0, 0), Some("h"));
        assert_eq!(child.model().text_at(0, 1), Some("i"));
        assert_eq!(process.kill_count(), 0);
    }

    #[test]
    fn reader_backpressure_stays_bounded_until_owner_drains_or_cancels() {
        let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        options.limits = ChildPtyLimits {
            max_output_bytes: 128,
            max_buffered_output_bytes: 10,
            max_read_bytes: 6,
        };
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(vec![b'x'; 64], process.clone());
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        for _ in 0..256 {
            if child.snapshot().backpressured {
                break;
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        let pending = child.snapshot();
        assert!(pending.backpressured);
        assert!(pending.buffered_output_bytes <= 10);
        let cancelled = child.cancel().expect("cancel backpressured child");
        assert!(!cancelled.cleanup_pending);
        assert!(!cancelled.reader_active);
        assert!(!cancelled.child_active);
        assert_eq!(cancelled.buffered_output_bytes, 0);
        assert_eq!(process.kill_count(), 1);
    }

    #[test]
    fn cancellation_wakes_a_nonblocking_reader_even_when_kill_fails() {
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, true);
        let spawner = WouldBlockSpawner { process };
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        let error = child.cancel().expect_err("kill failure");
        assert!(matches!(error, ChildPtyError::Kill(io::ErrorKind::PermissionDenied)));
        let snapshot = child.snapshot();
        assert_eq!(snapshot.state, ChildPtyState::Failed);
        assert!(!snapshot.reader_active);
        assert!(!snapshot.child_active);
        assert!(!snapshot.cleanup_pending);
        assert_eq!(snapshot.exit, Some(ChildPtyExit { code: None, signal: Some(9) }));
    }

    #[test]
    fn kill_failure_returns_boundedly_and_later_reaps_the_waiter() {
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::waiting_without_release(
            ChildPtyExit { code: None, signal: Some(9) },
            true,
        );
        let release = Arc::clone(&process.release);
        let spawner = WouldBlockSpawner { process };
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        let error = child.cancel().expect_err("kill failure");
        assert!(matches!(error, ChildPtyError::Kill(io::ErrorKind::PermissionDenied)));
        assert!(child.snapshot().cleanup_pending);
        assert!(child.snapshot().child_active);
        release.store(true, Ordering::Release);
        for _ in 0..64 {
            child.poll().expect("reap pending waiter");
            if !child.snapshot().cleanup_pending {
                break;
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        assert!(!child.snapshot().cleanup_pending);
        assert!(!child.snapshot().child_active);
        assert_eq!(child.snapshot().exit, Some(ChildPtyExit { code: None, signal: Some(9) }));
    }

    #[test]
    fn producer_consumer_races_never_exceed_a_nondivisible_byte_budget() {
        let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        options.limits = ChildPtyLimits {
            max_output_bytes: 2_048,
            max_buffered_output_bytes: 10,
            max_read_bytes: 6,
        };
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(vec![b'x'; 1_024], process);
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        for _ in 0..512 {
            assert!(child.snapshot().buffered_output_bytes <= 10);
            let progress = child.poll().expect("poll output");
            assert!(child.snapshot().buffered_output_bytes <= 10);
            if !child.snapshot().cleanup_pending {
                assert_eq!(progress.state, ChildPtyState::Exited);
                break;
            }
            thread::yield_now();
        }
        let snapshot = child.wait().expect("fake PTY wait");
        assert_eq!(snapshot.state, ChildPtyState::Exited);
        assert_eq!(snapshot.buffered_output_bytes, 0);
    }

    #[test]
    fn output_limit_failure_releases_reader_and_waiter() {
        let mut options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        options.limits =
            ChildPtyLimits { max_output_bytes: 8, max_buffered_output_bytes: 8, max_read_bytes: 4 };
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(vec![b'x'; 12], process);
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        let error = child.wait().expect_err("output limit");
        assert!(matches!(error, ChildPtyError::OutputLimit { .. }));
        assert_eq!(child.snapshot().state, ChildPtyState::Failed);
        assert!(!child.snapshot().cleanup_pending);
    }

    #[test]
    fn dropping_an_active_owner_requests_child_cleanup() {
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(Vec::new(), process.clone());
        let child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        drop(child);
        assert_eq!(process.kill_count(), 1);
    }

    #[test]
    fn unsupported_platform_error_has_no_partial_owner() {
        let error =
            ChildPtyError::UnsupportedPlatform { platform: "windows", capability: "ConPTY" };
        assert_eq!(error.to_string(), "child PTY is unsupported on windows: ConPTY unavailable");
    }

    #[test]
    fn input_bridge_forwards_ordered_text_and_bracketed_paste() {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = InputSpawner {
            writer: RecordingWriter::new(Arc::clone(&bytes), 2),
            process: process.clone(),
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::new();
        bridge.mount(&child).expect("mount input PTY");
        bridge.set_focus(true);
        assert_eq!(
            bridge
                .forward_event(&mut child, &crate::InputEvent::Text(String::from("ab")))
                .expect("text input"),
            2
        );
        child
            .model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 2004, enabled: true }))
            .expect("bracketed paste mode");
        assert_eq!(
            bridge
                .forward_event(&mut child, &crate::InputEvent::Paste(String::from("cd")))
                .expect("paste input"),
            14
        );
        assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"ab\x1b[200~cd\x1b[201~");
        child.cancel().expect("cancel input PTY");
        assert_eq!(process.kill_count(), 1);
    }

    #[test]
    fn input_backpressure_is_bounded_and_does_not_reorder_a_partial_record() {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let killed = Arc::clone(&process.killed);
        let blocked = Arc::new(AtomicBool::new(true));
        let spawner = InputSpawner {
            writer: RecordingWriter::blocked(Arc::clone(&bytes), Arc::clone(&blocked)),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::new();
        bridge.mount(&child).expect("mount input PTY");
        bridge.set_focus(true);
        assert_eq!(
            bridge.forward_event(&mut child, &crate::InputEvent::Text(String::from("blocked"))),
            Err(crate::ChildPtyInputError::Child(ChildPtyError::Write(io::ErrorKind::WouldBlock)))
        );
        assert_eq!(child.pending_input_bytes(), 7);
        blocked.store(false, Ordering::Release);
        assert_eq!(child.drain_input().expect("drain blocked input"), 7);
        assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"blocked");
        assert_eq!(
            bridge
                .forward_event(&mut child, &crate::InputEvent::Text(String::from("ok")))
                .expect("unblocked input"),
            2
        );
        assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"blockedok");
        child.cancel().expect("cancel input PTY");
        assert_eq!(killed.load(Ordering::Acquire), 1);
    }

    #[test]
    fn input_prefix_is_retained_until_drain_before_later_records() {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let actions = Arc::new(Mutex::new(VecDeque::from([
            ScriptedWrite::Accept(2),
            ScriptedWrite::Error(io::ErrorKind::WouldBlock),
            ScriptedWrite::Accept(2),
            ScriptedWrite::Accept(2),
        ])));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = ScriptedSpawner {
            writer: ScriptedWriter::new(Arc::clone(&bytes), actions, None),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        assert_eq!(
            child.write_input(b"abcdef"),
            Err(ChildPtyError::Write(io::ErrorKind::WouldBlock))
        );
        assert_eq!(child.pending_input_bytes(), 4);
        assert_eq!(child.write_input(b"gh"), Err(ChildPtyError::InputBackpressure { pending: 4 }));
        assert_eq!(child.drain_input().expect("drain input prefix"), 4);
        assert_eq!(child.write_input(b"gh").expect("later input"), 2);
        assert_eq!(bytes.lock().expect("scripted writer").as_slice(), b"abcdefgh");
        child.cancel().expect("cancel input PTY");
    }

    #[test]
    fn unrecoverable_mid_record_and_flush_failures_poison_input() {
        let mid_record_bytes = Arc::new(Mutex::new(Vec::new()));
        let mid_record_actions = Arc::new(Mutex::new(VecDeque::from([
            ScriptedWrite::Accept(2),
            ScriptedWrite::Error(io::ErrorKind::BrokenPipe),
        ])));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = ScriptedSpawner {
            writer: ScriptedWriter::new(Arc::clone(&mid_record_bytes), mid_record_actions, None),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        assert_eq!(
            child.write_input(b"abcdef"),
            Err(ChildPtyError::Write(io::ErrorKind::BrokenPipe))
        );
        assert_eq!(child.pending_input_bytes(), 4);
        assert!(child.input_poisoned());
        assert_eq!(child.drain_input(), Err(ChildPtyError::InputPoisoned));
        assert_eq!(child.write_input(b"next"), Err(ChildPtyError::InputPoisoned));
        assert_eq!(mid_record_bytes.lock().expect("scripted writer").as_slice(), b"ab");
        child.cancel().expect("cancel input PTY");

        let flush_bytes = Arc::new(Mutex::new(Vec::new()));
        let flush_actions = Arc::new(Mutex::new(VecDeque::from([ScriptedWrite::Accept(3)])));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = ScriptedSpawner {
            writer: ScriptedWriter::new(
                Arc::clone(&flush_bytes),
                flush_actions,
                Some(io::ErrorKind::BrokenPipe),
            ),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("flush PTY spawn");
        assert_eq!(child.write_input(b"abc"), Err(ChildPtyError::Write(io::ErrorKind::BrokenPipe)));
        assert_eq!(child.pending_input_bytes(), 0);
        assert!(child.input_poisoned());
        assert_eq!(child.write_input(b"next"), Err(ChildPtyError::InputPoisoned));
        assert_eq!(flush_bytes.lock().expect("scripted writer").as_slice(), b"abc");
        child.cancel().expect("cancel input PTY");
    }

    #[test]
    fn interrupted_input_writes_are_retried_before_admission() {
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let actions = Arc::new(Mutex::new(VecDeque::from([
            ScriptedWrite::Error(io::ErrorKind::Interrupted),
            ScriptedWrite::Error(io::ErrorKind::Interrupted),
            ScriptedWrite::Accept(3),
        ])));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = ScriptedSpawner {
            writer: ScriptedWriter::new(Arc::clone(&bytes), actions, None),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        assert_eq!(child.write_input(b"abc").expect("interrupted input"), 3);
        assert_eq!(bytes.lock().expect("scripted writer").as_slice(), b"abc");
        child.cancel().expect("cancel input PTY");
    }

    #[test]
    fn input_bridge_rejects_unfocused_and_closed_children() {
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = InputSpawner {
            writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::new();
        bridge.mount(&child).expect("mount input PTY");
        assert_eq!(
            bridge.forward_event(&mut child, &crate::InputEvent::Text(String::from("x"))),
            Err(crate::ChildPtyInputError::Unfocused)
        );
        bridge.set_focus(true);
        child.cancel().expect("cancel input PTY");
        assert_eq!(
            bridge.forward_event(&mut child, &crate::InputEvent::Text(String::from("x"))),
            Err(crate::ChildPtyInputError::Child(ChildPtyError::Closed))
        );
    }

    #[test]
    fn public_input_path_checks_generation_and_focus_target() {
        let target = sytui_protocol::HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            sytui_protocol::NodeId::new(2).expect("node"),
            sytui_protocol::NodeGeneration::new(1).expect("generation"),
        );
        let other = sytui_protocol::HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            sytui_protocol::NodeId::new(3).expect("node"),
            sytui_protocol::NodeGeneration::new(1).expect("generation"),
        );
        let bytes = Arc::new(Mutex::new(Vec::new()));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = InputSpawner { writer: RecordingWriter::new(Arc::clone(&bytes), 4), process };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::for_target(7, "route", target);
        bridge.mount(&child).expect("mount input PTY");
        assert_eq!(
            bridge.focus_target(&child, 7, "route", other, true),
            Err(crate::ChildPtyInputError::TargetMismatch {
                expected: Some(target),
                actual: Some(other),
            })
        );
        bridge.focus_target(&child, 7, "route", target, true).expect("focus target");
        let wrong_target = crate::ChildPtyInputRecord::new(
            7,
            "route",
            Some(other),
            crate::InputEvent::Text(String::from("x")),
        );
        assert!(matches!(
            bridge.forward(&mut child, &wrong_target),
            Err(crate::ChildPtyInputError::TargetMismatch { .. })
        ));
        let stale_route = crate::ChildPtyInputRecord::new(
            7,
            "old-route",
            Some(target),
            crate::InputEvent::Text(String::from("x")),
        );
        assert!(matches!(
            bridge.forward(&mut child, &stale_route),
            Err(crate::ChildPtyInputError::StaleRoute { .. })
        ));
        let current = crate::ChildPtyInputRecord::new(
            7,
            "route",
            Some(target),
            crate::InputEvent::Text(String::from("ok")),
        );
        assert_eq!(bridge.forward(&mut child, &current).expect("targeted input"), 2);
        assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"ok");
        bridge.cancel(&mut child).expect("cancel targeted child");
    }

    #[cfg(unix)]
    #[test]
    fn native_resize_updates_pty_and_nested_model_dimensions() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(12, 3));
        options.command.args = vec![String::from("-c"), String::from("sleep 60")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        assert_eq!(
            child.resize(TerminalSize::new(20, 5)).expect("resize child"),
            TerminalSize::new(20, 5)
        );
        assert_eq!(child.size(), TerminalSize::new(20, 5));
        assert_eq!(child.model().columns(), 20);
        assert_eq!(child.model().rows(), 5);
        child.cancel().expect("cancel resized child");
    }

    #[cfg(unix)]
    #[test]
    fn resize_generations_reject_stale_and_conflicting_dimensions() {
        let mut options = ChildPtyOptions::new("sh", TerminalSize::new(12, 3));
        options.command.args = vec![String::from("-c"), String::from("sleep 60")];
        let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::new();
        bridge.mount(&child).expect("mount input PTY");
        let missing_generation = crate::ChildPtyInputRecord::new(
            0,
            "0",
            None,
            crate::InputEvent::Resize(TerminalSize::new(20, 5)),
        );
        assert_eq!(
            bridge.forward(&mut child, &missing_generation),
            Err(crate::ChildPtyInputError::MissingResizeGeneration)
        );
        let first_generation = missing_generation.with_resize_generation(1);
        assert_eq!(bridge.forward(&mut child, &first_generation).expect("resize record"), 0);
        assert_eq!(
            bridge.resize_at(&mut child, TerminalSize::new(20, 5), 1).expect("first generation"),
            TerminalSize::new(20, 5)
        );
        assert_eq!(bridge.resize_generation(), 1);
        assert_eq!(
            bridge
                .resize_at(&mut child, TerminalSize::new(20, 5), 1)
                .expect("idempotent generation"),
            TerminalSize::new(20, 5)
        );
        assert_eq!(
            bridge.resize_at(&mut child, TerminalSize::new(21, 5), 1),
            Err(crate::ChildPtyInputError::ResizeConflict {
                generation: 1,
                expected: TerminalSize::new(20, 5),
                actual: TerminalSize::new(21, 5),
            })
        );
        assert_eq!(
            bridge.resize_at(&mut child, TerminalSize::new(19, 5), 0),
            Err(crate::ChildPtyInputError::StaleResize { expected: 1, actual: 0 })
        );
        bridge
            .resize_at(&mut child, TerminalSize::new(22, 5), u64::MAX)
            .expect("maximum generation");
        assert_eq!(
            bridge.resize(&mut child, TerminalSize::new(22, 5)),
            Err(crate::ChildPtyInputError::ResizeGenerationExhausted)
        );
        child.cancel().expect("cancel resized child");
    }

    #[test]
    fn missing_resize_backend_fails_closed_without_model_drift() {
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = InputSpawner {
            writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        assert_eq!(
            child.resize(TerminalSize::new(20, 5)),
            Err(ChildPtyError::Resize(io::ErrorKind::Unsupported))
        );
        assert_eq!(child.size(), TerminalSize::new(12, 3));
        assert_eq!(child.model().columns(), 12);
        assert_eq!(child.model().rows(), 3);
        child.cancel().expect("cancel input PTY");
    }

    #[test]
    fn unmount_and_eof_close_the_child_and_release_captures() {
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let killed = Arc::clone(&process.killed);
        let spawner = InputSpawner {
            writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::new();
        bridge.mount(&child).expect("mount input PTY");
        bridge.set_focus(true);
        bridge.capture(1).expect("capture pointer");
        let snapshot = bridge.unmount(&mut child).expect("unmount child");
        assert_eq!(snapshot.state, ChildPtyState::Closed);
        assert_eq!(bridge.capture_count(), 0);
        assert_eq!(killed.load(Ordering::Acquire), 1);

        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let killed = Arc::clone(&process.killed);
        let spawner = InputSpawner {
            writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4),
            process,
        };
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
        let mut bridge = crate::ChildPtyInputBridge::new();
        bridge.mount(&child).expect("mount input PTY");
        bridge.set_focus(true);
        bridge.capture(1).expect("capture pointer");
        let record = crate::ChildPtyInputRecord::new(0, "0", None, crate::InputEvent::Eof);
        assert_eq!(bridge.forward(&mut child, &record).expect("EOF close"), 0);
        assert_eq!(child.snapshot().state, ChildPtyState::Closed);
        assert_eq!(bridge.capture_count(), 0);
        assert_eq!(killed.load(Ordering::Acquire), 1);
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_after_reap_never_signals_a_reused_process_group() {
        use std::process::Command;

        let child = Command::new("sh").args(["-c", "exit 0"]).spawn().expect("spawn direct child");
        let pid = rustix::process::Pid::from_child(&child);
        let process = PosixChildProcess {
            state: Arc::new(Mutex::new(PosixChildState { child, pid, reaped: false })),
            resize_master: Arc::new(std::fs::File::open("/dev/null").expect("open test fd")),
        };
        let killer = process.killer();
        let mut process = process;
        assert_eq!(process.wait().expect("reap child").code, Some(0));
        assert_eq!(
            killer.kill().expect_err("reaped child must not be signaled").kind(),
            io::ErrorKind::NotFound
        );
    }

    #[derive(Clone)]
    struct FakeProcess {
        exit: ChildPtyExit,
        killed: Arc<AtomicUsize>,
        reaped: Arc<AtomicBool>,
        release: Arc<AtomicBool>,
        wait_for_release: bool,
        kill_fails: bool,
        release_on_kill: bool,
    }

    impl FakeProcess {
        fn new(exit: ChildPtyExit) -> Self {
            Self {
                exit,
                killed: Arc::new(AtomicUsize::new(0)),
                reaped: Arc::new(AtomicBool::new(false)),
                release: Arc::new(AtomicBool::new(true)),
                wait_for_release: false,
                kill_fails: false,
                release_on_kill: true,
            }
        }

        fn waiting(exit: ChildPtyExit, kill_fails: bool) -> Self {
            Self {
                exit,
                killed: Arc::new(AtomicUsize::new(0)),
                reaped: Arc::new(AtomicBool::new(false)),
                release: Arc::new(AtomicBool::new(false)),
                wait_for_release: true,
                kill_fails,
                release_on_kill: true,
            }
        }

        fn waiting_without_release(exit: ChildPtyExit, kill_fails: bool) -> Self {
            Self {
                exit,
                killed: Arc::new(AtomicUsize::new(0)),
                reaped: Arc::new(AtomicBool::new(false)),
                release: Arc::new(AtomicBool::new(false)),
                wait_for_release: true,
                kill_fails,
                release_on_kill: false,
            }
        }

        fn kill_count(&self) -> usize {
            self.killed.load(Ordering::Acquire)
        }

        fn reaped(&self) -> bool {
            self.reaped.load(Ordering::Acquire)
        }
    }

    impl ChildPtyProcess for FakeProcess {
        fn wait(&mut self) -> io::Result<ChildPtyExit> {
            while self.wait_for_release && !self.release.load(Ordering::Acquire) {
                thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
            }
            self.reaped.store(true, Ordering::Release);
            Ok(self.exit)
        }

        fn killer(&self) -> Box<dyn ChildPtyKiller> {
            Box::new(FakeKiller {
                killed: Arc::clone(&self.killed),
                release: Arc::clone(&self.release),
                kill_fails: self.kill_fails,
                release_on_kill: self.release_on_kill,
            })
        }
    }

    struct FakeKiller {
        killed: Arc<AtomicUsize>,
        release: Arc<AtomicBool>,
        kill_fails: bool,
        release_on_kill: bool,
    }

    impl ChildPtyKiller for FakeKiller {
        fn kill(&self) -> io::Result<()> {
            self.killed.fetch_add(1, Ordering::AcqRel);
            if self.release_on_kill {
                self.release.store(true, Ordering::Release);
            }
            if self.kill_fails {
                return Err(io::Error::from(io::ErrorKind::PermissionDenied));
            }
            Ok(())
        }
    }

    struct FakeSpawner {
        output: Vec<u8>,
        process: FakeProcess,
    }

    struct InputSpawner {
        writer: RecordingWriter,
        process: FakeProcess,
    }

    #[derive(Clone, Copy)]
    enum ScriptedWrite {
        Accept(usize),
        Error(io::ErrorKind),
    }

    #[derive(Clone)]
    struct ScriptedWriter {
        bytes: Arc<Mutex<Vec<u8>>>,
        actions: Arc<Mutex<VecDeque<ScriptedWrite>>>,
        flush_error: Option<io::ErrorKind>,
    }

    impl ScriptedWriter {
        fn new(
            bytes: Arc<Mutex<Vec<u8>>>,
            actions: Arc<Mutex<VecDeque<ScriptedWrite>>>,
            flush_error: Option<io::ErrorKind>,
        ) -> Self {
            Self { bytes, actions, flush_error }
        }
    }

    impl Write for ScriptedWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let action = self
                .actions
                .lock()
                .map_err(|_| io::Error::other("scripted writer lock poisoned"))?
                .pop_front()
                .unwrap_or(ScriptedWrite::Accept(bytes.len()));
            match action {
                ScriptedWrite::Accept(maximum) => {
                    let accepted = bytes.len().min(maximum);
                    self.bytes
                        .lock()
                        .map_err(|_| io::Error::other("scripted writer lock poisoned"))?
                        .extend_from_slice(&bytes[..accepted]);
                    Ok(accepted)
                }
                ScriptedWrite::Error(kind) => Err(io::Error::from(kind)),
            }
        }

        fn flush(&mut self) -> io::Result<()> {
            self.flush_error.map_or(Ok(()), |kind| Err(io::Error::from(kind)))
        }
    }

    struct ScriptedSpawner {
        writer: ScriptedWriter,
        process: FakeProcess,
    }

    impl ChildPtySpawner for ScriptedSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            Ok(ChildPtyParts {
                reader: ChildPtyReader::nonblocking(WouldBlockReader),
                writer: Box::new(self.writer.clone()),
                process: Box::new(self.process.clone()),
            })
        }
    }

    impl ChildPtySpawner for InputSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            Ok(ChildPtyParts {
                reader: ChildPtyReader::nonblocking(WouldBlockReader),
                writer: Box::new(self.writer.clone()),
                process: Box::new(self.process.clone()),
            })
        }
    }

    #[derive(Clone)]
    struct RecordingWriter {
        bytes: Arc<Mutex<Vec<u8>>>,
        maximum_write: usize,
        blocked: Option<Arc<AtomicBool>>,
    }

    impl RecordingWriter {
        fn new(bytes: Arc<Mutex<Vec<u8>>>, maximum_write: usize) -> Self {
            Self { bytes, maximum_write, blocked: None }
        }

        fn blocked(bytes: Arc<Mutex<Vec<u8>>>, blocked: Arc<AtomicBool>) -> Self {
            Self { bytes, maximum_write: usize::MAX, blocked: Some(blocked) }
        }
    }

    impl Write for RecordingWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.blocked.as_ref().is_some_and(|blocked| blocked.load(Ordering::Acquire)) {
                return Err(io::Error::from(io::ErrorKind::WouldBlock));
            }
            let accepted = bytes.len().min(self.maximum_write);
            self.bytes
                .lock()
                .map_err(|_| io::Error::other("recording writer lock poisoned"))?
                .extend_from_slice(&bytes[..accepted]);
            Ok(accepted)
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl FakeSpawner {
        fn new(output: Vec<u8>, process: FakeProcess) -> Self {
            Self { output, process }
        }
    }

    impl ChildPtySpawner for FakeSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            Ok(ChildPtyParts {
                reader: ChildPtyReader::nonblocking(Cursor::new(self.output.clone())),
                writer: Box::new(Cursor::new(Vec::new())),
                process: Box::new(self.process.clone()),
            })
        }
    }

    struct WouldBlockSpawner {
        process: FakeProcess,
    }

    struct SlowSpawner {
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
        process: FakeProcess,
    }

    struct ReentrantSpawner {
        process: FakeProcess,
        nested_done: Arc<AtomicBool>,
    }

    impl ChildPtySpawner for WouldBlockSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            Ok(ChildPtyParts {
                reader: ChildPtyReader::nonblocking(WouldBlockReader),
                writer: Box::new(Cursor::new(Vec::new())),
                process: Box::new(self.process.clone()),
            })
        }
    }

    impl ChildPtySpawner for SlowSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            self.entered.wait();
            self.release.wait();
            Ok(ChildPtyParts {
                reader: ChildPtyReader::nonblocking(Cursor::new(Vec::new())),
                writer: Box::new(Cursor::new(Vec::new())),
                process: Box::new(self.process.clone()),
            })
        }
    }

    impl ChildPtySpawner for ReentrantSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            let nested_done = Arc::clone(&self.nested_done);
            let nested_spawner = FakeSpawner::new(Vec::new(), self.process.clone());
            let (sender, receiver) = mpsc::channel();
            thread::spawn(move || {
                TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
                let result = ChildPty::spawn_with(
                    ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
                    &nested_spawner,
                )
                .and_then(|mut child| child.wait().map(|_| ()));
                nested_done.store(true, Ordering::Release);
                let _ = sender.send(result);
            });
            match receiver.recv_timeout(Duration::from_millis(500)) {
                Ok(Ok(())) => {}
                Ok(Err(error)) => return Err(error),
                Err(_) => return Err(ChildPtyError::Cleanup("reentrant-spawner")),
            }
            Ok(ChildPtyParts {
                reader: ChildPtyReader::nonblocking(Cursor::new(Vec::new())),
                writer: Box::new(Cursor::new(Vec::new())),
                process: Box::new(self.process.clone()),
            })
        }
    }

    struct WouldBlockReader;

    impl Read for WouldBlockReader {
        fn read(&mut self, _buffer: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::from(io::ErrorKind::WouldBlock))
        }
    }

    fn blocked_child() -> (ChildPty, Arc<Barrier>, Arc<Barrier>, FakeProcess) {
        let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let interrupted = Arc::new(AtomicBool::new(false));
        let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
        let spawner = BlockingSpawner {
            entered: Arc::clone(&entered),
            release: Arc::clone(&release),
            interrupted: Arc::clone(&interrupted),
            process: process.clone(),
        };
        let child = ChildPty::spawn_with(options, &spawner).expect("blocked PTY spawn");
        (child, entered, release, process)
    }

    fn spawn_with_injected_task_failure(
        options: ChildPtyOptions,
        spawner: WouldBlockSpawner,
        failures: usize,
        process: &FakeProcess,
    ) -> ChildPtyError {
        spawn_with_injected_task_failures(options, spawner, failures, 0, process)
    }

    #[expect(
        clippy::needless_pass_by_value,
        reason = "The injected spawner is borrowed by the construction call."
    )]
    fn spawn_with_injected_task_failures_current(
        options: ChildPtyOptions,
        spawner: WouldBlockSpawner,
        failures: usize,
        cleanup_failures: usize,
    ) -> ChildPtyError {
        fail_task_spawns_after(failures);
        fail_cleanup_task_spawns_after(cleanup_failures);
        match ChildPty::spawn_with(options, &spawner) {
            Ok(_) => panic!("injected task spawn must fail"),
            Err(error) => error,
        }
    }

    fn wait_for_pending_construction_cleanup(processes: &[FakeProcess]) {
        for _ in 0..128 {
            prune_pending_construction_cleanup();
            if pending_construction_cleanup_len() == 0 && processes.iter().all(FakeProcess::reaped)
            {
                return;
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        assert_eq!(pending_construction_cleanup_len(), 0);
        assert!(processes.iter().all(FakeProcess::reaped));
    }

    fn spawn_with_injected_task_failures(
        options: ChildPtyOptions,
        spawner: WouldBlockSpawner,
        failures: usize,
        cleanup_failures: usize,
        process: &FakeProcess,
    ) -> ChildPtyError {
        let (sender, receiver) = mpsc::channel();
        let task = thread::spawn(move || {
            fail_task_spawns_after(failures);
            fail_cleanup_task_spawns_after(cleanup_failures);
            let result = ChildPty::spawn_with(options, &spawner).map(|_| ());
            let _ = sender.send(result);
        });
        let result = receiver.recv_timeout(Duration::from_secs(5));
        if result.is_err() {
            process.release.store(true, Ordering::Release);
        }
        let _ = task.join();
        match result {
            Ok(Ok(())) => panic!("injected task spawn must fail"),
            Ok(Err(error)) => error,
            Err(error) => panic!("injected task spawn did not return: {error}"),
        }
    }

    fn bounded_cleanup<T: Send + 'static>(
        release: &Barrier,
        operation: impl FnOnce() -> T + Send + 'static,
    ) -> T {
        let (sender, receiver) = mpsc::channel();
        let task = thread::spawn(move || {
            let _ = sender.send(operation());
        });
        match receiver.recv_timeout(Duration::from_secs(1)) {
            Ok(result) => {
                task.join().expect("bounded child operation task");
                result
            }
            Err(error) => {
                release.wait();
                let _ = task.join();
                panic!("child cleanup did not complete within its bound: {error}");
            }
        }
    }

    struct BlockingSpawner {
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
        interrupted: Arc<AtomicBool>,
        process: FakeProcess,
    }

    impl ChildPtySpawner for BlockingSpawner {
        fn spawn(
            &self,
            _command: &ChildPtyCommand,
            _size: TerminalSize,
        ) -> Result<ChildPtyParts, ChildPtyError> {
            let control = Arc::new(BlockingReaderControl {
                release: Arc::clone(&self.release),
                interrupted: Arc::clone(&self.interrupted),
            });
            let reader = ChildPtyReader::with_control(
                BlockingReader {
                    entered: Arc::clone(&self.entered),
                    release: Arc::clone(&self.release),
                    interrupted: Arc::clone(&self.interrupted),
                },
                control,
            );
            Ok(ChildPtyParts {
                reader,
                writer: Box::new(Cursor::new(Vec::new())),
                process: Box::new(self.process.clone()),
            })
        }
    }

    struct BlockingReader {
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
        interrupted: Arc<AtomicBool>,
    }

    impl Read for BlockingReader {
        fn read(&mut self, _buffer: &mut [u8]) -> io::Result<usize> {
            self.entered.wait();
            self.release.wait();
            if self.interrupted.load(Ordering::Acquire) {
                Ok(0)
            } else {
                Err(io::Error::from(io::ErrorKind::WouldBlock))
            }
        }
    }

    struct BlockingReaderControl {
        release: Arc<Barrier>,
        interrupted: Arc<AtomicBool>,
    }

    impl ChildPtyReaderControl for BlockingReaderControl {
        fn interrupt(&self) {
            self.interrupted.store(true, Ordering::Release);
            self.release.wait();
        }
    }
}
