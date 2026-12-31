//! POSIX process-stdio adapter.

#![expect(
    clippy::disallowed_methods,
    reason = "The POSIX terminal adapter owns process stdio acquisition at the native boundary."
)]

use std::io::{self, Read, Stdin, Stdout, Write};
use std::os::fd::AsFd;
use std::sync::Arc;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
use rustix::io::Errno;
use rustix::termios::{
    OptionalActions, QueueSelector, Termios, isatty, tcflush, tcgetattr, tcgetwinsize, tcsetattr,
};

use super::{
    TerminalAdapterError, TerminalHandleCount, TerminalObservation, TerminalOwnershipLease,
    TerminalRoute, capabilities_from_environment,
};
use crate::{
    CapabilityEvidence, PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError,
    TerminalPlatform, TerminalSize,
};

/// Longest a mode-control write (alternate screen) waits with no byte accepted when the run has
/// not been told its terminal is draining slowly; a stalled run pays it once per control, after
/// its no-progress window. Every accepted byte renews the wait.
const CONTROL_WRITE_DEADLINE: Duration = Duration::from_millis(250);
const CONTROL_WRITE_RETRY: Duration = Duration::from_millis(5);

/// Alternate scroll (1007) makes the wheel send arrow keys there, so it still scrolls with mouse
/// capture off; a terminal reporting the mouse ignores it.
const ENTER_ALTERNATE_SCREEN: &[u8] = b"\x1b[?1049h\x1b[?1007h";
const LEAVE_ALTERNATE_SCREEN: &[u8] = b"\x1b[?1007l\x1b[?1049l";

/// How long raw mode is held at least. Replies to the questions asked at start-up are still on
/// their way when an app ends at once; in cooked mode they would be echoed at the prompt.
const STARTUP_REPLY_WINDOW: Duration = Duration::from_millis(200);

/// The question that ends a suspend or an exit. A terminal answers in order, so nothing older is on
/// its way once this is answered. Status answers look all alike, and some that are counted as owed
/// may have been read already; the device attributes between two of them mark these two as the last.
const CLOSING_QUESTION: &[u8] = b"\x1b[5n\x1b[c\x1b[5n";
const CLOSING_QUESTION_STATUSES: usize = 2;
const STATUS_ANSWER: &[u8] = b"\x1b[0n";
/// Longest a suspend waits for that answer.
const CLOSING_ANSWER_WINDOW: Duration = Duration::from_millis(500);

#[derive(Debug)]
struct PosixState {
    input: Stdin,
    output: Stdout,
    capabilities: TerminalCapabilities,
    original_termios: Termios,
    original_flags: OFlags,
    raw_mode: bool,
    /// Until when leaving raw mode waits for start-up replies.
    replies_due: Instant,
    /// Set when leaving raw mode asks the closing question: how many earlier status questions
    /// are still to be answered before it.
    closing_question: Option<usize>,
    alternate_screen: bool,
    /// How long a mode-control write waits with no byte accepted before it fails.
    control_write_window: Duration,
}

/// The line mode and input flags from before raw mode, while it is on. Apart from the state, which
/// stays locked while a write waits for the terminal.
static ORIGINAL_MODE: Mutex<Option<(Termios, OFlags)>> = Mutex::new(None);

fn keep_original_mode(mode: Option<(Termios, OFlags)>) {
    *ORIGINAL_MODE.lock().unwrap_or_else(PoisonError::into_inner) = mode;
}

/// Put back the line mode and input flags from before raw mode, for a process that ends without
/// closing its session. Does nothing when raw mode is off. Writes nothing, and is safe to call
/// while a write is blocked.
///
/// # Errors
///
/// Returns the operating-system error when the terminal refuses them.
pub fn restore_console() -> io::Result<()> {
    let original = ORIGINAL_MODE.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let Some((termios, flags)) = original else { return Ok(()) };
    let input = io::stdin();
    restore_termios(&input, &termios)?;
    fcntl_setfl(&input, flags)?;
    Ok(())
}

/// Byte IO backed by the process's POSIX standard streams.
#[derive(Debug)]
pub struct PhysicalTerminalIo {
    state: Arc<Mutex<PosixState>>,
    lease: Arc<TerminalOwnershipLease>,
    handles: Arc<TerminalHandleCount>,
}

