//! The host sends the viewport size right after it creates the session, while the startup probe
//! chain still waits for its first reply. A resize to the size the chain started with must not
//! restart it; a different size must. The first frame waits briefly for the chain.

#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::*;

/// What the child writes once its first commit settled; the terminal stream orders it after the
/// probe queries the worker had written by then.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const COMMIT_SETTLED: &[u8] = b"FIRST_COMMIT_SETTLED";

/// The emulated terminal's only answer: device attributes.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const DEVICE_ATTRIBUTES_REPLY: &[u8] = b"\x1b[?62;22c";

/// The parent's signal that it has read everything it asserts on, so the child may exit.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const RELEASE: u8 = 0x04;

#[cfg(any(target_os = "macos", target_os = "linux"))]
struct StartupRun {
    master: Vec<u8>,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl StartupRun {
    fn count(&self, needle: &[u8]) -> usize {
        self.master.windows(needle.len()).filter(|window| *window == needle).count()
    }

    fn at(&self, needle: &[u8]) -> usize {
        let position = find_bytes(&self.master, needle);
        assert!(
            position.is_some(),
            "missing {needle:?} in {:?}",
            String::from_utf8_lossy(&self.master)
        );
        position.unwrap_or_default()
    }

    fn assert_chain_ran_in_order(&self) {
        let cursor = self.at(b"\x1b[6n");
        let window = self.at(b"\x1b[14t");
        let cell = self.at(b"\x1b[16t");
        let graphics = self.at(b"\x1b_Gi=");
        assert!(cursor < window && window < cell && cell < graphics, "probe order");
        self.at(COMMIT_SETTLED);
    }
}

/// An emulated terminal that knows no cursor report, window size or graphics: it answers every
/// query's trailing device-attributes request, which settles each probe as negative. When the
/// child will resize, the window changes size as the first query arrives. Returns what it read.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn emulate_terminal(mut master: std::fs::File, resize_to: (u16, u16)) -> Vec<u8> {
    use rustix::termios::{Winsize, tcsetwinsize};
    use std::io::{Read, Write};

    const DEVICE_ATTRIBUTES: &[u8] = b"\x1b[c";

