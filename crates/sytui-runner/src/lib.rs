//! Single-owner composition of the Rust frontend, runtime, and terminal.
//!
//! [`Runner`] is intentionally synchronous. It opens one
//! [`sytui_terminal::TerminalSession`], owns one [`sytui_engine::Runtime`],
//! drains bounded runtime output into that session, and invokes frontend
//! callbacks on the caller's thread. It does not add a renderer, a thread, or
//! a second input protocol.

use std::{fmt, mem};

use sytui_engine::{
    DomainHandle, MAX_RUNTIME_OUTPUT_BYTES, Runtime, RuntimeError, RuntimeEvent,
    RuntimeOutputChunk, RuntimeSessionOptions, SessionHandle,
};
use sytui_frontend::{
    CallbackLimits, DispatchError, DispatchOutcome, DispatchReport, MAX_CALLBACKS,
    MAX_PENDING_CALLBACKS, SemanticDispatcher, Ui, UiError,
};
use sytui_protocol::{
    BoundedText, CallbackToken, CommandOutcome, EventSequence, MAX_TEXT_BYTES, ProtocolError,
    SemanticEvent,
};
use sytui_terminal::{
    AssembledInput, EventAssemblyError, InputEvent, InputParser, InputParserLimits, OpenError,
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, RestoreError, RestoreOutcome,
    SessionError, SignalController, SignalError, SignalState, SignalTransition,
    TerminalAdapterError, TerminalEventAssembler, TerminalInputEvent, TerminalIo, TerminalPlatform,
    TerminalSession, TerminalSignal,
};

/// Default bytes read from the terminal on one runner step.
pub const DEFAULT_INPUT_BUFFER_BYTES: usize = 4_096;
/// Default number of output frames written by one runner step.
pub const DEFAULT_OUTPUT_FRAMES_PER_STEP: usize = 16;
/// Default number of runtime completion records drained by one runner step.
pub const DEFAULT_EVENT_DRAIN_PER_STEP: usize = 32;
/// Default number of callbacks invoked by one runner step.
pub const DEFAULT_DISPATCH_PER_STEP: usize = 32;

/// Bounds for one synchronous runner turn.
///
/// The terminal parser and runtime retain their own protocol bounds. These
/// limits only prevent one call to [`Runner::step_at`] from monopolising its
/// owner thread while it drains already-admitted work.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RunnerConfig {
    input_buffer_bytes: usize,
    parser_limits: InputParserLimits,
    output_frames_per_step: usize,
    event_drain_per_step: usize,
    dispatch_per_step: usize,
}

impl Default for RunnerConfig {
    fn default() -> Self {
        Self {
            input_buffer_bytes: DEFAULT_INPUT_BUFFER_BYTES,
            parser_limits: InputParserLimits::default(),
            output_frames_per_step: DEFAULT_OUTPUT_FRAMES_PER_STEP,
            event_drain_per_step: DEFAULT_EVENT_DRAIN_PER_STEP,
            dispatch_per_step: DEFAULT_DISPATCH_PER_STEP,
        }
    }
}

impl RunnerConfig {
    /// Construct the default bounded runner policy.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Set the maximum bytes read from the injected terminal on one step.
    #[must_use]
    pub const fn with_input_buffer_bytes(mut self, bytes: usize) -> Self {
        self.input_buffer_bytes = bytes;
        self
    }

    /// Set the incremental terminal parser policy.
    #[must_use]
    pub const fn with_parser_limits(mut self, limits: InputParserLimits) -> Self {
        self.parser_limits = limits;
        self
    }

    /// Set the maximum complete output frames written by one step.
    #[must_use]
    pub const fn with_output_frames_per_step(mut self, frames: usize) -> Self {
        self.output_frames_per_step = frames;
        self
    }

    /// Set the maximum completion events drained by one step.
    #[must_use]
    pub const fn with_event_drain_per_step(mut self, events: usize) -> Self {
        self.event_drain_per_step = events;
        self
    }

    /// Set the maximum callbacks invoked by one step.
    #[must_use]
    pub const fn with_dispatch_per_step(mut self, callbacks: usize) -> Self {
        self.dispatch_per_step = callbacks;
        self
    }

    /// Return the configured input buffer bound.
    #[must_use]
    pub const fn input_buffer_bytes(&self) -> usize {
        self.input_buffer_bytes
    }

    /// Return the configured parser policy.
    #[must_use]
    pub const fn parser_limits(&self) -> InputParserLimits {
        self.parser_limits
    }

    /// Return the output-frame bound for one step.
    #[must_use]
    pub const fn output_frames_per_step(&self) -> usize {
        self.output_frames_per_step
    }

    /// Return the completion-event bound for one step.
    #[must_use]
    pub const fn event_drain_per_step(&self) -> usize {
        self.event_drain_per_step
    }

    /// Return the callback bound for one step.
    #[must_use]
    pub const fn dispatch_per_step(&self) -> usize {
        self.dispatch_per_step
    }

    fn validate(&self) -> Result<(), RunnerConfigError> {
        if self.input_buffer_bytes == 0 {
            return Err(RunnerConfigError::ZeroLimit { name: "input_buffer_bytes" });
        }
        if self.input_buffer_bytes > self.parser_limits.max_input_bytes {
            return Err(RunnerConfigError::InputBufferExceedsParser {
                bytes: self.input_buffer_bytes,
                maximum: self.parser_limits.max_input_bytes,
            });
        }
        if self.output_frames_per_step == 0 {
            return Err(RunnerConfigError::ZeroLimit { name: "output_frames_per_step" });
        }
        if self.event_drain_per_step == 0 {
            return Err(RunnerConfigError::ZeroLimit { name: "event_drain_per_step" });
        }
        if self.dispatch_per_step == 0 || self.dispatch_per_step > MAX_PENDING_CALLBACKS {
            return Err(RunnerConfigError::DispatchLimit {
                value: self.dispatch_per_step,
                maximum: MAX_PENDING_CALLBACKS,
            });
        }
        InputParser::with_limits(self.parser_limits)
            .map(|_| ())
            .map_err(RunnerConfigError::InvalidParserLimits)
    }
}

