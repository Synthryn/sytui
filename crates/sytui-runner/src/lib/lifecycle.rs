use super::{
    DomainHandle, Runner, RunnerConfig, RunnerConfigError, RunnerError, RunnerStep, SessionHandle,
    SignalController,
};
use sytui_engine::{Runtime, RuntimeError, RuntimeSessionOptions};
use sytui_frontend::{CallbackLimits, MAX_CALLBACKS, MAX_PENDING_CALLBACKS, SemanticDispatcher};
use sytui_terminal::{
    InputParser, PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, RestoreOutcome,
    SignalState, SignalTransition, TerminalEventAssembler, TerminalIo, TerminalPlatform,
    TerminalSession, TerminalSignal,
};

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
