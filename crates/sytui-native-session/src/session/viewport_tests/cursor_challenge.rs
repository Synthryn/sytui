use super::*;

/// A terminal that withholds cursor authority needs the CSI 6n / CUP
/// challenge to settle before its first commit. The host reads terminal
/// input before that frame, so a late reply admits the commit and the
/// graphics probes proceed; an unanswered challenge expires and the commit
/// fails closed.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn late_cursor_reply_admits_the_first_commit_and_silence_expires()
-> Result<(), Box<dyn std::error::Error>> {
    for late in [true, false] {
        let output = run_cursor_challenge_child(late)?;
        let challenge = find_bytes(&output.master, b"\x1b[6n").ok_or_else(|| {
            format!(
                "no challenge: {:?} / {}",
                String::from_utf8_lossy(&output.master),
                output.stderr
            )
        })?;
        assert!(
            find_bytes(&output.master[challenge..], b"\x1b[14t").is_some(),
            "graphics probing must proceed after the challenge settles (late={late}): {:?}",
            String::from_utf8_lossy(&output.master)
        );
        assert!(
            output.stderr.contains(if late { "CURSOR_COMMIT:ok" } else { "CURSOR_COMMIT:err" }),
            "late={late}: {}",
            output.stderr
        );
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) struct CursorChallengeRun {
    pub(super) master: Vec<u8>,
    pub(super) stderr: String,
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

/// The 1-based position the last `CSI row;col H` before `end` addressed.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn last_cup_before(bytes: &[u8], end: usize) -> (u32, u32) {
    let text = String::from_utf8_lossy(&bytes[..end]);
    let mut position = (1, 1);
    for (start, _) in text.match_indices("\x1b[") {
        let rest = &text[start + 2..];
        let Some(stop) =
            rest.find(|character: char| !character.is_ascii_digit() && character != ';')
        else {
            continue;
        };
        if rest.as_bytes()[stop] != b'H' {
            continue;
        }
        let mut parts = rest[..stop].split(';');
        let row = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1);
        let column = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1);
        position = (row, column);
    }
    position
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY subprocess test needs bounded wall-clock deadlines for real OS IO."
)]
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn run_cursor_challenge_child(
    late: bool,
) -> Result<CursorChallengeRun, Box<dyn std::error::Error>> {
    use rustix::fs::{Mode, OFlags, open};
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
    use rustix::termios::{Winsize, tcsetwinsize};
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    const CHILD_TEST: &str = "session::viewport_tests::cursor_challenge::cursor_challenge_child";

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
        .env("SYTUI_TEST_CURSOR_CHILD", "1")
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
    // The emulated terminal answers the challenge with the position it
    // tracked, after a delay, or never.
    let responder = std::thread::spawn(move || {
        let mut seen = Vec::new();
        let mut answered = false;
        let mut chunk = [0_u8; 4096];
        loop {
            match master_file.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(count) => seen.extend_from_slice(&chunk[..count]),
            }
            let query = if answered { None } else { find_bytes(&seen, b"\x1b[6n") };
            if let Some(query) = query {
                answered = true;
                if late {
                    let (row, column) = last_cup_before(&seen, query);
                    // Kept as a sleep: the delay is the behavior under test, a terminal that
                    // answers after the challenge window.
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the outcome is asserted separately; this only drains pending state"
                    )]
                    let _ = reply_master.write_all(format!("\x1b[{row};{column}R").as_bytes());
                }
            }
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
    Ok(CursorChallengeRun { master, stderr })
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest observes its intentionally exiting PTY."
)]
pub(super) fn cursor_challenge_child() {
    if crate::config::test_variable("SYTUI_TEST_CURSOR_CHILD").is_none() {
        return;
    }
    let code = match run_cursor_challenge_child_body() {
        Ok(()) => 0,
        Err(error) => {
            let message = format!("CURSOR_CHILD_ERROR: {error}\n");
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
pub(super) fn run_cursor_challenge_child_body() -> Result<(), String> {
    use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};
    use std::io::Read;

    // The host puts the terminal in raw mode; a cooked line discipline
    // would hold the cursor report back for a newline.
    let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
    raw.make_raw();
    tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
        .map_err(|error| error.to_string())?;
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(8));
    // The host reads terminal input before the first frame; the reader
    // stands in for it.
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
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });
    // No cursor authority: only the challenge can admit positioned output.
    session
        .commit_with_context_handle(&root_batch(1), context(1))
        .map_err(|error| error.message().to_owned())?;
    if !crate::test_wait::wait_until(|| {
        session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
    }) {
        return Err(String::from("the first commit never settled"));
    }
    // Let the probe chain that follows the settled challenge reach the terminal. Kept as a sleep:
    // the chain writes to the PTY and raises no event this child can wait on.
    std::thread::sleep(std::time::Duration::from_millis(500));
    let outcome = match session.drain_events_handle(1) {
        Ok(_) => String::from("ok"),
        Err(error) => format!("err {}", error.message()),
    };
    let message = format!("CURSOR_COMMIT:{outcome}\n");
    #[expect(
        clippy::let_underscore_must_use,
        reason = "test diagnostic on stderr; a failed write has no recovery path"
    )]
    let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
    Ok(())
}