/// Configuration failures reported before a runner starts.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunnerConfigError {
    /// A bounded turn setting was zero.
    ZeroLimit { name: &'static str },
    /// The read buffer exceeds the parser's per-feed byte bound.
    InputBufferExceedsParser { bytes: usize, maximum: usize },
    /// The callback turn exceeds the frontend's pending callback bound.
    DispatchLimit { value: usize, maximum: usize },
    /// The terminal parser rejected its configured limits.
    InvalidParserLimits(sytui_terminal::KeyParseError),
}

impl fmt::Display for RunnerConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroLimit { name } => write!(formatter, "runner limit {name} must be positive"),
            Self::InputBufferExceedsParser { bytes, maximum } => {
                write!(formatter, "runner input buffer {bytes} exceeds parser limit {maximum}")
            }
            Self::DispatchLimit { value, maximum } => {
                write!(formatter, "runner dispatch limit {value} exceeds frontend bound {maximum}")
            }
            Self::InvalidParserLimits(error) => {
                write!(formatter, "runner parser limits are invalid: {error}")
            }
        }
    }
}

impl std::error::Error for RunnerConfigError {}

/// Errors returned by runner startup, turns, dispatch, and teardown.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RunnerError {
    /// The runner policy is invalid.
    Configuration(RunnerConfigError),
    /// Terminal modes could not be acquired.
    Open(OpenError),
    /// The terminal session rejected an input or output operation.
    Terminal(SessionError),
    /// Terminal mode restoration is incomplete and can be retried.
    Restore(RestoreError),
    /// Runtime admission or queue draining failed.
    Runtime(RuntimeError),
    /// Frontend authoring failed.
    Ui(UiError),
    /// A terminal record could not become a bounded semantic record.
    Assembly(EventAssemblyError),
    /// Callback admission or invocation failed.
    Dispatch(DispatchError),
    /// A command value exceeded protocol bounds.
    Protocol(ProtocolError),
    /// A physical terminal adapter could not be opened.
    Physical(TerminalAdapterError),
    /// A process-boundary signal was invalid for the current owner state.
    Signal(SignalError),
    /// Startup failed after terminal modes were acquired; restoration is
    /// retried by the caller when `restore` is present.
    Startup { error: RuntimeError, restore: Option<RestoreError> },
    /// Continuation work failed and restoring the suspended terminal snapshot
    /// also failed; both errors remain observable for the caller.
    Continuation { error: Box<Self>, restore: RestoreError },
    /// The event sequence space is exhausted while routing an application event.
    EventSequenceExhausted,
    /// A terminal parser remainder exceeded the runner's resident bound.
    InputRemainderTooLarge { bytes: usize, maximum: usize },
    /// The runner was already closed.
    Closed,
}

impl fmt::Display for RunnerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Configuration(error) => error.fmt(formatter),
            Self::Open(error) => error.fmt(formatter),
            Self::Terminal(error) => error.fmt(formatter),
            Self::Restore(error) => error.fmt(formatter),
            Self::Runtime(error) => error.fmt(formatter),
            Self::Ui(error) => error.fmt(formatter),
            Self::Assembly(error) => error.fmt(formatter),
            Self::Dispatch(error) => error.fmt(formatter),
            Self::Protocol(error) => error.fmt(formatter),
            Self::Physical(error) => error.fmt(formatter),
            Self::Signal(error) => error.fmt(formatter),
            Self::Startup { error, restore } => {
                write!(formatter, "runner startup failed: {error}")?;
                if restore.is_some() {
                    formatter.write_str("; terminal restoration also failed")?;
                }
                Ok(())
            }
            Self::Continuation { error, restore } => {
                write!(
                    formatter,
                    "runner continuation failed: {error}; terminal rollback failed: {restore}"
                )
            }
            Self::EventSequenceExhausted => formatter.write_str("runner event sequence exhausted"),
            Self::InputRemainderTooLarge { bytes, maximum } => {
                write!(formatter, "runner input remainder is too large: {bytes} > {maximum}")
            }
            Self::Closed => formatter.write_str("runner is closed"),
        }
    }
}

impl std::error::Error for RunnerError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Configuration(error) => Some(error),
            Self::Open(error) => Some(error),
            Self::Terminal(error) => Some(error),
            Self::Restore(error) => Some(error),
            Self::Runtime(error) => Some(error),
            Self::Ui(error) => Some(error),
            Self::Assembly(error) => Some(error),
            Self::Dispatch(error) => Some(error),
            Self::Protocol(error) => Some(error),
            Self::Physical(error) => Some(error),
            Self::Signal(error) => Some(error),
            Self::Startup { error, .. } => Some(error),
            Self::Continuation { error, .. } => Some(error.as_ref()),
            Self::EventSequenceExhausted | Self::InputRemainderTooLarge { .. } | Self::Closed => {
                None
            }
        }
    }
}

impl From<RunnerConfigError> for RunnerError {
    fn from(error: RunnerConfigError) -> Self {
        Self::Configuration(error)
    }
}

impl From<OpenError> for RunnerError {
    fn from(error: OpenError) -> Self {
        Self::Open(error)
    }
}

impl From<SessionError> for RunnerError {
    fn from(error: SessionError) -> Self {
        Self::Terminal(error)
    }
}

impl From<RestoreError> for RunnerError {
    fn from(error: RestoreError) -> Self {
        Self::Restore(error)
    }
}

impl From<RuntimeError> for RunnerError {
    fn from(error: RuntimeError) -> Self {
        Self::Runtime(error)
    }
}

impl From<UiError> for RunnerError {
    fn from(error: UiError) -> Self {
        Self::Ui(error)
    }
}

impl From<EventAssemblyError> for RunnerError {
    fn from(error: EventAssemblyError) -> Self {
        Self::Assembly(error)
    }
}

