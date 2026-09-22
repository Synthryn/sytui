use super::model::{RestoreError, RestoreOutcome, TerminalSession};
use crate::{TerminalIo, TerminalPlatform};

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Closes the session by applying [`Self::restore`].
    ///
    /// # Errors
    ///
    /// Returns [`RestoreError`] when one or more owned modes remain unrestored.
    pub fn close(&mut self) -> Result<RestoreOutcome, RestoreError> {
        self.restore()
    }
}

impl<IO, PLATFORM> Drop for TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    fn drop(&mut self) {
        let _ = self.restore();
    }
}