/// Raw-mode, alternate-screen and size operations for a POSIX terminal.
#[derive(Debug)]
pub struct PhysicalTerminalPlatform {
    state: Arc<Mutex<PosixState>>,
    lease: Arc<TerminalOwnershipLease>,
    handles: Arc<TerminalHandleCount>,
}

/// An observed POSIX process terminal and its split IO/platform handles.
#[derive(Clone, Debug)]
pub struct PhysicalTerminal {
    io: PhysicalTerminalIo,
    platform: PhysicalTerminalPlatform,
    observation: TerminalObservation,
    ownership_epoch: u64,
}

impl PhysicalTerminal {
    /// Open standard input and output after proving that both are terminals.
    ///
    /// No terminal mode is changed until the returned platform handle is used
    /// by [`crate::TerminalSession::open`].
    ///
    /// # Errors
    ///
    /// Returns [`TerminalAdapterError::NotTerminal`] when either standard
    /// stream is not a terminal, [`TerminalAdapterError::AlreadyOwned`] when
    /// another physical session is active, or a probe error when mode or size
    /// evidence cannot be read.
    pub fn open() -> Result<Self, TerminalAdapterError> {
        let input = io::stdin();
        let output = io::stdout();
        let input_is_terminal = isatty(&input);
        let output_is_terminal = isatty(&output);
        if !input_is_terminal || !output_is_terminal {
            return Err(TerminalAdapterError::NotTerminal);
        }
        // Capability lookup may launch `tput`; don't hold exclusive terminal ownership for it.
        let capabilities = capabilities_from_environment(
            input_is_terminal,
            output_is_terminal,
            CapabilityEvidence::Supported,
        );
        let lease = TerminalOwnershipLease::acquire()?;
        let ownership_epoch = lease.epoch();
        let original_termios = tcgetattr(&input).map_err(|error| TerminalAdapterError::Io {
            operation: "read POSIX terminal mode",
            kind: error.kind(),
        })?;
        let original_flags = fcntl_getfl(&input).map_err(|error| TerminalAdapterError::Io {
            operation: "read POSIX input flags",
            kind: error.kind(),
        })?;
        let size = query_size(&input, &output)?;
        let state = Arc::new(Mutex::new(PosixState {
            input,
            output,
            capabilities,
            original_termios,
            original_flags,
            raw_mode: false,
            replies_due: Instant::now(),
            closing_question: None,
            alternate_screen: false,
            control_write_window: CONTROL_WRITE_DEADLINE,
        }));
        let handles = TerminalHandleCount::new(2);
        let io = PhysicalTerminalIo {
            state: Arc::clone(&state),
            lease: Arc::clone(&lease),
            handles: Arc::clone(&handles),
        };
        let platform = PhysicalTerminalPlatform { state, lease, handles };
        Ok(Self {
            io,
            platform,
            observation: TerminalObservation {
                route: TerminalRoute::Posix,
                size,
                capabilities,
                input_is_terminal,
                output_is_terminal,
            },
            ownership_epoch,
        })
    }

    /// Return the process-unique epoch assigned to this physical owner.
    #[must_use]
    pub const fn ownership_epoch(&self) -> u64 {
        self.ownership_epoch
    }

    /// Return the facts observed during opening.
    #[must_use]
    pub const fn observation(&self) -> TerminalObservation {
        self.observation
    }

    /// Return independent handles that share one terminal ownership state.
    #[must_use]
    pub fn split(&self) -> (PhysicalTerminalIo, PhysicalTerminalPlatform) {
        (self.io.clone(), self.platform.clone())
    }

    /// Return a clone of the byte IO handle.
    #[must_use]
    pub fn io(&self) -> PhysicalTerminalIo {
        self.io.clone()
    }

    /// Return a clone of the platform ownership handle.
    #[must_use]
    pub fn platform(&self) -> PhysicalTerminalPlatform {
        self.platform.clone()
    }
}

impl Clone for PhysicalTerminalIo {
    fn clone(&self) -> Self {
        self.handles.clone_handle();
        Self {
            state: Arc::clone(&self.state),
            lease: Arc::clone(&self.lease),
            handles: Arc::clone(&self.handles),
        }
    }
}

