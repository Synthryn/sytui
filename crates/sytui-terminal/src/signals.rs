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
