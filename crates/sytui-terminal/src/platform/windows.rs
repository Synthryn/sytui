//! Windows console process-stdio adapter.

#![expect(
    unsafe_code,
    reason = "Windows console mode APIs are the platform's safe terminal boundary."
)]
#![expect(
    clippy::disallowed_methods,
    reason = "The Windows terminal adapter owns process stdio acquisition at the native boundary."
)]

use std::collections::VecDeque;
use std::io::{self, Read, Stdin, Stdout, Write};
use std::sync::{Arc, Mutex};

use windows_sys::Win32::Foundation::{ERROR_INVALID_HANDLE, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::System::Console::{
    CONSOLE_SCREEN_BUFFER_INFO, ENABLE_ECHO_INPUT, ENABLE_EXTENDED_FLAGS, ENABLE_LINE_INPUT,
    ENABLE_PROCESSED_INPUT, ENABLE_VIRTUAL_TERMINAL_INPUT, ENABLE_VIRTUAL_TERMINAL_PROCESSING,
    ENABLE_WINDOW_INPUT, GetConsoleMode, GetConsoleScreenBufferInfo, GetStdHandle,
    STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, SetConsoleMode,
};

use super::{
    TerminalAdapterError, TerminalHandleCount, TerminalObservation, TerminalOwnershipLease,
    TerminalRoute, adapter_io_error, capabilities_from_environment,
};
use crate::{
    CapabilityEvidence, PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError,
    TerminalPlatform, TerminalSize,
};

type ConsoleMode = u32;
type HandleValue = isize;

#[derive(Debug)]
struct WindowsState {
    input: Stdin,
    injected_input: VecDeque<u8>,
    input_closed: bool,
    output: Stdout,
    input_handle: HandleValue,
    output_handle: HandleValue,
    capabilities: TerminalCapabilities,
    original_input_mode: ConsoleMode,
    original_output_mode: ConsoleMode,
    raw_mode: bool,
    alternate_screen: bool,
    closed: bool,
}

/// Byte IO backed by the process's Windows console streams.
#[derive(Debug)]
pub struct PhysicalTerminalIo {
    state: Arc<Mutex<WindowsState>>,
    lease: Arc<TerminalOwnershipLease>,
    handles: Arc<TerminalHandleCount>,
}

/// Console-mode, alternate-screen and size operations for Windows.
#[derive(Debug)]
pub struct PhysicalTerminalPlatform {
    state: Arc<Mutex<WindowsState>>,
    lease: Arc<TerminalOwnershipLease>,
    handles: Arc<TerminalHandleCount>,
}

/// An observed Windows process console and its split IO/platform handles.
#[derive(Clone, Debug)]
pub struct PhysicalTerminal {
    io: PhysicalTerminalIo,
    platform: PhysicalTerminalPlatform,
    observation: TerminalObservation,
    ownership_epoch: u64,
}

impl PhysicalTerminal {
    /// Open standard input and output after proving that both are console handles.
    ///
    /// No console mode is changed until the returned platform handle is used by
    /// [`crate::TerminalSession::open`].
    ///
    /// # Errors
    ///
    /// Returns [`TerminalAdapterError::NotTerminal`] when standard handles are
    /// unavailable or are not console handles,
    /// [`TerminalAdapterError::AlreadyOwned`] when another physical session is
    /// active, or a probe error when console mode or size evidence cannot be
    /// read.
    pub fn open() -> Result<Self, TerminalAdapterError> {
        let input_handle = standard_handle(STD_INPUT_HANDLE)?;
        let output_handle = standard_handle(STD_OUTPUT_HANDLE)?;
        let lease = TerminalOwnershipLease::acquire()?;
        let ownership_epoch = lease.epoch();
        let original_input_mode = console_mode(input_handle)
            .map_err(|error| console_mode_error("read Windows input mode", &error))?;
        let original_output_mode = console_mode(output_handle)
            .map_err(|error| console_mode_error("read Windows output mode", &error))?;
        let size = query_size(output_handle)?;
        let capabilities = capabilities_from_environment(true, true, CapabilityEvidence::Supported);
        let state = Arc::new(Mutex::new(WindowsState {
            input: io::stdin(),
            injected_input: VecDeque::new(),
            input_closed: false,
            output: io::stdout(),
            input_handle,
            output_handle,
            capabilities,
            original_input_mode,
            original_output_mode,
            raw_mode: false,
            alternate_screen: false,
            closed: false,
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
                route: TerminalRoute::Windows,
                size,
                capabilities,
                input_is_terminal: true,
                output_is_terminal: true,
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

    /// Return independent handles that share one console ownership state.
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
    pub fn push_input(&self, bytes: &[u8]) -> Result<(), TerminalAdapterError> {
        let mut state = self.state.lock().map_err(|_| TerminalAdapterError::CapabilityProbe)?;
        if state.closed || state.input_closed {
            return Err(TerminalAdapterError::NotTerminal);
        }
        state.injected_input.extend(bytes.iter().copied());
        Ok(())
    }

    /// Mark only the shared input stream closed while keeping output available
    /// for terminal restoration.
    pub fn close_input(&self) -> Result<(), TerminalAdapterError> {
        let mut state = self.state.lock().map_err(|_| TerminalAdapterError::CapabilityProbe)?;
        state.input_closed = true;
        Ok(())
    }

    /// Mark the shared stream closed without closing process handles.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalAdapterError::CapabilityProbe`] when adapter state
    /// cannot be locked.
    pub fn close(&self) -> Result<(), TerminalAdapterError> {
        let mut state = self.state.lock().map_err(|_| TerminalAdapterError::CapabilityProbe)?;
        state.closed = true;
        Ok(())
    }
}

impl TerminalIo for PhysicalTerminalIo {
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        if state.closed || state.input_closed {
            return Err(TerminalIoError::Closed);
        }
        if !state.injected_input.is_empty() {
            let count = bytes.len().min(state.injected_input.len());
            for slot in bytes.iter_mut().take(count) {
                if let Some(value) = state.injected_input.pop_front() {
                    *slot = value;
                }
            }
            return Ok(count);
        }
        state.input.read(bytes).map_err(|error| map_io_error(&error))
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.state.lock().map_err(|_| TerminalIoError::Failed)?;
        if state.closed {
            return Err(TerminalIoError::Closed);
        }
        state.output.write(bytes).map_err(|error| map_io_error(&error))
    }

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

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        let state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed {
            return Err(PlatformError::Failed);
        }
        query_size(state.output_handle).map_err(|_| PlatformError::Failed)
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed {
            return Err(PlatformError::Failed);
        }
        if state.raw_mode {
            return Ok(());
        }
        let input_mode = (state.original_input_mode
            | ENABLE_EXTENDED_FLAGS
            | ENABLE_WINDOW_INPUT
            | ENABLE_VIRTUAL_TERMINAL_INPUT)
            & !(ENABLE_ECHO_INPUT | ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT);
        set_console_mode(state.input_handle, input_mode).map_err(|_| PlatformError::Failed)?;
        state.raw_mode = true;
        let output_mode = state.original_output_mode | ENABLE_VIRTUAL_TERMINAL_PROCESSING;
        if set_console_mode(state.output_handle, output_mode).is_err() {
            if set_console_mode(state.input_handle, state.original_input_mode).is_ok() {
                state.raw_mode = false;
            }
            return Err(PlatformError::Unsupported);
        }
        Ok(())
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.raw_mode {
            return Ok(());
        }
        set_console_mode(state.output_handle, state.original_output_mode)
            .map_err(|_| PlatformError::Failed)?;
        set_console_mode(state.input_handle, state.original_input_mode)
            .map_err(|_| PlatformError::Failed)?;
        state.raw_mode = false;
        Ok(())
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed {
            return Err(PlatformError::Failed);
        }
        if state.alternate_screen {
            return Ok(());
        }
        state.alternate_screen = true;
        write_control(&mut state.output, b"\x1b[?1049h")?;
        Ok(())
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.alternate_screen {
            return Ok(());
        }
        write_control(&mut state.output, b"\x1b[?1049l")?;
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

fn standard_handle(which: u32) -> Result<HandleValue, TerminalAdapterError> {
    // SAFETY: `which` is one of the documented standard-handle selectors and
    // the returned opaque handle is only passed back to Win32 APIs.
    let handle = unsafe { GetStdHandle(which) };
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        return Err(TerminalAdapterError::NotTerminal);
    }
    Ok(handle as HandleValue)
}

fn console_mode(handle: HandleValue) -> io::Result<ConsoleMode> {
    let mut mode = 0;
    // SAFETY: `handle` was obtained from `GetStdHandle`; `mode` is a valid
    // writable pointer for the duration of the call.
    if unsafe { GetConsoleMode(handle as HANDLE, &mut mode) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(mode)
    }
}

fn console_mode_error(operation: &'static str, error: &io::Error) -> TerminalAdapterError {
    if error.raw_os_error().and_then(|code| u32::try_from(code).ok()) == Some(ERROR_INVALID_HANDLE)
    {
        TerminalAdapterError::NotTerminal
    } else {
        adapter_io_error(operation, error)
    }
}

fn set_console_mode(handle: HandleValue, mode: ConsoleMode) -> io::Result<()> {
    // SAFETY: `handle` was validated by `GetConsoleMode` before mode changes;
    // the scalar mode value is supplied by this adapter.
    if unsafe { SetConsoleMode(handle as HANDLE, mode) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn query_size(handle: HandleValue) -> Result<TerminalSize, TerminalAdapterError> {
    let mut info = CONSOLE_SCREEN_BUFFER_INFO::default();
    // SAFETY: `handle` was validated by `GetConsoleMode`; `info` is a valid
    // writable screen-buffer-info destination.
    if unsafe { GetConsoleScreenBufferInfo(handle as HANDLE, &mut info) } == 0 {
        return Err(adapter_io_error("query Windows console size", &io::Error::last_os_error()));
    }
    let columns = i32::from(info.srWindow.Right) - i32::from(info.srWindow.Left) + 1;
    let rows = i32::from(info.srWindow.Bottom) - i32::from(info.srWindow.Top) + 1;
    let columns = u16::try_from(columns).map_err(|_| TerminalAdapterError::SizeUnavailable)?;
    let rows = u16::try_from(rows).map_err(|_| TerminalAdapterError::SizeUnavailable)?;
    let size = TerminalSize::new(columns, rows);
    if size.is_valid() { Ok(size) } else { Err(TerminalAdapterError::SizeUnavailable) }
}

fn write_control(output: &mut Stdout, bytes: &[u8]) -> Result<(), PlatformError> {
    output.write_all(bytes).map_err(|_| PlatformError::Failed)?;
    output.flush().map_err(|_| PlatformError::Failed)
}

fn restore_when_last_handle(state: &Arc<Mutex<WindowsState>>, lease: &Arc<TerminalOwnershipLease>) {
    let Ok(mut state) = state.lock() else {
        lease.poison();
        return;
    };
    let alternate_screen = if state.alternate_screen {
        if write_control(&mut state.output, b"\x1b[?1049l").is_ok() {
            state.alternate_screen = false;
            true
        } else {
            false
        }
    } else {
        true
    };
    let raw_mode = if state.raw_mode {
        let output = set_console_mode(state.output_handle, state.original_output_mode).is_ok();
        let input =
            output && set_console_mode(state.input_handle, state.original_input_mode).is_ok();
        if input {
            state.raw_mode = false;
        }
        input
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
        _ => TerminalIoError::Failed,
    }
}

#[cfg(test)]
mod tests {
    use std::io;

    use windows_sys::Win32::Foundation::ERROR_INVALID_HANDLE;

    use super::console_mode_error;
    use crate::platform::TerminalAdapterError;

    #[test]
    fn invalid_console_handle_is_not_a_terminal() {
        let error = io::Error::from_raw_os_error(
            i32::try_from(ERROR_INVALID_HANDLE).expect("invalid handle code fits i32"),
        );

        assert_eq!(
            console_mode_error("read Windows input mode", &error),
            TerminalAdapterError::NotTerminal
        );
    }

    #[test]
    fn other_console_mode_errors_retain_io_evidence() {
        let error = io::Error::from(io::ErrorKind::PermissionDenied);

        assert_eq!(
            console_mode_error("read Windows input mode", &error),
            TerminalAdapterError::Io {
                operation: "read Windows input mode",
                kind: io::ErrorKind::PermissionDenied,
            }
        );
    }
}
