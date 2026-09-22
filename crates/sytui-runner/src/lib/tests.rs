use std::{cell::RefCell, collections::VecDeque, rc::Rc};

use super::{Runner, RunnerConfig, RunnerError};
use sytui_protocol::{
    BoundedText, CallbackToken, CommandOutcome, EventSequence, MAX_TEXT_BYTES, ProtocolError,
    SemanticEvent,
};
use sytui_terminal::{
    AssembledInput, InputEvent, LifecycleState, PlatformError, RestoreOutcome, SessionError,
    SignalState, TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalSignal, TerminalSize,
};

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
    let mut runner = Runner::open_headless(TestIo::default(), TestPlatform::default(), config())?;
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
    let mut runner =
        Runner::open_headless(TestIo::with_input(b"\x1b[A"), TestPlatform::default(), config())?;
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
    let mut runner = Runner::open_headless(TestIo::default(), TestPlatform::default(), config())?;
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
fn process_signals_preserve_suspend_resize_and_termination_lifecycle() -> Result<(), RunnerError> {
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

    assert!(matches!(runner.signal(TerminalSignal::Terminate, 0), Err(RunnerError::Restore(_))));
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
fn failed_continue_output_restores_the_suspended_snapshot_for_retry() -> Result<(), RunnerError> {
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
fn failed_continue_dispatch_restores_the_suspended_snapshot_for_retry() -> Result<(), RunnerError> {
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
        command: BoundedText::try_from_str("retry", MAX_TEXT_BYTES).map_err(ProtocolError::from)?,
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
    assert!(
        step.inputs().iter().any(|input| {
            matches!(input, AssembledInput::Terminal { event: InputEvent::Eof, .. })
        })
    );
    runner.close()?;
    Ok(())
}
