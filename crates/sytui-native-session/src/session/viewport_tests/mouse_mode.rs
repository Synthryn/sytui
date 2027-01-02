use super::*;
use crate::{BindingResult, NativeTerminalControlCompletion};

#[test]
fn sequence_write_refuses_a_headless_terminal() {
    let session = NativeSession::with_event_limit(4);
    let error = session.write_terminal_sequence_handle(b"\x1b]9;hi\x07").err().expect("refused");
    assert_eq!(error.message(), "native terminal sequence write requires a physical terminal");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn mouse_mode_completion_waits_across_queued_timeout_until_worker_settles() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();

    mark_test_terminal_physical(&session);
    let completion = session.set_mouse_mode_lease_handle(false).expect("mouse release queued");
    let (completed, result) = std::sync::mpsc::sync_channel(1);
    let waiter = std::thread::spawn(move || {
        completed
            .send(completion.wait_until_complete_handle())
            .expect("completion waiter remains open");
    });
    assert!(matches!(result.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));

    let first_result =
        result.recv_timeout(COMPLETION_WAIT_TIMEOUT + std::time::Duration::from_millis(250));
    let remained_pending = matches!(&first_result, Err(std::sync::mpsc::RecvTimeoutError::Timeout));
    assert!(
        session
            .state
            .lock()
            .expect("session state")
            .work
            .iter()
            .any(|work| matches!(work, PendingWork::TerminalControl { .. })),
        "mouse mode command remains queued behind the delayed frame",
    );
    hook.release.wait();
    let completion_result = match first_result {
        Ok(completion_result) => completion_result,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => result.recv().unwrap_or_else(|_| {
            Err(crate::BindingError::internal(
                "mouse mode worker did not settle after backlog release",
            ))
        }),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            Err(crate::BindingError::internal("mouse mode completion waiter disconnected"))
        }
    };
    assert!(remained_pending, "a receive timeout must not reject a live worker command");
    assert_eq!(completion_result, Ok(()));
    waiter.join().expect("completion waiter joins");
    let state = session.state.lock().expect("settled session state");
    assert!(state.work.is_empty());
    assert_eq!(state.in_flight, 0);
    assert!(state.in_flight_work.is_none());
    assert_eq!(state.pending_work_bytes, 0);
    drop(state);
    assert_ne!(
        session.drain_output_handle(u32::MAX).expect("completed frame output"),
        [] as [u8; 0]
    );
}

#[test]
fn mouse_mode_lease_admission_captures_generation_after_route_handoff_and_resize() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(8, Arc::clone(&hook));
    let headless =
        session.set_mouse_mode_lease_handle(false).err().expect("headless operation is rejected");
    assert_eq!(headless.kind(), crate::BindingErrorKind::InvalidState);
    assert!(session.state.lock().expect("session state").work.is_empty());

    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();
    mark_test_terminal_physical(&session);
    session
        .bind_host_route_witness_handle(Some(NativeHostRouteWitness {
            route: String::from("ssh"),
            route_generation: String::from("host-2"),
            epoch: String::from("2"),
        }))
        .expect("route generation advances");
    session.resize_handle(40, 10).expect("terminal resize advances generation");
    let current_generation = {
        let state = session.state.lock().expect("session state");
        ProbeGeneration::new(
            state.input_parser.session_generation(),
            state.input_parser.route_generation().to_owned(),
        )
        .expect("current input-parser generation")
    };
    let completion =
        session.set_mouse_mode_lease_handle(false).expect("current generation release queues");
    {
        let state = session.state.lock().expect("session state");
        let generation = state.work.iter().find_map(|work| match work {
            PendingWork::TerminalControl { command, .. } => Some(command.generation().clone()),
            _ => None,
        });
        assert_eq!(generation, Some(current_generation));
    };
    hook.release.wait();
    assert_eq!(completion.wait_handle(), Ok(()));
}