impl Clone for PhysicalTerminalPlatform {
    fn clone(&self) -> Self {
        self.handles.clone_handle();
        Self {
            state: Arc::clone(&self.state),
            lease: Arc::clone(&self.lease),
            handles: Arc::clone(&self.handles),
        }
    }
}

impl TerminalIo for PhysicalTerminalIo {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        let count = state.input.read(buffer).map_err(|error| map_io_error(&error))?;
        if count == 0 { Err(TerminalIoError::Closed) } else { Ok(count) }
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        state.output.write(bytes).map_err(|error| map_io_error(&error))
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        state.output.flush().map_err(|error| map_io_error(&error))
    }
}

impl TerminalPlatform for PhysicalTerminalPlatform {
    fn hung_up(&self) -> bool {
        self.state.lock().is_ok_and(|state| hung_up(&state.output))
    }

    fn capabilities(&self) -> TerminalCapabilities {
        self.state
            .lock()
            .map_or_else(|_| TerminalCapabilities::unavailable(), |state| state.capabilities)
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        let state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        query_size(&state.input, &state.output).map_err(|_| PlatformError::Failed)
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.raw_mode {
            return Ok(());
        }
        let mut raw = state.original_termios.clone();
        raw.make_raw();
        keep_original_mode(Some((state.original_termios.clone(), state.original_flags)));
        // Not after the queued output: a terminal that stopped reading never drains it.
        if tcsetattr(&state.input, OptionalActions::Now, &raw).is_err() {
            keep_original_mode(None);
            return Err(PlatformError::Failed);
        }
        state.raw_mode = true;
        state.replies_due = Instant::now() + STARTUP_REPLY_WINDOW;
        let mut flags = state.original_flags;
        flags.insert(OFlags::NONBLOCK);
        if fcntl_setfl(&state.input, flags).is_err() {
            if tcsetattr(&state.input, OptionalActions::Now, &state.original_termios).is_ok() {
                state.raw_mode = false;
                keep_original_mode(None);
            }
            return Err(PlatformError::Failed);
        }
        Ok(())
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.raw_mode {
            return Ok(());
        }
        // The input flush that follows discards what arrived meanwhile.
        let window = state.control_write_window;
        match state.closing_question.take() {
            Some(earlier) if write_control(&mut state.output, CLOSING_QUESTION, window).is_ok() => {
                let deadline = state.replies_due.max(Instant::now() + CLOSING_ANSWER_WINDOW);
                let owed = earlier.saturating_add(CLOSING_QUESTION_STATUSES);
                read_until_answered(&state.input, owed, deadline);
            }
            _ => std::thread::sleep(state.replies_due.saturating_duration_since(Instant::now())),
        }
        leave_raw_mode(&mut state).map_err(|_| PlatformError::Failed)
    }

    fn expect_replies_within(&mut self, window: Duration) {
        // A poisoned state is restored by no one; there is nothing to wait for.
        if let Ok(mut state) = self.state.lock() {
            state.replies_due = state.replies_due.max(Instant::now() + window);
        }
    }

    fn ask_closing_question(&mut self, earlier: usize) {
        // A poisoned state is restored by no one; there is nothing to ask.
        if let Ok(mut state) = self.state.lock() {
            state.closing_question = Some(earlier);
        }
    }

    fn set_control_write_window(&mut self, window: Option<Duration>) {
        // A poisoned state is restored by no one; there is nothing to configure.
        if let Ok(mut state) = self.state.lock() {
            state.control_write_window =
                window.map_or(CONTROL_WRITE_DEADLINE, |window| window.max(CONTROL_WRITE_DEADLINE));
        }
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.alternate_screen {
            return Ok(());
        }
        state.alternate_screen = true;
        let window = state.control_write_window;
        write_control(&mut state.output, ENTER_ALTERNATE_SCREEN, window)?;
        Ok(())
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.alternate_screen {
            return Ok(());
        }
        let window = state.control_write_window;
        write_control(&mut state.output, LEAVE_ALTERNATE_SCREEN, window)?;
        state.alternate_screen = false;
        Ok(())
    }
}

