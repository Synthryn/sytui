//! Bounded ownership of one child process attached to a POSIX PTY.
//!
//! The reader task is the only task that reads the PTY. It sends bounded raw
//! chunks to the owner, which is the only code that advances the child VT
//! parser and model. No child bytes are ever written to the parent terminal.

use core::fmt;
use std::io::{self, Read, Write};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TryRecvError, TrySendError};
use std::thread::{self, JoinHandle};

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
/// Maximum aggregate output admitted by one child PTY generation.
pub const MAX_CHILD_PTY_OUTPUT_BYTES: usize = 64 * 1024 * 1024;
/// Maximum unread output retained by one child PTY reader task.
pub const MAX_CHILD_PTY_BUFFERED_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
/// Maximum raw bytes read in one child PTY reader operation.
pub const MAX_CHILD_PTY_READ_BYTES: usize = 64 * 1024;
/// Maximum executable bytes accepted by the direct child command boundary.
pub const MAX_CHILD_PTY_EXECUTABLE_BYTES: usize = 4 * 1024;
/// Maximum number of arguments accepted by the direct child command boundary.
pub const MAX_CHILD_PTY_ARGUMENTS: usize = 256;
/// Maximum bytes accepted for one direct child command argument.
pub const MAX_CHILD_PTY_ARGUMENT_BYTES: usize = 64 * 1024;
/// Maximum diagnostics retained by a child PTY owner.
pub const MAX_CHILD_PTY_DIAGNOSTICS: usize = 256;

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

/// A reader/writer/process bundle supplied by a PTY backend.
pub struct ChildPtyParts {
    /// Blocking PTY master reader.
    pub reader: Box<dyn Read + Send>,
    /// PTY master writer retained until owner cleanup.
    pub writer: Box<dyn Write + Send>,
    /// Child process wait handle.
    pub process: Box<dyn ChildPtyProcess>,
}

/// Process operations needed by the bounded child PTY owner.
pub trait ChildPtyProcess: Send {
    /// Wait for and reap the child process.
    ///
    /// # Errors
    ///
    /// Returns the underlying process-wait error.
    fn wait(&mut self) -> io::Result<ChildPtyExit>;
    /// Return a signal handle that can be used while `wait` runs elsewhere.
    fn killer(&self) -> Box<dyn ChildPtyKiller>;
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

enum ChildPtyEvent {
    Output(Vec<u8>),
    ReaderClosed,
    ReaderFailed(io::ErrorKind),
    Exited(ChildPtyExit),
    ProcessFailed(io::ErrorKind),
}

/// Owns one bounded child PTY process and its isolated parser/model.
pub struct ChildPty {
    options: ChildPtyOptions,
    parser: ChildVtParser,
    model: ChildVtModel,
    receiver: Option<Receiver<ChildPtyEvent>>,
    reader_task: Option<JoinHandle<()>>,
    waiter_task: Option<JoinHandle<()>>,
    writer: Option<Box<dyn Write + Send>>,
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
        options.validate()?;
        let parser = ChildVtParser::with_limits(options.parser_limits)
            .map_err(ChildPtyError::ParserConfiguration)?;
        let model = ChildVtModel::with_limits(
            usize::from(options.size.columns),
            usize::from(options.size.rows),
            options.model_limits,
        )
        .map_err(ChildPtyError::ModelConfiguration)?;
        let parts = spawner.spawn(&options.command, options.size)?;
        Self::from_parts(options, parser, model, parts)
    }