    let mut seen = Vec::new();
    let mut answered = 0;
    let mut resized = false;
    let mut released = false;
    let mut chunk = [0_u8; 4096];
    loop {
        match master.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(count) => seen.extend_from_slice(&chunk[..count]),
        }
        if !resized && find_bytes(&seen, b"\x1b[6n").is_some() {
            resized = true;
            #[expect(
                clippy::let_underscore_must_use,
                reason = "an unchanged size needs no resize; a failure shows in the assertions"
            )]
            let _ = tcsetwinsize(
                &master,
                Winsize { ws_row: resize_to.1, ws_col: resize_to.0, ws_xpixel: 0, ws_ypixel: 0 },
            );
        }
        let queries = seen
            .windows(DEVICE_ATTRIBUTES.len())
            .filter(|window| *window == DEVICE_ATTRIBUTES)
            .count();
        for _ in answered..queries {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the outcome is asserted separately; this only drains pending state"
            )]
            let _ = master.write_all(DEVICE_ATTRIBUTES_REPLY);
        }
        answered = queries;
        if !released
            && find_bytes(&seen, COMMIT_SETTLED).is_some()
            && find_bytes(&seen, b"\x1b_Gi=").is_some()
        {
            released = true;
            #[expect(
                clippy::let_underscore_must_use,
                reason = "a child that never gets the signal reports it itself"
            )]
            let _ = master.write_all(&[RELEASE]);
        }
    }
    seen
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn run_startup_resize_child(
    resize_to: (u16, u16),
) -> Result<StartupRun, Box<dyn std::error::Error>> {
    use super::mouse_mode::open_pty;
    use std::io::Read;
    use std::process::{Command, Stdio};

    const CHILD_TEST: &str = "session::viewport_tests::startup_resize::startup_resize_child";

    let (master, slave) = open_pty()?;
    let child_stdout = slave.try_clone()?;
    let master_file = std::fs::File::from(master);

    let mut child = Command::new(std::env::current_exe()?)
        .args(["--exact", CHILD_TEST, "--quiet"])
        .env("SYTUI_TEST_STARTUP_RESIZE_CHILD", format!("{}x{}", resize_to.0, resize_to.1))
        .env("TERM", "xterm-256color")
        .env_remove("TMUX")
        .env_remove("ZELLIJ")
        .env_remove("STY")
        .env_remove("REX_BLOCK")
        .env_remove("REX_SESSION")
        .env_remove("REX_SERVER")
        .env_remove("SYTUI_GRAPHICS")
        .env_remove("SSH_CONNECTION")
        .env_remove("SSH_CLIENT")
        .env_remove("SSH_TTY")
        .env_remove("MOSH_CONNECTION")
        .env_remove("NO_COLOR")
        .stdin(Stdio::from(slave))
        .stdout(Stdio::from(child_stdout))
        .stderr(Stdio::piped())
        .spawn()?;
    let mut child_stderr = child.stderr.take().ok_or("PTY child stderr was not captured")?;
    let stderr_reader = std::thread::spawn(move || {
        let mut text = String::new();
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the outcome is asserted separately; this only drains pending state"
        )]
        let _ = child_stderr.read_to_string(&mut text);
        text
    });
    let responder = std::thread::spawn(move || emulate_terminal(master_file, resize_to));
    let mut stderr_text = String::new();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let status = wait_for_pty_child(&mut child, &receiver, &mut stderr_text)?;
    drop(sender);
    let stderr = stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
    let master = responder.join().map_err(|_| "PTY responder panicked")?;
    assert!(status.success(), "PTY child {status:?} failed: {stderr}");
    Ok(StartupRun { master })
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn resize_to_the_probed_size_keeps_the_startup_chain()
-> Result<(), Box<dyn std::error::Error>> {
    let run = run_startup_resize_child((80, 24))?;
    assert_eq!(run.count(b"\x1b[6n"), 1, "the chain was restarted by a same-size resize");
    run.assert_chain_ran_in_order();
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn resize_to_another_size_restarts_the_startup_chain()
-> Result<(), Box<dyn std::error::Error>> {
    let run = run_startup_resize_child((100, 30))?;
    assert_eq!(run.count(b"\x1b[6n"), 2, "a new size must ask the cursor again");
    run.assert_chain_ran_in_order();
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest observes its intentionally exiting PTY."
)]
pub(super) fn startup_resize_child() {
    let Some(size) = crate::config::test_variable("SYTUI_TEST_STARTUP_RESIZE_CHILD") else {
        return;
    };
    let code = match run_startup_resize_child_body(&size.to_string_lossy()) {
        Ok(()) => 0,
        Err(error) => {
            let message = format!("STARTUP_RESIZE_CHILD_ERROR: {error}\n");
            #[expect(
                clippy::let_underscore_must_use,
                reason = "test diagnostic on stderr; a failed write has no recovery path"
            )]
            let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
            1
        }
    };
    std::process::exit(code);
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(clippy::disallowed_methods, reason = "The PTY child polls its nonblocking terminal.")]
fn run_startup_resize_child_body(size: &str) -> Result<(), String> {
    use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};
    use std::io::Read;

    let (columns, rows) = size
        .split_once('x')
        .and_then(|(columns, rows)| Some((columns.parse().ok()?, rows.parse().ok()?)))
        .ok_or_else(|| format!("bad size {size}"))?;
    let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
    raw.make_raw();
    tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
        .map_err(|error| error.to_string())?;
    // The child drains no events, and the held first frame reads every probe reply before it
    // settles, so the queue has to take them all.
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(64));
    // The host is busy rendering: the terminal's reply to the first query waits unread while it
    // sends the size, exactly as a warm start does.
    session.resize_handle(columns, rows).map_err(|error| error.message().to_owned())?;
    // The identity question and each size the chain was armed with got one device-attributes reply.
    // The probe clock stands still in this child, so the first commit is held until the replies
    // have answered the whole chain.
    let expected_replies = if (columns, rows) == (80, 24) { 2 } else { 3 };
    let (progress, reached) = std::sync::mpsc::channel();
    let input = Arc::clone(&session);
    std::thread::spawn(move || {
        let mut chunk = [0_u8; 256];
        let mut stdin = std::io::stdin();
        let mut received = Vec::new();
        let mut replies_queued = false;
        loop {
            match stdin.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => {
                    let bytes = &chunk[..count];
                    let released = bytes.contains(&RELEASE);
                    if !released {
                        if input.feed_input_handle(bytes).is_err() {
                            break;
                        }
                        received.extend_from_slice(bytes);
                    }
                    let replies = received
                        .windows(DEVICE_ATTRIBUTES_REPLY.len())
                        .filter(|window| *window == DEVICE_ATTRIBUTES_REPLY)
                        .count();
                    if released || (!replies_queued && replies >= expected_replies) {
                        replies_queued = true;
                        if progress.send(()).is_err() || released {
                            break;
                        }
                    }
                }
                // The terminal owner makes the shared descriptor nonblocking.
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    // Kept as a sleep: nonblocking stdin has no readiness signal in this child
                    // process, and the loop ends when the parent closes the terminal.
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
                Err(_) => break,
            }
        }
    });
    reached
        .recv_timeout(crate::test_wait::WORKER_WAIT)
        .map_err(|error| format!("the cursor queries were never answered: {error}"))?;
    session
        .commit_with_context_handle(&root_batch(1), context(1))
        .map_err(|error| error.message().to_owned())?;
    if !crate::test_wait::wait_until(|| {
        session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
    }) {
        return Err(String::from("the first commit never settled"));
    }
    rustix::io::write(rustix::stdio::stdout(), COMMIT_SETTLED)
        .map_err(|error| error.to_string())?;
    reached
        .recv_timeout(crate::test_wait::WORKER_WAIT)
        .map_err(|error| format!("the probe chain never reached its graphics query: {error}"))?;
    Ok(())
}
