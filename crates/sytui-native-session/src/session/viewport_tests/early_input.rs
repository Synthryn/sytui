//! Input that waited on the terminal before the session asked its first question.

use super::*;

const CHILD_TEST: &str = "session::viewport_tests::early_input::early_input_child";
/// Typed keys around what another program's questions left behind: a version, a kept 24-bit
/// colour, the cursor challenge's column and device attributes.
const EARLY: &[u8] =
    b"a\x1bP>|kitty(0.49.2)\x1b\\\x1bP1$r0;38:2:1:2:3m\x1b\\b\x1b[2;3R\x1b[?62;4cd";
/// What the terminal itself says once it is asked.
const ANSWER: &[u8] = b"\x1bP>|foot(1.16.2)\x1b\\\x1bP1$r0;38:5:16m\x1b\\\x1b[?62;22c";

#[test]
fn replies_from_before_the_start_answer_nothing_and_early_keys_arrive()
-> Result<(), Box<dyn std::error::Error>> {
    for early in [&b""[..], EARLY] {
        let keys = if early.is_empty() { "" } else { "abd" };
        assert_eq!(
            run_child(early)?.trim(),
            format!("ansi256 foot(1.16.2) 62;22 [{keys}]"),
            "{}",
            String::from_utf8_lossy(early)
        );
    }
    Ok(())
}

fn run_child(early: &[u8]) -> Result<String, Box<dyn std::error::Error>> {
    use super::mouse_mode::open_pty;
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    let (master, slave) = open_pty()?;
    let child_stdout = slave.try_clone()?;
    let mut master = std::fs::File::from(master);
    // Before the app exists, while the terminal is still the shell's.
    master.write_all(early)?;
    let mut command = Command::new(std::env::current_exe()?);
    command.args(["--exact", CHILD_TEST, "--quiet", "--nocapture"]);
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
    let mut child = command
        .env("SYTUI_TEST_EARLY_CHILD", "1")
        .env("SYTUI_TEST_REAL_CLOCK", "1")
        .env("TERM", "xterm-256color")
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
            if master.write_all(ANSWER).is_err() {
                break;
            }
        }
    });
    let mut stderr_text = String::new();
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let status = wait_for_pty_child(&mut child, &receiver, &mut stderr_text)?;
    drop(sender);
    let reported = stderr_reader.join().map_err(|_| "PTY stderr reader panicked")??;
    responder.join().map_err(|_| "PTY responder panicked")?;
    assert!(status.success(), "PTY child {status:?} failed: {reported}");
    Ok(reported)
}

#[test]
fn early_input_child() {
    if crate::config::test_variable("SYTUI_TEST_EARLY_CHILD").is_some() {
        eprintln!("{}", settled_start().expect("a settled start"));
    }
}

/// Colour depth, version and device attributes once the terminal has answered, and the text the
/// host was given.
fn settled_start() -> Result<String, String> {
    use rustix::event::{PollFd, PollFlags, poll};

    let message = |error: crate::BindingError| error.message().to_owned();
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(64));
    let input = Arc::clone(&session);
    std::thread::spawn(move || {
        let mut chunk = [0_u8; 256];
        let stdin = rustix::stdio::stdin();
        while poll(&mut [PollFd::new(&stdin, PollFlags::IN)], None).is_ok() {
            match rustix::io::read(stdin, &mut chunk) {
                Ok(count @ 1..) if input.feed_input_handle(&chunk[..count]).is_ok() => {}
                Err(rustix::io::Errno::AGAIN) => {}
                _ => break,
            }
        }
    });
    let mut seen = None;
    let settled = crate::test_wait::wait_until(|| {
        seen = session.terminal_observation_handle().ok().flatten();
        seen.as_ref().is_some_and(|start| start.device_attributes.is_some())
    });
    let start = seen.filter(|_| settled).ok_or("the terminal's answer was never published")?;
    let text = session
        .drain_input_events_with_provenance_handle(64)
        .map_err(message)?
        .events
        .into_iter()
        .filter_map(|event| event.text)
        .collect::<String>();
    Ok(format!(
        "{} {} {} [{text}]",
        start.color_depth.unwrap_or_default(),
        start.terminal_version.unwrap_or_default(),
        start.device_attributes.unwrap_or_default(),
    ))
}
