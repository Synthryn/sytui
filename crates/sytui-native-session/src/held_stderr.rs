//! Holds descriptor 2 away from the terminal while an app owns it.
//!
//! The bytes go to a small `awk` process that keeps the newest mebibyte. On an orderly release it
//! hands them back; if this process dies instead (abort, segmentation fault, out of memory, kill),
//! it sees the pipe close and writes them to the terminal itself, so a crash message is not lost.
//!
//! shortcut: a child process that inherited the held descriptor and outlives the release gets
//! `SIGPIPE` on its next write to it; hand such children a descriptor of their own if it matters.

use std::io::{self, Read};
use std::os::fd::OwnedFd;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use crate::lock::lock;

const MARKER: &str = "\u{1}sytui-stderr-released\u{1}";

// `released` is set only by the marker; without it the writer of the pipe died, and the holder is
// all that is left to give the terminal back, `SIGKILL` included. It turns back on what raw mode
// turns off; `stty` from a background group needs `SIGTTOU` ignored. Lines end in CR LF in case
// that fails.
// shortcut: these are the usual line settings, not the user's saved ones, and nothing watches when
// stderr is redirected; save the settings before raw mode if either matters.
const HOLDER: &str = r#"
function keep(text) {
  ring[last++] = text
  size += length(text)
  while (size > limit && first < last - 1) { size -= length(ring[first]); delete ring[first++] }
  if (size > limit) { ring[first] = substr(ring[first], size - limit + 1); size = limit }
}
BEGIN { first = last = 0; limit = 1048576; marker = ENVIRON["SYTUI_HELD_MARKER"] }
(at = index($0, marker)) { if (at > 1) keep(substr($0, 1, at - 1)); released = 1; exit }
{ keep($0 "\n") }
END {
  if (released) { for (n = first; n < last; n++) printf "%s", ring[n] | "cat >&2"; exit }
  system("trap '' TTOU; /bin/stty brkint icrnl ixon opost isig icanon iexten echo <&1 2>/dev/null")
  printf "%s", ENVIRON["SYTUI_HELD_RESTORE"]
  for (n = first; n < last; n++) { gsub(/\n/, "\r\n", ring[n]); printf "%s", ring[n] }
}
"#;

struct Held {
    terminal: OwnedFd,
    holder: Child,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

/// Points descriptor 2 at the holder when it is the same terminal as descriptor 1.
///
/// `restore` is written to the terminal before the held bytes if the process dies while holding.
/// Returns whether descriptor 2 is held.
///
/// # Errors
///
/// Returns the operating-system error when the holder cannot be started or the descriptor moved.
pub fn hold_stderr(restore: String) -> io::Result<bool> {
    let mut held = lock(&HELD);
    if held.is_some() {
        return Ok(true);
    }
    if !stderr_is_output_terminal()? {
        return Ok(false);
    }
    let terminal = rustix::io::fcntl_dupfd_cloexec(rustix::stdio::stderr(), 3)?;
    let mut holder = Command::new("/usr/bin/awk")
        .arg(HOLDER)
        .env("LC_ALL", "C")
        .env("SYTUI_HELD_MARKER", MARKER)
        .env("SYTUI_HELD_RESTORE", restore)
        .stdin(Stdio::piped())
        .stdout(terminal.try_clone()?)
        .stderr(Stdio::piped())
        // Signals sent to the app's process group must not take the held bytes with them.
        .process_group(0)
        .spawn()?;
    let moved = match holder.stdin.take() {
        Some(input) => rustix::stdio::dup2_stderr(&input).map_err(io::Error::from),
        None => Err(io::Error::other("the stderr holder has no input")),
    };
    if let Err(error) = moved {
        drop(holder.kill());
        drop(holder.wait());
        return Err(error);
    }
    *held = Some(Held { terminal, holder });
    Ok(true)
}

/// Gives descriptor 2 back to the terminal and returns what was held, or `None` if nothing was.
///
/// # Errors
///
/// Returns the operating-system error when the descriptor cannot be restored or the holder read.
pub fn release_stderr() -> io::Result<Option<String>> {
    let Some(Held { terminal, mut holder }) = lock(&HELD).take() else {
        return Ok(None);
    };
    // The marker, not end of file, ends the hold: a child process may still share the pipe.
    if write_marker().is_err() {
        drop(holder.kill());
    }
    let restored = rustix::stdio::dup2_stderr(&terminal);
    let mut bytes = Vec::new();
    let read = holder.stderr.take().map(|mut out| out.read_to_end(&mut bytes));
    drop(holder.wait());
    restored?;
    read.transpose()?;
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}

fn write_marker() -> io::Result<()> {
    let line = format!("{MARKER}\n");
    // Shorter than PIPE_BUF, so one write is whole. A full non-blocking pipe drains quickly.
    loop {
        match rustix::io::write(rustix::stdio::stderr(), line.as_bytes()) {
            Ok(_) => return Ok(()),
            Err(rustix::io::Errno::INTR) => {}
            Err(rustix::io::Errno::AGAIN) => std::thread::yield_now(),
            Err(error) => return Err(error.into()),
        }
    }
}

fn stderr_is_output_terminal() -> io::Result<bool> {
    if !rustix::termios::isatty(rustix::stdio::stderr()) {
        return Ok(false);
    }
    let out = rustix::fs::fstat(rustix::stdio::stdout())?;
    Ok(out.st_rdev == rustix::fs::fstat(rustix::stdio::stderr())?.st_rdev)
}
