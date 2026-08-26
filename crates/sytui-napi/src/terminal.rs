//! In-memory terminal boundary owned by one native session.
//!
//! The production host supplies operating-system adapters in the host layer.
//! The binding still needs one concrete terminal owner so frame writes,
//! injected input, resize state, and restoration are coordinated atomically.
//! This bounded adapter keeps those responsibilities behind the native handle
//! and gives tests a deterministic, no-network terminal seam.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use sytui_terminal::{
    PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalSession, TerminalSize, WritePolicy, WriteReceipt,
};

use crate::{BindingError, BindingResult};

/// Default viewport used before a host supplies a resize record.
pub(super) const DEFAULT_COLUMNS: u16 = 80;
pub(super) const DEFAULT_ROWS: u16 = 24;
/// Maximum bytes retained by the native output boundary by default.
pub(super) const DEFAULT_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug)]
struct TerminalBuffer {
    input: VecDeque<u8>,
    output: VecDeque<u8>,
    maximum_output: usize,
    closed: bool,
}

#[derive(Clone, Debug)]
struct NativeTerminalIo {
    buffer: Arc<Mutex<TerminalBuffer>>,
}

impl NativeTerminalIo {
    fn new(maximum_output: usize) -> Self {
        Self {
            buffer: Arc::new(Mutex::new(TerminalBuffer {
                input: VecDeque::new(),
                output: VecDeque::new(),
                maximum_output,
                closed: false,
            })),
        }
    }

    fn push_input(&self, bytes: &[u8]) -> BindingResult<()> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("native terminal buffer lock is poisoned"))?;
        if buffer.closed {
            return Err(BindingError::invalid_state("native terminal is closed"));
        }
        buffer.input.extend(bytes.iter().copied());
        Ok(())
    }

    fn output_len(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("native terminal buffer lock is poisoned"))?;
        Ok(buffer.output.len())
    }

    fn maximum_output(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("native terminal buffer lock is poisoned"))?;
        Ok(buffer.maximum_output)
    }

    fn can_accept(&self, length: usize) -> BindingResult<bool> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("native terminal buffer lock is poisoned"))?;
        Ok(length <= buffer.maximum_output.saturating_sub(buffer.output.len()))
    }

    fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("native terminal buffer lock is poisoned"))?;
        if buffer.closed {
            return Err(BindingError::invalid_state("native terminal is closed"));
        }
        let count = maximum.min(buffer.output.len());
        Ok(buffer.output.drain(..count).collect())
    }

    fn close(&self) -> BindingResult<()> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("native terminal buffer lock is poisoned"))?;
        buffer.closed = true;
        buffer.input.clear();
        Ok(())
    }
}

impl TerminalIo for NativeTerminalIo {
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        let mut buffer = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if buffer.closed {
            return Err(TerminalIoError::Closed);
        }
        let count = bytes.len().min(buffer.input.len());
        if count == 0 {
            return Err(TerminalIoError::WouldBlock);
        }
        for slot in bytes.iter_mut().take(count) {
            if let Some(value) = buffer.input.pop_front() {
                *slot = value;
            }
        }
        Ok(count)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut buffer = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if buffer.closed {
            return Err(TerminalIoError::Closed);
        }
        if bytes.len() > buffer.maximum_output.saturating_sub(buffer.output.len()) {
            return Err(TerminalIoError::WouldBlock);
        }
        buffer.output.extend(bytes.iter().copied());
        Ok(bytes.len())
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        let buffer = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if buffer.closed { Err(TerminalIoError::Closed) } else { Ok(()) }
    }
}

#[derive(Debug)]
struct PlatformState {
    capabilities: TerminalCapabilities,
    size: TerminalSize,
    raw_mode: bool,
    alternate_screen: bool,
}

#[derive(Clone, Debug)]
struct NativeTerminalPlatform {
    state: Arc<Mutex<PlatformState>>,
}

impl NativeTerminalPlatform {
    fn new(columns: u16, rows: u16) -> Self {
        Self {
            state: Arc::new(Mutex::new(PlatformState {
                capabilities: TerminalCapabilities::supported(),
                size: TerminalSize::new(columns, rows),
                raw_mode: false,
                alternate_screen: false,
            })),
        }
    }

