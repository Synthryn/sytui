//! A terminal that stops reading while it is asked to change its modes.

use super::mouse_mode::{open_pty, spawn_stderr_reader};
use super::*;

const CHILD_CONTROL: &str = "SYTUI_TEST_STALLED_CONTROL";
const CHILD_TEST: &str = "session::viewport_tests::stalled_control_pty::stalled_control_child";
const CTRL_C: &[u8] = b"\x03";
/// The child opens or resumes its session on a terminal that takes no byte: until it is told that
/// the session waits, or for good.
const OPENS: &str = "opens";
const RESUMES: &str = "resumes";
const IS_READ_AGAIN: &str = " and is read again";
const SUSPENDED: &str = "suspended\n";
const WAITS: &str = "waits\n";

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
    if control.starts_with(OPENS) || control.starts_with(RESUMES) {
        return begin_on_full_terminal(control);
    }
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

fn begin_on_full_terminal(control: &str) -> Result<(), String> {
    use rustix::event::{PollFd, PollFlags, poll};
    use rustix::stdio::{stderr, stdin, stdout};
    use rustix::termios::{LocalModes, tcgetattr};

    let message = |error: crate::BindingError| error.message().to_owned();
    let failed = |error: rustix::io::Errno| error.to_string();
    let open = || NativeSession::with_event_limit_and_physical_terminal(8);
    let (session, waiting) = if control.starts_with(RESUMES) {
        let session = open();
        let suspended = session.suspend_terminal_handle(true).map_err(message)?;
        suspended.wait_handle().map_err(message)?;
        rustix::io::write(stderr(), SUSPENDED.as_bytes()).map_err(failed)?;
        poll(&mut [PollFd::new(&stdin(), PollFlags::IN)], None).map_err(failed)?;
        fill(stdout()).map_err(failed)?;
        let resumed = session.suspend_terminal_handle(false).map_err(message)?;
        // Raw mode comes first and takes no output, so the next step is the one that waits.
        if !crate::test_wait::wait_until(|| {
            tcgetattr(stdin()).is_ok_and(|mode| !mode.local_modes.contains(LocalModes::ICANON))
        }) {
            return Err(String::from("the session never resumed"));
        }
        (session, resumed)
    } else {
        // Here and not in the parent: the test harness has its own first line to write.
        fill(stdout()).map_err(failed)?;
        let session = open();
        session.terminal_observation_handle().map_err(message)?;
        let mouse = session.set_mouse_mode_lease_handle(true).map_err(message)?;
        (session, mouse)
    };
    if session.feed_input_handle(CTRL_C).map_err(message)? != 1 {
        return Err(String::from("the key was not taken"));
    }
    rustix::io::write(stderr(), WAITS.as_bytes()).map_err(failed)?;
    if control.ends_with(IS_READ_AGAIN) {
        waiting.wait_handle().map_err(message)?;
    }
    session.dispose_handle().map_err(message)
}

/// Fills the terminal to the byte. Linux moves queued output to the other side in the background,
/// so the terminal is full only once it stays so, and it takes some more bytes in raw mode, which
/// the session turns on.
fn fill(slave: impl std::os::fd::AsFd) -> Result<(), rustix::io::Errno> {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};
    use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
    use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};

    let flags = fcntl_getfl(&slave)?;
    fcntl_setfl(&slave, flags | OFlags::NONBLOCK)?;
    let mode = tcgetattr(&slave)?;
    let mut raw = mode.clone();
    raw.make_raw();
    tcsetattr(&slave, OptionalActions::Now, &raw)?;
    let quiet = Timespec { tv_sec: 0, tv_nsec: 200_000_000 };
    let mut filled = 0_usize;
    for chunk in [&[b'x'; 4096][..], b"x"] {
        loop {
            match rustix::io::write(&slave, chunk) {
                Ok(count) => filled += count,
                Err(rustix::io::Errno::AGAIN) => {
                    if poll(&mut [PollFd::new(&slave, PollFlags::OUT)], Some(&quiet))? == 0 {
                        break;
                    }
                }
                Err(error) => return Err(error),
            }
            assert!(filled < 16 * 1024 * 1024, "the terminal never filled");
        }
    }
    tcsetattr(&slave, OptionalActions::Now, &mode)?;
    fcntl_setfl(&slave, flags)
}

