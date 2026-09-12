//! Real POSIX PTY coverage for the interactive runner boundary.

#![cfg(unix)]

use std::cell::RefCell;
use std::io::{self, IsTerminal};
use std::rc::Rc;

use sytui_protocol::{CallbackToken, CommandOutcome, SemanticEvent};
use sytui_runner::{Runner, RunnerConfig, RunnerError};
use sytui_terminal::{
    AssembledInput, InputEvent, LifecycleState, PhysicalTerminalIo, PhysicalTerminalPlatform,
    RestoreIntent, RestoreOutcome,
};

#[test]
#[ignore = "requires a real interactive POSIX PTY"]
fn physical_runner_opens_renders_routes_and_restores_after_eof() -> Result<(), RunnerError> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Ok(());
    }

    let mut runner = Runner::<PhysicalTerminalIo, PhysicalTerminalPlatform>::open_physical(
        RunnerConfig::default(),
    )?;
    assert_eq!(runner.terminal().state(), LifecycleState::Active);
    assert_eq!(
        runner.terminal().restore_intent(),
        RestoreIntent {
            raw_mode: true,
            alternate_screen: true,
            synchronized_output: false,
            cursor_hidden: false,
        }
    );

    let (root, label) = {
        let mut ui = runner.ui()?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        let label = transaction.text(root, "pty runner")?;
        transaction.commit()?;
        (root, label)
    };

    let rendered = runner.step_at(0)?;
    assert!(rendered.output_frames() > 0);
    assert!(rendered.output_bytes() > 0);

    {
        let mut ui = runner.ui()?;
        let mut transaction = ui.transaction()?;
        transaction.remove(root, label)?;
        transaction.commit()?;
    }
    let cleared = runner.step_at(1)?;
    assert!(cleared.output_frames() > 0);
    assert!(runner.terminal().restore_intent().cursor_hidden);

    let token = CallbackToken::new(889).map_err(sytui_protocol::ProtocolError::from)?;
    let commands = Rc::new(RefCell::new(Vec::new()));
    let received = Rc::clone(&commands);
    let _callback = runner.dispatcher().register_with_token(token, move |event| {
        if let SemanticEvent::Command { command, .. } = event {
            received.borrow_mut().push(command.as_str().to_owned());
        }
    })?;
    assert!(runner.route_command(token, "quit", CommandOutcome::Accepted)?.is_dispatched());
    assert_eq!(commands.borrow().as_slice(), ["quit"]);

    runner.terminal().io().close_input().map_err(RunnerError::Physical)?;
    let eof = runner.step_at(1)?;
    assert!(eof.exit_requested());
    assert!(
        eof.inputs().iter().any(|input| {
            matches!(input, AssembledInput::Terminal { event: InputEvent::Eof, .. })
        })
    );

    assert_eq!(runner.close()?, RestoreOutcome::Restored);
    assert!(runner.is_closed());
    assert_eq!(runner.terminal().state(), LifecycleState::Restored);
    assert_eq!(runner.terminal().restore_intent(), RestoreIntent::default());
    Ok(())
}
