use super::model::{RestoreError, RestoreOutcome, TerminalSession};
use crate::{TerminalIo, TerminalPlatform};

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    pub(super) fn close_probes(&mut self) {
        self.probes.close();
        self.probe_input.clear();
        self.probe_input_bytes = 0;
    }

    /// Hand automatic restoration to a separate terminal-mode owner.
    ///
    /// After this call, `Drop` does not attempt restoration. The caller must
    /// call [`Self::restore`] or ensure an independent owner does so.
    #[doc(hidden)]
    pub fn transfer_restore_ownership_to_external_owner(&mut self) {
        self.restore_on_drop = false;
    }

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
        if self.restore_on_drop {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.restore();
        }
    }
}
