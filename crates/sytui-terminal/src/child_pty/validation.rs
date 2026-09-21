use core::fmt;
use std::io;
use std::path::PathBuf;

use crate::{
    ChildVtLimits, ChildVtModelError, ChildVtModelLimits, ChildVtParserState, TerminalSize,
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

    pub(super) fn validate(&self) -> Result<(), ChildPtyError> {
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

    pub(super) fn validate(&self) -> Result<(), ChildPtyError> {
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

/// Progress made by one non-blocking [`crate::ChildPty::poll`] call.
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