impl From<DispatchError> for RunnerError {
    fn from(error: DispatchError) -> Self {
        Self::Dispatch(error)
    }
}

impl From<ProtocolError> for RunnerError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl From<TerminalAdapterError> for RunnerError {
    fn from(error: TerminalAdapterError) -> Self {
        Self::Physical(error)
    }
}

impl From<SignalError> for RunnerError {
    fn from(error: SignalError) -> Self {
        Self::Signal(error)
    }
}

/// Output work completed by one bounded drain.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct OutputDrain {
    /// Number of complete runtime output frames written to the terminal.
    pub frames: usize,
    /// Number of output bytes accepted by the terminal session.
    pub bytes: usize,
    /// Bytes still waiting in the runner or runtime output queues.
    pub pending_bytes: usize,
}

/// Result of one bounded owner-thread runner turn.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RunnerStep {
    inputs: Vec<AssembledInput>,
    dispatch: DispatchReport,
    events: Vec<RuntimeEvent>,
    output_bytes: usize,
    output_frames: usize,
    output_pending_bytes: usize,
    exit_requested: bool,
}

impl RunnerStep {
    /// Return terminal records assembled during this step.
    #[must_use]
    pub fn inputs(&self) -> &[AssembledInput] {
        &self.inputs
    }

    /// Return callback admission and invocation counters for this step.
    #[must_use]
    pub const fn dispatch(&self) -> DispatchReport {
        self.dispatch
    }

    /// Return completed runtime events drained after output was written.
    #[must_use]
    pub fn events(&self) -> &[RuntimeEvent] {
        &self.events
    }

    /// Return bytes accepted by the terminal during this step.
    #[must_use]
    pub const fn output_bytes(&self) -> usize {
        self.output_bytes
    }

    /// Return complete output frames written during this step.
    #[must_use]
    pub const fn output_frames(&self) -> usize {
        self.output_frames
    }

    /// Return output bytes still waiting after this step.
    #[must_use]
    pub const fn output_pending_bytes(&self) -> usize {
        self.output_pending_bytes
    }

    /// Return whether EOF or a terminating signal was observed.
    #[must_use]
    pub const fn exit_requested(&self) -> bool {
        self.exit_requested
    }
}

/// Output and callback owner joining the reviewed Rust frontend and terminal.
pub struct Runner<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    terminal: TerminalSession<IO, PLATFORM>,
    runtime: Runtime,
    domain: DomainHandle,
    session: SessionHandle,
    dispatcher: SemanticDispatcher,
    parser: InputParser,
    assembler: TerminalEventAssembler,
    config: RunnerConfig,
    input_remainder: Vec<u8>,
    pending_output: Option<RuntimeOutputChunk>,
    signals: SignalController,
    next_sequence: u64,
    input_closed: bool,
    exit_requested: bool,
    closed: bool,
}