/// Asked before the host's call, so that a lock held by the paused worker fails and does not hang.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[track_caller]
fn assert_host_is_free(session: &NativeSession, hook: &WorkerPanicHook) {
    let free = session.wake_dispatch.try_lock().is_ok();
    if !free {
        hook.release.wait();
    }
    assert!(free, "the write holds up the host");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn a_route_change_does_not_wait_for_a_mouse_mode_write() {
    let (session, hook) = session_with_worker_panic(
        WorkerOperationKind::MouseModeLease,
        WorkerPanicPoint::AfterPublication,
    );
    let generation = mark_test_terminal_physical(&session);
    let completion = session
        .submit_mouse_mode_lease_command_handle(&NativeMouseModeLeaseCommand::Release(generation))
        .expect("mouse release queued");
    hook.entered.wait();
    assert_host_is_free(&session, &hook);

    let changed = session
        .bind_host_route_witness_handle(Some(NativeHostRouteWitness {
            route: String::from("ssh"),
            route_generation: String::from("host-3"),
            epoch: String::from("3"),
        }))
        .expect("route update accepted");
    assert!(changed);

    hook.release.wait();
    assert_eq!(completion.wait_handle(), Ok(()), "the command was current when it was taken");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn dispose_does_not_wait_for_a_mouse_mode_write_and_settles_it() {
    let (session, hook) = session_with_worker_panic(
        WorkerOperationKind::MouseModeLease,
        WorkerPanicPoint::AfterPublication,
    );
    let session = Arc::new(session);
    let generation = mark_test_terminal_physical(&session);
    let completion = session
        .submit_mouse_mode_lease_command_handle(&NativeMouseModeLeaseCommand::Release(generation))
        .expect("mouse release queued");
    hook.entered.wait();
    assert_host_is_free(&session, &hook);
    let close_session = Arc::clone(&session);
    let close_thread = std::thread::spawn(move || close_session.dispose_handle());
    let disposed =
        crate::test_wait::wait_until(|| session.state.lock().expect("session state").disposed);
    assert!(disposed, "dispose waits for the write");

    hook.release.wait();
    close_thread.join().expect("close thread joins").expect("close succeeds");
    let error = completion.wait_handle().expect_err("the session closed first");
    assert_eq!(error.message(), "native session is already disposed");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn dispose_winning_while_mouse_mode_is_queued_returns_explicit_error() {
    let render = RenderDelayHook::new();
    let session = Arc::new(NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&render)));
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    render.entered.wait();
    let generation = mark_test_terminal_physical(&session);
    let completion = session
        .submit_mouse_mode_lease_command_handle(&NativeMouseModeLeaseCommand::Release(generation))
        .expect("mouse release queued behind commit");

    let close_session = Arc::clone(&session);
    let (started, started_rx) = std::sync::mpsc::sync_channel(1);
    let (closed, closed_rx) = std::sync::mpsc::sync_channel(1);
    let close_thread = std::thread::spawn(move || {
        started.send(()).expect("test remains open");
        closed.send(close_session.dispose_handle()).expect("test remains open");
    });
    started_rx.recv().expect("close started");
    let disposed =
        crate::test_wait::wait_until(|| session.state.lock().expect("session state").disposed);
    assert!(disposed, "dispose should cancel queued mouse work before joining");
    render.release.wait();
    closed_rx.recv().expect("close completion").expect("close succeeds");
    close_thread.join().expect("close thread joins");

    let error = completion.wait_handle().expect_err("closed session rejects queued command");
    assert_eq!(error.message(), "native session is already disposed");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn refused_sequence_write_fails_alone_and_frames_continue() {
    let session = NativeSession::with_event_limit(8);
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    let _ = drain_ready_events(&session, 8);
    // A physical observation whose terminal forbids VT controls (TERM=dumb).
    mark_test_terminal_physical(&session);

    let completion = session.write_terminal_sequence_handle(b"\x1b]9;hi\x07").expect("admitted");
    let error = completion.wait_until_complete_handle().expect_err("refused by the worker");
    assert_eq!(error.message(), "native terminal control sequences are disabled for this terminal");
    assert!(!error.is_output_fenced());

    session
        .commit_with_context_handle(&empty_commit_batch(2), context(2))
        .expect("later frame accepted");
    let events = drain_ready_events(&session, 8);
    assert!(!events.is_empty(), "the later frame completes");
}

#[test]
fn mouse_mode_command_rechecks_generation_when_worker_reaches_it() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();

    mark_test_terminal_physical(&session);
    let completion =
        session.set_mouse_mode_lease_handle(false).expect("current mouse release queued");
    session.resize_handle(40, 10).expect("new terminal generation queued");
    hook.release.wait();

    let error = completion.wait_handle().expect_err("queued generation became stale");
    assert_eq!(error.code(), "SYTUI_NAPI_STALE_GENERATION");
}

#[test]
fn a_resize_does_not_refuse_a_waiting_suspend_resume_or_mode_replay() {
    type Queue = fn(&NativeSession) -> BindingResult<NativeTerminalControlCompletion>;
    let controls: [(&str, Queue); 3] = [
        ("suspend", |session| session.suspend_terminal_handle(true)),
        ("resume", |session| session.suspend_terminal_handle(false)),
        ("replay", |session| session.replay_terminal_modes_handle(false)),
    ];
    for (name, queue) in controls {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();

        mark_test_terminal_physical(&session);
        let completion = queue(&session).expect("control queued");
        session.resize_handle(40, 10).expect("new terminal generation queued");
        hook.release.wait();

        // The test backend may refuse the write itself; only the generation must not matter.
        if let Err(error) = completion.wait_handle() {
            assert_ne!(error.code(), "SYTUI_NAPI_STALE_GENERATION", "{name}");
        }
    }
}

#[test]
fn a_resize_does_not_refuse_a_waiting_print() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();
    mark_test_terminal_physical(&session);
    let completion = session
        .split_footer_handle(crate::SplitFooterOp::WriteAbove {
            rows: vec!["item".to_owned()],
            ticket: None,
            hand_over: None,
        })
        .expect("print queued");
    session.resize_handle(40, 10).expect("new terminal generation queued");
    hook.release.wait();
    if let Err(error) = completion.wait_handle() {
        assert_ne!(error.code(), "SYTUI_NAPI_STALE_GENERATION", "{error:?}");
    }
}

