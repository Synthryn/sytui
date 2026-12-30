//! Terminal session lifecycle states, operations, write policy and errors.

use core::fmt;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::output::OutputState;
use crate::{
    KeyParseError, PlatformError, ProbeCoordinationError, ProbeLimitError, ProbeReplyCoordinator,
    TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform, TerminalScreenGeometry,
    TerminalScreenMode, TerminalSize,
};

/// Explicit states used by a terminal session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LifecycleState {
    /// A session has not yet entered terminal modes.
    New,
    /// Raw mode is active while alternate-screen setup is pending.
    RawMode,
    /// Alternate-screen setup completed while the session is becoming active.
    AlternateScreen,
    /// Input and output operations are available.
    Active,
    /// Restoration is currently attempting to release terminal modes.
    Restoring,
    /// A restore attempt failed and can be retried.
    RestorePending,
    /// All modes owned by this session have been restored.
    Restored,
    /// A lifecycle operation failed before a usable session was returned.
    Failed,
}

/// Session operations named in invalid-state diagnostics.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Operation {
    /// Read input bytes.
    Read,
    /// Write output bytes.
    Write,
    /// Flush output bytes.
    Flush,
    /// Query and cache terminal dimensions.
    Resize,
    /// Restore terminal modes.
    Restore,
    /// Reacquire terminal modes after a suspend.
    Reacquire,
    /// Enter or leave synchronized output mode.
    SynchronizedOutput,
    /// Change cursor visibility.
    Cursor,
    /// Admit or update a capability probe.
    Probe,
}

/// Bounds applied to one repaint write so input work can regain ownership.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WritePolicy {
    /// Maximum bytes accepted by this write operation.
    pub maximum_bytes: usize,
    /// Maximum underlying IO write calls before yielding to the caller.
    pub maximum_writes: usize,
    /// Milliseconds of no progress after which a stalled write fails.
    ///
    /// Every accepted byte renews the window, and stalled retries do not use the write-call
    /// budget. Zero preserves one underlying IO call per write attempt.
    pub retry_deadline_ms: u64,
}

impl WritePolicy {
    /// Construct a bounded write policy.
    #[must_use]
    pub const fn new(maximum_bytes: usize, maximum_writes: usize) -> Self {
        Self { maximum_bytes, maximum_writes, retry_deadline_ms: 0 }
    }

    /// Retry `WouldBlock` writes until this bounded deadline, while retaining
    /// the existing write-call and cancellation limits.
    #[must_use]
    pub const fn with_retry_deadline_ms(mut self, retry_deadline_ms: u64) -> Self {
        self.retry_deadline_ms = retry_deadline_ms;
        self
    }
}

/// Counters returned after one policy-bounded frame write.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WriteReceipt {
    /// Number of bytes accepted by the injected IO.
    pub bytes: usize,
    /// Number of underlying write calls.
    pub writes: usize,
}

/// A frame write the terminal took only the first bytes of.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CutOutput {
    /// Everything that was to be written.
    pub bytes: Vec<u8>,
    /// How many of them the terminal took.
    pub taken: usize,
}

#[cfg(not(test))]
#[expect(
    clippy::disallowed_methods,
    reason = "A bounded physical-write retry needs a monotonic deadline outside the IO adapter lock."
)]
fn now() -> Instant {
    Instant::now()
}

#[cfg(not(test))]
#[expect(
    clippy::disallowed_methods,
    reason = "A bounded physical-write retry yields real time to the terminal reader."
)]
fn pause(duration: Duration) {
    std::thread::sleep(duration);
}

/// Per-thread virtual clock: tests advance time only through `pause`, so retry
/// deadlines are independent of machine load.
#[cfg(test)]
mod virtual_clock {
    use super::{Duration, Instant};
    use std::cell::Cell;

    thread_local! {
        static ORIGIN: Instant = {
            #[expect(clippy::disallowed_methods, reason = "Anchors the virtual clock once per test thread.")]
            Instant::now()
        };
        static ELAPSED: Cell<Duration> = const { Cell::new(Duration::ZERO) };
    }

    pub(in crate::lifecycle) fn now() -> Instant {
        ORIGIN.with(|origin| *origin) + ELAPSED.with(Cell::get)
    }

    pub(in crate::lifecycle) fn pause(duration: Duration) {
        ELAPSED.with(|elapsed| elapsed.set(elapsed.get() + duration));
    }
}