impl Drop for PhysicalTerminalIo {
    fn drop(&mut self) {
        if self.handles.release() {
            restore_when_last_handle(&self.state, &self.lease);
        }
    }
}

impl Drop for PhysicalTerminalPlatform {
    fn drop(&mut self) {
        if self.handles.release() {
            restore_when_last_handle(&self.state, &self.lease);
        }
    }
}

fn query_size(input: &Stdin, output: &Stdout) -> Result<TerminalSize, TerminalAdapterError> {
    let size = tcgetwinsize(output).or_else(|_| tcgetwinsize(input)).map_err(|error| {
        TerminalAdapterError::Io { operation: "query POSIX terminal size", kind: error.kind() }
    })?;
    let size = TerminalSize::new(size.ws_col, size.ws_row);
    // Some serial consoles and CI pseudo-terminals report 0,0: assume the classic size until a
    // resize names a real one.
    Ok(if size.is_valid() { size } else { TerminalSize::new(80, 24) })
}

/// Write one control sequence without ever blocking on a stalled terminal.
///
/// The descriptor is made nonblocking for the write and the sequence either
/// completes or fails once `window` passes with no byte accepted, so restoration
/// can still reach termios when the terminal stops draining.
fn write_control(output: &mut Stdout, bytes: &[u8], window: Duration) -> Result<(), PlatformError> {
    let original = fcntl_getfl(&*output).map_err(|_| PlatformError::Failed)?;
    let mut nonblocking = original;
    nonblocking.insert(OFlags::NONBLOCK);
    fcntl_setfl(&*output, nonblocking).map_err(|_| PlatformError::Failed)?;
    let result = write_all_within(&*output, bytes, window);
    let restored = fcntl_setfl(&*output, original);
    result.and(restored.map_err(|_| PlatformError::Failed))
}

/// Write all of `bytes`, failing once `window` passes with no byte accepted; every accepted byte
/// renews the window, so a terminal that drains slowly is waited for.
fn write_all_within(
    descriptor: impl AsFd,
    mut bytes: &[u8],
    window: Duration,
) -> Result<(), PlatformError> {
    let mut deadline = Instant::now() + window;
    while !bytes.is_empty() {
        match rustix::io::write(&descriptor, bytes) {
            Ok(0) => return Err(PlatformError::Failed),
            Ok(written) => {
                bytes = &bytes[written..];
                deadline = Instant::now() + window;
            }
            Err(Errno::INTR) => {}
            Err(Errno::AGAIN) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(PlatformError::Failed);
                }
                if !wait_writable(&descriptor, remaining) {
                    std::thread::sleep(CONTROL_WRITE_RETRY.min(remaining));
                }
            }
            Err(_) => return Err(PlatformError::Failed),
        }
    }
    Ok(())
}

/// Wait until the descriptor accepts bytes or `timeout` passes. `false` when the wait itself
/// could not be made (interrupted, or a descriptor poll cannot watch): the caller pauses instead.
fn wait_writable(descriptor: impl AsFd, timeout: Duration) -> bool {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};

    let timeout = Timespec {
        tv_sec: i64::try_from(timeout.as_secs()).unwrap_or(i64::MAX),
        tv_nsec: timeout.subsec_nanos().into(),
    };
    let mut descriptors = [PollFd::new(&descriptor, PollFlags::OUT)];
    match poll(&mut descriptors, Some(&timeout)) {
        Ok(_) => !descriptors[0].revents().contains(PollFlags::NVAL),
        Err(_) => false,
    }
}

/// Watches input for the end of the closing question's answer.
#[derive(Debug)]
struct ClosingAnswer {
    /// Status answers still to come if none was read before.
    owed: usize,
    /// The escape sequence being read.
    sequence: Vec<u8>,
    /// What came right before it.
    before: ClosingPart,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ClosingPart {
    Other,
    Status,
    AttributesAfterStatus,
}

impl ClosingAnswer {
    const fn new(owed: usize) -> Self {
        Self { owed, sequence: Vec::new(), before: ClosingPart::Other }
    }

