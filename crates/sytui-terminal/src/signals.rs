//! Injected signal/job-control ownership state machine.

use core::fmt;

/// Process-boundary signal delivered to the terminal owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalSignal {
    /// Interrupt request (Ctrl-C).
    Interrupt,
    /// Termination request.
    Terminate,
    /// User-requested quit signal.
    Quit,
    /// Hangup from the controlling terminal.
    Hangup,
    /// Job-control suspend (Ctrl-Z).
    Suspend,
    /// Job-control continuation.
    Continue,
    /// Terminal window size changed.
    WindowChange,
}

/// Explicit lifecycle transition requested by one signal.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SignalTransition {
    /// No lifecycle operation is needed.
    None,
    /// Restore terminal modes before suspending or closing.
    Restore,
    /// Reacquire modes after continuation.
    Reacquire,
    /// Restore modes and close the session.
    Close,
    /// A second interrupt escalates to a forced close request.
    ForceClose,
}

/// Signal-owner state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SignalState {
    /// Session is active and has not received an interrupt.
    Active,
    /// One interrupt is pending graceful close.
    InterruptPending,
    /// Session modes are restored while suspended.
    Suspended,
    /// Session has completed close ownership.
    Closed,
}

/// Errors from invalid process-boundary transitions.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SignalError {
    /// A signal arrived after the owner closed.
    Closed,
    /// Continuation is only valid after suspension.
    NotSuspended,
}

impl fmt::Display for SignalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Closed => "terminal signal owner is closed",
            Self::NotSuspended => "terminal continuation has no suspended owner",
        })
    }
}

impl std::error::Error for SignalError {}

/// Exactly one owner for signal escalation and suspend/resume transitions.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SignalController {
    state: SignalState,
}

impl Default for SignalController {
    fn default() -> Self {
        Self::new()
    }
}

impl SignalController {
    /// Construct an active signal owner.
    #[must_use]
    pub const fn new() -> Self {
        Self { state: SignalState::Active }
    }

    /// Return the current signal ownership state.
    #[must_use]
    pub const fn state(self) -> SignalState {
        self.state
    }

    /// Apply one injected signal and return the lifecycle work it requires.
    ///
    /// # Errors
    ///
    /// Returns an error when a signal arrives after close or continuation lacks suspension.
    pub fn handle(&mut self, signal: TerminalSignal) -> Result<SignalTransition, SignalError> {
        match (self.state, signal) {
            (SignalState::Closed, _) => Err(SignalError::Closed),
            (SignalState::Active, TerminalSignal::Interrupt) => {
                self.state = SignalState::InterruptPending;
                Ok(SignalTransition::Close)
            }
            (SignalState::InterruptPending | SignalState::Suspended, TerminalSignal::Interrupt) => {
                self.state = SignalState::Closed;
                Ok(SignalTransition::ForceClose)
            }
            (
                SignalState::Active | SignalState::InterruptPending | SignalState::Suspended,
                TerminalSignal::Terminate | TerminalSignal::Quit | TerminalSignal::Hangup,
            ) => {
                self.state = SignalState::Closed;
                Ok(SignalTransition::Close)
            }
            (
                SignalState::Active | SignalState::InterruptPending | SignalState::Suspended,
                TerminalSignal::WindowChange,
            )
            | (SignalState::Suspended, TerminalSignal::Suspend) => Ok(SignalTransition::None),
            (SignalState::Active | SignalState::InterruptPending, TerminalSignal::Suspend) => {
                self.state = SignalState::Suspended;
                Ok(SignalTransition::Restore)
            }
            (SignalState::Suspended, TerminalSignal::Continue) => {
                self.state = SignalState::Active;
                Ok(SignalTransition::Reacquire)
            }
            (SignalState::Active | SignalState::InterruptPending, TerminalSignal::Continue) => {
                Err(SignalError::NotSuspended)
            }
        }
    }

    /// Mark a graceful close as completed after the terminal owner restores modes.
    pub fn mark_closed(&mut self) {
        self.state = SignalState::Closed;
    }
}
