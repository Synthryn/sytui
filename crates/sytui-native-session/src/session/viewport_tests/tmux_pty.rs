#[cfg(any(target_os = "macos", target_os = "linux"))]
use super::*;

/// Behind tmux with the Kitty opt-in the route sends no probe, wraps every
/// Kitty command in tmux passthrough and shows images through Unicode placeholders.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn tmux_opt_in_emits_wrapped_placeholder_graphics_without_probes()
-> Result<(), Box<dyn std::error::Error>> {
    let output = run_tmux_opt_in_child(None, TMUX)?;
    let master = &output.master;
    assert!(output.stderr.contains("TMUX_COMMIT:ok"), "{}", output.stderr);
    assert!(
        find_bytes(master, b"\x1bPtmux;").is_some(),
        "no passthrough envelope: {:?}",
        String::from_utf8_lossy(master)
    );
    let first_cell = find_bytes(master, "\u{10EEEE}".as_bytes()).ok_or("no placeholder cells")?;
    // The placeholder replaces a cell of the scene, so it repeats that cell's colour.
    let before = &master[first_cell.saturating_sub(24)..first_cell];
    assert!(
        find_bytes(before, b"\x1b[48;").is_some(),
        "placeholder written without the scene background: {:?}",
        String::from_utf8_lossy(before)
    );
    assert!(find_bytes(master, b"U=1").is_some(), "no virtual placement");
    for probe in [&b"\x1b[6n"[..], b"\x1b[14t", b"\x1b[16t", b"a=q"] {
        assert!(find_bytes(master, probe).is_none(), "probe sent: {probe:?}");
    }
    let mut from = 0;
    while let Some(offset) = find_bytes(&master[from..], b"\x1b_G") {
        let at = from + offset;
        assert!(at > 0 && master[at - 1] == 0x1b, "unwrapped Kitty command at {at}");
        from = at + 1;
    }
    Ok(())
}

/// The opt-in cannot know the terminal around tmux. One that shows no placeholders gets cells, and
/// no question is sent through tmux, whose reply another pane would receive.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn tmux_opt_in_draws_cells_around_a_terminal_without_pictures()
-> Result<(), Box<dyn std::error::Error>> {
    for (terminal, pictures) in [("XTerm(390)", false), ("", false), ("kitty(0.49.0)", true)] {
        let output = run_tmux_opt_in_child(Some(terminal), TMUX)?;
        // Cells need the host's word that the cursor can be placed, which this child never gives.
        let drawn = output.stderr.contains("TMUX_COMMIT:ok");
        assert_eq!(drawn, pictures, "{terminal:?}: {}", output.stderr);
        for graphics in ["\x1bPtmux;", "\u{10EEEE}"] {
            let found = find_bytes(&output.master, graphics.as_bytes()).is_some();
            assert_eq!(found, pictures, "{terminal:?}: {graphics:?}");
        }
        assert!(find_bytes(&output.master, b"a=q").is_none(), "{terminal:?} was asked");
    }
    Ok(())
}

/// A window opened from a tmux shell inherits `TMUX`: its terminal is asked for pictures itself, and
/// nothing meant for tmux reaches it.
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn a_terminal_that_only_inherited_tmux_is_asked_itself_and_gets_no_passthrough()
-> Result<(), Box<dyn std::error::Error>> {
    let output = run_tmux_opt_in_child(None, XTERM)?;
    assert!(output.stderr.contains("TMUX_COMMIT:ok"), "{}", output.stderr);
    let master = String::from_utf8_lossy(&output.master);
    assert!(!master.contains("\x1bPtmux;") && !master.contains('\u{10EEEE}'), "{master:?}");
    assert!(master.contains("a=q"), "the terminal was not asked: {master:?}");
    Ok(())
}

/// Questions of the session and what a terminal answers.
#[cfg(any(target_os = "macos", target_os = "linux"))]
type Answers = &'static [(&'static str, &'static str)];
#[cfg(any(target_os = "macos", target_os = "linux"))]
const TMUX: Answers = &[("\x1b[>q", "\x1bP>|tmux 3.8a\x1b\\"), ("\x1b[c", "\x1b[?1;2;4c")];
/// Answers everything but the graphics question.
#[cfg(any(target_os = "macos", target_os = "linux"))]
const XTERM: Answers = &[
    ("\x1b[>q", "\x1bP>|XTerm(390)\x1b\\"),
    ("\x1b[c", "\x1b[?64;22c"),
    ("\x1b[?2026$p", "\x1b[?2026;2$y"),
    ("\x1b[6n", "\x1b[3;4R"),
    ("\x1b[14t", "\x1b[4;384;640t"),
    ("\x1b[16t", "\x1b[6;16;8t"),
];