impl<IO, PLATFORM> Runner<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Open an interactive runner with the default bounds.
    pub fn new(io: IO, platform: PLATFORM) -> Result<Self, RunnerError> {
        Self::open(io, platform, RunnerConfig::default())
    }

    /// Open an interactive terminal session and its matching runtime session.
    ///
    /// The caller owns the returned runner and must call [`Self::close`] in a
    /// `finally`-equivalent path. [`Drop`] retries terminal restoration as a
    /// last-resort safety net, but cannot report a failed restore.
    pub fn open(io: IO, platform: PLATFORM, config: RunnerConfig) -> Result<Self, RunnerError> {
        config.validate()?;
        let terminal = TerminalSession::open(io, platform)?;
        Self::start(terminal, config)
    }

    /// Open a headless/plain session without acquiring raw or alternate-screen modes.
    ///
    /// This is the deterministic fallback for pipes, tests, and hosts that
    /// already own terminal modes. Runtime output remains ordinary ANSI/cell
    /// bytes and is still written through the injected terminal boundary.
    pub fn open_headless(
        io: IO,
        platform: PLATFORM,
        config: RunnerConfig,
    ) -> Result<Self, RunnerError> {
        config.validate()?;
        let terminal = TerminalSession::open_headless(io, platform)?;
        Self::start(terminal, config)
    }

    /// Open a headless/plain runner with the default bounds.
    pub fn new_headless(io: IO, platform: PLATFORM) -> Result<Self, RunnerError> {
        Self::open_headless(io, platform, RunnerConfig::default())
    }

    fn start(
        mut terminal: TerminalSession<IO, PLATFORM>,
        config: RunnerConfig,
    ) -> Result<Self, RunnerError> {
        let size = terminal.size();
        let mut runtime = match Runtime::try_new() {
            Ok(runtime) => runtime,
            Err(error) => {
                let restore = terminal.close().err();
                return Err(RunnerError::Startup { error, restore });
            }
        };
        let domain = match runtime.create_domain() {
            Ok(domain) => domain,
            Err(error) => {
                let restore = terminal.close().err();
                return Err(RunnerError::Startup { error, restore });
            }
        };
        let options = RuntimeSessionOptions::new(size.columns).with_rows(size.rows);
        let session = match runtime.create_session_with_options(domain, options) {
            Ok(session) => session,
            Err(error) => {
                let _ = runtime.close_domain(domain);
                let restore = terminal.close().err();
                return Err(RunnerError::Startup { error, restore });
            }
        };
        let parser = match InputParser::with_limits(config.parser_limits) {
            Ok(parser) => parser,
            Err(error) => {
                let _ = runtime.close_session(session);
                let _ = runtime.close_domain(domain);
                let restore = terminal.close().err();
                if let Some(restore) = restore {
                    return Err(RunnerError::Startup {
                        error: RuntimeError::InvalidInput("terminal parser could not start"),
                        restore: Some(restore),
                    });
                }
                return Err(RunnerError::Configuration(RunnerConfigError::InvalidParserLimits(
                    error,
                )));
            }
        };
        let assembler = match TerminalEventAssembler::new(session.session_id()) {
            Ok(assembler) => assembler,
            Err(error) => {
                let _ = runtime.close_session(session);
                let _ = runtime.close_domain(domain);
                let restore = terminal.close().err();
                if let Some(restore) = restore {
                    return Err(RunnerError::Startup {
                        error: RuntimeError::InvalidInput(
                            "terminal event assembler could not start",
                        ),
                        restore: Some(restore),
                    });
                }
                return Err(RunnerError::Assembly(error));
            }
        };
        let dispatcher = match SemanticDispatcher::with_session_and_limits(
            session.session_id(),
            CallbackLimits::new(MAX_CALLBACKS, MAX_PENDING_CALLBACKS, config.dispatch_per_step),
        ) {
            Ok(dispatcher) => dispatcher,
            Err(error) => {
                let _ = runtime.close_session(session);
                let _ = runtime.close_domain(domain);
                let restore = terminal.close().err();
                if let Some(restore) = restore {
                    return Err(RunnerError::Startup {
                        error: RuntimeError::InvalidInput("callback dispatcher could not start"),
                        restore: Some(restore),
                    });
                }
                return Err(RunnerError::Dispatch(error));
            }
        };
        Ok(Self {
            terminal,
            runtime,
            domain,
            session,
            dispatcher,
            parser,
            assembler,
            config,
            input_remainder: Vec::new(),
            pending_output: None,
            signals: SignalController::new(),
            next_sequence: 1,
            input_closed: false,
            exit_requested: false,
            closed: false,
        })
    }

    /// Open a physical process terminal using the platform adapter.
    pub fn open_physical(
        config: RunnerConfig,
    ) -> Result<Runner<PhysicalTerminalIo, PhysicalTerminalPlatform>, RunnerError> {
        let physical = PhysicalTerminal::open()?;
        let (io, platform) = physical.split();
        Runner::open(io, platform, config)
    }

    /// Open a physical process terminal with the default bounds.
    pub fn new_physical()
    -> Result<Runner<PhysicalTerminalIo, PhysicalTerminalPlatform>, RunnerError> {
        Self::open_physical(RunnerConfig::default())
    }

    /// Return the runner policy.
    #[must_use]
    pub const fn config(&self) -> &RunnerConfig {
        &self.config
    }

    /// Return the terminal session for read-only lifecycle inspection.
    #[must_use]
    pub const fn terminal(&self) -> &TerminalSession<IO, PLATFORM> {
        &self.terminal
    }

    /// Return the runtime for read-only scene and queue inspection.
    #[must_use]
    pub const fn runtime(&self) -> &Runtime {
        &self.runtime
    }

    /// Return the callback dispatcher.
    #[must_use]
    pub const fn dispatcher(&self) -> &SemanticDispatcher {
        &self.dispatcher
    }

    /// Return the runtime domain owned by this runner.
    #[must_use]
    pub const fn domain(&self) -> DomainHandle {
        self.domain
    }

    /// Return the runtime session owned by this runner.
    #[must_use]
    pub const fn session(&self) -> SessionHandle {
        self.session
    }

    /// Return whether terminal and runtime ownership has been closed.
    #[must_use]
    pub const fn is_closed(&self) -> bool {
        self.closed
    }

    /// Return whether EOF or a terminating signal requested shutdown.
    #[must_use]
    pub const fn exit_requested(&self) -> bool {
        self.exit_requested
    }

    /// Return the process-boundary signal state owned by this runner.
    #[must_use]
    pub const fn signal_state(&self) -> SignalState {
        self.signals.state()
    }

    /// Borrow the frontend authoring facade for one owner-thread transaction.
    ///
    /// The borrow ends when the returned [`Ui`] is dropped, after which the
    /// runner can continue draining terminal output or dispatching callbacks.
    pub fn ui(&mut self) -> Result<Ui<'_>, RunnerError> {
        self.ensure_open()?;
        Ui::new(&mut self.runtime, self.session).map_err(RunnerError::Ui)
    }

    /// Route one already-assembled semantic event through the owner dispatcher.
    pub fn dispatch_event(&mut self, event: SemanticEvent) -> Result<DispatchOutcome, RunnerError> {
        self.ensure_open()?;
        self.observe_sequence(event.sequence())?;
        self.dispatcher.dispatch_event(event).map_err(RunnerError::Dispatch)
    }

    /// Construct and route one command for a registered callback token.
    pub fn route_command(
        &mut self,
        token: CallbackToken,
        command: impl AsRef<str>,
        outcome: CommandOutcome,
    ) -> Result<DispatchOutcome, RunnerError> {
        self.ensure_open()?;
        let command = BoundedText::try_from_str(command.as_ref(), MAX_TEXT_BYTES)
            .map_err(ProtocolError::from)
            .map_err(RunnerError::Protocol)?;
        let sequence = self.reserve_sequence()?;
        self.dispatcher
            .dispatch_event(SemanticEvent::Command {
                sequence,
                target: None,
                token,
                command,
                outcome,
            })
            .map_err(RunnerError::Dispatch)
    }

    /// Drain and write complete runtime output frames through the terminal.
    ///
    /// A frame is removed from the runtime only while it is resident in the
    /// runner's pending slot. A write error therefore remains explicit rather
    /// than silently dropping the frame.
    pub fn drain_output(&mut self) -> Result<OutputDrain, RunnerError> {
        self.ensure_open()?;
        let mut drain = OutputDrain::default();
        for _ in 0..self.config.output_frames_per_step {
            let chunk = match self.pending_output.take() {
                Some(chunk) => chunk,
                None => match self
                    .runtime
                    .drain_output_with_provenance(self.session, MAX_RUNTIME_OUTPUT_BYTES)?
                {
                    Some(chunk) => chunk,
                    None => break,
                },
            };
            let bytes = chunk.bytes().to_vec();
            match self.terminal.write_frame(&bytes) {
                Ok(()) => {
                    drain.frames = drain.frames.saturating_add(1);
                    drain.bytes = drain.bytes.saturating_add(bytes.len());
                }
                Err(error) => {
                    self.pending_output = Some(chunk);
                    return Err(RunnerError::Terminal(error));
                }
            }
        }
        drain.pending_bytes = self.pending_output_bytes()?;
        Ok(drain)
    }

    /// Drain at most `maximum` completed runtime events after output has been written.
    pub fn drain_events(&mut self, maximum: usize) -> Result<Vec<RuntimeEvent>, RunnerError> {
        self.ensure_open()?;
        self.runtime.drain_events(self.session, maximum).map_err(RunnerError::Runtime)
    }

    /// Admit one bounded process signal on the owner thread.
    ///
    /// Signal records are admitted through [`InputParser::signal`]. Suspend
    /// restores terminal modes, continue reacquires them, window-change
    /// refreshes the terminal size, and terminating signals restore before
    /// closing the runtime owner.
    pub fn signal(
        &mut self,
        signal: TerminalSignal,
        at_ms: u64,
    ) -> Result<RunnerStep, RunnerError> {
        self.ensure_open()?;
        let plan = self.signals.plan(signal)?;
        let transition = plan.transition();
        let previous_exit_requested = self.exit_requested;
        let result = (|| {
            let records = self.parser.signal(signal, at_ms);
            let mut step = RunnerStep::default();
            let mut semantic = Vec::new();
            self.collect_records(records, &mut step, &mut semantic)?;

            let drains_output = match transition {
                SignalTransition::Restore => {
                    self.terminal.suspend()?;
                    false
                }
                SignalTransition::Close | SignalTransition::ForceClose => {
                    self.terminal.close()?;
                    false
                }
                SignalTransition::Reacquire => {
                    self.terminal.reacquire_transactional()?;
                    true
                }
                SignalTransition::None => {
                    if signal == TerminalSignal::WindowChange && self.terminal.is_active() {
                        self.terminal.resize()?;
                    }
                    true
                }
            };
            let step = match self.finish_step(step, semantic, drains_output) {
                Ok(step) => step,
                Err(error) if transition == SignalTransition::Reacquire => {
                    // A continuation is not committed until its entire owner
                    // turn succeeds. If dispatch or output fails after modes
                    // were reacquired, restore the suspended snapshot so the
                    // next Continue can retry from the same lifecycle stage.
                    return match self.terminal.suspend() {
                        Ok(_) => Err(error),
                        Err(restore) => {
                            Err(RunnerError::Continuation { error: Box::new(error), restore })
                        }
                    };
                }
                Err(error) => return Err(error),
            };
            if transition == SignalTransition::Reacquire {
                self.terminal.commit_reacquire();
            }
            if matches!(transition, SignalTransition::Close | SignalTransition::ForceClose)
                && plan.next_state() == SignalState::Closed
            {
                self.close_runtime()?;
            }
            Ok(step)
        })();
        match result {
            Ok(step) => {
                self.signals.commit(plan);
                Ok(step)
            }
            Err(error) => {
                self.exit_requested = previous_exit_requested;
                Err(error)
            }
        }
    }

    /// Execute one bounded owner-thread turn at an injected monotonic timestamp.
    ///
    /// The caller supplies time so parser timeout behavior remains deterministic
    /// in headless and PTY tests. At most one byte read, one parser feed, the
    /// configured callback budget, and the configured output/event drains occur.
    pub fn step_at(&mut self, at_ms: u64) -> Result<RunnerStep, RunnerError> {
        self.ensure_open()?;
        let mut step = RunnerStep::default();
        let mut semantic = Vec::new();

        let advanced = self.parser.advance(at_ms);
        self.collect_records(advanced, &mut step, &mut semantic)?;
        if !self.input_closed && !self.exit_requested {
            self.read_records(at_ms, &mut step, &mut semantic)?;
        }

        self.finish_step(step, semantic, true)
    }

    /// Restore terminal modes and close the owned runtime session and domain.
    ///
    /// If restoration fails, ownership remains open and this method can be
    /// retried. Runtime closure is attempted only after terminal restoration
    /// succeeds, preserving a usable retry path for partial cleanup.
    pub fn close(&mut self) -> Result<RestoreOutcome, RunnerError> {
        if self.closed {
            return Ok(RestoreOutcome::AlreadyRestored);
        }
        let outcome = self.terminal.close()?;
        self.close_runtime()?;
        self.signals.mark_closed();
        Ok(outcome)
    }

    fn close_runtime(&mut self) -> Result<(), RunnerError> {
        self.runtime.close_session(self.session)?;
        self.runtime.close_domain(self.domain)?;
        self.closed = true;
        Ok(())
    }

    fn finish_step(
        &mut self,
        mut step: RunnerStep,
        semantic: Vec<SemanticEvent>,
        drains_output: bool,
    ) -> Result<RunnerStep, RunnerError> {
        if !semantic.is_empty() {
            let admitted = self.dispatcher.enqueue_events(semantic)?;
            step.dispatch.accepted = admitted.accepted;
            step.dispatch.ignored = admitted.ignored;
        }
        let dispatched = self.dispatcher.dispatch_with_limit(self.config.dispatch_per_step)?;
        step.dispatch.stale = dispatched.stale;
        step.dispatch.dispatched = dispatched.dispatched;
        step.dispatch.pending = dispatched.pending;
        step.dispatch.commands_accepted = dispatched.commands_accepted;
        step.dispatch.commands_rejected = dispatched.commands_rejected;
        step.dispatch.commands_cancelled = dispatched.commands_cancelled;

        if drains_output {
            let output = self.drain_output()?;
            step.output_bytes = output.bytes;
            step.output_frames = output.frames;
            step.output_pending_bytes = output.pending_bytes;
            if output.pending_bytes == 0 {
                step.events = self.drain_events(self.config.event_drain_per_step)?;
            }
        }
        step.exit_requested = self.exit_requested;
        Ok(step)
    }

    fn read_records(
        &mut self,
        at_ms: u64,
        step: &mut RunnerStep,
        semantic: &mut Vec<SemanticEvent>,
    ) -> Result<(), RunnerError> {
        let bytes = if self.input_remainder.is_empty() {
            let mut buffer = vec![0; self.config.input_buffer_bytes];
            match self.terminal.read(&mut buffer) {
                Ok(count) => buffer[..count].to_vec(),
                Err(SessionError::Io(sytui_terminal::TerminalIoError::WouldBlock)) => return Ok(()),
                Err(SessionError::Io(sytui_terminal::TerminalIoError::Closed)) => {
                    self.input_closed = true;
                    let records = self.parser.eof(at_ms);
                    self.collect_records(records, step, semantic)?;
                    return Ok(());
                }
                Err(error) => return Err(RunnerError::Terminal(error)),
            }
        } else {
            mem::take(&mut self.input_remainder)
        };
        if bytes.is_empty() {
            return Ok(());
        }
        let feed = self.parser.feed(&bytes, at_ms);
        if feed.remainder.len() > self.parser.limits().max_input_bytes {
            return Err(RunnerError::InputRemainderTooLarge {
                bytes: feed.remainder.len(),
                maximum: self.parser.limits().max_input_bytes,
            });
        }
        self.input_remainder = feed.remainder;
        self.collect_records(feed.events, step, semantic)
    }

    fn collect_records(
        &mut self,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        step: &mut RunnerStep,
        semantic: &mut Vec<SemanticEvent>,
    ) -> Result<(), RunnerError> {
        for record in records {
            let assembled = self.assembler.assemble(record)?;
            match &assembled {
                AssembledInput::Protocol(events) => {
                    for event in events {
                        self.observe_sequence(event.sequence())?;
                        semantic.push(event.clone());
                    }
                }
                AssembledInput::Terminal { sequence, event } => {
                    self.observe_sequence(*sequence)?;
                    if requests_exit(event) {
                        self.exit_requested = true;
                    }
                }
            }
            step.inputs.push(assembled);
        }
        Ok(())
    }

    fn observe_sequence(&mut self, sequence: EventSequence) -> Result<(), RunnerError> {
        let next = sequence.get().checked_add(1).ok_or(RunnerError::EventSequenceExhausted)?;
        if next > self.next_sequence {
            self.next_sequence = next;
        }
        Ok(())
    }

    fn reserve_sequence(&mut self) -> Result<EventSequence, RunnerError> {
        let sequence = EventSequence::new(self.next_sequence)
            .map_err(|_| RunnerError::EventSequenceExhausted)?;
        self.next_sequence =
            self.next_sequence.checked_add(1).ok_or(RunnerError::EventSequenceExhausted)?;
        Ok(sequence)
    }

    fn pending_output_bytes(&self) -> Result<usize, RunnerError> {
        let pending = self.pending_output.as_ref().map_or(0, |chunk| chunk.bytes().len());
        self.runtime
            .pending_output(self.session)
            .map(|bytes| bytes.saturating_add(pending))
            .map_err(RunnerError::Runtime)
    }

    fn ensure_open(&self) -> Result<(), RunnerError> {
        if self.closed { Err(RunnerError::Closed) } else { Ok(()) }
    }
}

