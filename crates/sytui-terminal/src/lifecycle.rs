use core::fmt;
use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::output::{
    END_SYNCHRONIZED_OUTPUT, OutputState, PendingControl, RESET_STYLE, SHOW_CURSOR,
    STRING_TERMINATOR,
};
use crate::{
    AsyncProbeCoordinator, Key, KeyParseError, PlatformError, ProbeCoordinationError, ProbeEvent,
    ProbeLimitError, ProbeLimits, ProbeMode, ProbeRequest, ProbeSpec, ProbeStart, ProbeToken,
    TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform, TerminalSize, parse_key,
};
use crate::{DEFAULT_SCREEN_FOOTER_HEIGHT, TerminalScreenGeometry, TerminalScreenMode};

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
    /// Milliseconds during which `WouldBlock` writes may be retried.
    ///
    /// Zero preserves one underlying IO call per write attempt.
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

#[expect(
    clippy::disallowed_methods,
    reason = "A bounded physical-write retry needs a monotonic deadline outside the IO adapter lock."
)]
fn retry_deadline(retry_deadline_ms: u64) -> Option<Instant> {
    (retry_deadline_ms > 0)
        .then(|| Instant::now().checked_add(Duration::from_millis(retry_deadline_ms)))
        .flatten()
}

#[expect(
    clippy::disallowed_methods,
    reason = "A bounded physical-write retry compares its deadline outside the IO adapter lock."
)]
fn retry_window_open(deadline: Option<Instant>) -> bool {
    deadline.is_some_and(|deadline| Instant::now() < deadline)
}

/// Modes that a session still owns and must restore.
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
struct SuspendSnapshot {
    intent: RestoreIntent,
    output_fenced: bool,
}

impl RestoreIntent {
    const fn is_empty(self) -> bool {
        !self.raw_mode && !self.alternate_screen && !self.synchronized_output && !self.cursor_hidden
    }
}

/// Errors while opening a terminal session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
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
    alternate_screen: Option<PlatformError>,
    raw_mode: Option<PlatformError>,
    output: Option<TerminalIoError>,
    remaining: RestoreIntent,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ControlWriteError {
    error: TerminalIoError,
    accepted: usize,
}

const RETRY_SYNCHRONIZED_OUTPUT: u8 = 1;
const RETRY_CURSOR: u8 = 1 << 1;
const RETRY_OUTPUT: u8 = 1 << 2;
const MAX_PROBE_INPUT_QUEUE: usize = 512;
const MAX_PROBE_INPUT_RECORD_BYTES: usize = 16_384;
const MAX_PROBE_INPUT_BYTES: usize = 1_048_576;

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

    /// Returns the failed synchronized-output or cursor cleanup, if any.
    #[must_use]
    pub const fn output(self) -> Option<TerminalIoError> {
        self.output
    }

    /// Returns the modes that remain owned and need a retry.
    #[must_use]
    pub const fn remaining(self) -> RestoreIntent {
        self.remaining
    }
}

/// Result of restoring a session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RestoreOutcome {
    /// Both raw mode and alternate-screen ownership were restored now.
    Restored,
    /// The session had already restored all owned modes.
    AlreadyRestored,
}

/// Errors from operations on an opened terminal session.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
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
    WriteLimitExceeded { bytes: usize, writes: usize },
    /// A repaint was cancelled after output had started.
    WriteCancelled,
    /// A capability probe exceeded its bounded resource policy.
    Probe(ProbeLimitError),
    /// Correlated probe coordination rejected an operation.
    ProbeCoordination(ProbeCoordinationError),
    /// The bounded session input queue is full.
    InputQueueFull,
    /// One queued input record exceeds its resident-byte bound.
    InputRecordTooLarge { bytes: usize, maximum: usize },
    /// The total resident input-byte bound is exhausted.
    InputQueueBytesFull { bytes: usize, maximum: usize },
    /// A failed multi-chunk graphics transfer fenced this session's output.
    OutputFenced,
}

impl fmt::Display for OpenError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Size(error) => write!(formatter, "terminal size query failed: {error:?}"),
            Self::InvalidSize(size) => {
                write!(formatter, "terminal size is invalid: {}x{}", size.columns, size.rows)
            }
            Self::RawMode { error, raw_mode_restore } => write!(
                formatter,
                "raw mode setup failed: {error:?}; raw restore: {raw_mode_restore:?}"
            ),
            Self::AlternateScreen { error, alternate_screen_restore, raw_mode_restore } => write!(
                formatter,
                "alternate screen setup failed: {error:?}; alternate restore: {alternate_screen_restore:?}; raw restore: {raw_mode_restore:?}"
            ),
            Self::ProbeCoordination(error) => {
                write!(formatter, "probe coordinator setup failed: {error}")
            }
        }
    }
}

impl std::error::Error for OpenError {}

impl fmt::Display for RestoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "terminal restore failed: alternate={:?}, raw={:?}, output={:?}",
            self.alternate_screen, self.raw_mode, self.output
        )
    }
}

impl std::error::Error for RestoreError {}

fn restore_error_to_session_error(error: RestoreError) -> SessionError {
    if let Some(error) = error.raw_mode().or(error.alternate_screen()) {
        SessionError::Platform(error)
    } else if let Some(error) = error.output() {
        SessionError::Io(error)
    } else {
        SessionError::Platform(PlatformError::Failed)
    }
}

impl fmt::Display for SessionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidState { operation, state } => {
                write!(formatter, "{operation:?} is invalid in {state:?}")
            }
            Self::Io(error) => write!(formatter, "terminal IO failed: {error:?}"),
            Self::Platform(error) => write!(formatter, "terminal platform failed: {error:?}"),
            Self::InvalidSize(size) => {
                write!(formatter, "terminal size is invalid: {size:?}")
            }
            Self::Input(error) => write!(formatter, "terminal key failed: {error}"),
            Self::WriteLimitExceeded { bytes, writes } => {
                write!(
                    formatter,
                    "terminal write budget exhausted after {bytes} bytes and {writes} writes"
                )
            }
            Self::WriteCancelled => formatter.write_str("terminal write cancelled"),
            Self::Probe(error) => write!(formatter, "terminal capability probe rejected: {error}"),
            Self::ProbeCoordination(error) => {
                write!(formatter, "terminal capability probe coordination failed: {error}")
            }
            Self::InputQueueFull => formatter.write_str("terminal input queue is full"),
            Self::InputRecordTooLarge { bytes, maximum } => {
                write!(formatter, "terminal input record is too large: {bytes} > {maximum}")
            }
            Self::InputQueueBytesFull { bytes, maximum } => {
                write!(formatter, "terminal input queue bytes are full: {bytes} > {maximum}")
            }
            Self::OutputFenced => formatter
                .write_str("terminal output is fenced after an interrupted graphics transfer"),
        }
    }
}

