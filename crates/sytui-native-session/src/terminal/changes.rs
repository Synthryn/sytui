//! What the process that outlives this one has to put back on the terminal should this one die.

use super::split_footer::{Keys, SplitFooter};
use super::{NativeTerminal, NativeTerminalBackend};
use sytui_terminal::CLEAR_KEYBOARD_FLAGS;

impl NativeTerminal {
    /// Leave the bytes that undo what is changed on the terminal now with the watcher.
    pub(super) fn note_changes(&mut self) {
        let NativeTerminalBackend::Physical { session, .. } = &self.backend else { return };
        let shows_overlay = self.split_footer.as_ref().is_some_and(SplitFooter::shows_overlay);
        let mut bytes = if shows_overlay {
            // The restore bytes before these reached the other screen; each keeps flags of its own.
            [Keys::of(self.keys_disambiguated()).leave().as_slice(), CLEAR_KEYBOARD_FLAGS].concat()
        } else {
            Vec::new()
        };
        bytes.extend(session.changed_settings().restore_bytes());
        if bytes == self.noted_changes {
            return;
        }
        #[cfg(unix)]
        crate::held_stderr::note_changes(&bytes);
        self.noted_changes = bytes;
    }
}
