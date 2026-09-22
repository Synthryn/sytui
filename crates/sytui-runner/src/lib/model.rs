use sytui_engine::{
    DomainHandle, Runtime, RuntimeError, RuntimeEvent, RuntimeOutputChunk, SessionHandle,
};
use sytui_frontend::{DispatchError, DispatchReport, SemanticDispatcher, UiError};
use sytui_protocol::ProtocolError;
use sytui_terminal::{
    AssembledInput, EventAssemblyError, InputParser, InputParserLimits, OpenError, RestoreError,
    SessionError, SignalController, SignalError, TerminalAdapterError, TerminalEventAssembler,
    TerminalIo, TerminalPlatform, TerminalSession,
};

#[path = "dispatch.rs"]
mod dispatch;
#[path = "io.rs"]
mod io;
#[path = "lifecycle.rs"]
mod lifecycle;
#[path = "validation.rs"]
mod validation;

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