/// The host waits for the session to open, so the opening must not wait for the terminal. What it
/// had to write comes first once the terminal reads again, and not at all once the session closed:
/// the shell would get the answers.
#[test]
fn a_session_opens_and_resumes_on_a_terminal_that_reads_nothing()
-> Result<(), Box<dyn std::error::Error>> {
    use std::process::{Command, Stdio};

    for control in [
        String::from(OPENS),
        format!("{OPENS}{IS_READ_AGAIN}"),
        String::from(RESUMES),
        format!("{RESUMES}{IS_READ_AGAIN}"),
    ] {
        let (master, slave) = open_pty()?;
        let master = std::fs::File::from(master);
        let flags = rustix::fs::fcntl_getfl(&master)?;
        rustix::fs::fcntl_setfl(&master, flags | rustix::fs::OFlags::NONBLOCK)?;
        let read = || -> std::io::Result<_> {
            let master = master.try_clone()?;
            let (stop, stopped) = std::sync::mpsc::sync_channel::<()>(1);
            Ok((stop, std::thread::spawn(move || drain_pty_until_stopped(master, &stopped))))
        };
        let before = control.starts_with(RESUMES).then(read).transpose()?;
        let mut child = Command::new(std::env::current_exe()?)
            .args(["--exact", CHILD_TEST, "--quiet"])
            .env(CHILD_CONTROL, &control)
            .env("MOSH_CONNECTION", "test")
            .env("TERM", "xterm-256color")
            .stdin(Stdio::from(slave.try_clone()?))
            .stdout(Stdio::from(slave.try_clone()?))
            .stderr(Stdio::piped())
            .spawn()?;
        let stderr = child.stderr.take().ok_or("PTY child stderr was not captured")?;
        let (lines, stderr_reader) = spawn_stderr_reader(stderr);
        let mut stderr_text = String::new();
        let mut wait_for = |marker: &str| {
            while let Ok(line) = lines.recv_timeout(crate::test_wait::WORKER_WAIT) {
                stderr_text.push_str(&line);
                if line == marker {
                    break;
                }
            }
        };
        if let Some((stop, reader)) = before {
            wait_for(SUSPENDED);
            drop(stop);
            reader.join().map_err(|_| "PTY reader panicked")??;
            // The end of a line, so that the child sees it in the shell's line mode.
            rustix::io::write(&master, b"\n")?;
        }
        wait_for(WAITS);
        let again = control.ends_with(IS_READ_AGAIN);
        let reader = again.then(read).transpose()?;
        let status = wait_for_pty_child(&mut child, &lines, &mut stderr_text)?;
        stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
        stderr_text.extend(lines.try_iter());
        assert!(status.success(), "{control}: {status:?}: {stderr_text}");
        let (stop, reader) = reader.map_or_else(read, Ok)?;
        drop(stop);
        let output = reader.join().map_err(|_| "PTY reader panicked")??;
        // The slave stays open until here: closing its last copy can drop unread output.
        drop(slave);
        let shown = String::from_utf8_lossy(&output);
        assert!(output.contains(&b'x'), "{control}: nothing was read");
        let first = output.iter().position(|byte| *byte == b'\x1b');
        if !again {
            assert_eq!(first, None, "{control}: {shown:?}");
            continue;
        }
        let written = &output[first.ok_or("no control")?..];
        assert!(written.starts_with(b"\x1b[?1049h"), "{control}: {shown:?}");
        assert!(find_bytes(written, b"\x1b[?1004h").is_some(), "{control}: {shown:?}");
        assert!(find_bytes(written, b"\x1b[?1049l").is_some(), "{control}: {shown:?}");
    }
    Ok(())
}
