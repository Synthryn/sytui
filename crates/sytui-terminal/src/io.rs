use std::time::Duration;

use crate::{TerminalCapabilities, TerminalSize};

/// Errors returned by injected terminal byte IO.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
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
#[non_exhaustive]
pub enum PlatformError {
    /// The requested mode or query is not supported by this platform.
    Unsupported,
    /// The operation failed without exposing an arbitrary platform cause.
    Failed,
}

/// Byte-oriented input and output owned by a terminal session.
pub trait TerminalIo {
    /// Reads at most `buffer.len()` bytes into `buffer`.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalIoError::WouldBlock`] when no input is available,
    /// [`TerminalIoError::Closed`] when the stream is closed, or
    /// [`TerminalIoError::Failed`] when the adapter reports an opaque failure.
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError>;

    /// Writes bytes and returns the number accepted by the adapter.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalIoError::Closed`] when the stream is closed or
    /// [`TerminalIoError::Failed`] when the adapter reports an opaque failure.
    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError>;

    /// Flushes bytes accepted by [`Self::write`].
    ///
    /// # Errors
    ///
    /// Returns [`TerminalIoError::Closed`] when the stream is closed or
    /// [`TerminalIoError::Failed`] when the adapter reports an opaque failure.
    fn flush(&mut self) -> Result<(), TerminalIoError>;

    /// Waits up to `timeout` for the output to accept bytes again after a write
    /// returned [`TerminalIoError::WouldBlock`].
    ///
    /// Returns `true` when the adapter waited (the output became writable or
    /// the whole timeout passed). The default returns `false` at once: the
    /// adapter cannot observe writability, so the caller spaces its bounded
    /// retries itself.
    fn wait_writable(&mut self, timeout: Duration) -> bool {
        let _ = timeout;
        false
    }

    /// Drops the writes this adapter accepted and still holds, except one the terminal has a part
    /// of. Returns `true` when bytes were dropped and the terminal has had none at all. Adapters
    /// that hold nothing ignore it.
    fn discard_held(&mut self) -> bool {
        false
    }
}

/// Platform operations injected into [`crate::TerminalSession`].
pub trait TerminalPlatform {
    /// Returns capabilities observed by the adapter without reading ambient
    /// framework state.
    fn capabilities(&self) -> TerminalCapabilities;

    /// Queries the current terminal dimensions.
    ///
    /// # Errors
    ///
    /// Returns [`PlatformError::Unsupported`] when dimensions are unavailable
    /// or [`PlatformError::Failed`] when the platform query fails.
    fn size(&self) -> Result<TerminalSize, PlatformError>;

    /// Enables raw input mode.
    ///
    /// # Errors
    ///
    /// Returns [`PlatformError::Unsupported`] when raw mode is unavailable or
    /// [`PlatformError::Failed`] when enabling it fails.
    fn enable_raw_mode(&mut self) -> Result<(), PlatformError>;

    /// Restores the input mode that preceded this session.
    ///
    /// # Errors
    ///
    /// Returns [`PlatformError::Unsupported`] when restoration is unavailable
    /// or [`PlatformError::Failed`] when restoring the mode fails.
    fn disable_raw_mode(&mut self) -> Result<(), PlatformError>;

    /// Takes the alternate screen buffer and returns the control that enters it, for the session
    /// to write ahead of its other output; empty when the screen needs none. From then on
    /// [`Self::leave_alternate_screen`] gives the screen back.
    ///
    /// # Errors
    ///
    /// Returns [`PlatformError::Unsupported`] when the alternate screen is
    /// unavailable or [`PlatformError::Failed`] when taking it fails.
    fn enter_alternate_screen(&mut self) -> Result<&'static [u8], PlatformError>;

    /// Leaves the alternate screen buffer.
    ///
    /// # Errors
    ///
    /// Returns [`PlatformError::Unsupported`] when the alternate screen is
    /// unavailable or [`PlatformError::Failed`] when leaving it fails.
    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError>;

    /// The control from [`Self::enter_alternate_screen`] never reached the terminal, so there is
    /// no alternate screen to leave.
    fn forget_alternate_screen(&mut self) {}

    /// Sets how long a mode control (leaving the alternate screen) waits with no byte
    /// accepted before it fails; accepted bytes renew the wait. `None` returns to the platform's
    /// own short bound. Platforms whose controls never wait ignore it.
    fn set_control_write_window(&mut self, _window: Option<std::time::Duration>) {}

    /// Leaving raw mode first waits up to `window` for replies that are still on the way.
    fn expect_replies_within(&mut self, _window: std::time::Duration) {}

    /// Leaving raw mode next asks for the terminal's status and briefly waits for the answer, so
    /// no reply reaches the shell. `earlier` status questions are answered before it. Platforms
    /// that cannot be suspended ignore it.
    fn ask_closing_question(&mut self, _earlier: usize) {}

    /// Whether the terminal itself is gone, closed or disconnected, so no mode is left to restore.
    fn hung_up(&self) -> bool {
        false
    }
}