#[cfg(test)]
pub(super) use virtual_clock::now;
#[cfg(test)]
pub(super) use virtual_clock::pause;

pub(super) fn retry_deadline(retry_deadline_ms: u64) -> Option<Instant> {
    (retry_deadline_ms > 0)
        .then(|| now().checked_add(Duration::from_millis(retry_deadline_ms)))
        .flatten()
}

/// How long one stalled mode or cursor control write waits for the terminal to drain by default.
pub(super) const DEFAULT_CONTROL_RETRY_DEADLINE_MS: u64 = 2_000;

/// Longest single wait for output readiness; cancellation is polled between waits.
const WRITE_READY_WAIT: Duration = Duration::from_millis(10);

pub(super) fn wait_for_write_retry<IO: TerminalIo>(io: &mut IO, deadline: Option<Instant>) -> bool {
    let Some(remaining) = deadline.and_then(|deadline| deadline.checked_duration_since(now()))
    else {
        return false;
    };
    // Let the terminal reader drain before spending another bounded write attempt. A readiness
    // wait returns as soon as it has; an adapter that cannot observe that yields a fixed slice.
    if io.wait_writable(remaining.min(WRITE_READY_WAIT)) {
        // The window bounds time the terminal refused bytes, not time this thread was
        // descheduled: a loaded host can sleep past it inside the wait while the terminal has
        // long since drained. One more attempt tells them apart; the next stall ends the wait.
        return true;
    }
    pause(remaining.min(Duration::from_millis(1)));
    deadline.is_some_and(|deadline| now() < deadline)
}

/// Raw, screen, output, and cursor modes represented in the lifecycle restore view.
#[expect(
    clippy::struct_excessive_bools,
    reason = "Each restore resource is an independent ownership bit."
)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RestoreIntent {
    /// Whether raw mode remains owned by the session.
    pub raw_mode: bool,
    /// Whether alternate-screen mode remains owned by the session.
    pub alternate_screen: bool,
    /// Whether synchronized output still needs its closing control.
    pub synchronized_output: bool,
    /// Whether the session hid the cursor and still needs to show it.
    pub cursor_hidden: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct SuspendedInputModes {
    pub(super) focus_reporting: bool,
    pub(super) color_scheme_reports: bool,
    pub(super) bidi_layout: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct SuspendSnapshot {
    pub(super) intent: RestoreIntent,
    /// Mouse tracking and SGR mouse reports.
    pub(super) mouse_modes: (bool, bool),
    pub(super) input_lease: bool,
    pub(super) input_modes: SuspendedInputModes,
    pub(super) output_fenced: bool,
}

impl RestoreIntent {
    pub(super) const fn is_empty(self) -> bool {
        !self.raw_mode && !self.alternate_screen && !self.synchronized_output && !self.cursor_hidden
    }
}

/// Errors while opening a terminal session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum OpenError {
    /// The initial size query failed.
    Size(PlatformError),
    /// The platform returned an unusable zero dimension.
    InvalidSize(TerminalSize),
    /// Raw mode could not be enabled; any failed cleanup is reported too.
    RawMode {
        /// The raw-mode setup failure.
        error: PlatformError,
        /// The raw-mode restoration failure, if any.
        raw_mode_restore: Option<PlatformError>,
    },
    /// Alternate-screen setup failed; cleanup failures are reported too.
    AlternateScreen {
        /// The alternate-screen setup failure.
        error: PlatformError,
        /// The alternate-screen restoration failure, if any.
        alternate_screen_restore: Option<PlatformError>,
        /// The raw-mode restoration failure, if any.
        raw_mode_restore: Option<PlatformError>,
    },
    /// The configured probe policy could not be admitted.
    ProbeCoordination(ProbeCoordinationError),
}

/// Errors while restoring one or more terminal modes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RestoreError {
    pub(super) alternate_screen: Option<PlatformError>,
    pub(super) raw_mode: Option<PlatformError>,
    pub(super) output: Option<TerminalIoError>,
    pub(super) remaining: RestoreIntent,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct ControlWriteError {
    pub(super) error: TerminalIoError,
    pub(super) accepted: usize,
}

pub(super) const RETRY_SYNCHRONIZED_OUTPUT: u16 = 1;
pub(super) const RETRY_CURSOR: u16 = 1 << 1;
pub(super) const RETRY_OUTPUT: u16 = 1 << 2;
pub(super) const RETRY_MOUSE_TRACKING: u16 = 1 << 3;
pub(super) const RETRY_SGR_MOUSE: u16 = 1 << 4;
pub(super) const RETRY_FOCUS_REPORTING: u16 = 1 << 5;
pub(super) const RETRY_COLOR_SCHEME_REPORTS: u16 = 1 << 6;
pub(super) const RETRY_INPUT_LEASE: u16 = 1 << 7;
pub(super) const RETRY_POINTER_SHAPE: u16 = 1 << 8;
pub(super) const RETRY_BIDI_LAYOUT: u16 = 1 << 9;
pub(super) const MAX_PROBE_INPUT_QUEUE: usize = 512;
pub(super) const MAX_PROBE_INPUT_RECORD_BYTES: usize = 16_384;
pub(super) const MAX_PROBE_INPUT_BYTES: usize = 1_048_576;

impl RestoreError {
    /// Returns the failed alternate-screen operation, if any.
    #[must_use]
    pub const fn alternate_screen(self) -> Option<PlatformError> {
        self.alternate_screen
    }

    /// Returns the failed raw-mode operation, if any.
    #[must_use]
    pub const fn raw_mode(self) -> Option<PlatformError> {
        self.raw_mode
    }

    /// Returns the failed output-control cleanup, if any.
    #[must_use]
    pub const fn output(self) -> Option<TerminalIoError> {
        self.output
    }

    /// Returns raw, screen, output, and cursor modes that remain owned and need a retry.
    /// Mouse-mode cleanup is also retryable through [`TerminalSession::restore`].
    #[must_use]
    pub const fn remaining(self) -> RestoreIntent {
        self.remaining
    }
}

/// Result of restoring a session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RestoreOutcome {
    /// All owned terminal modes were restored now.
    Restored,
    /// The session had already restored all owned modes.
    AlreadyRestored,
}