/// A directory holding a `tmux` that shows this pane on one client, attached a minute ago.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn tmux_showing_the_pane_on(terminal: &str) -> Result<TestDirectory, std::io::Error> {
    use std::os::unix::fs::PermissionsExt;

    let name = format!("sytui-tmux-{}-{}", std::process::id(), terminal.len());
    let directory = TestDirectory(std::env::temp_dir().join(name));
    std::fs::create_dir(&directory.0)?;
    let command = directory.0.join("tmux");
    std::fs::write(
        &command,
        format!(
            "#!/bin/sh\necho '1798574060 3.8a all'\n\
             echo '0 RGB,title /dev/ttys1 1798574000 xterm-256color {terminal}'\n"
        ),
    )?;
    std::fs::set_permissions(&command, std::fs::Permissions::from_mode(0o755))?;
    Ok(directory)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
struct TestDirectory(std::path::PathBuf);

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Drop for TestDirectory {
    fn drop(&mut self) {
        drop(std::fs::remove_dir_all(&self.0));
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn run_tmux_opt_in_child(
    terminal: Option<&str>,
    answers: Answers,
) -> Result<CursorChallengeRun, Box<dyn std::error::Error>> {
    use super::mouse_mode::open_pty;
    use rustix::termios::{Winsize, tcsetwinsize};
    use std::io::Read;
    use std::process::{Command, Stdio};

    const CHILD_TEST: &str = "session::viewport_tests::tmux_pty::tmux_opt_in_child";

    let (master, slave) = open_pty()?;
    tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 640, ws_ypixel: 384 })?;
    let child_stdout = slave.try_clone()?;
    let master_file = std::fs::File::from(master);

    let tmux = terminal.map(tmux_showing_the_pane_on).transpose()?;
    let mut child = Command::new(std::env::current_exe()?)
        .args(["--exact", CHILD_TEST, "--quiet"])
        .envs(tmux.as_ref().map(|directory| ("PATH", &directory.0)))
        .env("SYTUI_TEST_TMUX_CHILD", "1")
        .env("SYTUI_TEST_REAL_CLOCK", "1")
        .env("TERM", "xterm-256color")
        .env("TMUX", "/tmp/tmux-test/default,1,0")
        .env("SYTUI_GRAPHICS", "kitty")
        .env_remove("SYTUI_RENDERER")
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
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let drain = std::thread::spawn(move || drain_pty_answering(master_file, &receiver, answers));
    let mut stderr_text = String::new();
    let (_unused, status_receiver) = std::sync::mpsc::sync_channel(1);
    let status = wait_for_pty_child(&mut child, &status_receiver, &mut stderr_text)?;
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the receiver may already be gone; its side owns the outcome"
    )]
    let _ = sender.send(());
    let stderr = stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
    let master = drain.join().map_err(|_| "PTY drain panicked")??;
    assert!(status.success(), "PTY child {status:?} failed: {stderr}");
    Ok(CursorChallengeRun { master, stderr })
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
#[expect(
    clippy::exit,
    reason = "The child exits before libtest observes its intentionally exiting PTY."
)]
pub(super) fn tmux_opt_in_child() {
    if crate::config::test_variable("SYTUI_TEST_TMUX_CHILD").is_none() {
        return;
    }
    let code = match run_tmux_opt_in_child_body() {
        Ok(()) => 0,
        Err(error) => {
            let message = format!("TMUX_CHILD_ERROR: {error}\n");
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
    reason = "The PTY child gives the native worker real time to write its frame."
)]
pub(super) fn run_tmux_opt_in_child_body() -> Result<(), String> {
    use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};

    let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
    raw.make_raw();
    tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
        .map_err(|error| error.to_string())?;
    let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(8));
    super::cursor_challenge::feed_terminal_input(&session);
    // A shadowed, translucent box has no cell form: it lowers to a Kitty image.
    let shadow = sytui_protocol::StyleShadowValue::new(
        0,
        0,
        1,
        0,
        sytui_protocol::StylePaintColor::Ansi16(0),
    )
    .map_err(|error| error.to_string())?;
    let style =
        |name: &str, value| Mutation::SetStyle { handle: handle(1), name: text(name), value };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            style("width", PropertyValue::Integer(10)),
            style("height", PropertyValue::Integer(2)),
            style("background", PropertyValue::Text(text("blue"))),
            style("shadow", PropertyValue::Shadow(Some(shadow))),
            style("opacity", PropertyValue::Integer(128)),
            Mutation::Commit {
                transaction: TransactionId::new(1).map_err(|error| error.to_string())?,
            },
        ],
    )
    .map_err(|error| error.to_string())?
    .encode()
    .map_err(|error| error.to_string())?;
    session
        .commit_with_context_handle(
            &batch,
            NativeCommitContext { columns: 80, rows: 24, ..context(1) },
        )
        .map_err(|error| error.message().to_owned())?;
    if !crate::test_wait::wait_until(|| {
        session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
    }) {
        return Err(String::from("the first commit never settled"));
    }
    // Kept as a sleep: the frame goes to the PTY and raises no event this child can wait on.
    std::thread::sleep(std::time::Duration::from_millis(300));
    let outcome = match session.drain_events_handle(1) {
        Ok(_) => String::from("ok"),
        Err(error) => format!("err {}", error.message()),
    };
    let message = format!("TMUX_COMMIT:{outcome}\n");
    #[expect(
        clippy::let_underscore_must_use,
        reason = "test diagnostic on stderr; a failed write has no recovery path"
    )]
    let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn drain_pty_until_stopped(
    master: std::fs::File,
    stop: &std::sync::mpsc::Receiver<()>,
) -> Result<Vec<u8>, std::io::Error> {
    drain_pty_answering(master, stop, &[])
}

