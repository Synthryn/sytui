#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::*;

/// Without cursor authority the first commit waits for the CSI 6n challenge: a late reply
/// admits it, and silence expires it into plain output that never addresses the cursor.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn late_cursor_reply_admits_the_first_commit_and_silence_falls_back_to_plain()
-> Result<(), Box<dyn std::error::Error>> {
    for late in [true, false] {
        let output = run_cursor_challenge_child(late, false)?;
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
        assert!(output.stderr.contains("CURSOR_COMMIT:ok"), "late={late}: {}", output.stderr);
        // The geometry and graphics queries follow the challenge; a positioned frame would too.
        let text = String::from_utf8_lossy(&output.master[challenge..]);
        let addressed = text.split("\x1b[").skip(1).any(|sequence| {
            sequence.trim_start_matches(|c: char| c.is_ascii_digit() || c == ';').starts_with('H')
        });
        assert_eq!(addressed, late, "late={late}: {text:?}");
        // The first positioned frame draws the whole screen, so the second commit adds no clear.
        assert_eq!(text.matches("\x1b[2J").count(), usize::from(late), "late={late}: {text:?}");
    }
    Ok(())
}

/// A host that vouches for its route draws the first frame before the terminal answers. That
/// frame is already complete, so neither other input nor the answer may clear the screen again.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn cursor_reply_after_a_host_admitted_frame_adds_no_second_clear()
-> Result<(), Box<dyn std::error::Error>> {
    let output = run_cursor_challenge_child(true, true)?;
    let text = String::from_utf8_lossy(&output.master);
    assert!(output.stderr.contains("CURSOR_COMMIT:ok"), "{}", output.stderr);
    let clears: Vec<_> = text.match_indices("\x1b[2J").map(|(at, _)| at).collect();
    let [clear] = clears[..] else {
        return Err(format!("{} clears: {text:?}", clears.len()).into());
    };
    // Graphics probing starts once the challenge is answered.
    let answered = text.find("\x1b[14t").ok_or("the challenge never settled")?;
    assert!(clear < answered, "the frame waited for the answer: {text:?}");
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
pub(super) fn run_cursor_challenge_child(
    late: bool,
    host_route: bool,
) -> Result<CursorChallengeRun, Box<dyn std::error::Error>> {
    use super::mouse_mode::open_pty;
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    const CHILD_TEST: &str = "session::viewport_tests::cursor_challenge::cursor_challenge_child";

    let (master, slave) = open_pty()?;
    let child_stdout = slave.try_clone()?;
    let mut master_file = std::fs::File::from(master);
    let mut reply_master = master_file.try_clone()?;

    let mut child = Command::new(std::env::current_exe()?)
        .args(["--exact", CHILD_TEST, "--quiet"])
        .env("SYTUI_TEST_CURSOR_CHILD", "1")
        .env("SYTUI_TEST_REAL_CLOCK", "1")
        .envs(host_route.then_some(("SYTUI_TEST_CURSOR_HOST", "1")))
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
        let mut answered = 0;
        let mut chunk = [0_u8; 4096];
        loop {
            match master_file.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(count) => seen.extend_from_slice(&chunk[..count]),
            }
            while let Some(offset) = find_bytes(&seen[answered..], b"\x1b[6n") {
                let query = answered + offset;
                let first = answered == 0;
                answered = query + b"\x1b[6n".len();
                if !late {
                    continue;
                }
                let (row, column) = last_cup_before(&seen, query);
                if first {
                    // Kept as a sleep: the delay is the behavior under test, a terminal that
                    // answers after the challenge window.
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    // Another answer arrives first and proves nothing about the cursor.
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the outcome is asserted separately; this only drains pending state"
                    )]
                    let _ = reply_master.write_all(b"\x1b[?2026;2$y");
                    std::thread::sleep(std::time::Duration::from_millis(200));
                }
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the outcome is asserted separately; this only drains pending state"
                )]
                let _ = reply_master.write_all(format!("\x1b[{row};{column}R").as_bytes());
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

/// The host reads terminal input before the first frame; this thread stands in for it.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(clippy::disallowed_methods, reason = "The PTY child polls its nonblocking terminal.")]
pub(super) fn feed_terminal_input(session: &Arc<NativeSession>) {
    use std::io::Read;

    let input = Arc::clone(session);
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
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY child polls its nonblocking terminal and gives the probe chain real time."
)]
pub(super) fn run_cursor_challenge_child_body() -> Result<(), String> {
    use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};

    // The host puts the terminal in raw mode; a cooked line discipline
    // would hold the cursor report back for a newline.
    let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
    raw.make_raw();
    tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
        .map_err(|error| error.to_string())?;
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(8));
    feed_terminal_input(&session);
    // Without a host route only the challenge can admit positioned output.
    let host_route = crate::config::test_variable("SYTUI_TEST_CURSOR_HOST").is_some();
    if host_route {
        session
            .bind_host_route_witness_handle(Some(NativeHostRouteWitness {
                route: String::from("direct"),
                route_generation: String::from("1"),
                epoch: String::from("0"),
            }))
            .map_err(|error| error.message().to_owned())?;
    }
    let commit_context = |transaction| {
        let mut commit = context(transaction);
        commit.capability_snapshot = host_route.then(|| NativeCapabilitySnapshot {
            route: Some(String::from("direct")),
            route_generation: String::from("1"),
            evidence: vec![NativeCapabilityEvidence {
                feature: String::from("cursor"),
                state: String::from("observed"),
                source: String::from("probe"),
                route_generation: String::from("1"),
                recognition: String::from("confirmed"),
                conflict: false,
            }],
        });
        commit
    };
    session
        .commit_with_context_handle(&root_batch(1), commit_context(1))
        .map_err(|error| error.message().to_owned())?;
    if !crate::test_wait::wait_until(|| {
        session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
    }) {
        return Err(String::from("the first commit never settled"));
    }
    // Let the probe chain that follows the settled challenge reach the terminal. Kept as a sleep:
    // the chain writes to the PTY and raises no event this child can wait on.
    std::thread::sleep(std::time::Duration::from_millis(if host_route { 1_000 } else { 500 }));
    let first = session.drain_events_handle(1);
    let unchanged = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit {
            transaction: TransactionId::new(2).map_err(|error| error.to_string())?,
        }],
    )
    .and_then(|batch| batch.encode())
    .map_err(|error| error.to_string())?;
    session
        .commit_with_context_handle(&unchanged, commit_context(2))
        .map_err(|error| error.message().to_owned())?;
    if !crate::test_wait::wait_until(|| {
        session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
    }) {
        return Err(String::from("the second commit never settled"));
    }
    let outcome = match first.and_then(|_| session.drain_events_handle(1)) {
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
