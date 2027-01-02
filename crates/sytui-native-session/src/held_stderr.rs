//! Holds descriptor 2 away from the terminal while an app owns it, and watches for its death.
//!
//! The bytes go to an unlinked temporary file, so any number of child processes can share the
//! descriptor and none is hurt when the hold ends. A small shell process waits for this process to
//! die: it reads a pipe whose other end only this process has. If that closes without an orderly
//! release (abort, segmentation fault, out of memory, kill), it gives the terminal back and prints
//! the newest held bytes, so a crash message is not lost. When standard error goes elsewhere it
//! stays there, and the process only gives the terminal back.
//!
//! A terminal that stopped reading takes no restore bytes from a process that has to end. The watch
//! then stays on past the release, and the shell process writes them once the terminal reads again.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread::{Builder, JoinHandle};
use std::time::Duration;

use crate::lock::lock;

/// The newest held bytes that are printed.
const LIMIT: u64 = 1_048_576;
/// The file is cut back to `LIMIT` once it is longer than this.
const FILE_LIMIT: u64 = 8 * LIMIT;
const TRIM_INTERVAL: Duration = Duration::from_secs(2);

// Each line it reads replaces what this process has changed on the terminal since the last one; one
// cut short by the death does not count. The restore bytes go out first: the shell may already be
// drawing its next prompt. Then, at once, the line mode, and last the held bytes, their lines
// ending in CR LF in case the mode stays.
//
// The line mode is touched only where no shell's line editor can be waiting for input: the app
// shared its process group with its parent (a script or a package runner, not a job-control shell's
// own job) and that group still has the terminal. It is looked at without waiting, so that an app
// the script starts again has not yet taken the terminal over. A job-control shell owns the modes
// of its prompt, and zsh's runs with `isig` off, like raw mode. What raw mode turns off comes back,
// if the terminal still has no `isig`. `stty` from a background group needs `SIGTTOU` ignored.
// shortcut: these are the usual line settings, not the user's saved ones; save the settings before
// raw mode if that matters.
// A line `later` asks for the restore of a process that ends on a terminal that takes nothing. The
// write waits for as long as that lasts, in a process of its own, and CAN goes first so that a
// sequence cut short does not take the bytes that follow. The line mode is the app's to restore,
// and the held bytes were reported. The wait ends when the terminal is gone, or when the group in
// front is neither the app's nor one of those it was started from: a program started since must not
// be written into. `SIGTTOU` is ignored, so a shell that is in front again does not stop the write.
// shortcut: `dash -i` does not put back the modes of its own killed job, and nothing here does;
// tell it from shells with a line editor if that matters.
const WATCHER: &str = r#"
while IFS= read -r line; do
  case $line in
    later) HELD_LATER=1 ;;
    *) HELD_CHANGES=$line ;;
  esac
done
trap '' TTOU
# Sets the parent, group and the terminal's foreground group of process $1. Linux reads them from
# the kernel: BusyBox `ps` has no such columns.
look() {
  parent= group= foreground=
  if [ -r "/proc/$1/stat" ]; then
    read -r stat <"/proc/$1/stat"
    # After the name in parentheses: state, parent, group, session, terminal, foreground group.
    set -- ${stat##*') '}
    parent=$2 group=$3 foreground=$6
  else
    set -- $(ps -o ppid= -o pgid= -o tpgid= -p "$1")
    parent=$1 group=$2 foreground=$3
  fi
}
if [ -n "$HELD_LATER" ]; then
  owners=" $HELD_OWN "
  process=$HELD_PARENT
  while [ "${process:-0}" -gt 1 ]; do
    look "$process"
    owners="$owners$group "
    process=$parent
  done
  (
    until printf '\030%s%s' "$HELD_RESTORE" "$HELD_CHANGES"; do
      [ -t 1 ] || exit
      sleep 1
    done
  ) &
  writer=$!
  while kill -0 "$writer"; do
    look $$
    case "$owners" in
      *" $foreground "*) sleep 1 ;;
      *) kill "$writer"; break ;;
    esac
  done 2>/dev/null
  exit
fi
printf '%s%s' "$HELD_RESTORE" "$HELD_CHANGES"
# The pipe is done with. `stty` asks its standard input, and inside `$(…)` standard output is no
# longer the terminal.
exec <&1
if [ -n "$HELD_GROUP" ]; then
  look $$
  if [ "$foreground" = "$HELD_GROUP" ]; then
    case "$(stty -a)" in
      *-isig*) stty brkint icrnl ixon opost isig icanon iexten echo ;;
    esac
  fi
fi
tail -c "$HELD_LIMIT" <&2 2>/dev/null | sed "s/\$/$(printf '\r')/"
"#;

struct Held {
    watcher: Child,
    /// Whether the session draws on the terminal, so that what it changes there is to be undone.
    draws: bool,
    /// `None` when standard error goes elsewhere, so nothing was moved.
    stderr: Option<Moved>,
}