    fn set_size(&self, size: TerminalSize) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal platform lock is poisoned"))?;
        state.size = size;
        Ok(())
    }

    fn close(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal platform lock is poisoned"))?;
        state.raw_mode = false;
        state.alternate_screen = false;
        Ok(())
    }
}

impl TerminalPlatform for NativeTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        self.state
            .lock()
            .map_or_else(|_| TerminalCapabilities::unavailable(), |state| state.capabilities)
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        self.state.lock().map(|state| state.size).map_err(|_| PlatformError::Failed)
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.capabilities.raw_mode {
            return Err(PlatformError::Unsupported);
        }
        state.raw_mode = true;
        Ok(())
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        state.raw_mode = false;
        Ok(())
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if !state.capabilities.alternate_screen {
            return Err(PlatformError::Unsupported);
        }
        state.alternate_screen = true;
        Ok(())
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        let mut state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        state.alternate_screen = false;
        Ok(())
    }
}

/// Concrete terminal owner used by one native session.
pub(super) struct NativeTerminal {
    session: TerminalSession<NativeTerminalIo, NativeTerminalPlatform>,
    io: NativeTerminalIo,
    platform: NativeTerminalPlatform,
}

impl NativeTerminal {
    pub(super) fn new(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<Self> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        if maximum_output == 0 {
            return Err(BindingError::invalid_input(
                "native terminal output limit must be non-zero",
            ));
        }
        let io = NativeTerminalIo::new(maximum_output);
        let platform = NativeTerminalPlatform::new(columns, rows);
        let session = TerminalSession::open(io.clone(), platform.clone()).map_err(|error| {
            BindingError::internal(format!("native terminal failed to open: {error}"))
        })?;
        Ok(Self { session, io, platform })
    }

    pub(super) fn capabilities(&self) -> TerminalCapabilities {
        self.session.capabilities()
    }

    pub(super) fn feed_input(&self, bytes: &[u8]) -> BindingResult<()> {
        self.io.push_input(bytes)
    }

    pub(super) fn read_bytes(&mut self, maximum: usize) -> BindingResult<Vec<u8>> {
        self.session.read_bytes(maximum).map(sytui_terminal::ByteInput::into_inner).map_err(|error| {
            BindingError::invalid_state(format!("native terminal input failed: {error}"))
        })
    }

    pub(super) fn can_accept_output(&self, bytes: usize) -> BindingResult<bool> {
        self.io.can_accept(bytes)
    }

    pub(super) fn write_frame(
        &mut self,
        bytes: &[u8],
        maximum_writes: usize,
    ) -> BindingResult<WriteReceipt> {
        let maximum_bytes = self.io.maximum_output()?;
        self.session
            .write_frame_with_policy(bytes, WritePolicy::new(maximum_bytes, maximum_writes))
            .map_err(|error| {
                BindingError::invalid_state(format!("native terminal output failed: {error}"))
            })
    }

    pub(super) fn resize(&mut self, columns: u16, rows: u16) -> BindingResult<TerminalSize> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        self.platform.set_size(TerminalSize::new(columns, rows))?;
        self.session.resize().map_err(|error| {
            BindingError::invalid_state(format!("native terminal resize failed: {error}"))
        })
    }

    pub(super) fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        self.io.take_output(maximum)
    }

    pub(super) fn output_len(&self) -> BindingResult<usize> {
        self.io.output_len()
    }

    pub(super) fn maximum_output(&self) -> BindingResult<usize> {
        self.io.maximum_output()
    }

    pub(super) fn close(&mut self) -> BindingResult<()> {
        self.session.close().map_err(|error| {
            BindingError::internal(format!("native terminal restore failed: {error}"))
        })?;
        self.io.close()?;
        self.platform.close()
    }
}

impl Drop for NativeTerminal {
    fn drop(&mut self) {
        let _ = self.session.close();
        let _ = self.io.close();
        let _ = self.platform.close();
    }
}