    /// Takes one byte; returns whether the answer is complete.
    fn ends_with(&mut self, byte: u8) -> bool {
        if byte == b'\x1b' {
            if !self.sequence.is_empty() {
                self.before = ClosingPart::Other;
            }
            self.sequence.clear();
        } else if self.sequence.is_empty() {
            self.before = ClosingPart::Other;
            return false;
        }
        self.sequence.push(byte);
        match self.sequence.as_slice() {
            STATUS_ANSWER => {
                self.owed = self.owed.saturating_sub(1);
                let marked = self.before == ClosingPart::AttributesAfterStatus;
                self.sequence.clear();
                self.before = ClosingPart::Status;
                marked || self.owed == 0
            }
            [b'\x1b', b'[', b'?', .., b'c'] => {
                self.sequence.clear();
                self.before = match self.before {
                    ClosingPart::Status => ClosingPart::AttributesAfterStatus,
                    _ => ClosingPart::Other,
                };
                false
            }
            [b'\x1b']
            | [b'\x1b', b'[']
            | [b'\x1b', b'[', b'0' | b'?']
            | [b'\x1b', b'[', b'?', .., b'0'..=b'9' | b';'] => false,
            _ => {
                self.sequence.clear();
                self.before = ClosingPart::Other;
                false
            }
        }
    }
}

/// Read and drop input until the closing question is answered, with `owed` status answers in all
/// or the marked pair at its end, the input ends or `deadline` passes.
fn read_until_answered(input: impl AsFd, owed: usize, deadline: Instant) {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};

    let mut answer = ClosingAnswer::new(owed);
    let mut chunk = [0_u8; 1024];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        let timeout = Timespec {
            tv_sec: i64::try_from(left.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: left.subsec_nanos().into(),
        };
        match poll(&mut [PollFd::new(&input, PollFlags::IN)], Some(&timeout)) {
            Ok(0) => return,
            Ok(_) => {}
            Err(Errno::INTR) => continue,
            Err(_) => return,
        }
        let read = match rustix::io::read(&input, &mut chunk) {
            Ok(0) => return,
            Ok(read) => read,
            Err(Errno::INTR | Errno::AGAIN) => continue,
            Err(_) => return,
        };
        // To the end of the chunk: what stays unread would be typed into the shell.
        let mut answered = false;
        for &byte in &chunk[..read] {
            answered |= answer.ends_with(byte);
        }
        if answered {
            return;
        }
    }
}

/// A terminal whose other side closed reports a hangup on every descriptor open on it.
fn hung_up(descriptor: impl AsFd) -> bool {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};

    let mut descriptors = [PollFd::new(&descriptor, PollFlags::IN | PollFlags::OUT)];
    poll(&mut descriptors, Some(&Timespec { tv_sec: 0, tv_nsec: 0 })).is_ok()
        && descriptors[0].revents().contains(PollFlags::HUP)
}

fn leave_raw_mode(state: &mut PosixState) -> Result<(), Errno> {
    restore_termios(&state.input, &state.original_termios)?;
    fcntl_setfl(&state.input, state.original_flags)?;
    state.raw_mode = false;
    keep_original_mode(None);
    Ok(())
}

/// Restore the saved terminal mode and discard unread input.
///
/// `TCSAFLUSH` also waits for queued output to drain, which never ends on a
/// terminal that has stopped reading, so the mode is applied immediately and
/// the input queue is flushed afterwards. The order matters: the line
/// discipline sets `PENDIN` when canonical mode returns and clears it when the
/// input queue is flushed, so flushing first would leave the restored mode
/// differing from the saved one.
fn restore_termios(input: &Stdin, original: &Termios) -> Result<(), Errno> {
    tcsetattr(input, OptionalActions::Now, original)?;
    // Best effort: leftover typeahead is not worth failing restoration for.
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
    )]
    let _ = tcflush(input, QueueSelector::IFlush);
    Ok(())
}

fn restore_when_last_handle(state: &Arc<Mutex<PosixState>>, lease: &Arc<TerminalOwnershipLease>) {
    // A poisoned state cannot be restored from; poisoning the lease makes waiters fail, not hang.
    let Ok(mut state) = state.lock() else {
        lease.poison();
        return;
    };
    let alternate_screen = if state.alternate_screen {
        let window = state.control_write_window;
        if write_control(&mut state.output, LEAVE_ALTERNATE_SCREEN, window).is_ok() {
            state.alternate_screen = false;
            true
        } else {
            false
        }
    } else {
        true
    };
    let raw_mode = if state.raw_mode {
        leave_raw_mode(&mut state).is_ok()
    } else {
        true
    };
    if alternate_screen && raw_mode {
        lease.release();
    } else {
        lease.poison();
    }
}