/// Every item is gone after a clear; a change of width then lays none of them out.
#[test]
fn laying_out_no_rows_is_admitted() {
    let session = NativeSession::with_event_limit(4);
    mark_test_terminal_physical(&session);
    let operation = crate::SplitFooterOp::RewriteAbove {
        replaced: Some(Vec::new()),
        rows: Vec::new(),
        kept: 0,
    };
    let result = session.split_footer_handle(operation);
    assert!(result.is_ok(), "{:?}", result.err());
}

#[test]
fn a_print_over_two_megabytes_is_admitted() {
    let session = NativeSession::with_event_limit(4);
    mark_test_terminal_physical(&session);
    let rows = vec!["x".repeat(500); 4300];
    let result = session.split_footer_handle(crate::SplitFooterOp::WriteAbove {
        rows,
        ticket: None,
        hand_over: None,
    });
    assert!(result.is_ok(), "{:?}", result.err());
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn mouse_mode_terminal_errors_reach_the_completion() {
    let session = NativeSession::with_event_limit(4);
    mark_test_terminal_physical(&session);
    let completion = session.set_mouse_mode_lease_handle(true).expect("mouse acquire queued");

    let error = completion.wait_handle().expect_err("headless backend rejects acquire");
    assert_eq!(error.message(), "native mouse mode lease requires a physical terminal",);
    let state = session.state.lock().expect("session state");
    assert_eq!(state.pending_work_bytes, 0);
    assert_eq!(state.in_flight, 0);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn abort_pty_child(child: &mut std::process::Child, stderr_reader: std::thread::JoinHandle<()>) {
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the child may already have exited; cleanup is best effort"
    )]
    let _ = child.kill();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "teardown join; a worker panic has no caller left to report to"
    )]
    let _ = child.wait();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "teardown join; a worker panic has no caller left to report to"
    )]
    let _ = stderr_reader.join();
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn spawn_stderr_reader(
    child_stderr: std::process::ChildStderr,
) -> (std::sync::mpsc::Receiver<String>, std::thread::JoinHandle<()>) {
    let (stderr_sender, stderr_receiver) = std::sync::mpsc::sync_channel(8);
    let reader = std::thread::spawn(move || {
        use std::io::BufRead;

        let mut reader = std::io::BufReader::new(child_stderr);
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    if stderr_sender.send(line).is_err() {
                        break;
                    }
                }
                Err(error) => {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the receiver may already be gone; its side owns the outcome"
                    )]
                    let _ = stderr_sender.send(format!("PTY stderr read failed: {error}"));
                    break;
                }
            }
        }
    });
    (stderr_receiver, reader)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
