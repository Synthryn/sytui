use super::*;

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest writes into its intentionally hung-up PTY."
)]
fn physical_mouse_mode_write_failure_child() {
    const CHILD_MARKER: &str = "SYTUI_TEST_MOUSE_PTY_CHILD";

    if crate::config::test_variable(CHILD_MARKER).is_none() {
        return;
    }

    match run_physical_mouse_mode_write_failure_child() {
        Ok(()) => std::process::exit(0),
        Err(error) => {
            let message = format!("SYTUI_TEST_MOUSE_PTY_ERROR: {error}\n");
            #[expect(
                clippy::let_underscore_must_use,
                reason = "test diagnostic on stderr; a failed write has no recovery path"
            )]
            let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
            std::process::exit(1);
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn count_sgr_disables(transcript: &[Vec<u8>]) -> usize {
    transcript
        .iter()
        .filter(|bytes| bytes.as_slice() == b"\x1b[?1006l\x1b[?2004l\x1b[=0;1u")
        .count()
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
/// Returns the input route generation.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn check_physical_terminal(session: &NativeSession) -> Result<String, String> {
    let route_generation = session
        .state
        .lock()
        .map_err(|_| String::from("session state lock was poisoned"))?
        .input_parser
        .route_generation()
        .to_owned();
    {
        let state =
            session.state.lock().map_err(|_| String::from("session state lock was poisoned"))?;
        let observation = state
            .terminal_observation
            .as_ref()
            .ok_or_else(|| String::from("physical terminal observation unavailable"))?;
        if observation.headless || !observation.input_is_terminal || !observation.output_is_terminal
        {
            return Err(String::from("PTY child did not bind a physical terminal"));
        }
    }
    if session
        .native_vector_graphics_evidence_handle()
        .map_err(|error| error.message().to_owned())?
        .is_some()
    {
        return Err(String::from("PTY child unexpectedly had graphics evidence"));
    }
    Ok(route_generation)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY child observes its real stdio and bounds cross-process test waits."
)]
fn acquire_then_release_then_reacquire(
    session: &NativeSession,
    output_hook: &OutputDelayHook,
) -> Result<(), String> {
    use super::mouse_mode::MOUSE_ACK_MARKER;
    use std::io::Write;
    use std::time::{Duration, Instant};

    session
        .set_mouse_mode_lease_handle(true)
        .map_err(|error| error.message().to_owned())?
        .wait_handle()
        .map_err(|error| error.message().to_owned())?;
    let mut stdout_lock = std::io::stdout().lock();
    stdout_lock.write_all(MOUSE_ACK_MARKER).map_err(|error| error.to_string())?;
    stdout_lock.flush().map_err(|error| error.to_string())?;
    drop(stdout_lock);

    if session.feed_input_handle(b"x").map_err(|error| error.message().to_owned())? != 1 {
        return Err(String::from("PTY input did not admit one event"));
    }
    let input_deadline = Instant::now() + Duration::from_secs(30);
    while session.pending_ready_input_events_handle().map_err(|error| error.message().to_owned())?
        == 0
    {
        if Instant::now() >= input_deadline {
            return Err(String::from("PTY input event did not complete before the deadline"));
        }
        std::thread::yield_now();
    }
    session
        .set_mouse_mode_lease_handle(false)
        .map_err(|error| error.message().to_owned())?
        .wait_handle()
        .map_err(|error| error.message().to_owned())?;
    if session.mouse_mode_restore_status_handle() != NativeMouseModeRestoreStatus::ConfirmedRestored
    {
        return Err(String::from("successful physical release was not confirmed"));
    }
    output_hook.armed.store(true, Ordering::Release);
    let reacquire =
        session.set_mouse_mode_lease_handle(true).map_err(|error| error.message().to_owned())?;
    output_hook.entered.wait();
    if session.mouse_mode_restore_status_handle() != NativeMouseModeRestoreStatus::Unknown {
        return Err(String::from("mouse acquire kept a stale confirmed status"));
    }
    output_hook.release.wait();
    reacquire.wait_handle().map_err(|error| error.message().to_owned())?;
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY child observes its real stdio and bounds cross-process test waits."
)]
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn check_failure_is_fatal(
    session: &NativeSession,
    output_hook: &OutputDelayHook,
    route_generation: &str,
    write_error_message: &str,
    transcript_after_release: &[Vec<u8>],
    sgr_disable_writes_after: usize,
) -> Result<(), String> {
    use std::time::{Duration, Instant};

    let unavailable_input = session
        .drain_input_events_with_provenance_handle(1)
        .map_err(|error| error.message().to_owned())?;
    if unavailable_input.events.len() != 1
        || unavailable_input.events[0].terminal_outcome.as_deref() != Some("unavailable")
    {
        return Err(String::from("terminal write failure did not settle completed input"));
    }
    {
        let state =
            session.state.lock().map_err(|_| String::from("session state lock was poisoned"))?;
        if state.worker_failure.as_ref().map(crate::BindingError::message)
            != Some(write_error_message)
            || state.pending_work_bytes != 0
            || state.in_flight != 0
            || !state.work.is_empty()
            || state.input_parser.route_generation() != route_generation
        {
            return Err(String::from("terminal failure state was not published atomically"));
        }
    }

    let close_started = Instant::now();
    if session.dispose_handle().is_ok() {
        return Err(String::from("dispose silently succeeded with hung-up PTY output"));
    }
    if session.mouse_mode_restore_status_handle() != NativeMouseModeRestoreStatus::Unknown {
        return Err(String::from("dispose changed unknown mouse-mode state to confirmed"));
    }
    let transcript_after_dispose = output_hook.transcript();
    let sgr_disable_writes_after_dispose = count_sgr_disables(&transcript_after_dispose);
    if sgr_disable_writes_after_dispose != sgr_disable_writes_after {
        let added_writes =
            transcript_after_dispose.get(transcript_after_release.len()..).unwrap_or_default();
        return Err(format!("dispose retried the failed physical mouse release: {added_writes:?}"));
    }
    if close_started.elapsed() > Duration::from_secs(3) {
        return Err(String::from("dispose exceeded the bounded PTY close deadline"));
    }
    Ok(())
}

