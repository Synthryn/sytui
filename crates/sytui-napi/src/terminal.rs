//! Native terminal construction and ownership.
//!
//! A native session first attempts to open the process terminal through the
//! operating-system adapter supplied by `sytui-terminal`. Non-interactive
//! consumers use an explicit headless injected boundary instead; this keeps
//! packed tests deterministic without pretending that a pipe supports raw
//! mode, alternate screen, or terminal capabilities.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use sytui_terminal::{
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, PlatformError,
    TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform, TerminalSession,
    TerminalSize, WritePolicy, WriteReceipt,
};

use crate::{BindingError, BindingResult};

/// Default viewport used before a headless host supplies a resize record.
pub(super) const DEFAULT_COLUMNS: u16 = 80;
pub(super) const DEFAULT_ROWS: u16 = 24;
/// Maximum bytes retained by a headless native output boundary by default.
pub(super) const DEFAULT_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug)]
struct InjectedTerminalBuffer {
    input: VecDeque<u8>,
    output: VecDeque<u8>,
    maximum_output: usize,
    closed: bool,
}

#[derive(Clone, Debug)]
struct InjectedTerminalIo {
    buffer: Arc<Mutex<InjectedTerminalBuffer>>,
}

impl InjectedTerminalIo {
    fn new(maximum_output: usize) -> Self {
        Self {
            buffer: Arc::new(Mutex::new(InjectedTerminalBuffer {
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
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        if buffer.closed {
            return Err(BindingError::invalid_state("injected native terminal is closed"));
        }
        buffer.input.extend(bytes.iter().copied());
        Ok(())
    }

    fn output_len(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        Ok(buffer.output.len())
    }

    fn maximum_output(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        Ok(buffer.maximum_output)
    }

    fn can_accept(&self, length: usize) -> BindingResult<bool> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        Ok(length <= buffer.maximum_output.saturating_sub(buffer.output.len()))
    }

    fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        if buffer.closed {
            return Err(BindingError::invalid_state("injected native terminal is closed"));
        }
        let count = maximum.min(buffer.output.len());
        Ok(buffer.output.drain(..count).collect())
    }

    fn close(&self) -> BindingResult<()> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        buffer.closed = true;
        buffer.input.clear();
        Ok(())
    }
}

impl TerminalIo for InjectedTerminalIo {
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
struct InjectedTerminalPlatformState {
    capabilities: TerminalCapabilities,
    size: TerminalSize,
    closed: bool,
}

#[derive(Clone, Debug)]
struct InjectedTerminalPlatform {
    state: Arc<Mutex<InjectedTerminalPlatformState>>,
}

impl InjectedTerminalPlatform {
    fn new(columns: u16, rows: u16) -> Self {
        Self {
            state: Arc::new(Mutex::new(InjectedTerminalPlatformState {
                capabilities: TerminalCapabilities::unavailable(),
                size: TerminalSize::new(columns, rows),
                closed: false,
            })),
        }
    }

    fn set_size(&self, size: TerminalSize) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("injected terminal platform lock is poisoned"))?;
        state.size = size;
        Ok(())
    }

    fn close(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("injected terminal platform lock is poisoned"))?;
        state.closed = true;
        Ok(())
    }
}

impl TerminalPlatform for InjectedTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        self.state
            .lock()
            .map_or_else(|_| TerminalCapabilities::unavailable(), |state| state.capabilities)
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        let state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed { Err(PlatformError::Failed) } else { Ok(state.size) }
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        Ok(())
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Ok(())
    }
}

enum NativeTerminalBackend {
    Physical {
        session: TerminalSession<PhysicalTerminalIo, PhysicalTerminalPlatform>,
        io: PhysicalTerminalIo,
        maximum_output: usize,
    },
    Injected {
        session: TerminalSession<InjectedTerminalIo, InjectedTerminalPlatform>,
        io: InjectedTerminalIo,
        platform: InjectedTerminalPlatform,
    },
}

impl std::fmt::Debug for NativeTerminalBackend {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Physical { .. } => "NativeTerminalBackend::Physical",
            Self::Injected { .. } => "NativeTerminalBackend::Injected",
        })
    }
}

/// Concrete terminal owner used by one native session.
pub(super) struct NativeTerminal {
    backend: NativeTerminalBackend,
}

impl NativeTerminal {
    /// Construct the native terminal route. Process stdio is preferred when it
    /// is a proven interactive terminal; pipes and test consumers use the
    /// explicitly mode-free injected route.
    pub(super) fn new(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<Self> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        if maximum_output == 0 {
            return Err(BindingError::invalid_input(
                "native terminal output limit must be non-zero",
            ));
        }
        match PhysicalTerminal::open() {
            Ok(physical) => Self::from_physical(&physical, maximum_output),
            Err(sytui_terminal::TerminalAdapterError::NotTerminal) => {
                Self::new_injected(columns, rows, maximum_output)
            }
            Err(error) => Err(BindingError::internal(format!(
                "native physical terminal could not be opened: {error}"
            ))),
        }
    }

