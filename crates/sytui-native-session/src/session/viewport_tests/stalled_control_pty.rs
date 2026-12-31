//! A terminal that stops reading while it is asked to change its modes.

use super::mouse_mode::{open_pty, spawn_stderr_reader};
use super::*;

const CHILD_CONTROL: &str = "SYTUI_TEST_STALLED_CONTROL";
const CHILD_TEST: &str = "session::viewport_tests::stalled_control_pty::stalled_control_child";
const CTRL_C: &[u8] = b"\x03";

#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest writes into its intentionally shared PTY."
)]
fn stalled_control_child() {
    let Some(control) = crate::config::test_variable(CHILD_CONTROL) else { return };
    let control = control.to_string_lossy();
    let Err(error) = run_stalled_control_child(&control) else { std::process::exit(0) };
    #[expect(
        clippy::let_underscore_must_use,
        reason = "test diagnostic on stderr; a failed write has no recovery path"
    )]
    let _ = rustix::io::write(rustix::stdio::stderr(), format!("{control}: {error}\n").as_bytes());
    std::process::exit(1);
}

fn run_stalled_control_child(control: &str) -> Result<(), String> {
    let message = |error: crate::BindingError| error.message().to_owned();
    let output = OutputDelayHook::new();
    output.armed.store(false, Ordering::Release);
    let restoration = crate::terminal::RestorationHook::new();
    restoration.armed.store(false, Ordering::Release);
    let session = Arc::new(NativeSession::with_event_limit_and_stalled_output(
        8,
        Arc::clone(&output),
        restoration,
    ));
    if control == "release" {
        let held = session.set_mouse_mode_lease_handle(true).map_err(message)?;
        held.wait_handle().map_err(message)?;
    }

    output.stalled.store(true, Ordering::Release);
    output.armed.store(true, Ordering::Release);
    let waiting = match control {
        "suspend" => session.suspend_terminal_handle(true),
        _ => session.set_mouse_mode_lease_handle(control == "acquire"),
    }
    .map_err(message)?;
    output.entered.wait();
    output.release.wait();

    // Asked first, so that a held lock is named here and the child does not hang.
    if session.wake_dispatch.try_lock().is_err() {
        return Err(String::from("the waiting write holds up the host"));
    }
    if session.feed_input_handle(CTRL_C).map_err(message)? != 1 {
        return Err(String::from("the key was not taken"));
    }

    let closing = Arc::clone(&session);
    let closed = std::thread::spawn(move || closing.dispose_handle());
    if !crate::test_wait::wait_until(|| crate::lock::lock(&session.state).disposed) {
        return Err(String::from("dispose waits for the write"));
    }
    output.stalled.store(false, Ordering::Release);
    closed.join().map_err(|_| String::from("dispose panicked"))?.map_err(message)?;
    if waiting.wait_handle().is_ok() {
        return Err(String::from("a write the close overtook was reported as done"));
    }
    Ok(())
}

/// The host hands over keys and closes the session on the same thread, so a write that waits for
/// the terminal must hold up neither; the terminal gets its modes back once it reads again.
#[test]
fn a_waiting_mode_write_holds_up_neither_keys_nor_the_close()
-> Result<(), Box<dyn std::error::Error>> {
    use std::process::{Command, Stdio};

    for control in ["acquire", "release", "suspend"] {
        let (master, slave) = open_pty()?;
        let master = std::fs::File::from(master);
        let flags = rustix::fs::fcntl_getfl(&master)?;
        rustix::fs::fcntl_setfl(&master, flags | rustix::fs::OFlags::NONBLOCK)?;
        let (stop, stopped) = std::sync::mpsc::sync_channel(1);
        let reader = std::thread::spawn(move || drain_pty_until_stopped(master, &stopped));
        let mut child = Command::new(std::env::current_exe()?)
            .args(["--exact", CHILD_TEST, "--quiet"])
            .env(CHILD_CONTROL, control)
            .env("MOSH_CONNECTION", "test")
            .env("TERM", "xterm-256color")
            .stdin(Stdio::from(slave.try_clone()?))
            .stdout(Stdio::from(slave.try_clone()?))
            .stderr(Stdio::piped())
            .spawn()?;
        let stderr = child.stderr.take().ok_or("PTY child stderr was not captured")?;
        let (lines, stderr_reader) = spawn_stderr_reader(stderr);
        let mut stderr_text = String::new();
        let status = wait_for_pty_child(&mut child, &lines, &mut stderr_text)?;
        stop.send(())?;
        // The slave stays open until here: closing its last copy can drop unread output.
        let output = reader.join().map_err(|_| "PTY reader panicked")??;
        drop(slave);
        stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
        stderr_text.extend(lines.try_iter());
        assert!(status.success(), "{control}: {status:?}: {stderr_text}");
        let entered = find_bytes(&output, b"\x1b[?1049h").ok_or("no alternate screen")?;
        assert!(
            find_bytes(&output[entered..], b"\x1b[?1049l").is_some(),
            "{control}: the terminal was not given back: {:?}",
            String::from_utf8_lossy(&output)
        );
    }
    Ok(())
}
