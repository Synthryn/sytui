//! The colour depth a real terminal ends up with after the 24-bit read-back.

use super::*;

const CHILD_TEST: &str = "session::viewport_tests::color_read_back::color_read_back_child";
const COLOR_QUERY: &[u8] = b"\x1b[38;2;1;2;3m\x1bP$qm\x1b\\\x1b[m";
const KEPT: &[u8] = b"\x1bP1$r0;38:2:1:2:3m\x1b\\";
const ROUNDED: &[u8] = b"\x1bP1$r0;38:5:16m\x1b\\";

#[test]
fn a_kept_24_bit_colour_raises_the_depth_unless_the_terminal_misreads_the_question()
-> Result<(), Box<dyn std::error::Error>> {
    for (answer, variable, asked, depth) in [
        (KEPT, None, true, "truecolor"),
        (ROUNDED, None, true, "ansi256"),
        (&b""[..], None, true, "ansi256"),
        (KEPT, Some(("NO_COLOR", "1")), true, "truecolor"),
        (KEPT, Some(("STY", "1.pts-0.host")), false, "ansi256"),
        (KEPT, Some(("TERM_PROGRAM", "Apple_Terminal")), false, "ansi256"),
    ] {
        let (written, reported) = run_child(answer, variable)?;
        let case = format!("{} {variable:?}", String::from_utf8_lossy(answer));
        assert_eq!(find_bytes(&written, COLOR_QUERY).is_some(), asked, "{case}");
        assert!(reported.contains(&format!("DEPTH:{depth}\n")), "{case}: {reported}");
    }
    Ok(())
}

fn run_child(
    answer: &'static [u8],
    variable: Option<(&str, &str)>,
) -> Result<(Vec<u8>, String), Box<dyn std::error::Error>> {
    use super::mouse_mode::open_pty;
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    let (master, slave) = open_pty()?;
    let child_stdout = slave.try_clone()?;
    let mut master = std::fs::File::from(master);
    let mut command = Command::new(std::env::current_exe()?);
    command.args(["--exact", CHILD_TEST, "--quiet"]);
    for name in [
        "TMUX",
        "ZELLIJ",
        "STY",
        "REX_BLOCK",
        "REX_SESSION",
        "REX_SERVER",
        "SYTUI_GRAPHICS",
        "SSH_CONNECTION",
        "SSH_CLIENT",
        "SSH_TTY",
        "MOSH_CONNECTION",
        "NO_COLOR",
        "COLORTERM",
        "TERM_PROGRAM",
    ] {
        command.env_remove(name);
    }
    command
        .env("SYTUI_TEST_COLOR_CHILD", "1")
        .env("SYTUI_TEST_REAL_CLOCK", "1")
        .env("TERM", "xterm-256color")
        .envs(variable);
    let mut child = command
        .stdin(Stdio::from(slave))
        .stdout(Stdio::from(child_stdout))
        .stderr(Stdio::piped())
        .spawn()?;
    drop(command);
    let mut child_stderr = child.stderr.take().ok_or("PTY child stderr was not captured")?;
    let stderr_reader = std::thread::spawn(move || {
        let mut text = String::new();
        child_stderr.read_to_string(&mut text).map(|_| text)
    });
    let responder = std::thread::spawn(move || {
        let mut seen = Vec::new();
        let mut answered = false;
        let mut chunk = [0_u8; 4096];
        while let Ok(count) = master.read(&mut chunk) {
            if count == 0 {
                break;
            }
            seen.extend_from_slice(&chunk[..count]);
            if answered || find_bytes(&seen, b"\x1b[c").is_none() {
                continue;
            }
            answered = true;
            // A terminal answers in order, and only what it was asked.
            let color = if find_bytes(&seen, COLOR_QUERY).is_some() { answer } else { b"" };
            if master.write_all(&[color, b"\x1b[?62;22c"].concat()).is_err() {
                break;
            }
        }
        seen
    });
    let mut stderr_text = String::new();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let status = wait_for_pty_child(&mut child, &receiver, &mut stderr_text)?;
    drop(sender);
    let reported = stderr_reader.join().map_err(|_| "PTY stderr reader panicked")??;
    let written = responder.join().map_err(|_| "PTY responder panicked")?;
    assert!(status.success(), "PTY child {status:?} failed: {reported}");
    Ok((written, reported))
}

#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest observes its intentionally exiting PTY."
)]
fn color_read_back_child() {
    if crate::config::test_variable("SYTUI_TEST_COLOR_CHILD").is_none() {
        return;
    }
    let (code, message) = match settled_depth() {
        Ok(depth) => (0, format!("DEPTH:{depth}\n")),
        Err(error) => (1, format!("COLOR_CHILD_ERROR: {error}\n")),
    };
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the parent asserts on this line; a failed write has no recovery path"
    )]
    let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
    std::process::exit(code);
}

/// The depth published once the terminal has answered the device attributes query that closes
/// the read-back.
#[expect(
    clippy::disallowed_methods,
    reason = "The PTY child polls its nonblocking terminal for real OS input."
)]
fn settled_depth() -> Result<String, String> {
    use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};
    use std::io::Read;

    let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
    raw.make_raw();
    tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
        .map_err(|error| error.to_string())?;
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(8));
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
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    // Kept as a sleep: nonblocking stdin has no readiness signal in this child
                    // process, and the loop ends when the parent closes the terminal.
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(_) => break,
            }
        }
    });
    session
        .commit_with_context_handle(&root_batch(1), context(1))
        .map_err(|error| error.message().to_owned())?;
    let mut depth = None;
    let settled = crate::test_wait::wait_until(|| {
        let Ok(Some(observation)) = session.terminal_observation_handle() else {
            return false;
        };
        if observation.device_attributes.is_none() {
            return false;
        }
        depth = observation.color_depth;
        true
    });
    if !settled {
        return Err(String::from("the device attributes answer was never published"));
    }
    depth.ok_or_else(|| String::from("a physical terminal reported no colour depth"))
}