/// Collects the output, and answers each question in it in turn.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn drain_pty_answering(
    mut master: std::fs::File,
    stop: &std::sync::mpsc::Receiver<()>,
    answers: Answers,
) -> Result<Vec<u8>, std::io::Error> {
    use std::io::{Read, Write};
    use std::time::Duration;

    let mut output = Vec::new();
    let mut read = 0;
    let mut chunk = [0; 16 * 1024];
    let mut stopping = false;
    loop {
        if !stopping {
            stopping = match stop.try_recv() {
                Ok(()) | Err(std::sync::mpsc::TryRecvError::Disconnected) => true,
                Err(std::sync::mpsc::TryRecvError::Empty) => false,
            };
        }
        match master.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                output.extend_from_slice(&chunk[..count]);
                while let Some((at, (question, answer))) = answers
                    .iter()
                    .filter_map(|pair| {
                        Some((find_bytes(&output[read..], pair.0.as_bytes())?, pair))
                    })
                    .min_by_key(|(at, _)| *at)
                {
                    read += at + question.len();
                    master.write_all(answer.as_bytes())?;
                }
                if output.len() > 16 * 1024 * 1024 {
                    return Err(std::io::Error::other("PTY output exceeded the test bound"));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if stopping {
                    break;
                }
                match stop.recv_timeout(Duration::from_millis(10)) {
                    Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                        stopping = true;
                    }
                    Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                }
            }
            Err(error) if error.raw_os_error() == Some(5) => break,
            Err(error) => return Err(error),
        }
    }
    Ok(output)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) struct TestSocketPath(pub(super) std::path::PathBuf);

#[cfg(any(target_os = "macos", target_os = "linux"))]
impl Drop for TestSocketPath {
    fn drop(&mut self) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn bind_test_control_socket()
-> Result<(std::os::unix::net::UnixListener, std::path::PathBuf), std::io::Error> {
    use std::os::unix::net::UnixListener;
    use std::sync::atomic::AtomicU64;

    static NEXT_SOCKET: AtomicU64 = AtomicU64::new(1);
    for _ in 0..16 {
        let serial = NEXT_SOCKET.fetch_add(1, Ordering::Relaxed);
        let path = std::path::PathBuf::from(format!(
            "/tmp/sytui-native-mouse-{}-{serial}.sock",
            std::process::id()
        ));
        match UnixListener::bind(&path) {
            Ok(listener) => {
                listener.set_nonblocking(true)?;
                return Ok((listener, path));
            }
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {}
            Err(error) => return Err(error),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AddrInUse,
        "could not allocate a unique test control socket",
    ))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(
    clippy::disallowed_methods,
    reason = "The bounded socket handshake uses a real deadline for child liveness."
)]
pub(super) fn accept_test_control_socket(
    listener: &std::os::unix::net::UnixListener,
) -> Result<std::os::unix::net::UnixStream, std::io::Error> {
    use std::time::{Duration, Instant};

    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        match listener.accept() {
            Ok((stream, _)) => return Ok(stream),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::TimedOut,
                        "PTY child did not connect to parent control socket",
                    ));
                }
                std::thread::yield_now();
            }
            Err(error) => return Err(error),
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn read_available_pty_output(
    master: &mut std::fs::File,
) -> Result<Vec<u8>, std::io::Error> {
    use std::io::Read;

    let mut output = Vec::new();
    let mut chunk = [0; 16 * 1024];
    loop {
        match master.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                output.extend_from_slice(&chunk[..count]);
                if output.len() > 16 * 1024 * 1024 {
                    return Err(std::io::Error::other("PTY output exceeded the test bound"));
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(error) if error.raw_os_error() == Some(5) => break,
            Err(error) => return Err(error),
        }
    }
    Ok(output)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[expect(
    clippy::disallowed_methods,
    reason = "The parent test kills a hung child after a bounded timeout."
)]
pub(super) fn wait_for_pty_child(
    child: &mut std::process::Child,
    stderr: &std::sync::mpsc::Receiver<String>,
    stderr_text: &mut String,
) -> Result<std::process::ExitStatus, std::io::Error> {
    use std::time::{Duration, Instant};

    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if started.elapsed() >= crate::test_wait::WORKER_WAIT {
            for line in stderr.try_iter() {
                stderr_text.push_str(&line);
            }
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = child.kill();
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("PTY child did not close with bounded physical output: {stderr_text}"),
            ));
        }
        // Kept as a sleep: `Child` has no timed wait, so the deadline is polled with `try_wait`.
        std::thread::sleep(Duration::from_millis(10));
    }
}