/// Errors from operations on an opened terminal session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum SessionError {
    /// The operation is not valid in the current lifecycle state.
    InvalidState {
        /// Operation that was attempted.
        operation: Operation,
        /// State that rejected the operation.
        state: LifecycleState,
    },
    /// The injected byte IO failed.
    Io(TerminalIoError),
    /// The injected platform query failed.
    Platform(PlatformError),
    /// The platform or parser supplied an unusable terminal size.
    InvalidSize(TerminalSize),
    /// The bounded input record was not one supported key.
    Input(KeyParseError),
    /// A repaint exceeded its explicit byte or write-call budget.
    WriteLimitExceeded {
        /// Bytes the repaint required.
        bytes: usize,
        /// Write calls the repaint required.
        writes: usize,
    },
    /// A repaint was cancelled after output had started.
    WriteCancelled,
    /// A capability probe exceeded its bounded resource policy.
    Probe(ProbeLimitError),
    /// Correlated probe coordination rejected an operation.
    ProbeCoordination(ProbeCoordinationError),
    /// The bounded session input queue is full.
    InputQueueFull,
    /// One queued input record exceeds its resident-byte bound.
    InputRecordTooLarge {
        /// Record size.
        bytes: usize,
        /// Per-record bound.
        maximum: usize,
    },
    /// The total resident input-byte bound is exhausted.
    InputQueueBytesFull {
        /// Bytes resident in the queue.
        bytes: usize,
        /// Queue byte bound.
        maximum: usize,
    },
    /// A failed multi-chunk graphics transfer fenced this session's output.
    OutputFenced,
}

impl fmt::Display for OpenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Size(error) => write!(f, "terminal size query failed: {error:?}"),
            Self::InvalidSize(size) => {
                write!(f, "terminal size is invalid: {}x{}", size.columns, size.rows)
            }
            Self::RawMode { error, raw_mode_restore } => {
                write!(f, "raw mode setup failed: {error:?}; raw restore: {raw_mode_restore:?}")
            }
            Self::AlternateScreen { error, alternate_screen_restore, raw_mode_restore } => write!(
                f,
                "alternate screen setup failed: {error:?}; alternate restore: {alternate_screen_restore:?}; raw restore: {raw_mode_restore:?}"
            ),
            Self::ProbeCoordination(error) => {
                write!(f, "probe coordinator setup failed: {error}")
            }
        }
    }
}