struct Moved {
    terminal: OwnedFd,
    file: File,
    trimmer: JoinHandle<()>,
    /// Dropping it ends the trimmer.
    holding: Sender<()>,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

/// A watcher still waiting for the terminal to take the restore bytes after a release.
static PENDING: Mutex<Option<Child>> = Mutex::new(None);

/// The controls that undo what is changed on the terminal. Locked before `HELD`.
static CHANGES: Mutex<Changes> = Mutex::new(Changes {
    session: Note { now: String::new(), last: String::new() },
    progress: Note { now: String::new(), last: String::new() },
});

struct Changes {
    /// For what the session changed.
    session: Note,
    /// For the progress shown on the terminal's tab.
    progress: Note,
}

struct Note {
    now: String,
    /// The newest one that was not empty: the empty note that follows a restore says nothing of
    /// whether its bytes arrived, so a later restore writes these again.
    last: String,
}

impl Note {
    fn replace(&mut self, bytes: String) {
        if !bytes.is_empty() {
            self.last.clone_from(&bytes);
        }
        self.now = bytes;
    }
}

/// Has `bytes`, which are controls without a line feed, written after the restore bytes should the
/// process die, in place of the ones given before.
pub(crate) fn note_changes(bytes: &[u8]) {
    let mut changes = lock(&CHANGES);
    changes.session.replace(String::from_utf8_lossy(bytes).into_owned());
    tell_watcher(&changes);
}

/// Has `remove`, as [`note_changes`] has its bytes, take shown progress away; empty for none shown.
pub fn note_progress(remove: String) {
    let mut changes = lock(&CHANGES);
    changes.progress.replace(remove);
    tell_watcher(&changes);
}

/// The controls that undo what the session has changed on the terminal and not put back.
#[must_use]
pub fn session_changes() -> String {
    lock(&CHANGES).session.now.clone()
}

fn tell_watcher(Changes { session, progress }: &Changes) {
    let mut held = lock(&HELD);
    let drawing = held.as_mut().filter(|held| held.draws);
    if let Some(pipe) = drawing.and_then(|held| held.watcher.stdin.as_mut()) {
        // A watcher that is gone writes nothing either way.
        drop(pipe.write_all(format!("{}{}\n", session.now, progress.now).as_bytes()));
    }
}

/// Watches for the process dying while its standard output is a terminal, and points descriptor 2
/// at a file when it is that same terminal.
///
/// `restore` is written to the terminal if the process dies while watched, before any held bytes.
/// Without `draws` it only watches: the session's own output goes nowhere.
/// Returns whether descriptor 2 is held.
///
/// # Errors
///
/// Returns the operating-system error when the file or the watcher cannot be started or the
/// descriptor moved.
pub fn hold_stderr(restore: String, draws: bool) -> io::Result<bool> {
    let noted = lock(&CHANGES);
    let mut held = lock(&HELD);
    if let Some(held) = held.as_ref() {
        return Ok(held.stderr.is_some());
    }
    // The app draws again: an older restore must not reach it.
    if let Some(mut watcher) = lock(&PENDING).take() {
        stop(&mut watcher);
    }
    if !rustix::termios::isatty(rustix::stdio::stdout()) {
        return Ok(false);
    }
    let terminal = rustix::io::fcntl_dupfd_cloexec(rustix::stdio::stdout(), 3)?;
    let changes =
        if draws { format!("{}{}", noted.session.now, noted.progress.now) } else { String::new() };
    if !draws || !stderr_is_output_terminal()? {
        let watcher = watch(restore, &changes, terminal, Stdio::null())?;
        *held = Some(Held { watcher, draws, stderr: None });
        return Ok(false);
    }
    let (file, reader) = unlinked_file()?;
    let growing = file.try_clone()?;
    let (holding, released) = mpsc::channel();
    let trimmer = Builder::new().name("sytui-held-stderr".to_owned()).spawn(move || {
        while released.recv_timeout(TRIM_INTERVAL) == Err(RecvTimeoutError::Timeout) {
            // A file that cannot be cut keeps growing; there is nowhere to report it.
            drop(trim(&growing));
        }
    })?;
    let mut watcher = watch(restore, &changes, terminal.try_clone()?, reader.into())?;
    if let Err(error) = rustix::stdio::dup2_stderr(&file) {
        stop(&mut watcher);
        return Err(error.into());
    }
    *held = Some(Held { watcher, draws, stderr: Some(Moved { terminal, file, trimmer, holding }) });
    Ok(true)
}

/// The shell process that gives `terminal` back once this process's end of its pipe closes.
fn watch(restore: String, changes: &str, terminal: OwnedFd, held: Stdio) -> io::Result<Child> {
    Command::new("/bin/sh")
        .args(["-c", WATCHER])
        .env("PATH", "/usr/bin:/bin")
        .env("LC_ALL", "C")
        .env("HELD_LIMIT", LIMIT.to_string())
        .env("HELD_RESTORE", restore)
        .env("HELD_CHANGES", changes)
        .env("HELD_GROUP", group_shared_with_parent())
        .env("HELD_OWN", rustix::process::getpgrp().as_raw_nonzero().to_string())
        .env("HELD_PARENT", std::os::unix::process::parent_id().to_string())
        .stdin(Stdio::piped())
        .stdout(terminal)
        .stderr(held)
        // Signals sent to the app's process group must not take the held bytes with them.
        .process_group(0)
        .spawn()
}

/// This process's group when its parent is in it too, else nothing: a group of its own is a job
/// that a shell puts in the foreground and takes the terminal back from.
fn group_shared_with_parent() -> String {
    let own = rustix::process::getpgrp();
    let parent = rustix::process::getppid();
    match parent.and_then(|parent| rustix::process::getpgid(Some(parent)).ok()) {
        Some(group) if group == own => own.as_raw_nonzero().to_string(),
        _ => String::new(),
    }
}

/// Killed before its pipe closes, so that it never takes an orderly release for a crash.
fn stop(watcher: &mut Child) {
    drop(watcher.kill());
    drop(watcher.wait());
}

/// Leaves the watcher to write the restore bytes, and after them `changes`, once the terminal
/// takes them.
fn leave_to_restore(mut watcher: Child, changes: &str) {
    if let Some(mut pipe) = watcher.stdin.take() {
        // Closed after the lines, which start the write. A watcher that is gone writes nothing.
        drop(pipe.write_all(format!("{changes}\nlater\n").as_bytes()));
    }
    *lock(&PENDING) = Some(watcher);
}

/// Ends the watch, gives descriptor 2 back and returns what was held, or `None` if nothing was.
///
/// With `unrestored` true, or when the terminal took not all that was written to it, the watcher
/// stays and writes the restore bytes once the terminal reads again. With `None` the terminal is
/// lent to another program, and nothing is to be written into it later.
///
/// # Errors
///
/// Returns the operating-system error when the descriptor cannot be restored or the file read.
pub fn release_stderr(unrestored: Option<bool>) -> io::Result<Option<String>> {
    let noted = lock(&CHANGES);
    let Some(Held { watcher, draws, stderr }) = lock(&HELD).take() else {
        return Ok(None);
    };
    // Asked at every release, so that what was dropped before it is not counted at the next.
    let refused = sytui_terminal::output_refused_bytes();
    let changes = if draws {
        format!("{}{}", noted.session.last, noted.progress.last)
    } else {
        String::new()
    };
    let end = |mut watcher: Child| {
        if unrestored.is_some_and(|unrestored| unrestored || refused) {
            leave_to_restore(watcher, &changes);
        } else {
            stop(&mut watcher);
        }
    };
    let Some(Moved { terminal, file, trimmer, holding }) = stderr else {
        end(watcher);
        return Ok(None);
    };
    let restored = rustix::stdio::dup2_stderr(&terminal);
    end(watcher);
    drop(holding);
    drop(trimmer.join());
    restored?;
    Ok(Some(String::from_utf8_lossy(&newest(&file)?).into_owned()))
}

/// A file only its open descriptors reach: one that appends, and one that reads from the start.
fn unlinked_file() -> io::Result<(File, File)> {
    let mut attempt = 0_u32;
    loop {
        let name = format!("sytui-stderr-{}-{attempt}", std::process::id());
        let path = std::env::temp_dir().join(name);
        match OpenOptions::new().read(true).append(true).create_new(true).mode(0o600).open(&path) {
            Ok(file) => {
                let reader = File::open(&path);
                std::fs::remove_file(&path)?;
                return Ok((file, reader?));
            }
            // Left by a process that died before it could unlink its file.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists && attempt < 100 => {
                attempt += 1;
            }
            Err(error) => return Err(error),
        }
    }
}

