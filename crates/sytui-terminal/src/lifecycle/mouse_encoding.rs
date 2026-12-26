//! The mouse modes: which events are reported, and in SGR cells or in pixels.

use super::model::{Operation, RETRY_SGR_MOUSE, SessionError, TerminalSession};
use crate::{PlatformError, TerminalIo, TerminalPlatform};

/// Click, drag and any-motion reporting. A terminal keeps the last of these it knows, so one that
/// lacks any-motion still reports clicks and drags.
const MOUSE_TRACKING_ENABLE: &[u8] = b"\x1b[?1000h\x1b[?1002h\x1b[?1003h";
const MOUSE_TRACKING_DISABLE: &[u8] = b"\x1b[?1003l\x1b[?1002l\x1b[?1000l";
// The same modes around XTSHIFTESCAPE, which asks for Shift+click instead of leaving it to the
// terminal's own selection.
const MOUSE_AND_SHIFT_ENABLE: &[u8] = b"\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[>1s";
const MOUSE_AND_SHIFT_DISABLE: &[u8] = b"\x1b[>0s\x1b[?1003l\x1b[?1002l\x1b[?1000l";

pub(super) fn mouse_tracking_bytes(enabled: bool, shift_click: bool) -> &'static [u8] {
    match (enabled, shift_click) {
        (true, false) => MOUSE_TRACKING_ENABLE,
        (false, false) => MOUSE_TRACKING_DISABLE,
        (true, true) => MOUSE_AND_SHIFT_ENABLE,
        (false, true) => MOUSE_AND_SHIFT_DISABLE,
    }
}

/// SGR mouse encoding, held only while the mouse is tracked.
const SGR_MOUSE_ENABLE: &[u8] = b"\x1b[?1006h";
const SGR_MOUSE_DISABLE: &[u8] = b"\x1b[?1006l";
/// The same with pixel positions (mode 1016), for a terminal that answered for it.
const PIXEL_MOUSE_ENABLE: &[u8] = b"\x1b[?1006h\x1b[?1016h";
const PIXEL_MOUSE_DISABLE: &[u8] = b"\x1b[?1016l\x1b[?1006l";

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Has mouse reports carry pixel positions (`CSI ? 1016 h`) whenever the mouse is held.
    ///
    /// # Errors
    ///
    /// Returns an error when writing to the terminal fails.
    pub fn acquire_pixel_mouse(&mut self) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        if self.pixel_mouse {
            return Ok(());
        }
        self.ensure_control_ready(Operation::Write, RETRY_SGR_MOUSE)?;
        self.pixel_mouse = true;
        if self.sgr_mouse {
            self.write_control_for(self.sgr_mouse_bytes(true), true)
                .map_err(|error| SessionError::Io(error.error))?;
        }
        Ok(())
    }

    pub(super) const fn sgr_mouse_bytes(&self, enabled: bool) -> &'static [u8] {
        match (enabled, self.pixel_mouse) {
            (true, false) => SGR_MOUSE_ENABLE,
            (false, false) => SGR_MOUSE_DISABLE,
            (true, true) => PIXEL_MOUSE_ENABLE,
            (false, true) => PIXEL_MOUSE_DISABLE,
        }
    }
}

#[cfg(test)]
mod shift_click_tests {
    use super::mouse_tracking_bytes;

    #[test]
    fn shift_reporting_is_asked_for_only_when_on_and_given_back_first() {
        assert!(!mouse_tracking_bytes(true, false).ends_with(b"s"));
        assert!(mouse_tracking_bytes(true, true).ends_with(b"\x1b[>1s"));
        assert!(mouse_tracking_bytes(false, true).starts_with(b"\x1b[>0s"));
    }
}