impl std::error::Error for OpenError {}

impl fmt::Display for RestoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "terminal restore failed: alternate={:?}, raw={:?}, output={:?}",
            self.alternate_screen, self.raw_mode, self.output
        )
    }
}

impl std::error::Error for RestoreError {}

pub(super) fn restore_error_to_session_error(error: RestoreError) -> SessionError {
    if let Some(error) = error.raw_mode().or(error.alternate_screen()) {
        SessionError::Platform(error)
    } else if let Some(error) = error.output() {
        SessionError::Io(error)
    } else {
        SessionError::Platform(PlatformError::Failed)
    }
}

impl fmt::Display for SessionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidState { operation, state } => {
                write!(f, "{operation:?} is invalid in {state:?}")
            }
            Self::Io(error) => write!(f, "terminal IO failed: {error:?}"),
            Self::Platform(error) => write!(f, "terminal platform failed: {error:?}"),
            Self::InvalidSize(size) => {
                write!(f, "terminal size is invalid: {size:?}")
            }
            Self::Input(error) => write!(f, "terminal key failed: {error}"),
            Self::WriteLimitExceeded { bytes, writes } => {
                write!(f, "terminal write budget exhausted after {bytes} bytes and {writes} writes")
            }
            Self::WriteCancelled => f.write_str("terminal write cancelled"),
            Self::Probe(error) => write!(f, "terminal capability probe rejected: {error}"),
            Self::ProbeCoordination(error) => {
                write!(f, "terminal capability probe coordination failed: {error}")
            }
            Self::InputQueueFull => f.write_str("terminal input queue is full"),
            Self::InputRecordTooLarge { bytes, maximum } => {
                write!(f, "terminal input record is too large: {bytes} > {maximum}")
            }
            Self::InputQueueBytesFull { bytes, maximum } => {
                write!(f, "terminal input queue bytes are full: {bytes} > {maximum}")
            }
            Self::OutputFenced => {
                f.write_str("terminal output is fenced after an interrupted graphics transfer")
            }
        }
    }
}

impl std::error::Error for SessionError {}

/// A terminal session with all platform and byte IO dependencies injected.
#[derive(Debug)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "the flags vary independently; an enum would add states that cannot occur"
)]
pub struct TerminalSession<IO: TerminalIo, PLATFORM: TerminalPlatform> {
    pub(super) io: IO,
    pub(super) platform: PLATFORM,
    pub(super) capabilities: TerminalCapabilities,
    pub(super) size: TerminalSize,
    pub(super) screen_mode: TerminalScreenMode,
    pub(super) screen_geometry: TerminalScreenGeometry,
    pub(super) state: LifecycleState,
    pub(super) intent: RestoreIntent,
    pub(super) physical_mode_session: bool,
    pub(super) mouse_tracking: bool,
    pub(super) sgr_mouse: bool,
    pub(super) input_lease: bool,
    /// The terminal answered the keyboard-protocol question.
    pub(super) keyboard_confirmed: bool,
    pub(super) focus_reporting: bool,
    pub(super) color_scheme_reports: bool,
    pub(super) bidi_layout: bool,
    pub(super) pixel_mouse: bool,
    /// The DECSCUSR number of the cursor shape the terminal showed before the app drew.
    pub(super) reported_cursor_shape: Option<u8>,
    /// The background to write back; `None` for the terminal's configured one.
    pub(super) outer_background: Option<[u8; 3]>,
    /// The Kitty keyboard flags to write back.
    pub(super) outer_key_flags: u8,
    /// The OSC 22 name the terminal holds; empty while it shows its own pointer.
    pub(super) pointer_shape: &'static str,
    pub(super) control_retry: u16,
    pub(super) control_retry_deadline_ms: u64,
    pub(super) cleanup_retry_deadline_ms: u64,
    pub(super) control_cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub(super) output: OutputState,
    pub(super) output_fenced: bool,
    /// The last frame write, when it failed after the terminal had taken some of its bytes.
    pub(super) output_cut: Option<CutOutput>,
    pub(super) suspend_snapshot: Option<SuspendSnapshot>,
    pub(super) restore_on_drop: bool,
    pub(super) probes: Box<ProbeReplyCoordinator>,
    pub(super) probe_input: VecDeque<crate::TerminalInputEvent>,
    pub(super) probe_input_bytes: usize,
}
