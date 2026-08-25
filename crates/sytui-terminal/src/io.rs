use crate::{TerminalCapabilities, TerminalSize};

/// Errors returned by injected terminal byte IO.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalIoError {
    /// No input is currently available without blocking.
    WouldBlock,
    /// The input or output stream has been closed.
    Closed,
    /// The adapter encountered an IO failure that is intentionally opaque to
    /// callers at this boundary.
    Failed,
}

/// Errors returned by injected terminal platform operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlatformError {
    /// The requested mode or query is not supported by this platform.
    Unsupported,
    /// The operation failed without exposing an arbitrary platform cause.
    Failed,
}

/// Byte-oriented input and output owned by a terminal session.
pub trait TerminalIo {
    /// Reads at most `buffer.len()` bytes into `buffer`.
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError>;

    /// Writes bytes and returns the number accepted by the adapter.
    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError>;

    /// Flushes bytes accepted by [`Self::write`].
    fn flush(&mut self) -> Result<(), TerminalIoError>;
}

/// Platform operations injected into [`crate::TerminalSession`].
pub trait TerminalPlatform {
    /// Returns capabilities observed by the adapter without reading ambient
    /// framework state.
    fn capabilities(&self) -> TerminalCapabilities;

    /// Queries the current terminal dimensions.
    fn size(&self) -> Result<TerminalSize, PlatformError>;

    /// Enables raw input mode.
    fn enable_raw_mode(&mut self) -> Result<(), PlatformError>;

    /// Restores the input mode that preceded this session.
    fn disable_raw_mode(&mut self) -> Result<(), PlatformError>;

    /// Enters the alternate screen buffer.
    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError>;

    /// Leaves the alternate screen buffer.
    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError>;
}