fn map_io_error(error: &io::Error) -> TerminalIoError {
    match error.kind() {
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted => TerminalIoError::WouldBlock,
        io::ErrorKind::BrokenPipe
        | io::ErrorKind::UnexpectedEof
        | io::ErrorKind::NotConnected
        | io::ErrorKind::ConnectionAborted
        | io::ErrorKind::ConnectionReset => TerminalIoError::Closed,
        io::ErrorKind::Other
            if error.raw_os_error() == Some(rustix::io::Errno::IO.raw_os_error()) =>
        {
            TerminalIoError::Closed
        }
        _ => TerminalIoError::Failed,
    }
}

#[cfg(test)]
mod tests {
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;
    use std::time::{Duration, Instant};

    use rustix::event::{PollFd, PollFlags, Timespec, poll};
    use rustix::fs::{Mode, OFlags, fcntl_setfl, open};
    use rustix::io::Errno;
    use rustix::pty::{grantpt, ptsname, unlockpt};

    use super::{hung_up, read_until_answered, write_all_within};
    use crate::PlatformError;

    /// A pty whose slave queue is full to the byte and whose master nobody reads.
    fn full_terminal()
    -> Result<(rustix::fd::OwnedFd, rustix::fd::OwnedFd), Box<dyn std::error::Error>> {
        // Close-on-exec from the start, so children of parallel tests do not inherit it.
        let flags = OFlags::RDWR | OFlags::NOCTTY | OFlags::CLOEXEC;
        let master = open("/dev/ptmx", flags, Mode::empty())?;
        grantpt(&master)?;
        unlockpt(&master)?;
        let slave_name = ptsname(&master, Vec::new())?;
        let slave = open(&slave_name, flags | OFlags::NONBLOCK, Mode::empty())?;
        fcntl_setfl(&master, OFlags::NONBLOCK)?;

        // Linux moves queued pty output to the reader side asynchronously, so one EAGAIN does
        // not mean the queue stays full: keep writing until the slave stays unwritable for a
        // while, down to single bytes so no room is left for the control sequence.
        let mut filled = 0_usize;
        for chunk in [&[b'x'; 4096][..], b"x"] {
            loop {
                match rustix::io::write(&slave, chunk) {
                    Ok(count) => filled += count,
                    Err(Errno::AGAIN) => {
                        let mut descriptors = [PollFd::new(&slave, PollFlags::OUT)];
                        let quiet = Timespec { tv_sec: 0, tv_nsec: 200_000_000 };
                        if poll(&mut descriptors, Some(&quiet))? == 0 {
                            break;
                        }
                    }
                    Err(error) => return Err(error.into()),
                }
                assert!(filled < 16 * 1024 * 1024, "the terminal output queue never filled");
            }
        }
        Ok((master, slave))
    }

    #[test]
    fn a_terminal_whose_other_side_closed_is_hung_up() -> Result<(), Box<dyn std::error::Error>> {
        let (master, slave) = full_terminal()?;
        assert!(!hung_up(&slave), "a terminal that only stopped draining is still there");
        drop(master);
        assert!(hung_up(&slave));
        Ok(())
    }

    /// A control sequence bound for a terminal that stopped reading must fail
    /// within its deadline instead of blocking, and succeed once it drains.
    #[test]
    fn control_write_is_bounded_on_a_terminal_that_stopped_draining()
    -> Result<(), Box<dyn std::error::Error>> {
        let (master, slave) = full_terminal()?;

        let started = Instant::now();
        let stalled = write_all_within(&slave, b"\x1b[?1049l", Duration::from_millis(50));
        assert_eq!(stalled, Err(PlatformError::Failed));
        assert!(started.elapsed() < Duration::from_secs(1), "the stalled write was not bounded");

        let mut master = File::from(master);
        let mut sink = [0_u8; 8192];
        while master.read(&mut sink).is_ok() {}
        assert_eq!(write_all_within(&slave, b"\x1b[?1049l", Duration::from_secs(1)), Ok(()));
        Ok(())
    }

