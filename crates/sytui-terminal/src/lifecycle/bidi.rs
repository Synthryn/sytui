//! Whether the terminal reorders right-to-left text itself (ECMA-48 BDSM, mode 8).

use super::model::{Operation, RETRY_BIDI_LAYOUT, SessionError, TerminalSession};
use crate::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};

/// The terminal lays out what is written to it in reading order.
pub(super) const BIDI_LAYOUT_ENABLE: &[u8] = b"\x1b[8h";
pub(super) const BIDI_LAYOUT_DISABLE: &[u8] = b"\x1b[8l";

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Has the terminal lay out right-to-left text (`CSI 8 h`). Only for one that said the mode is
    /// off: release, suspend, and restore switch it off again, and doing that where it was on
    /// would leave the shell with reversed text.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn acquire_bidi_layout(&mut self) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_BIDI_LAYOUT)?;
        if self.bidi_layout && self.control_retry & RETRY_BIDI_LAYOUT == 0 {
            return Ok(());
        }
        match self.write_control_for(BIDI_LAYOUT_ENABLE, true) {
            Ok(()) => {
                self.bidi_layout = true;
                self.control_retry &= !RETRY_BIDI_LAYOUT;
                Ok(())
            }
            Err(error) => {
                self.bidi_layout |= error.accepted > 0;
                self.control_retry |= RETRY_BIDI_LAYOUT;
                Err(SessionError::Io(error.error))
            }
        }
    }

    pub(super) const fn pending_bidi_layout(&self) -> bool {
        self.bidi_layout || self.control_retry & RETRY_BIDI_LAYOUT != 0
    }

    pub(super) fn release_bidi_layout(&mut self) -> Result<(), TerminalIoError> {
        if !self.pending_bidi_layout() {
            return Ok(());
        }
        match self.write_control(BIDI_LAYOUT_DISABLE) {
            Ok(()) => {
                self.bidi_layout = false;
                self.control_retry &= !RETRY_BIDI_LAYOUT;
                Ok(())
            }
            Err(error) => {
                self.control_retry |= RETRY_BIDI_LAYOUT;
                Err(error.error)
            }
        }
    }
}
