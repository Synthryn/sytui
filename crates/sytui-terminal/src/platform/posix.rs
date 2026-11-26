//! POSIX process-stdio adapter.

#![expect(
    clippy::disallowed_methods,
    reason = "The POSIX terminal adapter owns process stdio acquisition at the native boundary."
)]

use std::collections::VecDeque;
use std::io::{self, Read, Stdin, Stdout, Write};
use std::os::fd::AsFd;
use std::sync::Arc;
use std::sync::Mutex;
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

#[derive(Debug)]
struct PosixState {
    input: Stdin,
    injected_input: VecDeque<u8>,
    output: Stdout,
    capabilities: TerminalCapabilities,
    original_termios: Termios,
    original_flags: OFlags,
    raw_mode: bool,
    alternate_screen: bool,
    closed: bool,
    /// How long a mode-control write waits with no byte accepted before it fails.
    control_write_window: Duration,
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
            injected_input: VecDeque::new(),
            output,
            capabilities,
            original_termios,
            original_flags,
            raw_mode: false,
            alternate_screen: false,
            closed: false,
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

impl PhysicalTerminalIo {
    /// Queue bytes for deterministic host or test ingress before physical reads.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalAdapterError::NotTerminal`] when this adapter has
    /// already been closed.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn push_input(&self, bytes: &[u8]) -> Result<(), TerminalAdapterError> {
        let mut state = self.state.lock().map_err(|_| TerminalAdapterError::CapabilityProbe)?;
        if state.closed {
            return Err(TerminalAdapterError::NotTerminal);
        }
        state.injected_input.extend(bytes.iter().copied());
        Ok(())
    }

    /// Mark the shared stream closed without changing process descriptors.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalAdapterError::CapabilityProbe`] when adapter state
    /// cannot be locked.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn close(&self) -> Result<(), TerminalAdapterError> {
        let mut state = self.state.lock().map_err(|_| TerminalAdapterError::CapabilityProbe)?;
        state.closed = true;
        Ok(())
    }
}

impl TerminalIo for PhysicalTerminalIo {
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        if state.closed {
            return Err(TerminalIoError::Closed);
        }
        if !state.injected_input.is_empty() {
            let count = buffer.len().min(state.injected_input.len());
            for slot in buffer.iter_mut().take(count) {
                if let Some(value) = state.injected_input.pop_front() {
                    *slot = value;
                }
            }
            return Ok(count);
        }
        let count = state.input.read(buffer).map_err(|error| map_io_error(&error))?;
        if count == 0 { Err(TerminalIoError::Closed) } else { Ok(count) }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        if state.closed {
            return Err(TerminalIoError::Closed);
        }
        state.output.write(bytes).map_err(|error| map_io_error(&error))
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn flush(&mut self) -> Result<(), TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        if state.closed {
            return Err(TerminalIoError::Closed);
        }
        state.output.flush().map_err(|error| map_io_error(&error))
    }
}

impl TerminalPlatform for PhysicalTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        self.state
            .lock()
            .map_or_else(|_| TerminalCapabilities::unavailable(), |state| state.capabilities)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn size(&self) -> Result<TerminalSize, PlatformError> {
        let state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed {
            return Err(PlatformError::Failed);
        }
        query_size(&state.input, &state.output).map_err(|_| PlatformError::Failed)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed {
            return Err(PlatformError::Failed);
        }
        if state.raw_mode {
            return Ok(());
        }
        let mut raw = state.original_termios.clone();
        raw.make_raw();
        tcsetattr(&state.input, OptionalActions::Drain, &raw).map_err(|_| PlatformError::Failed)?;
        state.raw_mode = true;
        let mut flags = state.original_flags;
        flags.insert(OFlags::NONBLOCK);
        if fcntl_setfl(&state.input, flags).is_err() {
            if tcsetattr(&state.input, OptionalActions::Now, &state.original_termios).is_ok() {
                state.raw_mode = false;
            }
            return Err(PlatformError::Failed);
        }
        Ok(())
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.raw_mode {
            return Ok(());
        }
        restore_termios(&state.input, &state.original_termios)
            .map_err(|_| PlatformError::Failed)?;
        fcntl_setfl(&state.input, state.original_flags).map_err(|_| PlatformError::Failed)?;
        state.raw_mode = false;
        Ok(())
    }

    fn set_control_write_window(&mut self, window: Option<Duration>) {
        // A poisoned state is restored by no one; there is nothing to configure.
        if let Ok(mut state) = self.state.lock() {
            state.control_write_window =
                window.map_or(CONTROL_WRITE_DEADLINE, |window| window.max(CONTROL_WRITE_DEADLINE));
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed {
            return Err(PlatformError::Failed);
        }
        if state.alternate_screen {
            return Ok(());
        }
        state.alternate_screen = true;
        let window = state.control_write_window;
        write_control(&mut state.output, b"\x1b[?1049h", window)?;
        Ok(())
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.alternate_screen {
            return Ok(());
        }
        let window = state.control_write_window;
        write_control(&mut state.output, b"\x1b[?1049l", window)?;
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
    if size.is_valid() { Ok(size) } else { Err(TerminalAdapterError::SizeUnavailable) }
}

/// Write one control sequence without ever blocking on a stalled terminal.
///
/// The descriptor is made nonblocking for the write and the sequence either
/// completes or fails once `window` passes with no byte accepted, so restoration
/// can still reach termios when the terminal stops draining.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
        if write_control(&mut state.output, b"\x1b[?1049l", window).is_ok() {
            state.alternate_screen = false;
            true
        } else {
            false
        }
    } else {
        true
    };
    let raw_mode = if state.raw_mode {
        let termios = restore_termios(&state.input, &state.original_termios).is_ok();
        let flags = termios && fcntl_setfl(&state.input, state.original_flags).is_ok();
        if flags {
            state.raw_mode = false;
        }
        flags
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
    use std::io::Read;
    use std::time::{Duration, Instant};

    use rustix::event::{PollFd, PollFlags, Timespec, poll};
    use rustix::fs::{Mode, OFlags, fcntl_setfl, open};
    use rustix::io::Errno;
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};

    use super::write_all_within;
    use crate::PlatformError;

    /// A pty whose slave queue is full to the byte and whose master nobody reads.
    fn full_terminal()
    -> Result<(rustix::fd::OwnedFd, rustix::fd::OwnedFd), Box<dyn std::error::Error>> {
        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
        grantpt(&master)?;
        unlockpt(&master)?;
        let slave_name = ptsname(&master, Vec::new())?;
        let slave =
            open(&slave_name, OFlags::RDWR | OFlags::NOCTTY | OFlags::NONBLOCK, Mode::empty())?;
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
}
