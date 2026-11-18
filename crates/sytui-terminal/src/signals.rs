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

/// A signal transition prepared without mutating the owner state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SignalPlan {
    transition: SignalTransition,
    next_state: SignalState,
}

impl SignalPlan {
    /// Return the lifecycle work required by this plan.
    #[must_use]
    pub const fn transition(self) -> SignalTransition {
        self.transition
    }

    /// Return the owner state committed by this plan.
    #[must_use]
    pub const fn next_state(self) -> SignalState {
        self.next_state
    }
}

/// Errors from invalid process-boundary transitions.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum SignalError {
    /// A signal arrived after the owner closed.
    Closed,
    /// Continuation is only valid after suspension.
    NotSuspended,
}

impl fmt::Display for SignalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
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

    /// Prepare one injected signal without changing owner state.
    ///
    /// # Errors
    ///
    /// Returns an error when a signal arrives after close or continuation lacks suspension.
    pub fn plan(&self, signal: TerminalSignal) -> Result<SignalPlan, SignalError> {
        let (transition, next_state) = match (self.state, signal) {
            (SignalState::Closed, _) => return Err(SignalError::Closed),
            (SignalState::Active, TerminalSignal::Interrupt) => {
                (SignalTransition::Close, SignalState::InterruptPending)
            }
            (SignalState::InterruptPending | SignalState::Suspended, TerminalSignal::Interrupt) => {
                (SignalTransition::ForceClose, SignalState::Closed)
            }
            (
                SignalState::Active | SignalState::InterruptPending | SignalState::Suspended,
                TerminalSignal::Terminate | TerminalSignal::Quit | TerminalSignal::Hangup,
            ) => (SignalTransition::Close, SignalState::Closed),
            (
                SignalState::Active | SignalState::InterruptPending | SignalState::Suspended,
                TerminalSignal::WindowChange,
            )
            | (SignalState::Suspended, TerminalSignal::Suspend) => {
                (SignalTransition::None, self.state)
            }
            (SignalState::Active | SignalState::InterruptPending, TerminalSignal::Suspend) => {
                (SignalTransition::Restore, SignalState::Suspended)
            }
            (SignalState::Suspended, TerminalSignal::Continue) => {
                (SignalTransition::Reacquire, SignalState::Active)
            }
            (SignalState::Active | SignalState::InterruptPending, TerminalSignal::Continue) => {
                return Err(SignalError::NotSuspended);
            }
        };
        Ok(SignalPlan { transition, next_state })
    }

    /// Commit a previously prepared signal transition.
    pub fn commit(&mut self, plan: SignalPlan) {
        self.state = plan.next_state;
    }

    /// Apply one injected signal and return the lifecycle work it requires.
    ///
    /// # Errors
    ///
    /// Returns an error when a signal arrives after close or continuation lacks suspension.
    pub fn handle(&mut self, signal: TerminalSignal) -> Result<SignalTransition, SignalError> {
        let plan = self.plan(signal)?;
        self.commit(plan);
        Ok(plan.transition)
    }

    /// Mark a graceful close as completed after the terminal owner restores modes.
    pub fn mark_closed(&mut self) {
        self.state = SignalState::Closed;
    }
}
