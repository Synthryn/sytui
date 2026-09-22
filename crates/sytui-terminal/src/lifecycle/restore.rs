use super::model::{
    ControlWriteError, LifecycleState, Operation, RETRY_CURSOR, RETRY_OUTPUT,
    RETRY_SYNCHRONIZED_OUTPUT, RestoreError, RestoreOutcome, SessionError, SuspendSnapshot,
    TerminalSession,
};
use crate::output::{
    END_SYNCHRONIZED_OUTPUT, PendingControl, RESET_STYLE, SHOW_CURSOR, STRING_TERMINATOR,
};
use crate::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Enter or leave DEC synchronized output when the capability is present.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, unsupported, or the platform write fails.
    pub fn set_synchronized_output(&mut self, enabled: bool) -> Result<(), SessionError> {
        self.ensure_control_ready(Operation::SynchronizedOutput, RETRY_SYNCHRONIZED_OUTPUT)?;
        if !self.capabilities.synchronized_output {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        if enabled == self.intent.synchronized_output
            && self.control_retry & RETRY_SYNCHRONIZED_OUTPUT == 0
        {
            return Ok(());
        }
        let bytes: &[u8] = if enabled { b"\x1b[?2026h" } else { b"\x1b[?2026l" };
        let previous = self.intent.synchronized_output;
        match self.write_control(bytes) {
            Ok(()) => {
                self.intent.synchronized_output = enabled;
                self.control_retry &= !RETRY_SYNCHRONIZED_OUTPUT;
                Ok(())
            }
            Err(error) => {
                self.control_retry |= RETRY_SYNCHRONIZED_OUTPUT;
                if error.accepted > 0 {
                    self.intent.synchronized_output = previous || enabled;
                }
                Err(SessionError::Io(error.error))
            }
        }
    }

    /// Set cursor visibility and remember a hidden cursor for restoration.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, unsupported, or the platform write fails.
    pub fn set_cursor_visible(&mut self, visible: bool) -> Result<(), SessionError> {
        self.ensure_control_ready(Operation::Cursor, RETRY_CURSOR)?;
        if !self.capabilities.cursor {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        if visible != self.intent.cursor_hidden && self.control_retry & RETRY_CURSOR == 0 {
            return Ok(());
        }
        let bytes: &[u8] = if visible { b"\x1b[?25h" } else { b"\x1b[?25l" };
        let previous = self.intent.cursor_hidden;
        match self.write_control(bytes) {
            Ok(()) => {
                self.intent.cursor_hidden = !visible;
                self.control_retry &= !RETRY_CURSOR;
                Ok(())
            }
            Err(error) => {
                self.control_retry |= RETRY_CURSOR;
                if error.accepted > 0 {
                    self.intent.cursor_hidden = previous || !visible;
                }
                Err(SessionError::Io(error.error))
            }
        }
    }

    /// Restores modes owned by this session and permanently closes probes.
    /// A partial failure is retryable and does not destroy probe state.
    ///
    /// # Errors
    ///
    /// Returns [`RestoreError`] when one or more owned modes remain unrestored;
    /// retrying the operation attempts only those modes.
    pub fn restore(&mut self) -> Result<RestoreOutcome, RestoreError> {
        self.restore_modes(false)
    }

    /// Temporarily restores owned terminal modes while preserving probes and
    /// queued input for a later [`Self::reacquire`].
    ///
    /// # Errors
    ///
    /// Returns [`RestoreError`] when one or more owned modes remain unrestored;
    /// retrying the operation attempts only those modes.
    pub fn suspend(&mut self) -> Result<RestoreOutcome, RestoreError> {
        if self.suspend_snapshot.is_none() && self.state != LifecycleState::Restored {
            self.suspend_snapshot = Some(SuspendSnapshot {
                intent: self.pending_restore_intent(),
                output_fenced: self.output_fenced,
            });
        }
        self.restore_modes(true)
    }

    pub(super) fn restore_modes(
        &mut self,
        preserve_probes: bool,
    ) -> Result<RestoreOutcome, RestoreError> {
        if self.state == LifecycleState::Restored {
            if !preserve_probes {
                self.close_probes();
                self.suspend_snapshot = None;
            }
            return Ok(RestoreOutcome::AlreadyRestored);
        }

        self.state = LifecycleState::Restoring;
        let mut alternate_screen = None;
        let mut raw_mode = None;
        let mut output = None;

        if let Err(error) = self.cleanup_output() {
            output = Some(error);
        }

        if self.intent.alternate_screen {
            match self.platform.leave_alternate_screen() {
                Ok(()) => self.intent.alternate_screen = false,
                Err(error) => alternate_screen = Some(error),
            }
        }
        if self.intent.raw_mode {
            match self.platform.disable_raw_mode() {
                Ok(()) => self.intent.raw_mode = false,
                Err(error) => raw_mode = Some(error),
            }
        }

        let remaining = self.pending_restore_intent();
        if remaining.is_empty() && !self.output.needs_cleanup() && self.control_retry == 0 {
            self.state = LifecycleState::Restored;
            if !preserve_probes {
                self.close_probes();
                self.suspend_snapshot = None;
            }
            Ok(RestoreOutcome::Restored)
        } else {
            self.state = LifecycleState::RestorePending;
            Err(RestoreError { alternate_screen, raw_mode, output, remaining })
        }
    }

    fn close_probes(&mut self) {
        self.probes.close();
        self.probe_input.clear();
        self.probe_input_bytes = 0;
    }

    pub(super) fn abort_interrupted_output(&mut self, made_progress: bool) {
        if !made_progress && !self.output.needs_cleanup() {
            return;
        }
        self.output.retain_cleanup_ownership();
        let _ = self.cleanup_output();
    }

    pub(super) fn cleanup_output(&mut self) -> Result<(), TerminalIoError> {
        let had_pending_control = self.output.pending_control().is_some();
        let had_active_control = self.output.synchronized_output()
            || self.output.cursor_hidden()
            || self.intent.synchronized_output
            || self.intent.cursor_hidden
            || self.control_retry & (RETRY_SYNCHRONIZED_OUTPUT | RETRY_CURSOR) != 0;

        if let Some(pending) = self.output.pending_control() {
            let closes_sync = matches!(pending, PendingControl::Escape | PendingControl::Csi)
                && (self.intent.synchronized_output || self.output.synchronized_output());
            let closes_cursor = matches!(pending, PendingControl::Escape | PendingControl::Csi)
                && !closes_sync
                && (self.intent.cursor_hidden || self.output.cursor_hidden());
            let bytes = match pending {
                PendingControl::String => STRING_TERMINATOR,
                PendingControl::Escape | PendingControl::Csi
                    if self.intent.synchronized_output || self.output.synchronized_output() =>
                {
                    END_SYNCHRONIZED_OUTPUT
                }
                PendingControl::Escape | PendingControl::Csi
                    if self.intent.cursor_hidden || self.output.cursor_hidden() =>
                {
                    SHOW_CURSOR
                }
                PendingControl::Escape | PendingControl::Csi => RESET_STYLE,
            };
            if let Err(error) = self.write_control(bytes) {
                self.output.retain_pending_control(pending);
                self.control_retry |= RETRY_OUTPUT;
                if closes_sync {
                    self.intent.synchronized_output = true;
                    self.control_retry |= RETRY_SYNCHRONIZED_OUTPUT;
                }
                if closes_cursor {
                    self.intent.cursor_hidden = true;
                    self.control_retry |= RETRY_CURSOR;
                }
                return Err(error.error);
            }
            if closes_sync {
                self.intent.synchronized_output = false;
                self.control_retry &= !RETRY_SYNCHRONIZED_OUTPUT;
            }
            if closes_cursor {
                self.intent.cursor_hidden = false;
                self.control_retry &= !RETRY_CURSOR;
            }
        }

        if self.intent.synchronized_output
            || self.output.synchronized_output()
            || self.control_retry & RETRY_SYNCHRONIZED_OUTPUT != 0
        {
            match self.write_control(END_SYNCHRONIZED_OUTPUT) {
                Ok(()) => {
                    self.intent.synchronized_output = false;
                    self.control_retry &= !RETRY_SYNCHRONIZED_OUTPUT;
                }
                Err(error) => {
                    self.control_retry |= RETRY_SYNCHRONIZED_OUTPUT;
                    return Err(error.error);
                }
            }
        }
        if self.intent.cursor_hidden
            || self.output.cursor_hidden()
            || self.control_retry & RETRY_CURSOR != 0
        {
            match self.write_control(SHOW_CURSOR) {
                Ok(()) => {
                    self.intent.cursor_hidden = false;
                    self.control_retry &= !RETRY_CURSOR;
                }
                Err(error) => {
                    self.control_retry |= RETRY_CURSOR;
                    return Err(error.error);
                }
            }
        }

        if had_pending_control || had_active_control {
            self.output.mark_cleanup_complete();
        }
        if self.output.style_dirty() || self.output.cleanup_required() {
            match self.write_control(RESET_STYLE) {
                Ok(()) => self.output.mark_cleanup_complete(),
                Err(error) => {
                    self.control_retry |= RETRY_OUTPUT;
                    return Err(error.error);
                }
            }
        }
        self.output.mark_cleanup_complete();
        self.control_retry &= !RETRY_OUTPUT;
        Ok(())
    }

    fn write_control(&mut self, bytes: &[u8]) -> Result<(), ControlWriteError> {
        let mut offset = 0;
        while offset < bytes.len() {
            let written = self
                .io
                .write(&bytes[offset..])
                .map_err(|error| ControlWriteError { error, accepted: offset })?;
            if written == 0 {
                return Err(ControlWriteError {
                    error: TerminalIoError::WouldBlock,
                    accepted: offset,
                });
            }
            let remaining = bytes.len() - offset;
            if written > remaining {
                self.output.observe(&bytes[offset..]);
                return Err(ControlWriteError {
                    error: TerminalIoError::Failed,
                    accepted: offset + remaining,
                });
            }
            self.output.observe(&bytes[offset..offset + written]);
            offset += written;
        }
        self.io.flush().map_err(|error| ControlWriteError { error, accepted: offset })
    }
}