    fn from_parts(
        options: ChildPtyOptions,
        parser: ChildVtParser,
        model: ChildVtModel,
        parts: ChildPtyParts,
    ) -> Result<Self, ChildPtyError> {
        let ChildPtyParts { reader, writer, process } = parts;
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
        let waiter_task =
            match thread::Builder::new().name("sytui-child-pty-wait".into()).spawn(move || {
                let process = waiter_slot.lock().ok().and_then(|mut slot| slot.take());
                let Some(mut process) = process else {
                    waiter_active.store(false, Ordering::Release);
                    let _ = waiter_sender
                        .send(ChildPtyEvent::ProcessFailed(io::ErrorKind::InvalidData));
                    return;
                };
                let event = match process.wait() {
                    Ok(exit) => {
                        if let Ok(mut slot) = waiter_exit_slot.lock() {
                            *slot = Some(exit);
                        }
                        ChildPtyEvent::Exited(exit)
                    }
                    Err(error) => ChildPtyEvent::ProcessFailed(error.kind()),
                };
                waiter_active.store(false, Ordering::Release);
                let _ = waiter_sender.send(event);
            }) {
                Ok(task) => task,
                Err(_) => {
                    let mut process = process_slot
                        .lock()
                        .map_err(|_| ChildPtyError::Cleanup("process-slot"))?
                        .take()
                        .ok_or(ChildPtyError::Cleanup("process-slot"))?;
                    let _ = process.killer().kill();
                    let _ = process.wait();
                    return Err(ChildPtyError::Cleanup("waiter-task"));
                }
            };

        let reader_sender = sender;
        let reader_cancelled = Arc::clone(&cancelled);
        let reader_active_task = Arc::clone(&reader_active);
        let reader_backpressured = Arc::clone(&backpressured);
        let reader_buffered_bytes = Arc::clone(&buffered_output_bytes);
        let read_bytes = options.limits.max_read_bytes;
        let reader_task =
            match thread::Builder::new().name("sytui-child-pty-read".into()).spawn(move || {
                read_child_pty(
                    reader,
                    &reader_sender,
                    &reader_cancelled,
                    &reader_active_task,
                    &reader_backpressured,
                    &reader_buffered_bytes,
                    read_bytes,
                );
            }) {
                Ok(task) => task,
                Err(_) => {
                    cancelled.store(true, Ordering::Release);
                    let _ = killer.kill();
                    drop(receiver);
                    drop(writer);
                    let _ = waiter_task.join();
                    return Err(ChildPtyError::Cleanup("reader-task"));
                }
            };

        Ok(Self {
            options,
            parser,
            model,
            receiver: Some(receiver),
            reader_task: Some(reader_task),
            waiter_task: Some(waiter_task),
            writer: Some(writer),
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
            cleanup_pending: self.receiver.is_some()
                || self.reader_task.is_some()
                || self.waiter_task.is_some()
                || self.writer.is_some()
                || self.killer.is_some(),
            stop_reason: self.stop_reason,
            exit: self.exit,
            error: self.error,
            diagnostics: self.diagnostics,
            parser_state: self.parser.state(),
            parser_pending_bytes: self.parser.pending_len(),
        }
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
            self.poll()?;
            if self.receiver.is_none() || !self.snapshot().cleanup_pending {
                return Ok(self.snapshot());
            }
            let event = match self.receiver.as_ref() {
                Some(receiver) => receiver.recv(),
                None => return Ok(self.snapshot()),
            };
            match event {
                Ok(event) => {
                    let mut progress = ChildPtyPoll::default();
                    self.handle_event(event, &mut progress)?;
                    self.finish_if_ready()?;
                }
                Err(_) => {
                    self.reader_closed = true;
                    let error = ChildPtyError::EventChannelClosed;
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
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
        if self.state == ChildPtyState::Closed || self.receiver.is_none() {
            return Ok(self.snapshot());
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
        if self.state == ChildPtyState::Closed {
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
                decrement_buffered(&self.buffered_output_bytes, bytes.len());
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
        let mut cleanup_error = None;
        if kill {
            if let Some(killer) = self.killer.as_ref() {
                if let Err(error) = killer.kill() {
                    if error.kind() != io::ErrorKind::NotFound {
                        let failure = ChildPtyError::Kill(error.kind());
                        self.error.get_or_insert(failure);
                        cleanup_error = Some(failure);
                    }
                }
            }
        }
        self.killer = None;
        self.writer = None;
        self.receiver = None;
        self.backpressured.store(false, Ordering::Release);
        self.buffered_output_bytes.store(0, Ordering::Release);
        if let Some(task) = self.reader_task.take() {
            if task.join().is_err() {
                let failure = ChildPtyError::Cleanup("reader-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            }
        }
        if let Some(task) = self.waiter_task.take() {
            if task.join().is_err() {
                let failure = ChildPtyError::Cleanup("waiter-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            }
        }
        if self.exit.is_none() {
            if let Ok(mut slot) = self.exit_slot.lock() {
                self.exit = slot.take();
            }
        }
        self.reader_active.store(false, Ordering::Release);
        self.child_active.store(false, Ordering::Release);
        if let Some(error) = cleanup_error { Err(error) } else { Ok(()) }
    }
}

impl Drop for ChildPty {
    fn drop(&mut self) {
        if self.receiver.is_some() {
            self.stop_reason.get_or_insert(ChildPtyStopReason::Shutdown);
            self.state = ChildPtyState::Stopping;
            let _ = self.terminate_resources(true);
            self.state = ChildPtyState::Closed;
        }
    }
}

/// Alias naming the child PTY owner as a session.
pub type ChildPtySession = ChildPty;

fn read_child_pty(
    mut reader: Box<dyn Read + Send>,
    sender: &SyncSender<ChildPtyEvent>,
    cancelled: &AtomicBool,
    reader_active: &AtomicBool,
    backpressured: &AtomicBool,
    buffered_output_bytes: &AtomicUsize,
    read_bytes: usize,
) {
    let mut buffer = vec![0_u8; read_bytes];
    loop {
        if cancelled.load(Ordering::Acquire) {
            break;
        }
        match reader.read(&mut buffer) {
            Ok(0) => {
                let _ = send_event(
                    sender,
                    ChildPtyEvent::ReaderClosed,
                    cancelled,
                    backpressured,
                    buffered_output_bytes,
                    0,
                );
                break;
            }
            Ok(count) if count <= buffer.len() => {
                let bytes = buffer[..count].to_vec();
                if !send_event(
                    sender,
                    ChildPtyEvent::Output(bytes),
                    cancelled,
                    backpressured,
                    buffered_output_bytes,
                    count,
                ) {
                    break;
                }
            }
            Ok(_) => {
                let _ = send_event(
                    sender,
                    ChildPtyEvent::ReaderFailed(io::ErrorKind::InvalidData),
                    cancelled,
                    backpressured,
                    buffered_output_bytes,
                    0,
                );
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if pty_eof(&error) => {
                let _ = send_event(
                    sender,
                    ChildPtyEvent::ReaderClosed,
                    cancelled,
                    backpressured,
                    buffered_output_bytes,
                    0,
                );
                break;
            }
            Err(error) => {
                let _ = send_event(
                    sender,
                    ChildPtyEvent::ReaderFailed(error.kind()),
                    cancelled,
                    backpressured,
                    buffered_output_bytes,
                    0,
                );
                break;
            }
        }
    }
    reader_active.store(false, Ordering::Release);
}

fn send_event(
    sender: &SyncSender<ChildPtyEvent>,
    event: ChildPtyEvent,
    cancelled: &AtomicBool,
    backpressured: &AtomicBool,
    buffered_output_bytes: &AtomicUsize,
    output_bytes: usize,
) -> bool {
    match sender.try_send(event) {
        Ok(()) => {
            if output_bytes != 0 {
                buffered_output_bytes.fetch_add(output_bytes, Ordering::AcqRel);
            }
            backpressured.store(false, Ordering::Release);
            true
        }
        Err(TrySendError::Disconnected(_)) => false,
        Err(TrySendError::Full(event)) => {
            backpressured.store(true, Ordering::Release);
            if cancelled.load(Ordering::Acquire) {
                return false;
            }
            match sender.send(event) {
                Ok(()) => {
                    if output_bytes != 0 {
                        buffered_output_bytes.fetch_add(output_bytes, Ordering::AcqRel);
                    }
                    backpressured.store(false, Ordering::Release);
                    true
                }
                Err(_) => false,
            }
        }
    }
}

fn decrement_buffered(buffered: &AtomicUsize, amount: usize) {
    if amount == 0 {
        return;
    }
    let previous = buffered.fetch_sub(amount, Ordering::AcqRel);
    if previous < amount {
        buffered.store(0, Ordering::Release);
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
    Ok(ChildPtyParts {
        reader: Box::new(reader),
        writer: Box::new(writer),
        process: Box::new(PosixChildProcess { child, pid }),
    })
}

#[cfg(unix)]
fn mark_cloexec<Fd: rustix::fd::AsFd>(fd: Fd) -> io::Result<()> {
    let mut flags = rustix::io::fcntl_getfd(&fd)?;
    flags.insert(rustix::io::FdFlags::CLOEXEC);
    Ok(rustix::io::fcntl_setfd(&fd, flags)?)
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildProcess {
    child: std::process::Child,
    pid: rustix::process::Pid,
}

#[cfg(unix)]
impl ChildPtyProcess for PosixChildProcess {
    fn wait(&mut self) -> io::Result<ChildPtyExit> {
        use std::os::unix::process::ExitStatusExt;

        let status = self.child.wait()?;
        Ok(ChildPtyExit { code: status.code(), signal: status.signal() })
    }

    fn killer(&self) -> Box<dyn ChildPtyKiller> {
        Box::new(PosixChildKiller { pid: self.pid })
    }
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug)]
struct PosixChildKiller {
    pid: rustix::process::Pid,
}

#[cfg(unix)]
impl ChildPtyKiller for PosixChildKiller {
    fn kill(&self) -> io::Result<()> {
        rustix::process::kill_process_group(self.pid, rustix::process::Signal::KILL)
            .map_err(io::Error::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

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
            max_buffered_output_bytes: 16,
            max_read_bytes: 8,
        };
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(vec![b'x'; 64], process.clone());
        let mut child = ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn");
        for _ in 0..256 {
            if child.snapshot().backpressured {
                break;
            }
            thread::yield_now();
        }
        let pending = child.snapshot();
        assert!(pending.backpressured);
        assert!(pending.buffered_output_bytes <= 16);
        let cancelled = child.cancel().expect("cancel backpressured child");
        assert!(!cancelled.cleanup_pending);
        assert!(!cancelled.reader_active);
        assert!(!cancelled.child_active);
        assert_eq!(process.kill_count(), 1);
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

    #[derive(Clone)]
    struct FakeProcess {
        exit: ChildPtyExit,
        killed: Arc<AtomicUsize>,
    }

    impl FakeProcess {
        fn new(exit: ChildPtyExit) -> Self {
            Self { exit, killed: Arc::new(AtomicUsize::new(0)) }
        }

        fn kill_count(&self) -> usize {
            self.killed.load(Ordering::Acquire)
        }
    }

    impl ChildPtyProcess for FakeProcess {
        fn wait(&mut self) -> io::Result<ChildPtyExit> {
            Ok(self.exit)
        }

        fn killer(&self) -> Box<dyn ChildPtyKiller> {
            Box::new(FakeKiller { killed: Arc::clone(&self.killed) })
        }
    }

    struct FakeKiller {
        killed: Arc<AtomicUsize>,
    }

    impl ChildPtyKiller for FakeKiller {
        fn kill(&self) -> io::Result<()> {
            self.killed.fetch_add(1, Ordering::AcqRel);
            Ok(())
        }
    }

    struct FakeSpawner {
        output: Vec<u8>,
        process: FakeProcess,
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
                reader: Box::new(Cursor::new(self.output.clone())),
                writer: Box::new(Cursor::new(Vec::new())),
                process: Box::new(self.process.clone()),
            })
        }
    }
}