    /// A reader that is away longer than the window but then drains is waited for: the control
    /// sequence arrives, and every drained byte renews the wait.
    #[test]
    fn control_write_outwaits_a_reader_that_returns_late() -> Result<(), Box<dyn std::error::Error>>
    {
        let (master, slave) = full_terminal()?;
        let reader = std::thread::spawn(move || {
            let mut master = File::from(master);
            let mut sink = [0_u8; 8192];
            // Away for longer than the short window, then draining in slow bursts.
            std::thread::sleep(Duration::from_millis(400));
            for _ in 0..3 {
                while master.read(&mut sink).is_ok() {}
                std::thread::sleep(Duration::from_millis(100));
            }
            master
        });

        let started = Instant::now();
        assert_eq!(write_all_within(&slave, b"\x1b[?1049l", Duration::from_millis(1_500)), Ok(()));
        assert!(started.elapsed() >= Duration::from_millis(300), "the reader was away");
        let Ok(master) = reader.join() else {
            return Err("the reader panicked".into());
        };
        drop(master);
        Ok(())
    }

    /// A raw, non-blocking input and the terminal's end of it.
    fn raw_input() -> std::io::Result<(UnixStream, UnixStream)> {
        let (terminal, app) = UnixStream::pair()?;
        app.set_nonblocking(true)?;
        Ok((terminal, app))
    }

    #[test]
    fn the_closing_wait_ends_at_the_last_owed_answer() -> Result<(), Box<dyn std::error::Error>> {
        for (answers, input) in
            [(1, &b"\x1b[?62;4c\x1b\x1b[0n"[..]), (2, &b"\x1b[0nkey\x1b[0n"[..])]
        {
            let (mut terminal, mut app) = raw_input()?;
            terminal.write_all(input)?;
            let begun = Instant::now();
            read_until_answered(&app, answers, begun + Duration::from_secs(30));
            assert!(begun.elapsed() < Duration::from_secs(10), "the last answer ends the wait");
            terminal.write_all(b"next")?;
            let mut rest = [0_u8; 64];
            let read = app.read(&mut rest)?;
            assert_eq!(&rest[..read], b"next", "every reply was read");
        }
        Ok(())
    }

    /// The app had already read answers that the engine still counts as owed.
    #[test]
    fn the_closing_wait_ends_at_the_marked_pair_when_fewer_answers_are_left()
    -> Result<(), Box<dyn std::error::Error>> {
        for input in [&b"\x1b[0n\x1b[?62;22c\x1b[0n"[..], b"key\x1b[0n\x1b[0n\x1b[?6c\x1b[0n"] {
            let (mut terminal, app) = raw_input()?;
            terminal.write_all(input)?;
            let begun = Instant::now();
            read_until_answered(&app, 5, begun + Duration::from_secs(30));
            assert!(begun.elapsed() < Duration::from_secs(10), "the marked pair ends the wait");
        }
        Ok(())
    }

    #[test]
    fn answers_that_only_resemble_the_marked_pair_do_not_end_the_closing_wait()
    -> Result<(), Box<dyn std::error::Error>> {
        for input in [
            &b"\x1b[?62;22c\x1b[0n\x1b[0n"[..],
            b"\x1b[0nkey\x1b[?62;22c\x1b[0n",
            b"\x1b[0n\x1b[?62;22ckey\x1b[0n",
        ] {
            let (mut terminal, app) = raw_input()?;
            terminal.write_all(input)?;
            let window = Duration::from_millis(20);
            let begun = Instant::now();
            read_until_answered(&app, 5, begun + window);
            assert!(begun.elapsed() >= window, "the closing answer is still owed");
        }
        Ok(())
    }

    #[test]
    fn an_earlier_answer_alone_does_not_end_the_closing_wait()
    -> Result<(), Box<dyn std::error::Error>> {
        let (mut terminal, app) = raw_input()?;
        terminal.write_all(b"\x1b[0n")?;
        let window = Duration::from_millis(20);
        let begun = Instant::now();
        read_until_answered(&app, 2, begun + window);
        assert!(begun.elapsed() >= window, "the closing answer is still owed");
        Ok(())
    }
}