    fn from_physical(physical: &PhysicalTerminal, maximum_output: usize) -> BindingResult<Self> {
        let (io, platform) = physical.split();
        let session = TerminalSession::open(io.clone(), platform).map_err(|error| {
            BindingError::internal(format!("native physical terminal failed to open: {error}"))
        })?;
        Ok(Self { backend: NativeTerminalBackend::Physical { session, io, maximum_output } })
    }

    fn new_injected(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<Self> {
        let io = InjectedTerminalIo::new(maximum_output);
        let platform = InjectedTerminalPlatform::new(columns, rows);
        let session =
            TerminalSession::open_headless(io.clone(), platform.clone()).map_err(|error| {
                BindingError::internal(format!("injected native terminal failed to open: {error}"))
            })?;
        Ok(Self { backend: NativeTerminalBackend::Injected { session, io, platform } })
    }

    pub(super) fn capabilities(&self) -> TerminalCapabilities {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.capabilities(),
            NativeTerminalBackend::Injected { session, .. } => session.capabilities(),
        }
    }

    pub(super) fn feed_input(&self, bytes: &[u8]) -> BindingResult<()> {
        match &self.backend {
            NativeTerminalBackend::Physical { io, .. } => io.push_input(bytes).map_err(|error| {
                BindingError::invalid_state(format!(
                    "native physical terminal input failed: {error}"
                ))
            }),
            NativeTerminalBackend::Injected { io, .. } => io.push_input(bytes),
        }
    }

    pub(super) fn read_bytes(&mut self, maximum: usize) -> BindingResult<Vec<u8>> {
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.read_bytes(maximum),
            NativeTerminalBackend::Injected { session, .. } => session.read_bytes(maximum),
        };
        result.map(sytui_terminal::ByteInput::into_inner).map_err(|error| {
            BindingError::invalid_state(format!("native terminal input failed: {error}"))
        })
    }

    pub(super) fn can_accept_output(&self, bytes: usize) -> BindingResult<bool> {
        match &self.backend {
            NativeTerminalBackend::Physical { maximum_output, .. } => Ok(bytes <= *maximum_output),
            NativeTerminalBackend::Injected { io, .. } => io.can_accept(bytes),
        }
    }

    pub(super) fn write_frame(
        &mut self,
        bytes: &[u8],
        maximum_writes: usize,
    ) -> BindingResult<WriteReceipt> {
        let maximum_bytes = match &self.backend {
            NativeTerminalBackend::Physical { maximum_output, .. } => *maximum_output,
            NativeTerminalBackend::Injected { io, .. } => io.maximum_output()?,
        };
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session
                .write_frame_with_policy(bytes, WritePolicy::new(maximum_bytes, maximum_writes)),
            NativeTerminalBackend::Injected { session, .. } => session
                .write_frame_with_policy(bytes, WritePolicy::new(maximum_bytes, maximum_writes)),
        };
        result.map_err(|error| {
            BindingError::invalid_state(format!("native terminal output failed: {error}"))
        })
    }

    pub(super) fn resize(&mut self, columns: u16, rows: u16) -> BindingResult<TerminalSize> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.resize().map_err(|error| {
                BindingError::invalid_state(format!(
                    "native physical terminal resize failed: {error}"
                ))
            }),
            NativeTerminalBackend::Injected { session, platform, .. } => {
                platform.set_size(TerminalSize::new(columns, rows))?;
                session.resize().map_err(|error| {
                    BindingError::invalid_state(format!(
                        "injected native terminal resize failed: {error}"
                    ))
                })
            }
        }
    }

    pub(super) fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        match &self.backend {
            NativeTerminalBackend::Physical { .. } => Ok(Vec::new()),
            NativeTerminalBackend::Injected { io, .. } => io.take_output(maximum),
        }
    }

    pub(super) fn output_len(&self) -> BindingResult<usize> {
        match &self.backend {
            NativeTerminalBackend::Physical { .. } => Ok(0),
            NativeTerminalBackend::Injected { io, .. } => io.output_len(),
        }
    }

    pub(super) fn maximum_output(&self) -> BindingResult<usize> {
        match &self.backend {
            NativeTerminalBackend::Physical { maximum_output, .. } => Ok(*maximum_output),
            NativeTerminalBackend::Injected { io, .. } => io.maximum_output(),
        }
    }

    pub(super) fn close(&mut self) -> BindingResult<()> {
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, io, .. } => {
                session.close().map_err(|error| {
                    BindingError::internal(format!(
                        "native physical terminal restore failed: {error}"
                    ))
                })?;
                io.close().map_err(|error| {
                    BindingError::internal(format!(
                        "native physical terminal close failed: {error}"
                    ))
                })
            }
            NativeTerminalBackend::Injected { session, io, platform } => {
                session.close().map_err(|error| {
                    BindingError::internal(format!(
                        "injected native terminal restore failed: {error}"
                    ))
                })?;
                io.close()?;
                platform.close()?;
                Ok(())
            }
        }
    }
}

impl Drop for NativeTerminal {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::{NativeTerminal, TerminalSize};

    #[test]
    fn injected_resize_updates_the_session_platform() {
        let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");

        assert_eq!(terminal.resize(100, 30).expect("resize"), TerminalSize::new(100, 30));
        assert_eq!(terminal.resize(120, 40).expect("second resize"), TerminalSize::new(120, 40));
    }
}
