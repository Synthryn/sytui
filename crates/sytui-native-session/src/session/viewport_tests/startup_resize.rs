//! The host sends the viewport size right after it creates the session, while the startup probe
//! chain still waits for its first reply. A resize to the size the chain started with must not
//! restart it; a different size must, and the first frame waits for the chain either way.

use super::*;

/// What the child writes once its first commit settled; the terminal stream orders it after the
/// probe queries the worker had written by then.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const COMMIT_SETTLED: &[u8] = b"FIRST_COMMIT_SETTLED";

/// What the PTY child wrote, in order: the probe queries and the settled marker.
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

    /// The chain's probes ran in order and the first frame came after the last of them.
    fn assert_first_frame_follows_the_chain(&self) {
        let cursor = self.at(b"\x1b[6n");
        let window = self.at(b"\x1b[14t");
        let cell = self.at(b"\x1b[16t");
        let graphics = self.at(b"\x1b_G");
        assert!(cursor < window && window < cell && cell < graphics, "probe order");
        let settled = self.at(COMMIT_SETTLED);
        assert!(
            settled > graphics,
            "the first commit ran before the probes settled: {:?}",
            String::from_utf8_lossy(&self.master)
        );
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn run_startup_resize_child(
    resize_to: (u16, u16),
) -> Result<StartupRun, Box<dyn std::error::Error>> {
    use rustix::fs::{Mode, OFlags, open};
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
    use rustix::termios::{Winsize, tcsetwinsize};
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    const CHILD_TEST: &str = "session::viewport_tests::startup_resize::startup_resize_child";
    const DEVICE_ATTRIBUTES: &[u8] = b"\x1b[c";

    let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
    rustix::io::fcntl_setfd(&master, rustix::io::FdFlags::CLOEXEC)?;
    grantpt(&master)?;
    unlockpt(&master)?;
    let slave_name = ptsname(&master, Vec::new())?;
    let slave =
        std::fs::File::from(open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?);
    tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0 })?;
    let child_stdout = slave.try_clone()?;
    let mut master_file = std::fs::File::from(master);
    let mut reply_master = master_file.try_clone()?;

    let mut child = Command::new(std::env::current_exe()?)
        .args(["--exact", CHILD_TEST, "--quiet"])
        .env("SYTUI_TEST_STARTUP_RESIZE_CHILD", format!("{}x{}", resize_to.0, resize_to.1))
        .env("TERM", "xterm-256color")
        .env_remove("TMUX")
        .env_remove("ZELLIJ")
        .env_remove("STY")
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
    // An emulated terminal that knows no cursor report, window size or graphics: it answers
    // every query's trailing device-attributes request, which settles each probe as negative.
    // When the child will resize, the window changes size as the first query arrives.
    let responder = std::thread::spawn(move || {
        let mut seen = Vec::new();
        let mut answered = 0;
        let mut resized = false;
        let mut chunk = [0_u8; 4096];
        loop {
            match master_file.read(&mut chunk) {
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
                    &master_file,
                    Winsize {
                        ws_row: resize_to.1,
                        ws_col: resize_to.0,
                        ws_xpixel: 0,
                        ws_ypixel: 0,
                    },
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
                let _ = reply_master.write_all(b"\x1b[?62;22c");
            }
            answered = queries;
        }
        seen
    });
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
pub(super) fn resize_to_the_probed_size_keeps_the_startup_chain_and_the_first_frame_waits()
-> Result<(), Box<dyn std::error::Error>> {
    let run = run_startup_resize_child((80, 24))?;
    assert_eq!(run.count(b"\x1b[6n"), 1, "the chain was restarted by a same-size resize");
    run.assert_first_frame_follows_the_chain();
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn resize_to_another_size_restarts_the_startup_chain_and_the_first_frame_waits()
-> Result<(), Box<dyn std::error::Error>> {
    let run = run_startup_resize_child((100, 30))?;
    assert_eq!(run.count(b"\x1b[6n"), 2, "a new size must ask the cursor again");
    run.assert_first_frame_follows_the_chain();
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
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY child polls its nonblocking terminal and gives the probe chain real time."
)]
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
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(8));
    // The host is busy rendering: the terminal's reply to the first query waits unread while it
    // sends the size, exactly as a warm start does. Kept as sleeps: the replies are bytes in the
    // PTY, which this child has no event to wait on.
    std::thread::sleep(std::time::Duration::from_millis(100));
    session.resize_handle(columns, rows).map_err(|error| error.message().to_owned())?;
    std::thread::sleep(std::time::Duration::from_millis(100));
    let input = Arc::clone(&session);
    std::thread::spawn(move || {
        let mut chunk = [0_u8; 256];
        let mut stdin = std::io::stdin();
        loop {
            match stdin.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => {
                    if input.feed_input_handle(&chunk[..count]).is_err() {
                        break;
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
    // Let the output reach the terminal. Kept as a sleep: the writes raise no event to wait on.
    std::thread::sleep(std::time::Duration::from_millis(300));
    Ok(())
}