/// `false` on a child error line, or when the child ends without the marker.
fn wait_for_ready_marker(
    stderr_receiver: &std::sync::mpsc::Receiver<String>,
    stderr_text: &mut String,
) -> bool {
    for line in stderr_receiver {
        stderr_text.push_str(&line);
        if line.trim() == READY_MARKER {
            return true;
        }
        if line.starts_with("SYTUI_TEST_MOUSE_PTY_ERROR:") {
            return false;
        }
    }
    false
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn open_pty() -> Result<(std::os::fd::OwnedFd, std::fs::File), Box<dyn std::error::Error>>
{
    use rustix::fs::{Mode, OFlags, open};
    use rustix::pty::{grantpt, ptsname, unlockpt};
    use rustix::termios::{Winsize, tcsetwinsize};

    // Both ends are close-on-exec from the start: tests spawn children in parallel, and a child
    // that inherits another test's terminal holds it open. `openpt` cannot ask for that on macOS.
    let flags = OFlags::RDWR | OFlags::NOCTTY | OFlags::CLOEXEC;
    let master = open("/dev/ptmx", flags, Mode::empty())?;
    grantpt(&master)?;
    unlockpt(&master)?;
    let slave_name = ptsname(&master, Vec::new())?;
    let slave = std::fs::File::from(open(&slave_name, flags, Mode::empty())?);
    tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0 })?;
    Ok((master, slave))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn fail_before_ready(
    mut child: std::process::Child,
    drain_stop_sender: &std::sync::mpsc::SyncSender<()>,
    drain_thread: std::thread::JoinHandle<Result<Vec<u8>, std::io::Error>>,
    stderr_reader: std::thread::JoinHandle<()>,
    stderr_receiver: &std::sync::mpsc::Receiver<String>,
    mut stderr_text: String,
) -> Box<dyn std::error::Error> {
    stderr_text.extend(stderr_receiver.try_iter());
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the child may already have exited; cleanup is best effort"
    )]
    let _ = child.kill();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the child may already have exited; cleanup is best effort"
    )]
    let _ = child.wait();
    stop_pty_drain(drain_stop_sender, drain_thread);
    stderr_text.extend(stderr_receiver.try_iter());
    #[expect(
        clippy::let_underscore_must_use,
        reason = "teardown join; a worker panic has no caller left to report to"
    )]
    let _ = stderr_reader.join();
    format!("PTY child did not reach its write gate: {stderr_text}").into()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn stop_pty_drain(
    stop: &std::sync::mpsc::SyncSender<()>,
    thread: std::thread::JoinHandle<Result<Vec<u8>, std::io::Error>>,
) {
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the receiver may already be gone; its side owns the outcome"
    )]
    let _ = stop.send(());
    #[expect(
        clippy::let_underscore_must_use,
        reason = "teardown join; a worker panic has no caller left to report to"
    )]
    let _ = thread.join();
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
const READY_MARKER: &str = "SYTUI_TEST_MOUSE_PTY_READY";