/// Another test's spawn holds a copy of every descriptor until it execs, so the parent closing
/// its master does not yet mean the PTY is hung up and writes fail.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn wait_for_pty_hangup() -> Result<(), String> {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};

    let stdout = rustix::stdio::stdout();
    // macOS reports a hangup only to a poll that asks for some event; a live slave has no PRI.
    let mut descriptors = [PollFd::new(&stdout, PollFlags::PRI)];
    let bound = Timespec { tv_sec: 5, tv_nsec: 0 };
    poll(&mut descriptors, Some(&bound))
        .map_err(|error| format!("poll for PTY hangup: {error}"))?;
    if descriptors[0].revents().contains(PollFlags::HUP) {
        Ok(())
    } else {
        Err(String::from("PTY was not hung up after the parent closed its master"))
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn run_physical_mouse_mode_write_failure_child() -> Result<(), String> {
    use std::io::Read;
    use std::os::unix::net::UnixStream;
    use std::sync::mpsc::sync_channel;
    use std::time::Duration;

    let output_hook = OutputDelayHook::new();
    output_hook.armed.store(false, Ordering::Release);
    let restoration_hook = crate::terminal::RestorationHook::new();
    restoration_hook.armed.store(false, Ordering::Release);
    let session = Arc::new(NativeSession::with_event_limit_and_stalled_output(
        8,
        Arc::clone(&output_hook),
        Arc::clone(&restoration_hook),
    ));
    let route_generation = check_physical_terminal(&session)?;
    acquire_then_release_then_reacquire(&session, &output_hook)?;

    let sgr_disable_writes_before = count_sgr_disables(&output_hook.transcript());
    output_hook.armed.store(true, Ordering::Release);
    let completion =
        session.set_mouse_mode_lease_handle(false).map_err(|error| error.message().to_owned())?;
    output_hook.entered.wait();
    let ready_message = b"SYTUI_TEST_MOUSE_PTY_READY\n";
    rustix::io::write(rustix::stdio::stderr(), ready_message)
        .map_err(|error| format!("signal PTY parent drain: {error}"))?;
    let control_path = crate::config::test_variable("SYTUI_TEST_MOUSE_CONTROL_SOCKET")
        .ok_or_else(|| String::from("PTY parent control socket path was not supplied"))?;
    let mut control_stream = UnixStream::connect(control_path)
        .map_err(|error| format!("connect PTY parent control socket: {error}"))?;
    let mut parent_signal = [0; 1];
    control_stream
        .read_exact(&mut parent_signal)
        .map_err(|error| format!("wait for PTY parent signal: {error}"))?;

    wait_for_pty_hangup()?;

    let route_session = Arc::clone(&session);
    let (started, started_rx) = sync_channel(1);
    let route_update = std::thread::spawn(move || {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the receiver may already be gone; its side owns the outcome"
        )]
        let _ = started.send(());
        route_session.bind_host_route_witness_handle(Some(NativeHostRouteWitness {
            route: String::from("ssh"),
            route_generation: String::from("pty-host-2"),
            epoch: String::from("2"),
        }))
    });
    started_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| String::from("route update did not start"))?;
    if !matches!(session.wake_dispatch.try_lock(), Err(std::sync::TryLockError::WouldBlock)) {
        return Err(String::from("mouse write did not hold dispatch through output"));
    }
    {
        let state =
            session.state.lock().map_err(|_| String::from("session state lock was poisoned"))?;
        if count_sgr_disables(&output_hook.transcript()) == 0 {
            return Err(String::from("release command did not reach the physical writer"));
        }
        if state.input_parser.route_generation() != route_generation {
            return Err(String::from("route advanced while mouse write held dispatch"));
        }
    }

    output_hook.release.wait();
    let write_error = match completion.wait_handle() {
        Ok(()) => return Err(String::from("mouse command acknowledged a failed PTY write")),
        Err(error) => error,
    };
    let status_after_release = session.mouse_mode_restore_status_handle();
    if status_after_release != NativeMouseModeRestoreStatus::Unknown {
        return Err(format!("failed physical release was reported as {status_after_release:?}"));
    }
    let sgr_disable_writes_after = count_sgr_disables(&output_hook.transcript());
    if sgr_disable_writes_after.saturating_sub(sgr_disable_writes_before) != 2 {
        return Err(format!(
            "expected one failed mouse release and one bounded retry, observed {} writes",
            sgr_disable_writes_after.saturating_sub(sgr_disable_writes_before)
        ));
    }
    let transcript_after_release = output_hook.transcript();
    let route_error = route_update
        .join()
        .map_err(|_| String::from("route update thread panicked"))?
        .err()
        .ok_or_else(|| String::from("route update succeeded after terminal write failure"))?;
    if route_error.message() != write_error.message() {
        return Err(format!(
            "route error {:?} did not preserve worker failure {:?}",
            route_error.message(),
            write_error.message()
        ));
    }
    check_failure_is_fatal(
        &session,
        &output_hook,
        &route_generation,
        write_error.message(),
        &transcript_after_release,
        sgr_disable_writes_after,
    )?;
    Ok(())
}
