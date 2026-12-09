//! Job-control suspend of a physical terminal, observed from the PTY master.

use super::mouse_mode::{open_pty, spawn_stderr_reader};
use super::*;

#[cfg(any(target_os = "macos", target_os = "linux"))]
const CHILD_MARKER: &str = "SYTUI_TEST_SUSPEND_PTY_CHILD";
#[cfg(any(target_os = "macos", target_os = "linux"))]
const CHILD_TEST: &str = "session::viewport_tests::suspend_pty::physical_suspend_child";
#[cfg(any(target_os = "macos", target_os = "linux"))]
const SUSPENDED_MARKER: &[u8] = b"SYTUI_TEST_SUSPENDED";
#[cfg(any(target_os = "macos", target_os = "linux"))]
const DONE_MARKER: &[u8] = b"SYTUI_TEST_DONE";

#[cfg(any(target_os = "macos", target_os = "linux"))]
/// Whether the PTY the child owns is in canonical mode (raw mode off).
fn stdin_is_canonical() -> Result<bool, String> {
    use rustix::termios::{LocalModes, tcgetattr};

    let attributes = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
    Ok(attributes.local_modes.contains(LocalModes::ICANON))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest writes into its intentionally shared PTY."
)]
fn physical_suspend_child() {
    if crate::config::test_variable(CHILD_MARKER).is_none() {
        return;
    }
    match run_physical_suspend_child() {
        Ok(()) => std::process::exit(0),
        Err(error) => {
            let message = format!("SYTUI_TEST_SUSPEND_PTY_ERROR: {error}\n");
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
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY child writes its marker to its real stdout."
)]
fn run_physical_suspend_child() -> Result<(), String> {
    use std::io::Write;

    let session = NativeSession::with_event_limit_and_physical_terminal(8);
    if stdin_is_canonical()? {
        return Err(String::from("the physical session did not enter raw mode"));
    }
    let message = |error: crate::BindingError| error.message().to_owned();
    session.suspend_terminal_handle(true).map_err(message)?.wait_handle().map_err(message)?;
    if !stdin_is_canonical()? {
        return Err(String::from("suspend left the terminal in raw mode"));
    }
    let mut stdout = std::io::stdout().lock();
    stdout.write_all(SUSPENDED_MARKER).map_err(|error| error.to_string())?;
    stdout.flush().map_err(|error| error.to_string())?;
    drop(stdout);
    session.suspend_terminal_handle(false).map_err(message)?.wait_handle().map_err(message)?;
    if stdin_is_canonical()? {
        return Err(String::from("resume did not take raw mode back"));
    }
    // Closing the slave can discard bytes the master has not read, so wait to be released.
    let mut stdout = std::io::stdout().lock();
    stdout.write_all(DONE_MARKER).map_err(|error| error.to_string())?;
    stdout.flush().map_err(|error| error.to_string())?;
    drop(stdout);
    // A dropped master reads as an error (EIO); stop instead of spinning as an orphan.
    while matches!(
        rustix::io::read(rustix::stdio::stdin(), &mut [0_u8; 1]),
        Ok(0) | Err(rustix::io::Errno::INTR | rustix::io::Errno::AGAIN)
    ) {
        std::thread::yield_now();
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn suspend_leaves_the_alternate_screen_and_resume_returns_to_it()
-> Result<(), Box<dyn std::error::Error>> {
    use std::process::{Command, Stdio};

    let (master, slave) = open_pty()?;
    let child_stdout = slave.try_clone()?;
    let mut master_file = std::fs::File::from(master);
    let flags = rustix::fs::fcntl_getfl(&master_file)?;
    rustix::fs::fcntl_setfl(&master_file, flags | rustix::fs::OFlags::NONBLOCK)?;
    let mut child = Command::new(std::env::current_exe()?)
        .args(["--exact", CHILD_TEST, "--quiet"])
        .env(CHILD_MARKER, "1")
        .env("MOSH_CONNECTION", "test")
        .env("TERM", "xterm-256color")
        .stdin(Stdio::from(slave))
        .stdout(Stdio::from(child_stdout))
        .stderr(Stdio::piped())
        .spawn()?;
    let child_stderr = child
        .stderr
        .take()
        .ok_or_else(|| std::io::Error::other("PTY child stderr was not captured"))?;
    let (stderr_receiver, stderr_reader) = spawn_stderr_reader(child_stderr);
    let mut stderr_text = String::new();
    let mut output = Vec::new();
    let mut released = false;
    let status = loop {
        output.extend(read_available_pty_output(&mut master_file)?);
        if !released && output.windows(DONE_MARKER.len()).any(|window| window == DONE_MARKER) {
            std::io::Write::write_all(&mut master_file, b"x")?;
            released = true;
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        std::thread::yield_now();
    };
    output.extend(read_available_pty_output(&mut master_file)?);
    stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
    stderr_text.extend(stderr_receiver.try_iter());
    assert!(status.success(), "PTY child {status:?} failed: {stderr_text}");

    let offsets = |needle: &[u8]| {
        output
            .windows(needle.len())
            .enumerate()
            .filter_map(|(offset, window)| (window == needle).then_some(offset))
            .collect::<Vec<_>>()
    };
    let entered = offsets(b"\x1b[?1049h");
    let left = offsets(b"\x1b[?1049l");
    let marker = offsets(SUSPENDED_MARKER);
    assert_eq!(marker.len(), 1, "the child reports the suspended terminal once");
    assert!(entered.len() >= 2, "the alternate screen is entered at start and on resume");
    assert!(
        left.iter().any(|&offset| entered[0] < offset && offset < marker[0]),
        "suspend leaves the alternate screen before the stop",
    );
    assert!(entered.iter().any(|&offset| offset > marker[0]), "resume re-enters it");
    Ok(())
}
