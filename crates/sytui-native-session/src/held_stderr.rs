//! Holds descriptor 2 away from the terminal while an app owns it.
//!
//! The bytes go to an unlinked temporary file, so any number of child processes can share the
//! descriptor and none is hurt when the hold ends. A small shell process waits for this process to
//! die: it reads a pipe whose other end only this process has. If that closes without an orderly
//! release (abort, segmentation fault, out of memory, kill), it gives the terminal back and prints
//! the newest held bytes, so a crash message is not lost.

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

// It turns back on what raw mode turns off; `stty` from a background group needs `SIGTTOU`
// ignored. Lines end in CR LF in case that fails.
// shortcut: these are the usual line settings, not the user's saved ones, and nothing watches when
// stderr is redirected; save the settings before raw mode if either matters.
const WATCHER: &str = r#"
read -r _
trap '' TTOU
stty brkint icrnl ixon opost isig icanon iexten echo <&1
printf '%s' "$HELD_RESTORE"
tail -c "$HELD_LIMIT" <&2 | sed "s/\$/$(printf '\r')/"
"#;

struct Held {
    terminal: OwnedFd,
    file: File,
    watcher: Child,
    trimmer: JoinHandle<()>,
    /// Dropping it ends the trimmer.
    holding: Sender<()>,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

/// Points descriptor 2 at a file when it is the same terminal as descriptor 1.
///
/// `restore` is written to the terminal before the held bytes if the process dies while holding.
/// Returns whether descriptor 2 is held.
///
/// # Errors
///
/// Returns the operating-system error when the file or the watcher cannot be started or the
/// descriptor moved.
pub fn hold_stderr(restore: String) -> io::Result<bool> {
    let mut held = lock(&HELD);
    if held.is_some() {
        return Ok(true);
    }
    if !stderr_is_output_terminal()? {
        return Ok(false);
    }
    let terminal = rustix::io::fcntl_dupfd_cloexec(rustix::stdio::stderr(), 3)?;
    let (file, reader) = unlinked_file()?;
    let growing = file.try_clone()?;
    let (holding, released) = mpsc::channel();
    let trimmer = Builder::new().name("sytui-held-stderr".to_owned()).spawn(move || {
        while released.recv_timeout(TRIM_INTERVAL) == Err(RecvTimeoutError::Timeout) {
            // A file that cannot be cut keeps growing; there is nowhere to report it.
            drop(trim(&growing));
        }
    })?;
    let mut watcher = Command::new("/bin/sh")
        .args(["-c", WATCHER])
        .env("PATH", "/usr/bin:/bin")
        .env("LC_ALL", "C")
        .env("HELD_LIMIT", LIMIT.to_string())
        .env("HELD_RESTORE", restore)
        .stdin(Stdio::piped())
        .stdout(terminal.try_clone()?)
        .stderr(reader)
        // Signals sent to the app's process group must not take the held bytes with them.
        .process_group(0)
        .spawn()?;
    if let Err(error) = rustix::stdio::dup2_stderr(&file) {
        drop(watcher.kill());
        drop(watcher.wait());
        return Err(error.into());
    }
    *held = Some(Held { terminal, file, watcher, trimmer, holding });
    Ok(true)
}

/// Gives descriptor 2 back to the terminal and returns what was held, or `None` if nothing was.
///
/// # Errors
///
/// Returns the operating-system error when the descriptor cannot be restored or the file read.
pub fn release_stderr() -> io::Result<Option<String>> {
    let Some(Held { terminal, file, mut watcher, trimmer, holding }) = lock(&HELD).take() else {
        return Ok(None);
    };
    let restored = rustix::stdio::dup2_stderr(&terminal);
    // Killed before its pipe closes, so that it never takes this for a crash.
    drop(watcher.kill());
    drop(watcher.wait());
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