/// Printed by the child once its first mouse acquire is flushed.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) const MOUSE_ACK_MARKER: &[u8] = b"SYTUI_TEST_MOUSE_ACK";

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn assert_mouse_mode_transcript(output: &[u8]) -> Result<(), Box<dyn std::error::Error>> {
    let track_enable = b"\x1b[?1000h\x1b[?1002h\x1b[?1003h";
    let sgr_enable = b"\x1b[?1006h";
    let track_enable_at = output
        .windows(track_enable.len())
        .position(|window| window == track_enable)
        .ok_or("PTY did not receive DEC any-motion tracking enable")?;
    let sgr_enable_at = output
        .windows(sgr_enable.len())
        .position(|window| window == sgr_enable)
        .ok_or("PTY did not receive DEC SGR enable")?;
    let track_disable = b"\x1b[?1003l\x1b[?1002l\x1b[?1000l";
    let sgr_disable = b"\x1b[?1006l";
    let ack_at = output
        .windows(MOUSE_ACK_MARKER.len())
        .position(|window| window == MOUSE_ACK_MARKER)
        .ok_or("PTY did not receive the post-flush acknowledgement marker")?;
    let offsets = |needle: &[u8]| {
        output
            .windows(needle.len())
            .enumerate()
            .filter_map(|(offset, window)| (window == needle).then_some(offset))
            .collect::<Vec<_>>()
    };
    let track_enable_offsets = offsets(track_enable);
    let sgr_enable_offsets = offsets(sgr_enable);
    let track_disable_offsets = offsets(track_disable);
    let sgr_disable_offsets = offsets(sgr_disable);
    // Writes after the injected hang-up fail, so primary-screen restoration is outside
    // this transcript; entry must precede the first mode lease.
    let alternate_enter = offsets(b"\x1b[?1049h");
    assert_eq!(alternate_enter.len(), 1, "the physical owner enters the alternate screen once");
    assert!(alternate_enter[0] < track_enable_at);
    // Paste delimiting is taken with the terminal, not with the mouse.
    assert!(offsets(b"\x1b[?2004h").first().is_some_and(|&at| at < track_enable_at));
    assert_eq!(track_enable_offsets.len(), 2);
    assert_eq!(sgr_enable_offsets.len(), 2);
    assert_eq!(track_disable_offsets.len(), 1);
    assert_eq!(sgr_disable_offsets.len(), 1);
    assert!(track_enable_at < sgr_enable_at && sgr_enable_at < ack_at);
    assert!(
        ack_at < sgr_disable_offsets[0]
            && sgr_disable_offsets[0] < track_disable_offsets[0]
            && track_disable_offsets[0] < track_enable_offsets[1]
            && track_enable_offsets[1] < sgr_enable_offsets[1]
    );
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn physical_mouse_mode_write_failure_fails_closed_and_disposes()
-> Result<(), Box<dyn std::error::Error>> {
    use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
    use std::io::Write;
    use std::process::{Command, Stdio};

    const CHILD_MARKER: &str = "SYTUI_TEST_MOUSE_PTY_CHILD";
    const CONTROL_SOCKET_ENV: &str = "SYTUI_TEST_MOUSE_CONTROL_SOCKET";
    const CHILD_TEST: &str =
        "session::viewport_tests::physical_child::physical_mouse_mode_write_failure_child";

    let (master, slave) = open_pty()?;
    let child_stdout = slave.try_clone()?;

    let (control_listener, control_path) = bind_test_control_socket()?;
    let _control_path = TestSocketPath(control_path.clone());
    let mut master_file = std::fs::File::from(master);
    let flags = fcntl_getfl(&master_file)?;
    fcntl_setfl(&master_file, flags | OFlags::NONBLOCK)?;
    let drain_master = master_file.try_clone()?;
    let (drain_stop_sender, drain_stop_receiver) = std::sync::mpsc::sync_channel(1);
    let drain_thread =
        std::thread::spawn(move || drain_pty_until_stopped(drain_master, &drain_stop_receiver));

    let mut child = match Command::new(std::env::current_exe()?)
        .args(["--exact", CHILD_TEST, "--quiet"])
        .env(CHILD_MARKER, "1")
        .env(CONTROL_SOCKET_ENV, &control_path)
        .env("MOSH_CONNECTION", "test")
        // A VT terminal type lets the physical owner take the alternate screen.
        .env("TERM", "xterm-256color")
        .stdin(Stdio::from(slave))
        .stdout(Stdio::from(child_stdout))
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            stop_pty_drain(&drain_stop_sender, drain_thread);
            return Err(error.into());
        }
    };
    let child_stderr = child
        .stderr
        .take()
        .ok_or_else(|| std::io::Error::other("PTY child stderr was not captured"))?;
    let (stderr_receiver, stderr_reader) = spawn_stderr_reader(child_stderr);

    let mut stderr_text = String::new();
    let ready = wait_for_ready_marker(&stderr_receiver, &mut stderr_text);
    if !ready {
        return Err(fail_before_ready(
            child,
            &drain_stop_sender,
            drain_thread,
            stderr_reader,
            &stderr_receiver,
            stderr_text,
        ));
    }

    #[expect(
        clippy::let_underscore_must_use,
        reason = "the receiver may already be gone; its side owns the outcome"
    )]
    let _ = drain_stop_sender.send(());
    let mut output = match drain_thread.join() {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => {
            abort_pty_child(&mut child, stderr_reader);
            return Err(error.into());
        }
        Err(_) => {
            abort_pty_child(&mut child, stderr_reader);
            return Err("PTY drain thread panicked".into());
        }
    };
    let mut control_stream = match accept_test_control_socket(&control_listener) {
        Ok(stream) => stream,
        Err(error) => {
            abort_pty_child(&mut child, stderr_reader);
            return Err(error.into());
        }
    };
    output.extend(read_available_pty_output(&mut master_file)?);
    // A full queue can regain space without a reader on Linux; hangup makes writes fail.
    // The drain thread has closed its clone, so this closes the last master.
    drop(master_file);
    control_stream.write_all(b"\n")?;
    control_stream.flush()?;

    let child_status = match wait_for_pty_child(&mut child, &stderr_receiver, &mut stderr_text) {
        Ok(status) => status,
        Err(error) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "teardown join; a worker panic has no caller left to report to"
            )]
            let _ = stderr_reader.join();
            for line in stderr_receiver.try_iter() {
                stderr_text.push_str(&line);
            }
            return Err(format!("{error}; child stderr: {stderr_text}").into());
        }
    };
    stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
    for line in stderr_receiver.try_iter() {
        stderr_text.push_str(&line);
    }
    assert!(child_status.success(), "PTY child {child_status:?} failed: {stderr_text}");

    assert_mouse_mode_transcript(&output)
}