impl std::error::Error for SessionError {}

/// A terminal session with all platform and byte IO dependencies injected.
pub struct TerminalSession<IO: TerminalIo, PLATFORM: TerminalPlatform> {
    io: IO,
    platform: PLATFORM,
    capabilities: TerminalCapabilities,
    size: TerminalSize,
    screen_mode: TerminalScreenMode,
    screen_geometry: TerminalScreenGeometry,
    state: LifecycleState,
    intent: RestoreIntent,
    control_retry: u8,
    output: OutputState,
    output_fenced: bool,
    suspend_snapshot: Option<SuspendSnapshot>,
    probes: Box<AsyncProbeCoordinator>,
    probe_input: VecDeque<crate::TerminalInputEvent>,
    probe_input_bytes: usize,
}

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Opens a session and records every mode it successfully acquires.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the platform size query, raw-mode setup, or
    /// alternate-screen setup fails.
    pub fn open(io: IO, platform: PLATFORM) -> Result<Self, OpenError> {
        Self::open_with_screen_mode_and_footer_height(
            io,
            platform,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a session with explicit screen ownership.
    ///
    /// Main-screen and split-footer sessions keep the primary screen and do
    /// not acquire alternate-screen ownership.
    pub fn open_with_screen_mode(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
    ) -> Result<Self, OpenError> {
        Self::open_with_screen_mode_and_footer_height(
            io,
            platform,
            screen_mode,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a session with explicit screen ownership and footer height.
    pub fn open_with_screen_mode_and_footer_height(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        Self::open_with_probe_limits_and_screen_mode(
            io,
            platform,
            ProbeLimits::DEFAULT,
            screen_mode,
            footer_height,
        )
    }

    /// Opens a session with an explicitly validated asynchronous probe policy.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError::ProbeCoordination`] before acquiring terminal modes
    /// when the supplied probe limits are invalid.
    pub fn open_with_probe_limits(
        io: IO,
        platform: PLATFORM,
        limits: ProbeLimits,
    ) -> Result<Self, OpenError> {
        Self::open_with_probe_limits_and_screen_mode(
            io,
            platform,
            limits,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a session with explicit probe and screen policies.
    pub fn open_with_probe_limits_and_screen_mode(
        io: IO,
        mut platform: PLATFORM,
        limits: ProbeLimits,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        let probes = AsyncProbeCoordinator::new(limits)
            .map(Box::new)
            .map_err(OpenError::ProbeCoordination)?;
        let capabilities = platform.capabilities();
        let size = platform.size().map_err(OpenError::Size)?;
        if !size.is_valid() {
            return Err(OpenError::InvalidSize(size));
        }
        if !capabilities.raw_mode {
            return Err(OpenError::RawMode {
                error: PlatformError::Unsupported,
                raw_mode_restore: None,
            });
        }

        if let Err(error) = platform.enable_raw_mode() {
            let raw_mode_restore = platform.disable_raw_mode().err();
            return Err(OpenError::RawMode { error, raw_mode_restore });
        }
        let mut intent = RestoreIntent {
            raw_mode: true,
            alternate_screen: false,
            synchronized_output: false,
            cursor_hidden: false,
        };

        if matches!(screen_mode, TerminalScreenMode::AlternateScreen)
            && capabilities.alternate_screen
        {
            if let Err(error) = platform.enter_alternate_screen() {
                let alternate_screen_restore = platform.leave_alternate_screen().err();
                let raw_mode_restore = platform.disable_raw_mode().err();
                return Err(OpenError::AlternateScreen {
                    error,
                    alternate_screen_restore,
                    raw_mode_restore,
                });
            }
            intent.alternate_screen = true;
        }

        let screen_geometry = TerminalScreenGeometry::new(screen_mode, size, footer_height);

        Ok(Self {
            io,
            platform,
            capabilities,
            size,
            screen_mode,
            screen_geometry,
            state: LifecycleState::Active,
            intent,
            control_retry: 0,
            output: OutputState::default(),
            output_fenced: false,
            suspend_snapshot: None,
            probes,
            probe_input: VecDeque::new(),
            probe_input_bytes: 0,
        })
    }

    /// Opens a session for a headless or already-managed byte boundary.
    ///
    /// This path observes dimensions and capabilities but deliberately does
    /// not acquire raw or alternate-screen modes. It is intended for injected
    /// adapters such as packed native tests; physical terminals must use
    /// [`Self::open`] so every acquired mode has a restore owner.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError::Size`] when the platform cannot report dimensions
    /// or [`OpenError::InvalidSize`] when the reported dimensions are zero.
    pub fn open_headless(io: IO, platform: PLATFORM) -> Result<Self, OpenError> {
        Self::open_headless_with_screen_mode_and_footer_height(
            io,
            platform,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a headless session with explicit screen ownership metadata.
    pub fn open_headless_with_screen_mode(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
    ) -> Result<Self, OpenError> {
        Self::open_headless_with_screen_mode_and_footer_height(
            io,
            platform,
            screen_mode,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a headless session with explicit screen ownership metadata and
    /// footer height.
    pub fn open_headless_with_screen_mode_and_footer_height(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        Self::open_headless_with_probe_limits_and_screen_mode(
            io,
            platform,
            ProbeLimits::DEFAULT,
            screen_mode,
            footer_height,
        )
    }

    /// Opens a headless session with an explicitly validated probe policy.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError::ProbeCoordination`] when `limits` is invalid.
    pub fn open_headless_with_probe_limits(
        io: IO,
        platform: PLATFORM,
        limits: ProbeLimits,
    ) -> Result<Self, OpenError> {
        Self::open_headless_with_probe_limits_and_screen_mode(
            io,
            platform,
            limits,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a headless session with explicit probe and screen policies.
    pub fn open_headless_with_probe_limits_and_screen_mode(
        io: IO,
        platform: PLATFORM,
        limits: ProbeLimits,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        let probes = AsyncProbeCoordinator::new(limits)
            .map(Box::new)
            .map_err(OpenError::ProbeCoordination)?;
        let capabilities = platform.capabilities();
        let size = platform.size().map_err(OpenError::Size)?;
        if !size.is_valid() {
            return Err(OpenError::InvalidSize(size));
        }
        let screen_geometry = TerminalScreenGeometry::new(screen_mode, size, footer_height);
        Ok(Self {
            io,
            platform,
            capabilities,
            size,
            screen_mode,
            screen_geometry,
            state: LifecycleState::Active,
            intent: RestoreIntent::default(),
            control_retry: 0,
            output: OutputState::default(),
            output_fenced: false,
            suspend_snapshot: None,
            probes,
            probe_input: VecDeque::new(),
            probe_input_bytes: 0,
        })
    }

    /// Returns the current lifecycle state.
    #[must_use]
    pub const fn state(&self) -> LifecycleState {
        self.state
    }

    /// Returns whether input/output and owned terminal modes are active.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.state == LifecycleState::Active
    }

    /// Returns the modes this session still owns and must restore.
    #[must_use]
    pub const fn restore_intent(&self) -> RestoreIntent {
        self.pending_restore_intent()
    }

    /// Returns capabilities captured during opening.
    #[must_use]
    pub const fn capabilities(&self) -> TerminalCapabilities {
        self.capabilities
    }

    /// Returns the probe output mode. Failed probe operations always leave it
    /// in conservative cell mode.
    #[must_use]
    pub const fn probe_mode(&self) -> ProbeMode {
        self.probes.mode()
    }

    /// Returns the active probe count.
    #[must_use]
    pub fn outstanding_probes(&self) -> usize {
        self.probes.outstanding()
    }

    /// Returns the full generation used for newly admitted correlated probes.
    #[must_use]
    pub fn probe_generation(&self) -> &crate::ProbeGeneration {
        self.probes.generation()
    }

    /// Starts one bounded capability probe for this session.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::InvalidState`] when the session is inactive or
    /// [`SessionError::Probe`] when the request exceeds its resource policy.
    pub fn start_probe(
        &mut self,
        request: ProbeRequest,
        at_ms: u64,
    ) -> Result<ProbeToken, SessionError> {
        self.ensure_probe_active()?;
        self.probes.admit(request, at_ms).map_err(|error| self.probe_error(error))
    }

    /// Starts a correlated probe without waiting for its reply. The returned
    /// query can be written before the first cell frame and polled later.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when admission or
    /// correlation fails.
    pub fn start_async_probe(
        &mut self,
        spec: ProbeSpec,
        query: &[u8],
        at_ms: u64,
    ) -> Result<ProbeStart, SessionError> {
        self.ensure_probe_active()?;
        self.probes.start(spec, query, at_ms).map_err(SessionError::ProbeCoordination)
    }

    /// Polls deadlines and consumes correlated reply records without waiting.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] for a stale timestamp,
    /// mismatched resize provenance, or inactive session.
    pub fn poll_async_probes(
        &mut self,
        records: impl IntoIterator<Item = crate::TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        let mut events = self.probes.poll(at_ms).map_err(SessionError::ProbeCoordination)?;
        for record in records {
            if let crate::InputEvent::Resize(size) = &record.event {
                events.extend(self.admit_resize(*size, Some(&record), at_ms)?);
                continue;
            }
            events.extend(
                self.probes.receive(record, at_ms).map_err(SessionError::ProbeCoordination)?,
            );
        }
        Ok(events)
    }

    /// Queue one parsed input record for later probe polling.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::InputQueueFull`] when the bounded queue is at
    /// capacity or [`SessionError::InvalidState`] when the session is closed.
    pub fn queue_input_event(
        &mut self,
        record: crate::TerminalInputEvent,
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        if self.probe_input.len() >= MAX_PROBE_INPUT_QUEUE {
            return Err(SessionError::InputQueueFull);
        }
        let bytes = terminal_input_bytes(&record);
        if bytes > MAX_PROBE_INPUT_RECORD_BYTES {
            return Err(SessionError::InputRecordTooLarge {
                bytes,
                maximum: MAX_PROBE_INPUT_RECORD_BYTES,
            });
        }
        let total =
            self.probe_input_bytes.checked_add(bytes).ok_or(SessionError::InputQueueBytesFull {
                bytes: usize::MAX,
                maximum: MAX_PROBE_INPUT_BYTES,
            })?;
        if total > MAX_PROBE_INPUT_BYTES {
            return Err(SessionError::InputQueueBytesFull {
                bytes: total,
                maximum: MAX_PROBE_INPUT_BYTES,
            });
        }
        self.probe_input.push_back(record);
        self.probe_input_bytes = total;
        Ok(())
    }

    /// Return and remove at most `maximum` queued input records.
    #[must_use]
    pub fn drain_input_events(&mut self, maximum: usize) -> Vec<crate::TerminalInputEvent> {
        if self.state != LifecycleState::Active {
            return Vec::new();
        }
        let mut events = Vec::with_capacity(maximum.min(self.probe_input.len()));
        for _ in 0..maximum {
            let Some(record) = self.probe_input.pop_front() else { break };
            self.probe_input_bytes =
                self.probe_input_bytes.saturating_sub(terminal_input_bytes(&record));
            events.push(record);
        }
        events
    }

    /// Poll the bounded session input queue for probe replies.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when polling cannot advance
    /// the coordinator timestamp, resize provenance is stale, or the session
    /// is inactive.
    pub fn poll_queued_async_probes(
        &mut self,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        let mut events = self.probes.poll(at_ms).map_err(SessionError::ProbeCoordination)?;
        while let Some(record) = self.probe_input.pop_front() {
            self.probe_input_bytes =
                self.probe_input_bytes.saturating_sub(terminal_input_bytes(&record));
            if let crate::InputEvent::Resize(size) = &record.event {
                events.extend(self.admit_resize(*size, Some(&record), at_ms)?);
                continue;
            }
            events.extend(
                self.probes.receive(record, at_ms).map_err(SessionError::ProbeCoordination)?,
            );
        }
        Ok(events)
    }

    /// Consumes one terminal reply record without waiting for any other probe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] for a stale timestamp or
    /// inactive session.
    pub fn receive_probe_event(
        &mut self,
        record: crate::TerminalInputEvent,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.poll_async_probes([record], at_ms)
    }

    /// Retries one active correlated probe and returns its bounded query.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when the token is stale or
    /// retry policy is exhausted.
    pub fn retry_async_probe(
        &mut self,
        token: ProbeToken,
        at_ms: u64,
    ) -> Result<ProbeStart, SessionError> {
        self.ensure_probe_active()?;
        self.probes.retry(token, at_ms).map_err(SessionError::ProbeCoordination)
    }

    /// Changes route/session generation, cancelling work from the old route.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] for a stale timestamp or
    /// closed session.
    pub fn reconnect_probes(
        &mut self,
        generation: crate::ProbeGeneration,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        let result = self.probes.reconnect(generation, at_ms);
        if result.is_ok() {
            self.probe_input.clear();
            self.probe_input_bytes = 0;
        }
        result.map_err(SessionError::ProbeCoordination)
    }

    /// Validates a query for an active probe before encoding or writing it.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the token is stale or the query is
    /// too large.
    pub fn admit_probe_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.admit_query(token, payload).map_err(|error| self.probe_error(error))
    }

    /// Validates an image query for an active probe before retaining or
    /// encoding its payload.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the token is stale or the payload
    /// is too large.
    pub fn admit_probe_image_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.admit_image_query(token, payload).map_err(|error| self.probe_error(error))
    }

    /// Admits and writes one query for an active probe.
    ///
    /// The query is checked before the output adapter can copy or encode it.
    /// An output failure cancels the probe and leaves cell mode selected.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when query admission fails or the
    /// corresponding output error when the terminal write fails.
    pub fn write_probe_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<WriteReceipt, SessionError> {
        self.admit_probe_query(token, payload)?;
        let result = self.write_frame_with_policy(
            payload,
            WritePolicy::new(payload.len(), payload.len().max(1)),
        );
        if result.is_err() {
            let _ = self.probes.cancel(token);
            self.probes.use_cell_mode();
        }
        result
    }

    /// Admits and writes one image query for an active probe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when image admission fails or the
    /// corresponding output error when the terminal write fails.
    pub fn write_probe_image_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<WriteReceipt, SessionError> {
        self.admit_probe_image_query(token, payload)?;
        let result = self.write_frame_with_policy(
            payload,
            WritePolicy::new(payload.len(), payload.len().max(1)),
        );
        if result.is_err() {
            let _ = self.probes.cancel(token);
            self.probes.use_cell_mode();
        }
        result
    }

    /// Accounts for one bounded parser reply before parsing or copying it.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the token, reply, fields, deadline,
    /// or startup budget is invalid.
    pub fn admit_probe_reply(
        &mut self,
        token: ProbeToken,
        reply_bytes: usize,
        reply_fields: usize,
        at_ms: u64,
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes
            .admit_reply(token, reply_bytes, reply_fields, at_ms)
            .map_err(|error| self.probe_error(error))
    }

    /// Accounts for one parsed reply field before appending it to a reply.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the field or its probe token is
    /// outside the configured limits.
    pub fn admit_probe_reply_field(
        &mut self,
        token: ProbeToken,
        field_bytes: usize,
        at_ms: u64,
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes
            .admit_reply_field(token, field_bytes, at_ms)
            .map_err(|error| self.probe_error(error))
    }

    /// Consumes one finite retry allowance for an active probe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when retry or startup limits are spent.
    pub fn retry_probe(&mut self, token: ProbeToken, at_ms: u64) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.retry_bounded(token, at_ms).map_err(|error| self.probe_error(error))
    }

    /// Expires probes whose deadlines have passed.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when time moves backwards or the probe
    /// coordinator is closed.
    pub fn expire_probes(&mut self, at_ms: u64) -> Result<Vec<ProbeToken>, SessionError> {
        self.ensure_probe_active()?;
        self.probes.expire_bounded(at_ms).map_err(|error| self.probe_error(error))
    }

    /// Completes one active probe and releases its slot.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] for a stale token.
    pub fn complete_probe(&mut self, token: ProbeToken) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.complete_bounded(token).map_err(|error| self.probe_error(error))
    }

    /// Cancels one active probe and releases its slot.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] for a stale token.
    pub fn cancel_probe(&mut self, token: ProbeToken) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.cancel_bounded(token).map_err(|error| self.probe_error(error))
    }

    /// Retains one bounded diagnostic from the probe parser.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when diagnostic retention is full.
    pub fn retain_probe_diagnostic(&mut self, diagnostic: &[u8]) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.retain_diagnostic(diagnostic).map_err(|error| self.probe_error(error))
    }

    /// Drains diagnostics retained by the probe parser.
    #[must_use]
    pub fn drain_probe_diagnostics(&mut self) -> Vec<Vec<u8>> {
        self.probes.drain_diagnostics()
    }

    /// Marks validated capability evidence as eligible for optional output.
    pub fn mark_probe_enhanced(&mut self) {
        self.probes.mark_enhanced();
    }

    /// Returns the last successfully observed terminal size.
    #[must_use]
    pub const fn size(&self) -> TerminalSize {
        self.size
    }

    /// Returns the selected screen ownership mode.
    #[must_use]
    pub const fn screen_mode(&self) -> TerminalScreenMode {
        self.screen_mode
    }

    /// Returns terminal and renderer dimensions for the selected screen mode.
    #[must_use]
    pub const fn screen_geometry(&self) -> TerminalScreenGeometry {
        self.screen_geometry
    }

    /// Returns the dimensions exposed to the renderer.
    #[must_use]
    pub const fn render_size(&self) -> TerminalSize {
        self.screen_geometry.render_size()
    }

    /// Borrow the injected byte transport for diagnostics and deterministic tests.
    #[must_use]
    pub const fn io(&self) -> &IO {
        &self.io
    }

    /// Borrow the injected platform adapter for diagnostics and deterministic tests.
    #[must_use]
    pub const fn platform(&self) -> &PLATFORM {
        &self.platform
    }

    #[cfg(test)]
    pub(crate) fn io_mut_for_test(&mut self) -> &mut IO {
        &mut self.io
    }

    #[cfg(test)]
    pub(crate) fn platform_mut_for_test(&mut self) -> &mut PLATFORM {
        &mut self.platform
    }

    /// Reads bytes from the injected input stream.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// input adapter fails.
    pub fn read(&mut self, buffer: &mut [u8]) -> Result<usize, SessionError> {
        self.ensure_active(Operation::Read)?;
        self.io.read(buffer).map_err(SessionError::Io)
    }

    /// Writes bytes to the injected output stream.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// output adapter fails.
    pub fn write(&mut self, bytes: &[u8]) -> Result<usize, SessionError> {
        self.ensure_output_ready(Operation::Write)?;
        match self.io.write(bytes) {
            Ok(written) if written <= bytes.len() => {
                self.output.observe(&bytes[..written]);
                Ok(written)
            }
            Ok(_) => {
                self.output.observe(bytes);
                self.abort_interrupted_output(!bytes.is_empty());
                Err(SessionError::Io(TerminalIoError::Failed))
            }
            Err(error) => {
                if !bytes.is_empty() || self.output.needs_cleanup() {
                    self.abort_interrupted_output(!bytes.is_empty());
                }
                Err(SessionError::Io(error))
            }
        }
    }

    /// Writes one complete ANSI frame and flushes it before returning.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active, a write makes
    /// no progress, or the injected output adapter fails.
    pub fn write_frame(&mut self, bytes: &[u8]) -> Result<(), SessionError> {
        let policy = WritePolicy::new(bytes.len(), bytes.len().max(1));
        self.write_frame_with_policy(bytes, policy).map(|_| ())
    }

    /// Write one frame under explicit byte and syscall budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, the policy is exceeded, or IO fails.
    pub fn write_frame_with_policy(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
    ) -> Result<WriteReceipt, SessionError> {
        self.write_frame_with_policy_cancellable(bytes, policy, || false)
    }

    /// Write one frame under explicit budgets, stopping when `cancelled` is true.
    ///
    /// Any accepted prefix is cleaned up before cancellation or another write
    /// failure is returned. A failed cleanup fences later output until a retry
    /// succeeds.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, cancellation is requested,
    /// the policy is exceeded, or IO fails.
    pub fn write_frame_with_policy_cancellable<F>(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
        mut cancelled: F,
    ) -> Result<WriteReceipt, SessionError>
    where
        F: FnMut() -> bool,
    {
        self.write_frame_with_policy_cancellable_progress(bytes, policy, &mut cancelled, |_| {})
    }

    pub(crate) fn write_frame_with_progress<F>(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
        mut progress: F,
    ) -> Result<WriteReceipt, SessionError>
    where
        F: FnMut(usize),
    {
        self.write_frame_with_policy_cancellable_progress(bytes, policy, || false, &mut progress)
    }

    pub(crate) fn write_frame_with_policy_cancellable_progress<F, C>(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
        mut cancelled: F,
        mut progress: C,
    ) -> Result<WriteReceipt, SessionError>
    where
        F: FnMut() -> bool,
        C: FnMut(usize),
    {
        self.ensure_output_ready(Operation::Write)?;
        if bytes.len() > policy.maximum_bytes || policy.maximum_writes == 0 {
            return Err(SessionError::WriteLimitExceeded { bytes: 0, writes: 0 });
        }
        let mut offset = 0;
        let mut writes = 0;
        let retry_deadline = retry_deadline(policy.retry_deadline_ms);
        while offset < bytes.len() {
            if cancelled() {
                self.abort_interrupted_output(offset > 0);
                return Err(SessionError::WriteCancelled);
            }
            if writes >= policy.maximum_writes {
                self.abort_interrupted_output(offset > 0);
                return Err(SessionError::WriteLimitExceeded { bytes: offset, writes });
            }
            let result = self.io.write(&bytes[offset..]);
            writes += 1;
            let written = match result {
                Ok(written) if written <= bytes.len() - offset => written,
                Ok(_) => {
                    self.output.observe(&bytes[offset..]);
                    progress(bytes.len());
                    self.abort_interrupted_output(true);
                    return Err(SessionError::Io(TerminalIoError::Failed));
                }
                Err(TerminalIoError::WouldBlock) => {
                    if cancelled() {
                        self.abort_interrupted_output(offset > 0);
                        return Err(SessionError::WriteCancelled);
                    }
                    if writes < policy.maximum_writes && retry_window_open(retry_deadline) {
                        continue;
                    }
                    self.abort_interrupted_output(offset > 0);
                    return Err(SessionError::Io(TerminalIoError::WouldBlock));
                }
                Err(error) => {
                    self.abort_interrupted_output(offset > 0);
                    return Err(SessionError::Io(error));
                }
            };
            if written == 0 {
                if cancelled() {
                    self.abort_interrupted_output(offset > 0);
                    return Err(SessionError::WriteCancelled);
                }
                if writes < policy.maximum_writes && retry_window_open(retry_deadline) {
                    continue;
                }
                self.abort_interrupted_output(offset > 0);
                return Err(SessionError::Io(TerminalIoError::WouldBlock));
            }
            self.output.observe(&bytes[offset..offset + written]);
            offset += written;
            progress(offset);
        }
        if cancelled() {
            self.abort_interrupted_output(offset > 0);
            return Err(SessionError::WriteCancelled);
        }
        if let Err(error) = self.io.flush() {
            self.abort_interrupted_output(true);
            return Err(SessionError::Io(error));
        }
        Ok(WriteReceipt { bytes: offset, writes })
    }

    /// Enter or leave DEC synchronized output when the capability is present.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, unsupported, or the platform write fails.
    pub fn set_synchronized_output(&mut self, enabled: bool) -> Result<(), SessionError> {
        self.ensure_control_ready(Operation::SynchronizedOutput, RETRY_SYNCHRONIZED_OUTPUT)?;
        if !self.capabilities.synchronized_output {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        if enabled == self.intent.synchronized_output
            && self.control_retry & RETRY_SYNCHRONIZED_OUTPUT == 0
        {
            return Ok(());
        }
        let bytes: &[u8] = if enabled { b"\x1b[?2026h" } else { b"\x1b[?2026l" };
        let previous = self.intent.synchronized_output;
        match self.write_control(bytes) {
            Ok(()) => {
                self.intent.synchronized_output = enabled;
                self.control_retry &= !RETRY_SYNCHRONIZED_OUTPUT;
                Ok(())
            }
            Err(error) => {
                self.control_retry |= RETRY_SYNCHRONIZED_OUTPUT;
                if error.accepted > 0 {
                    self.intent.synchronized_output = previous || enabled;
                }
                Err(SessionError::Io(error.error))
            }
        }
    }

    /// Set cursor visibility and remember a hidden cursor for restoration.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, unsupported, or the platform write fails.
    pub fn set_cursor_visible(&mut self, visible: bool) -> Result<(), SessionError> {
        self.ensure_control_ready(Operation::Cursor, RETRY_CURSOR)?;
        if !self.capabilities.cursor {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        if visible != self.intent.cursor_hidden && self.control_retry & RETRY_CURSOR == 0 {
            return Ok(());
        }
        let bytes: &[u8] = if visible { b"\x1b[?25h" } else { b"\x1b[?25l" };
        let previous = self.intent.cursor_hidden;
        match self.write_control(bytes) {
            Ok(()) => {
                self.intent.cursor_hidden = !visible;
                self.control_retry &= !RETRY_CURSOR;
                Ok(())
            }
            Err(error) => {
                self.control_retry |= RETRY_CURSOR;
                if error.accepted > 0 {
                    self.intent.cursor_hidden = previous || !visible;
                }
                Err(SessionError::Io(error.error))
            }
        }
    }

    /// Reads one bounded terminal record and maps it to a semantic key.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when input is unavailable, the session is not
    /// active, or the record is not a supported key.
    pub fn read_key(&mut self) -> Result<Key, SessionError> {
        let mut bytes = [0; 8];
        let count = self.read(&mut bytes)?;
        parse_key(&bytes[..count]).map_err(SessionError::Input)
    }

    /// Flushes the injected output stream.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// output adapter fails.
    pub fn flush(&mut self) -> Result<(), SessionError> {
        self.ensure_output_ready(Operation::Flush)?;
        match self.io.flush() {
            Ok(()) => Ok(()),
            Err(error) => {
                self.abort_interrupted_output(true);
                Err(SessionError::Io(error))
            }
        }
    }

    /// Reads a bounded input record into owned bytes.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// input adapter fails.
    pub fn read_bytes(&mut self, maximum: usize) -> Result<crate::ByteInput, SessionError> {
        let mut bytes = vec![0; maximum];
        let read = self.read(&mut bytes)?;
        bytes.truncate(read);
        Ok(crate::ByteInput::new(bytes))
    }

    /// Queries and stores the current terminal size.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active, the platform
    /// size query fails, or resize admission rejects the size/generation.
    pub fn resize(&mut self) -> Result<TerminalSize, SessionError> {
        self.ensure_active(Operation::Resize)?;
        let size = self.platform.size().map_err(SessionError::Platform)?;
        let _ = self.admit_resize(size, None, self.probes.last_at_ms())?;
        Ok(size)
    }

    /// Restores modes owned by this session and permanently closes probes.
    /// A partial failure is retryable and does not destroy probe state.
    ///
    /// # Errors
    ///
    /// Returns [`RestoreError`] when one or more owned modes remain unrestored;
    /// retrying the operation attempts only those modes.
    pub fn restore(&mut self) -> Result<RestoreOutcome, RestoreError> {
        self.restore_modes(false)
    }

    /// Temporarily restores owned terminal modes while preserving probes and
    /// queued input for a later [`Self::reacquire`].
    ///
    /// # Errors
    ///
    /// Returns [`RestoreError`] when one or more owned modes remain unrestored;
    /// retrying the operation attempts only those modes.
    pub fn suspend(&mut self) -> Result<RestoreOutcome, RestoreError> {
        if self.suspend_snapshot.is_none() && self.state != LifecycleState::Restored {
            self.suspend_snapshot = Some(SuspendSnapshot {
                intent: self.pending_restore_intent(),
                output_fenced: self.output_fenced,
            });
        }
        self.restore_modes(true)
    }

    fn restore_modes(&mut self, preserve_probes: bool) -> Result<RestoreOutcome, RestoreError> {
        if self.state == LifecycleState::Restored {
            if !preserve_probes {
                self.close_probes();
                self.suspend_snapshot = None;
            }
            return Ok(RestoreOutcome::AlreadyRestored);
        }

        self.state = LifecycleState::Restoring;
        let mut alternate_screen = None;
        let mut raw_mode = None;
        let mut output = None;

        if let Err(error) = self.cleanup_output() {
            output = Some(error);
        }

        if self.intent.alternate_screen {
            match self.platform.leave_alternate_screen() {
                Ok(()) => self.intent.alternate_screen = false,
                Err(error) => alternate_screen = Some(error),
            }
        }
        if self.intent.raw_mode {
            match self.platform.disable_raw_mode() {
                Ok(()) => self.intent.raw_mode = false,
                Err(error) => raw_mode = Some(error),
            }
        }

        let remaining = self.pending_restore_intent();
        if remaining.is_empty() && !self.output.needs_cleanup() && self.control_retry == 0 {
            self.state = LifecycleState::Restored;
            if !preserve_probes {
                self.close_probes();
                self.suspend_snapshot = None;
            }
            Ok(RestoreOutcome::Restored)
        } else {
            self.state = LifecycleState::RestorePending;
            Err(RestoreError { alternate_screen, raw_mode, output, remaining })
        }
    }

    fn close_probes(&mut self) {
        self.probes.close();
        self.probe_input.clear();
        self.probe_input_bytes = 0;
    }

    /// Reacquires exactly the modes owned before the last [`Self::suspend`].
    /// Headless sessions resume without acquiring platform modes.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::InvalidState`] unless the session is restored,
    /// or a platform/IO error when a mode cannot be reacquired.
    pub fn reacquire(&mut self) -> Result<(), SessionError> {
        self.reacquire_inner(false)
    }

    /// Reacquires terminal modes while retaining the suspended snapshot until
    /// the owner commits the surrounding continuation turn.
    ///
    /// The owner must call [`Self::commit_reacquire`] after dispatch and output
    /// both succeed. On a later failure, [`Self::suspend`] can then restore the
    /// exact snapshot that preceded this reacquisition.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::reacquire`].
    pub fn reacquire_transactional(&mut self) -> Result<(), SessionError> {
        self.reacquire_inner(true)
    }

    /// Commits a successful [`Self::reacquire_transactional`] turn.
    pub fn commit_reacquire(&mut self) {
        if self.state == LifecycleState::Active {
            self.suspend_snapshot = None;
        }
    }

    fn reacquire_inner(&mut self, retain_snapshot: bool) -> Result<(), SessionError> {
        if self.state == LifecycleState::RestorePending && self.suspend_snapshot.is_some() {
            self.restore_modes(true).map_err(restore_error_to_session_error)?;
        }
        if self.state != LifecycleState::Restored {
            return Err(SessionError::InvalidState {
                operation: Operation::Reacquire,
                state: self.state,
            });
        }
        let Some(snapshot) = self.suspend_snapshot else {
            return Err(SessionError::InvalidState {
                operation: Operation::Reacquire,
                state: self.state,
            });
        };
        let raw_attempted = snapshot.intent.raw_mode;
        let mut raw_acquired = false;
        if raw_attempted {
            if !self.capabilities.raw_mode {
                return Err(SessionError::Platform(PlatformError::Unsupported));
            }
            self.intent.raw_mode = true;
            if let Err(error) = self.platform.enable_raw_mode() {
                return self.rollback_reacquire(
                    SessionError::Platform(error),
                    raw_attempted,
                    false,
                    false,
                );
            }
            raw_acquired = true;
        }

        let alternate_attempted = snapshot.intent.alternate_screen;
        if alternate_attempted {
            if !self.capabilities.alternate_screen {
                return self.rollback_reacquire(
                    SessionError::Platform(PlatformError::Unsupported),
                    raw_attempted,
                    raw_acquired,
                    false,
                );
            }
            self.intent.alternate_screen = true;
            if let Err(error) = self.platform.enter_alternate_screen() {
                return self.rollback_reacquire(
                    SessionError::Platform(error),
                    raw_attempted,
                    raw_acquired,
                    true,
                );
            }
        }

        self.state = LifecycleState::Active;
        // Controls must be restored while ordinary output is still allowed.
        // Reapply the fence only after the synchronized-output and cursor
        // controls have been successfully restored.
        self.output_fenced = false;
        if snapshot.intent.synchronized_output {
            if let Err(error) = self.set_synchronized_output(true) {
                return self.rollback_reacquire(
                    error,
                    raw_attempted,
                    raw_acquired,
                    alternate_attempted,
                );
            }
        }
        if snapshot.intent.cursor_hidden {
            if let Err(error) = self.set_cursor_visible(false) {
                return self.rollback_reacquire(
                    error,
                    raw_attempted,
                    raw_acquired,
                    alternate_attempted,
                );
            }
        }
        self.output_fenced = snapshot.output_fenced;
        if !retain_snapshot {
            self.suspend_snapshot = None;
        }
        Ok(())
    }

    fn rollback_reacquire(
        &mut self,
        error: SessionError,
        raw_attempted: bool,
        raw_acquired: bool,
        alternate_attempted: bool,
    ) -> Result<(), SessionError> {
        let cleanup_error =
            if self.state == LifecycleState::Active { self.cleanup_output().err() } else { None };
        let alternate_error = if alternate_attempted || self.intent.alternate_screen {
            match self.platform.leave_alternate_screen() {
                Ok(()) => {
                    self.intent.alternate_screen = false;
                    None
                }
                Err(error) => Some(error),
            }
        } else {
            None
        };
        let raw_error = if raw_attempted || raw_acquired {
            match self.platform.disable_raw_mode() {
                Ok(()) => {
                    self.intent.raw_mode = false;
                    None
                }
                Err(error) => Some(error),
            }
        } else {
            None
        };
        if let Some(snapshot) = self.suspend_snapshot {
            self.output_fenced = snapshot.output_fenced;
        }
        let remaining = self.pending_restore_intent();
        if cleanup_error.is_some()
            || alternate_error.is_some()
            || raw_error.is_some()
            || !remaining.is_empty()
            || self.output.needs_cleanup()
            || self.control_retry != 0
        {
            self.state = LifecycleState::RestorePending;
        } else {
            self.state = LifecycleState::Restored;
        }
        Err(error)
    }

    /// Closes the session by applying [`Self::restore`].
    ///
    /// # Errors
    ///
    /// Returns [`RestoreError`] when one or more owned modes remain unrestored.
    pub fn close(&mut self) -> Result<RestoreOutcome, RestoreError> {
        self.restore()
    }

    fn ensure_active(&self, operation: Operation) -> Result<(), SessionError> {
        if self.state == LifecycleState::Active {
            Ok(())
        } else {
            Err(SessionError::InvalidState { operation, state: self.state })
        }
    }

    fn probe_error(&mut self, error: ProbeLimitError) -> SessionError {
        self.probes.use_cell_mode();
        SessionError::Probe(error)
    }

    fn ensure_probe_active(&mut self) -> Result<(), SessionError> {
        if self.state == LifecycleState::Active {
            Ok(())
        } else {
            self.probes.use_cell_mode();
            Err(SessionError::InvalidState { operation: Operation::Probe, state: self.state })
        }
    }

    fn admit_resize(
        &mut self,
        size: TerminalSize,
        record: Option<&crate::TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        if !size.is_valid() {
            return Err(SessionError::InvalidSize(size));
        }
        let events = if let Some(record) = record {
            self.probes.resize_record(record, at_ms).map_err(SessionError::ProbeCoordination)?
        } else {
            self.probes.resize(at_ms).map_err(SessionError::ProbeCoordination)?
        };
        self.size = size;
        self.screen_geometry =
            TerminalScreenGeometry::new(self.screen_mode, size, self.screen_geometry.footer_height);
        Ok(events)
    }

    fn ensure_output_ready(&mut self, operation: Operation) -> Result<(), SessionError> {
        self.ensure_active(operation)?;
        if self.output_fenced {
            return Err(SessionError::OutputFenced);
        }
        if self.output_recovery_pending() {
            self.cleanup_output().map_err(SessionError::Io)?;
            if self.output_recovery_pending() {
                return Err(SessionError::Io(TerminalIoError::Failed));
            }
        }
        Ok(())
    }

    pub(crate) fn fence_output(&mut self) {
        self.output_fenced = true;
    }

    /// Clear an output fence only after lifecycle-owned cleanup succeeds.
    ///
    /// A fenced session rejects every ordinary write because a caller may
    /// have completed only part of a multi-command frame. Recovery adapters
    /// must first close any owned control sequence and then explicitly clear
    /// the fence before sending their bounded Kitty cleanup envelope.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is inactive or cleanup cannot
    /// be completed. In either case the fence remains set.
    pub fn clear_output_fence_after_cleanup(&mut self) -> Result<(), SessionError> {
        self.ensure_active(Operation::Write)?;
        if !self.output_fenced {
            return Ok(());
        }
        self.cleanup_output().map_err(SessionError::Io)?;
        if self.output_recovery_pending() {
            return Err(SessionError::Io(TerminalIoError::Failed));
        }
        self.output_fenced = false;
        Ok(())
    }

    /// Return whether a partial output frame currently fences this session.
    #[must_use]
    pub const fn output_is_fenced(&self) -> bool {
        self.output_fenced
    }

    fn ensure_control_ready(
        &mut self,
        operation: Operation,
        own_retry: u8,
    ) -> Result<(), SessionError> {
        self.ensure_active(operation)?;
        if self.output_fenced {
            return Err(SessionError::OutputFenced);
        }
        if self.output.cleanup_required() || self.control_retry & !own_retry != 0 {
            self.cleanup_output().map_err(SessionError::Io)?;
        }
        Ok(())
    }

    const fn output_recovery_pending(&self) -> bool {
        self.output.cleanup_required() || self.control_retry != 0
    }

    const fn pending_restore_intent(&self) -> RestoreIntent {
        RestoreIntent {
            raw_mode: self.intent.raw_mode,
            alternate_screen: self.intent.alternate_screen,
            synchronized_output: self.intent.synchronized_output
                || self.output.synchronized_output()
                || self.control_retry & RETRY_SYNCHRONIZED_OUTPUT != 0,
            cursor_hidden: self.intent.cursor_hidden
                || self.output.cursor_hidden()
                || self.control_retry & RETRY_CURSOR != 0,
        }
    }

    fn abort_interrupted_output(&mut self, made_progress: bool) {
        if !made_progress && !self.output.needs_cleanup() {
            return;
        }
        self.output.retain_cleanup_ownership();
        let _ = self.cleanup_output();
    }

    fn cleanup_output(&mut self) -> Result<(), TerminalIoError> {
        let had_pending_control = self.output.pending_control().is_some();
        let had_active_control = self.output.synchronized_output()
            || self.output.cursor_hidden()
            || self.intent.synchronized_output
            || self.intent.cursor_hidden
            || self.control_retry & (RETRY_SYNCHRONIZED_OUTPUT | RETRY_CURSOR) != 0;

        if let Some(pending) = self.output.pending_control() {
            let closes_sync = matches!(pending, PendingControl::Escape | PendingControl::Csi)
                && (self.intent.synchronized_output || self.output.synchronized_output());
            let closes_cursor = matches!(pending, PendingControl::Escape | PendingControl::Csi)
                && !closes_sync
                && (self.intent.cursor_hidden || self.output.cursor_hidden());
            let bytes = match pending {
                PendingControl::String => STRING_TERMINATOR,
                PendingControl::Escape | PendingControl::Csi
                    if self.intent.synchronized_output || self.output.synchronized_output() =>
                {
                    END_SYNCHRONIZED_OUTPUT
                }
                PendingControl::Escape | PendingControl::Csi
                    if self.intent.cursor_hidden || self.output.cursor_hidden() =>
                {
                    SHOW_CURSOR
                }
                PendingControl::Escape | PendingControl::Csi => RESET_STYLE,
            };
            if let Err(error) = self.write_control(bytes) {
                self.output.retain_pending_control(pending);
                self.control_retry |= RETRY_OUTPUT;
                if closes_sync {
                    self.intent.synchronized_output = true;
                    self.control_retry |= RETRY_SYNCHRONIZED_OUTPUT;
                }
                if closes_cursor {
                    self.intent.cursor_hidden = true;
                    self.control_retry |= RETRY_CURSOR;
                }
                return Err(error.error);
            }
            if closes_sync {
                self.intent.synchronized_output = false;
                self.control_retry &= !RETRY_SYNCHRONIZED_OUTPUT;
            }
            if closes_cursor {
                self.intent.cursor_hidden = false;
                self.control_retry &= !RETRY_CURSOR;
            }
        }

        if self.intent.synchronized_output
            || self.output.synchronized_output()
            || self.control_retry & RETRY_SYNCHRONIZED_OUTPUT != 0
        {
            match self.write_control(END_SYNCHRONIZED_OUTPUT) {
                Ok(()) => {
                    self.intent.synchronized_output = false;
                    self.control_retry &= !RETRY_SYNCHRONIZED_OUTPUT;
                }
                Err(error) => {
                    self.control_retry |= RETRY_SYNCHRONIZED_OUTPUT;
                    return Err(error.error);
                }
            }
        }
        if self.intent.cursor_hidden
            || self.output.cursor_hidden()
            || self.control_retry & RETRY_CURSOR != 0
        {
            match self.write_control(SHOW_CURSOR) {
                Ok(()) => {
                    self.intent.cursor_hidden = false;
                    self.control_retry &= !RETRY_CURSOR;
                }
                Err(error) => {
                    self.control_retry |= RETRY_CURSOR;
                    return Err(error.error);
                }
            }
        }

        if had_pending_control || had_active_control {
            self.output.mark_cleanup_complete();
        }
        if self.output.style_dirty() || self.output.cleanup_required() {
            match self.write_control(RESET_STYLE) {
                Ok(()) => self.output.mark_cleanup_complete(),
                Err(error) => {
                    self.control_retry |= RETRY_OUTPUT;
                    return Err(error.error);
                }
            }
        }
        self.output.mark_cleanup_complete();
        self.control_retry &= !RETRY_OUTPUT;
        Ok(())
    }

    fn write_control(&mut self, bytes: &[u8]) -> Result<(), ControlWriteError> {
        let mut offset = 0;
        while offset < bytes.len() {
            let written = self
                .io
                .write(&bytes[offset..])
                .map_err(|error| ControlWriteError { error, accepted: offset })?;
            if written == 0 {
                return Err(ControlWriteError {
                    error: TerminalIoError::WouldBlock,
                    accepted: offset,
                });
            }
            let remaining = bytes.len() - offset;
            if written > remaining {
                self.output.observe(&bytes[offset..]);
                return Err(ControlWriteError {
                    error: TerminalIoError::Failed,
                    accepted: offset + remaining,
                });
            }
            self.output.observe(&bytes[offset..offset + written]);
            offset += written;
        }
        self.io.flush().map_err(|error| ControlWriteError { error, accepted: offset })
    }
}

impl<IO, PLATFORM> Drop for TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    fn drop(&mut self) {
        let _ = self.restore();
    }
}

fn terminal_input_bytes(record: &crate::TerminalInputEvent) -> usize {
    let event_bytes = match &record.event {
        crate::InputEvent::Text(text) | crate::InputEvent::Paste(text) => text.len(),
        crate::InputEvent::Key(key) => {
            let name_bytes = match &key.key {
                Key::Named(name) => name.len(),
                _ => 0,
            };
            name_bytes.saturating_add(key.text.as_ref().map_or(0, String::len))
        }
        crate::InputEvent::Reply { command, payload, .. } => {
            command.len().saturating_add(payload.len())
        }
        crate::InputEvent::Control { command, .. } => command.len(),
        crate::InputEvent::Composition { preedit, .. } => preedit.len(),
        crate::InputEvent::Mouse(_)
        | crate::InputEvent::Focus(_)
        | crate::InputEvent::Resize(_)
        | crate::InputEvent::Signal(_)
        | crate::InputEvent::Eof => 0,
        crate::InputEvent::Error(error) => error
            .expected
            .len()
            .saturating_add(error.received.len())
            .saturating_add(error.remedy.len()),
    };
    record.route_generation.len().saturating_add(event_bytes)
}
