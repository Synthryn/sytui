//! Child processes on a Windows pseudo console (`ConPTY`).
//!
//! The console draws the child's screen into one pipe and reads keys from another. Both block, so
//! the reader looks before it reads and a thread does the writing. A job object holds the child and
//! everything it starts.

use std::ffi::{OsStr, OsString};
use std::io::{self, PipeReader, Read};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::OwnedHandle;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;

use windows_sys::Win32::Foundation::{ERROR_BAD_EXE_FORMAT, ERROR_ELEVATION_REQUIRED};

use crate::TerminalSize;

use super::command_line::{
    batch_command_line, command_line, find_program, is_batch_file, program_extensions,
};
use super::conpty_api::{self as api, ConptyApi, Job, Launch, PseudoConsole};
use super::environment::environment_block;
use super::io::{
    ChildPtyKiller, ChildPtyParts, ChildPtyProcess, ChildPtyReader, ChildPtyResizer,
    ChildPtySpawner,
};
use super::queued_writer::QueuedWriter;
use super::validation::{ChildPtyCommand, ChildPtyError, ChildPtyExit};
use super::{CHILD_PTY_HANGUP_CHECKS, CHILD_PTY_POLL_INTERVAL};

/// Spawner that starts children on a Windows pseudo console. Needs Windows 10 version 1809.
#[derive(Clone, Copy, Debug, Default)]
pub struct ConptyChildPtySpawner;

impl ChildPtySpawner for ConptyChildPtySpawner {
    fn spawn(
        &self,
        command: &ChildPtyCommand,
        size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        command.validate()?;
        let conpty = ConptyApi::load().ok_or(ChildPtyError::UnsupportedPlatform {
            platform: "windows",
            capability: "ConPTY (Windows 10 version 1809 or newer)",
        })?;
        let launch = launch(command)?;
        spawn_on(conpty, launch, size).map_err(|error| ChildPtyError::Spawn(spawn_kind(&error)))
    }
}

/// The kind an error is reported by. These two have none of their own, so they would be reported as
/// unknown: a file that is no program, and a program that only an administrator may start.
fn spawn_kind(error: &io::Error) -> io::ErrorKind {
    match error.raw_os_error().and_then(|code| u32::try_from(code).ok()) {
        Some(ERROR_BAD_EXE_FORMAT) => io::ErrorKind::Unsupported,
        Some(ERROR_ELEVATION_REQUIRED) => io::ErrorKind::PermissionDenied,
        _ => error.kind(),
    }
}

fn spawn_on(
    conpty: ConptyApi,
    mut launch: Launch,
    size: TerminalSize,
) -> io::Result<ChildPtyParts> {
    let (console_input, input) = api::pipe()?;
    let (output, console_output) = api::pipe()?;
    let writer = QueuedWriter::new(input)?;
    let job = Job::new()?;
    let console = conpty.open(size, console_input, console_output)?;
    let process = match api::start(&mut launch, &console, &job) {
        Ok(process) => process,
        Err(error) => {
            // The console may wait for its first output to be read or refused.
            drop(output);
            drop(console);
            return Err(error);
        }
    };
    Ok(ChildPtyParts {
        reader: ChildPtyReader::nonblocking(ConsoleOutput(output)),
        writer: Box::new(writer),
        process: Box::new(ConptyChildProcess {
            process,
            job: Some(job),
            console: Arc::new(Mutex::new(Some(console))),
            closing: Arc::new(AtomicBool::new(false)),
            checks_since_close: 0,
        }),
    })
}