impl<IO, PLATFORM> Drop for Runner<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    fn drop(&mut self) {
        if !self.closed {
            let _ = self.terminal.close();
        }
    }
}

fn requests_exit(event: &InputEvent) -> bool {
    match event {
        InputEvent::Eof => true,
        InputEvent::Signal(signal) => matches!(
            signal,
            TerminalSignal::Interrupt
                | TerminalSignal::Terminate
                | TerminalSignal::Quit
                | TerminalSignal::Hangup
        ),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, collections::VecDeque, rc::Rc};

    use sytui_protocol::{
        BoundedText, CallbackToken, CommandOutcome, EventSequence, SemanticEvent,
    };
    use sytui_terminal::{
        LifecycleState, PlatformError, TerminalCapabilities, TerminalIoError, TerminalSize,
    };

    use super::*;

    #[derive(Debug, Default)]
    struct TestIo {
        input: VecDeque<u8>,
        output: Vec<u8>,
        closed: bool,
        fail_write: bool,
    }

    impl TestIo {
        fn with_input(input: &[u8]) -> Self {
            Self { input: input.iter().copied().collect(), ..Self::default() }
        }

        fn fail_next_write(&mut self) {
            self.fail_write = true;
        }

        fn close_input(&mut self) {
            self.closed = true;
        }
    }

    impl TerminalIo for TestIo {
        fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
            if self.closed {
                return Err(TerminalIoError::Closed);
            }
            if self.input.is_empty() {
                return Err(TerminalIoError::WouldBlock);
            }
            let count = buffer.len().min(self.input.len());
            for slot in buffer.iter_mut().take(count) {
                if let Some(byte) = self.input.pop_front() {
                    *slot = byte;
                }
            }
            Ok(count)
        }

        fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
            if self.fail_write {
                self.fail_write = false;
                return Err(TerminalIoError::Failed);
            }
            self.output.extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> Result<(), TerminalIoError> {
            Ok(())
        }
    }

    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    enum PlatformCall {
        EnableRawMode,
        DisableRawMode,
        EnterAlternateScreen,
        LeaveAlternateScreen,
    }

    #[derive(Debug)]
    struct TestPlatform {
        calls: Vec<PlatformCall>,
        size: TerminalSize,
        fail_disable: bool,
        fail_disable_on_call: Option<usize>,
        disable_calls: usize,
        fail_enable_on_call: Option<usize>,
        enable_calls: usize,
    }

    impl Default for TestPlatform {
        fn default() -> Self {
            Self {
                calls: Vec::new(),
                size: TerminalSize::new(80, 24),
                fail_disable: false,
                fail_disable_on_call: None,
                disable_calls: 0,
                fail_enable_on_call: None,
                enable_calls: 0,
            }
        }
    }

    impl TerminalPlatform for TestPlatform {
        fn capabilities(&self) -> TerminalCapabilities {
            TerminalCapabilities::supported()
        }

        fn size(&self) -> Result<TerminalSize, PlatformError> {
            Ok(self.size)
        }

        fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
            self.calls.push(PlatformCall::EnableRawMode);
            self.enable_calls += 1;
            if self.fail_enable_on_call == Some(self.enable_calls) {
                return Err(PlatformError::Failed);
            }
            Ok(())
        }

        fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
            self.calls.push(PlatformCall::DisableRawMode);
            self.disable_calls += 1;
            if self.fail_disable || self.fail_disable_on_call == Some(self.disable_calls) {
                self.fail_disable = false;
                self.fail_disable_on_call = None;
                return Err(PlatformError::Failed);
            }
            Ok(())
        }

        fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
            self.calls.push(PlatformCall::EnterAlternateScreen);
            Ok(())
        }

        fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
            self.calls.push(PlatformCall::LeaveAlternateScreen);
            Ok(())
        }
    }

    fn config() -> RunnerConfig {
        RunnerConfig::default().with_output_frames_per_step(2)
    }

    #[test]
    fn headless_runner_authors_renders_drains_and_closes() -> Result<(), RunnerError> {
        let mut runner =
            Runner::open_headless(TestIo::default(), TestPlatform::default(), config())?;
        {
            let mut ui = runner.ui()?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            transaction.text(root, "hello")?;
            transaction.commit()?;
        }

        let step = runner.step_at(0)?;
        assert_eq!(step.output_frames(), 1);
        assert_eq!(step.events().len(), 1);
        assert!(step.output_bytes() > 0);
        assert!(!runner.terminal().io().output.is_empty());
        assert_eq!(runner.close()?, RestoreOutcome::Restored);
        assert!(runner.is_closed());
        Ok(())
    }

    #[test]
    fn interactive_runner_restores_modes_and_retries_restore_failure() -> Result<(), RunnerError> {
        let platform = TestPlatform { fail_disable: true, ..TestPlatform::default() };
        let mut runner = Runner::open(TestIo::default(), platform, config())?;
        assert_eq!(
            runner.terminal().platform().calls,
            [PlatformCall::EnableRawMode, PlatformCall::EnterAlternateScreen]
        );
        assert!(matches!(runner.close(), Err(RunnerError::Restore(_))));
        assert!(!runner.is_closed());
        assert_eq!(runner.close()?, RestoreOutcome::Restored);
        assert_eq!(
            runner.terminal().platform().calls,
            [
                PlatformCall::EnableRawMode,
                PlatformCall::EnterAlternateScreen,
                PlatformCall::LeaveAlternateScreen,
                PlatformCall::DisableRawMode,
                PlatformCall::DisableRawMode,
            ]
        );
        Ok(())
    }

    #[test]
    fn parser_input_is_assembled_without_a_second_input_protocol() -> Result<(), RunnerError> {
        let mut runner = Runner::open_headless(
            TestIo::with_input(b"\x1b[A"),
            TestPlatform::default(),
            config(),
        )?;
        let step = runner.step_at(0)?;
        assert!(matches!(
            step.inputs(),
            [AssembledInput::Protocol(events)]
                if matches!(events.as_slice(), [SemanticEvent::Key { key, .. }] if key.as_str() == "ArrowUp")
        ));
        assert_eq!(step.dispatch().ignored, 1);
        runner.close()?;
        Ok(())
    }

    #[test]
    fn registered_commands_route_on_the_owner_thread() -> Result<(), RunnerError> {
        let mut runner =
            Runner::open_headless(TestIo::default(), TestPlatform::default(), config())?;
        let token = CallbackToken::new(7).map_err(ProtocolError::from)?;
        let commands = Rc::new(RefCell::new(Vec::new()));
        let received = Rc::clone(&commands);
        let _handle = runner.dispatcher().register_with_token(token, move |event| {
            if let SemanticEvent::Command { command, .. } = event {
                received.borrow_mut().push(command.as_str().to_owned());
            }
        })?;
        let outcome = runner.route_command(token, "quit", CommandOutcome::Accepted)?;
        assert!(outcome.is_dispatched());
        assert_eq!(commands.borrow().as_slice(), ["quit"]);
        runner.close()?;
        Ok(())
    }

    #[test]
    fn process_signals_preserve_suspend_resize_and_termination_lifecycle() -> Result<(), RunnerError>
    {
        let mut runner = Runner::open(TestIo::default(), TestPlatform::default(), config())?;

        runner.signal(TerminalSignal::Suspend, 0)?;
        assert_eq!(runner.signal_state(), SignalState::Suspended);
        assert_eq!(runner.terminal().state(), LifecycleState::Restored);

        runner.signal(TerminalSignal::WindowChange, 1)?;
        assert_eq!(runner.terminal().state(), LifecycleState::Restored);

        runner.signal(TerminalSignal::Continue, 2)?;
        assert_eq!(runner.signal_state(), SignalState::Active);
        assert_eq!(runner.terminal().state(), LifecycleState::Active);

        runner.signal(TerminalSignal::Terminate, 3)?;
        assert_eq!(runner.signal_state(), SignalState::Closed);
        assert!(runner.is_closed());
        assert_eq!(runner.terminal().state(), LifecycleState::Restored);
        Ok(())
    }

    #[test]
    fn failed_suspend_and_continue_keep_signal_state_retryable() -> Result<(), RunnerError> {
        let platform = TestPlatform {
            fail_disable: true,
            fail_enable_on_call: Some(2),
            ..TestPlatform::default()
        };
        let mut runner = Runner::open(TestIo::default(), platform, config())?;

        assert!(matches!(runner.signal(TerminalSignal::Suspend, 0), Err(RunnerError::Restore(_))));
        assert_eq!(runner.signal_state(), SignalState::Active);
        runner.signal(TerminalSignal::Suspend, 1)?;
        assert_eq!(runner.signal_state(), SignalState::Suspended);

        assert!(matches!(
            runner.signal(TerminalSignal::Continue, 2),
            Err(RunnerError::Terminal(SessionError::Platform(PlatformError::Failed)))
        ));
        assert_eq!(runner.signal_state(), SignalState::Suspended);
        runner.signal(TerminalSignal::Continue, 3)?;
        assert_eq!(runner.signal_state(), SignalState::Active);
        runner.close()?;
        Ok(())
    }

    #[test]
    fn failed_termination_restores_and_retries_without_committing_closed_state()
    -> Result<(), RunnerError> {
        let platform = TestPlatform { fail_disable: true, ..TestPlatform::default() };
        let mut runner = Runner::open(TestIo::default(), platform, config())?;

        assert!(matches!(
            runner.signal(TerminalSignal::Terminate, 0),
            Err(RunnerError::Restore(_))
        ));
        assert_eq!(runner.signal_state(), SignalState::Active);
        assert!(!runner.exit_requested());
        assert!(!runner.is_closed());
        runner.signal(TerminalSignal::Terminate, 1)?;
        assert_eq!(runner.signal_state(), SignalState::Closed);
        assert!(runner.is_closed());
        Ok(())
    }

    #[test]
    fn failed_output_stays_pending_for_an_explicit_retry() -> Result<(), RunnerError> {
        let mut io = TestIo::default();
        io.fail_next_write();
        let mut runner = Runner::open_headless(io, TestPlatform::default(), config())?;
        {
            let mut ui = runner.ui()?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            transaction.text(root, "retry")?;
            transaction.commit()?;
        }
        assert!(matches!(runner.step_at(0), Err(RunnerError::Terminal(_))));
        let drain = runner.drain_output()?;
        assert_eq!(drain.frames, 1);
        assert!(drain.bytes > 0);
        runner.close()?;
        Ok(())
    }

    #[test]
    fn failed_continue_output_restores_the_suspended_snapshot_for_retry() -> Result<(), RunnerError>
    {
        let mut io = TestIo::default();
        io.fail_next_write();
        let platform = TestPlatform { fail_disable_on_call: Some(2), ..TestPlatform::default() };
        let mut runner = Runner::open(io, platform, config())?;
        runner.signal(TerminalSignal::Suspend, 0)?;
        {
            let mut ui = runner.ui()?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            transaction.text(root, "continue retry")?;
            transaction.commit()?;
        }

        let error = runner
            .signal(TerminalSignal::Continue, 1)
            .expect_err("output and rollback failures remain visible");
        let rendered = error.to_string();
        assert!(rendered.contains("terminal IO failed"));
        assert!(rendered.contains("raw=Some(Failed)"));
        match error {
            RunnerError::Continuation { error, restore } => {
                assert!(matches!(
                    *error,
                    RunnerError::Terminal(SessionError::Io(TerminalIoError::Failed))
                ));
                assert_eq!(restore.raw_mode(), Some(PlatformError::Failed));
                assert!(restore.remaining().raw_mode);
            }
            error => panic!("expected continuation error, got {error:?}"),
        }
        assert_eq!(runner.signal_state(), SignalState::Suspended);
        assert_eq!(runner.terminal().state(), LifecycleState::RestorePending);

        let step = runner.signal(TerminalSignal::Continue, 2)?;
        assert_eq!(runner.signal_state(), SignalState::Active);
        assert_eq!(runner.terminal().state(), LifecycleState::Active);
        assert_eq!(step.output_frames(), 1);
        runner.close()?;
        Ok(())
    }

    #[test]
    fn failed_continue_dispatch_restores_the_suspended_snapshot_for_retry()
    -> Result<(), RunnerError> {
        let platform = TestPlatform { fail_disable_on_call: Some(2), ..TestPlatform::default() };
        let mut runner = Runner::open(TestIo::default(), platform, config())?;
        let token = CallbackToken::new(9).map_err(ProtocolError::from)?;
        let should_panic = Rc::new(RefCell::new(true));
        let panic_once = Rc::clone(&should_panic);
        let _callback = runner.dispatcher().register_with_token(token, move |_| {
            if *panic_once.borrow() {
                *panic_once.borrow_mut() = false;
                panic!("injected continue dispatch failure");
            }
        })?;
        let event = SemanticEvent::Command {
            sequence: EventSequence::new(1).map_err(ProtocolError::from)?,
            target: None,
            token,
            command: BoundedText::try_from_str("retry", MAX_TEXT_BYTES)
                .map_err(ProtocolError::from)?,
            outcome: CommandOutcome::Accepted,
        };
        runner.signal(TerminalSignal::Suspend, 0)?;
        runner.dispatcher().enqueue(event)?;

        let error = runner
            .signal(TerminalSignal::Continue, 1)
            .expect_err("dispatch and rollback failures remain visible");
        let rendered = error.to_string();
        assert!(rendered.contains("semantic callback panicked"));
        assert!(rendered.contains("raw=Some(Failed)"));
        match error {
            RunnerError::Continuation { error, restore } => {
                assert!(matches!(
                    *error,
                    RunnerError::Dispatch(sytui_frontend::DispatchError::CallbackPanicked)
                ));
                assert_eq!(restore.raw_mode(), Some(PlatformError::Failed));
                assert!(restore.remaining().raw_mode);
            }
            error => panic!("expected continuation error, got {error:?}"),
        }
        assert_eq!(runner.signal_state(), SignalState::Suspended);
        assert_eq!(runner.terminal().state(), LifecycleState::RestorePending);

        runner.signal(TerminalSignal::Continue, 2)?;
        assert_eq!(runner.signal_state(), SignalState::Active);
        assert_eq!(runner.terminal().state(), LifecycleState::Active);
        runner.close()?;
        Ok(())
    }

    #[test]
    fn closed_input_marks_exit_without_an_io_error() -> Result<(), RunnerError> {
        let mut io = TestIo::default();
        io.close_input();
        let mut runner = Runner::open_headless(io, TestPlatform::default(), config())?;
        let step = runner.step_at(0)?;
        assert!(step.exit_requested());
        assert!(step.inputs().iter().any(|input| {
            matches!(input, AssembledInput::Terminal { event: InputEvent::Eof, .. })
        }));
        runner.close()?;
        Ok(())
    }
}
