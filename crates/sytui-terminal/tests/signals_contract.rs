use sytui_terminal::{
    SignalController, SignalError, SignalState, SignalTransition, TerminalSignal,
};

#[test]
fn interrupt_escalates_and_termination_closes_once() {
    let mut controller = SignalController::new();
    assert_eq!(controller.handle(TerminalSignal::Interrupt), Ok(SignalTransition::Close));
    assert_eq!(controller.state(), SignalState::InterruptPending);
    assert_eq!(controller.handle(TerminalSignal::Interrupt), Ok(SignalTransition::ForceClose));
    assert_eq!(controller.state(), SignalState::Closed);
    assert_eq!(controller.handle(TerminalSignal::Terminate), Err(SignalError::Closed));
}

#[test]
fn suspend_restores_and_continue_reacquires_modes() {
    let mut controller = SignalController::new();
    assert_eq!(controller.handle(TerminalSignal::Suspend), Ok(SignalTransition::Restore));
    assert_eq!(controller.state(), SignalState::Suspended);
    assert_eq!(controller.handle(TerminalSignal::Continue), Ok(SignalTransition::Reacquire));
    assert_eq!(controller.state(), SignalState::Active);
    assert_eq!(controller.handle(TerminalSignal::Continue), Err(SignalError::NotSuspended));
}
