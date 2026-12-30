//! What the process that outlives this one has to put back on the terminal should this one die.

use super::{NativeTerminal, NativeTerminalBackend};

impl NativeTerminal {
    /// Leave the bytes that undo what is changed on the terminal now with the watcher.
    pub(super) fn note_changes(&mut self) {
        let NativeTerminalBackend::Physical { session, .. } = &self.backend else { return };
        let bytes = session.changed_settings().restore_bytes();
        if bytes == self.noted_changes {
            return;
        }
        #[cfg(unix)]
        crate::held_stderr::note_changes(&bytes);
        self.noted_changes = bytes;
    }
}