#[test]
fn suspend_refuses_a_headless_terminal() {
    let session = NativeSession::with_event_limit(4);
    let error = session.suspend_terminal_handle(true).err().expect("refused");
    assert_eq!(error.message(), "native terminal suspend requires a physical terminal");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn suspend_runs_the_terminal_restore_on_the_worker() {
    let session = NativeSession::with_event_limit(4);
    mark_test_terminal_physical(&session);

    // The injected terminal owns no modes: suspend records an empty snapshot, resume takes it
    // back, and both reach the worker and report the terminal's own verdict.
    let released = session.suspend_terminal_handle(true).expect("suspend queued");
    released.wait_handle().expect("a terminal that owns no modes suspends cleanly");
    let resumed = session.suspend_terminal_handle(false).expect("resume queued");
    resumed.wait_handle().expect("resume after suspend succeeds");
    let state = session.state.lock().expect("session state");
    assert_eq!(state.pending_work_bytes, 0);
    assert_eq!(state.in_flight, 0);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn a_full_queue_refuses_neither_suspend_nor_resume() {
    for suspended in [true, false] {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(1, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();
        mark_test_terminal_physical(&session);
        session.state.lock().expect("session state").maximum_pending_work_bytes = 1;
        session.replay_terminal_modes_handle(false).err().expect("the queue is full");

        let control = session.suspend_terminal_handle(suspended).expect("queued all the same");
        hook.release.wait();
        control.wait_until_complete_handle().expect("the terminal settles");
    }
}

#[test]
fn a_full_queue_takes_the_route_that_the_next_frame_names() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(1, Arc::clone(&hook));
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();
    session.state.lock().expect("session state").maximum_pending_work_bytes = 1;

    // The first one fills the queue.
    let bound = ["host-2", "host-3"].map(|generation| {
        session.bind_host_route_witness_handle(Some(NativeHostRouteWitness {
            route: String::from("direct"),
            route_generation: String::from(generation),
            epoch: String::from("2"),
        }))
    });
    hook.release.wait();
    for route in bound {
        assert!(route.expect("queued all the same"));
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn suspend_wait_fails_closed_when_the_worker_is_stuck_behind_a_frame() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();
    mark_test_terminal_physical(&session);

    let completion = session.suspend_terminal_handle(true).expect("suspend queued");
    let error = completion.wait_handle().expect_err("a stuck worker ends the bounded wait");
    assert_eq!(error.message(), "native terminal command did not complete before the deadline");
    hook.release.wait();
    completion.wait_until_complete_handle().expect("the queued suspend still settles");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn a_withdrawn_suspend_never_runs_and_resume_keeps_the_session_usable() {
    let hook = RenderDelayHook::new();
    let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("commit accepted");
    hook.entered.wait();
    mark_test_terminal_physical(&session);

    session.suspend_terminal_handle(true).expect("suspend queued");
    assert!(session.withdraw_suspend_handle().expect("withdraw"), "the queued suspend is removed");
    assert!(!session.withdraw_suspend_handle().expect("withdraw"), "only once");
    hook.release.wait();
    session
        .suspend_terminal_handle(false)
        .expect("resume queued")
        .wait_until_complete_handle()
        .expect("nothing was released, so nothing has to be taken back");
    session.dispose_handle().expect("dispose");
}