fn newest(mut file: &File) -> io::Result<Vec<u8>> {
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(LIMIT)))?;
    let mut bytes = Vec::new();
    file.take(LIMIT).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Bytes written by another process while this runs can be lost with the old ones.
fn trim(mut file: &File) -> io::Result<()> {
    if file.metadata()?.len() <= FILE_LIMIT {
        return Ok(());
    }
    let bytes = newest(file)?;
    file.set_len(0)?;
    file.write_all(&bytes)
}

fn stderr_is_output_terminal() -> io::Result<bool> {
    if !rustix::termios::isatty(rustix::stdio::stderr()) {
        return Ok(false);
    }
    let out = rustix::fs::fstat(rustix::stdio::stdout())?;
    Ok(out.st_rdev == rustix::fs::fstat(rustix::stdio::stderr())?.st_rdev)
}

#[cfg(test)]
mod tests {
    use super::{FILE_LIMIT, LIMIT, newest, trim, unlinked_file};
    use std::io::Write;

    #[test]
    fn a_long_hold_is_cut_to_its_newest_bytes_and_goes_on() {
        let (mut file, _reader) = unlinked_file().expect("file");
        let long = usize::try_from(FILE_LIMIT).expect("size");
        file.write_all(&vec![b'a'; long]).expect("old bytes");
        file.write_all(b"new").expect("new bytes");
        trim(&file).expect("trim");
        assert_eq!(file.metadata().expect("metadata").len(), LIMIT);
        file.write_all(b"er").expect("later bytes");
        let kept = newest(&file).expect("newest");
        assert_eq!(kept.len(), usize::try_from(LIMIT).expect("size"));
        assert!(kept.ends_with(b"aanewer"));
    }
}