/// Finds the program and writes out what `CreateProcessW` needs to start it.
#[expect(
    clippy::disallowed_methods,
    reason = "a child inherits this process's environment, and its PATH says where programs are"
)]
fn launch(command: &ChildPtyCommand) -> Result<Launch, ChildPtyError> {
    let not_found = || ChildPtyError::Spawn(io::ErrorKind::NotFound);
    let directory = std::path::absolute(command.cwd.as_deref().unwrap_or(Path::new(".")))
        .map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let path = std::env::var_os("PATH").unwrap_or_default();
    let extensions = std::env::var_os("PATHEXT");
    let program = find_program(
        &command.executable,
        &directory,
        std::env::split_paths(&path),
        &program_extensions(extensions.as_deref().and_then(OsStr::to_str)),
    );
    // The absolute form is the name Windows opens: without dots and spaces at its end.
    let program = program.and_then(|program| std::path::absolute(program).ok());
    let program = program.as_deref().and_then(Path::to_str).ok_or_else(not_found)?;
    let (program, line) = if is_batch_file(program) {
        let shell = api::system_directory()
            .map_err(|error| ChildPtyError::Spawn(error.kind()))?
            .join("cmd.exe");
        (shell, batch_command_line(program, &command.args)?)
    } else {
        (PathBuf::from(program), command_line(program, &command.args)?)
    };
    let inherited = std::env::vars_os().map(|(name, value)| (units(&name), units(&value)));
    Ok(Launch {
        program: terminated(program.as_os_str()),
        command_line: terminated(&OsString::from(line)),
        environment: environment_block(inherited),
        directory: command.cwd.is_some().then(|| terminated(directory.as_os_str())),
    })
}

fn units(text: &OsStr) -> Vec<u16> {
    text.encode_wide().collect()
}

fn terminated(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain([0]).collect()
}

/// The output pipe. A read of an empty one would block, for ever while the child is silent, so it
/// is only read when it holds something.
struct ConsoleOutput(PipeReader);

impl Read for ConsoleOutput {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match api::waiting_bytes(&self.0) {
            Ok(0) => Err(io::Error::from(io::ErrorKind::WouldBlock)),
            Ok(_) => self.0.read(buf),
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => Ok(0),
            Err(error) => Err(error),
        }
    }
}

type ConsoleSlot = Arc<Mutex<Option<PseudoConsole>>>;

/// Closes the console from a thread of its own, because that may wait for the reader. Without a
/// thread the closure is dropped here, which closes it too.
fn hang_up(console: &ConsoleSlot) {
    let console = console.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(console) = console {
        let close = move || drop(console);
        drop(thread::Builder::new().name(String::from("sytui-child-pty-hangup")).spawn(close));
    }
}

struct ConptyChildProcess {
    process: OwnedHandle,
    /// Empty once its processes were killed.
    job: Option<Job>,
    console: ConsoleSlot,
    closing: Arc<AtomicBool>,
    checks_since_close: u32,
}

impl ChildPtyProcess for ConptyChildProcess {
    fn try_wait(&mut self) -> io::Result<Option<ChildPtyExit>> {
        if let Some(code) = api::exit_code(&self.process)? {
            // What the child left behind ends with it. The console stays open by itself, so only
            // closing it ends the output.
            self.job = None;
            hang_up(&self.console);
            return Ok(Some(ChildPtyExit { code: Some(code), signal: None }));
        }
        if self.closing.load(Ordering::Acquire) {
            hang_up(&self.console);
            if self.checks_since_close >= CHILD_PTY_HANGUP_CHECKS {
                self.job = None;
            }
            self.checks_since_close = self.checks_since_close.saturating_add(1);
        }
        Ok(None)
    }

    fn wait(&mut self) -> io::Result<ChildPtyExit> {
        loop {
            if let Some(exit) = self.try_wait()? {
                return Ok(exit);
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
    }

    fn killer(&self) -> Box<dyn ChildPtyKiller> {
        Box::new(ConptyKiller { closing: Arc::clone(&self.closing) })
    }

    fn resizer(&self) -> Box<dyn ChildPtyResizer> {
        Box::new(ConptyResizer { console: Arc::clone(&self.console) })
    }
}

/// Asks the thread that waits for the child to end it: a close event first, and the end of the job
/// once the grace period is over. If this process ends before that, its job handle closes and the
/// system ends the child.
struct ConptyKiller {
    closing: Arc<AtomicBool>,
}

impl ChildPtyKiller for ConptyKiller {
    fn kill(&self) -> io::Result<()> {
        self.closing.store(true, Ordering::Release);
        Ok(())
    }
}

struct ConptyResizer {
    console: ConsoleSlot,
}

impl ChildPtyResizer for ConptyResizer {
    fn resize(&self, size: TerminalSize) -> io::Result<()> {
        let console = self.console.lock().unwrap_or_else(PoisonError::into_inner);
        // The console goes as the child ends, a moment before the owner hears of that: no child is
        // left to tell.
        console.as_ref().map_or(Ok(()), |console| console.resize(size))
    }

    fn redraws(&self) -> bool {
        true
    }
}
