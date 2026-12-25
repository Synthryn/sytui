//! Mouse mode acquisition, release and terminal restoration.

use super::model::{
    ControlWriteError, LifecycleState, Operation, RETRY_CURSOR, RETRY_ENHANCED_KEYBOARD,
    RETRY_FOCUS_REPORTING, RETRY_MOUSE_TRACKING, RETRY_OUTPUT, RETRY_SGR_MOUSE,
    RETRY_SYNCHRONIZED_OUTPUT, RestoreError, RestoreOutcome, SessionError, SuspendSnapshot,
    SuspendedInputModes, TerminalSession, retry_deadline, wait_for_write_retry,
};
use crate::output::{
    END_SYNCHRONIZED_OUTPUT, PendingControl, RESET_CURSOR_COLOR, RESET_CURSOR_SHAPE, RESET_STYLE,
    SHOW_CURSOR, STRING_TERMINATOR,
};
use crate::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};

/// SGR mouse encoding, bracketed paste and Kitty keyboard disambiguation share one lease: an
/// application that takes pointer reports also wants pasted text delimited and modified Enter, Tab
/// and Backspace told apart from the plain keys, and all are released together. `CSI = flags ; 1 u`
/// sets (not pushes) flag 1 so a retried write stays idempotent; the alternate screen has its own
/// flag stack, and terminals without the protocol ignore the sequence.
const SGR_MOUSE_AND_PASTE_ENABLE: &[u8] = b"\x1b[?1006h\x1b[?2004h";
const SGR_MOUSE_AND_PASTE_DISABLE: &[u8] = b"\x1b[?1006l\x1b[?2004l";
// The same controls with the keyboard flags, for a terminal that answered the keyboard question.
const SGR_MOUSE_PASTE_AND_KEYS_ENABLE: &[u8] = b"\x1b[?1006h\x1b[?2004h\x1b[=1;1u";
const SGR_MOUSE_PASTE_AND_KEYS_DISABLE: &[u8] = b"\x1b[?1006l\x1b[?2004l\x1b[=0;1u";
const KEYBOARD_DISAMBIGUATE: &[u8] = b"\x1b[=1;1u";
/// DEC focus reporting (`?1004h` / `?1004l`).
const FOCUS_REPORTING_ENABLE: &[u8] = b"\x1b[?1004h";
const FOCUS_REPORTING_DISABLE: &[u8] = b"\x1b[?1004l";
/// Kitty keyboard progressive enhancement push: disambiguate (1) + event types (2) +
/// alternate keys (4), restored by popping the pushed stack frame (`CSI < u`).
const ENHANCED_KEYBOARD_PUSH: &[u8] = b"\x1b[>7u";
const ENHANCED_KEYBOARD_POP: &[u8] = b"\x1b[<u";
/// Sets the pushed flags in place, so a replay never leaves a second frame to pop.
const ENHANCED_KEYBOARD_SET: &[u8] = b"\x1b[=7;1u";
/// The alternate screen as each platform enters it: only POSIX also owns alternate scroll.
const ALTERNATE_SCREEN_REPLAY: &[u8] =
    if cfg!(windows) { b"\x1b[?1049h" } else { b"\x1b[?1049h\x1b[?1007h" };

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Acquires any-motion tracking and SGR mouse encoding for a physical session.
    /// The prior terminal state is unknown, so release restores both modes disabled.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when a control write fails. Any possibly enabled mode remains owned and
    /// is restored by [`Self::release_mouse_mode_lease`] or [`Self::restore`].
    pub fn acquire_mouse_mode_lease(&mut self) -> Result<(), SessionError> {
        self.set_mouse_modes(true, true)
    }

    /// Releases this session's mouse reporting modes to disabled.
    ///
    /// Releasing modes that are already disabled is a no-op.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when a control write fails.
    pub fn release_mouse_mode_lease(&mut self) -> Result<(), SessionError> {
        self.set_mouse_modes(false, false)
    }

    /// Acquires DEC focus reporting (`CSI ? 1004 h`) for a physical session.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn acquire_focus_reporting(&mut self) -> Result<(), SessionError> {
        self.set_focus_reporting(true)
    }

    /// Releases DEC focus reporting (`CSI ? 1004 l`) for a physical session.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn release_focus_reporting(&mut self) -> Result<(), SessionError> {
        self.set_focus_reporting(false)
    }

    /// Pushes Kitty CSI u progressive keyboard enhancement flags (disambiguate,
    /// event types, and alternate keys) onto the terminal's flag stack.
    /// Release, suspend, and restore are guaranteed to pop the stack (`CSI < u`).
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn acquire_enhanced_keyboard(&mut self) -> Result<(), SessionError> {
        self.set_enhanced_keyboard(true)
    }

    /// Pops the Kitty keyboard enhancement frame pushed by [`Self::acquire_enhanced_keyboard`].
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn release_enhanced_keyboard(&mut self) -> Result<(), SessionError> {
        self.set_enhanced_keyboard(false)
    }

    fn set_focus_reporting(&mut self, enabled: bool) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_FOCUS_REPORTING)?;
        if self.focus_reporting == enabled && self.control_retry & RETRY_FOCUS_REPORTING == 0 {
            return Ok(());
        }
        let bytes = if enabled { FOCUS_REPORTING_ENABLE } else { FOCUS_REPORTING_DISABLE };
        match self.write_control_for(bytes, enabled) {
            Ok(()) => {
                self.focus_reporting = enabled;
                self.control_retry &= !RETRY_FOCUS_REPORTING;
                Ok(())
            }
            Err(error) => {
                if error.accepted > 0 {
                    self.focus_reporting = self.focus_reporting || enabled;
                }
                self.control_retry |= RETRY_FOCUS_REPORTING;
                Err(SessionError::Io(error.error))
            }
        }
    }

    fn set_enhanced_keyboard(&mut self, enabled: bool) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_ENHANCED_KEYBOARD)?;
        if self.enhanced_keyboard == enabled && self.control_retry & RETRY_ENHANCED_KEYBOARD == 0 {
            return Ok(());
        }
        let bytes = if enabled { ENHANCED_KEYBOARD_PUSH } else { ENHANCED_KEYBOARD_POP };
        match self.write_control_for(bytes, enabled) {
            Ok(()) => {
                self.enhanced_keyboard = enabled;
                self.control_retry &= !RETRY_ENHANCED_KEYBOARD;
                Ok(())
            }
            Err(error) => {
                // A push the terminal never fully saw must not be popped later: that would pop
                // a frame some other program pushed. A pop is retried once any of it was sent.
                let sent = if enabled { error.accepted == bytes.len() } else { error.accepted > 0 };
                if sent {
                    self.enhanced_keyboard = self.enhanced_keyboard || enabled;
                }
                if !enabled || sent {
                    self.control_retry |= RETRY_ENHANCED_KEYBOARD;
                }
                Err(SessionError::Io(error.error))
            }
        }
    }

    /// Records that the terminal answered the keyboard-protocol question. Only then does the
    /// mouse and paste lease also set the keyboard flags, starting with one already held.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the flags cannot be written.
    pub fn confirm_keyboard_protocol(&mut self) -> Result<(), SessionError> {
        if self.keyboard_confirmed {
            return Ok(());
        }
        self.keyboard_confirmed = true;
        if !self.sgr_mouse {
            return Ok(());
        }
        self.ensure_control_ready(Operation::Write, RETRY_SGR_MOUSE)?;
        self.write_control(KEYBOARD_DISAMBIGUATE).map_err(|error| SessionError::Io(error.error))
    }

    const fn sgr_mouse_bytes(&self, enabled: bool) -> &'static [u8] {
        match (enabled, self.keyboard_confirmed) {
            (true, true) => SGR_MOUSE_PASTE_AND_KEYS_ENABLE,
            (true, false) => SGR_MOUSE_AND_PASTE_ENABLE,
            (false, true) => SGR_MOUSE_PASTE_AND_KEYS_DISABLE,
            (false, false) => SGR_MOUSE_AND_PASTE_DISABLE,
        }
    }

    /// The controls that put a terminal which lost its modes back into the ones this session holds.
    ///
    /// A multiplexer may attach a fresh terminal, or another program may reset this one, without
    /// the session noticing. Repeating a mode the terminal still has changes nothing. Empty when
    /// the session holds none.
    #[must_use]
    pub fn mode_replay(&self) -> Vec<u8> {
        if self.state != LifecycleState::Active {
            return Vec::new();
        }
        // The alternate screen comes first: terminals keep keyboard flags per screen.
        [
            (self.intent.alternate_screen, ALTERNATE_SCREEN_REPLAY),
            (self.intent.cursor_hidden, &b"\x1b[?25l"[..]),
            (self.mouse_tracking, &b"\x1b[?1003h"[..]),
            (self.sgr_mouse, self.sgr_mouse_bytes(true)),
            (self.focus_reporting, FOCUS_REPORTING_ENABLE),
            (self.enhanced_keyboard, ENHANCED_KEYBOARD_SET),
        ]
        .into_iter()
        .filter(|(held, _)| *held)
        .flat_map(|(_, bytes)| bytes.iter().copied())
        .collect()
    }

    pub(super) fn set_mouse_modes(
        &mut self,
        tracking: bool,
        sgr_mouse: bool,
    ) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_MOUSE_TRACKING | RETRY_SGR_MOUSE)?;

        if tracking {
            self.set_mouse_mode(true, true)?;
        }
        if sgr_mouse {
            self.set_mouse_mode(false, true)?;
        }
        if !sgr_mouse {
            self.set_mouse_mode(false, false)?;
        }
        if !tracking {
            self.set_mouse_mode(true, false)?;
        }
        Ok(())
    }

    fn set_mouse_mode(&mut self, tracking: bool, enabled: bool) -> Result<(), SessionError> {
        let (current, retry, enable_bytes, disable_bytes) = if tracking {
            (self.mouse_tracking, RETRY_MOUSE_TRACKING, &b"\x1b[?1003h"[..], &b"\x1b[?1003l"[..])
        } else {
            (
                self.sgr_mouse,
                RETRY_SGR_MOUSE,
                self.sgr_mouse_bytes(true),
                self.sgr_mouse_bytes(false),
            )
        };
        if current == enabled && self.control_retry & retry == 0 {
            return Ok(());
        }
        let bytes = if enabled { enable_bytes } else { disable_bytes };
        match self.write_control_for(bytes, enabled) {
            Ok(()) => {
                if tracking {
                    self.mouse_tracking = enabled;
                } else {
                    self.sgr_mouse = enabled;
                }
                self.control_retry &= !retry;
                Ok(())
            }
            Err(error) => {
                if error.accepted > 0 {
                    if tracking {
                        self.mouse_tracking = current || enabled;
                    } else {
                        self.sgr_mouse = current || enabled;
                    }
                }
                self.control_retry |= retry;
                Err(SessionError::Io(error.error))
            }
        }
    }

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
        match self.write_control_for(bytes, enabled) {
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
        if !self.capabilities.cursor {
            self.ensure_control_ready(Operation::Cursor, RETRY_CURSOR)?;
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.write_cursor_visibility(visible)
    }

    /// Hide the cursor of a terminal this session owns outright, without capability evidence.
    ///
    /// A full-screen owner that already positions the cursor with VT controls may hide it; the
    /// hidden state is remembered, so restoration shows the cursor again.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive or the write fails.
    pub fn hide_owned_cursor(&mut self) -> Result<(), SessionError> {
        self.write_cursor_visibility(false)
    }

    pub(super) fn write_cursor_visibility(&mut self, visible: bool) -> Result<(), SessionError> {
        self.ensure_control_ready(Operation::Cursor, RETRY_CURSOR)?;
        if visible != self.intent.cursor_hidden && self.control_retry & RETRY_CURSOR == 0 {
            return Ok(());
        }
        let bytes: &[u8] = if visible { b"\x1b[?25h" } else { b"\x1b[?25l" };
        let previous = self.intent.cursor_hidden;
        match self.write_control_for(bytes, !visible) {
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
            let (mouse_tracking, sgr_mouse) = self.pending_mouse_modes();
            let (focus_reporting, enhanced_keyboard) = self.pending_input_modes();
            self.suspend_snapshot = Some(SuspendSnapshot {
                intent: self.pending_restore_intent(),
                mouse_tracking,
                sgr_mouse,
                input_modes: SuspendedInputModes { focus_reporting, enhanced_keyboard },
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
        } else if let Err(error) = self.cleanup_mouse_modes() {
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
        let (mouse_tracking, sgr_mouse) = self.pending_mouse_modes();
        let (focus_reporting, enhanced_keyboard) = self.pending_input_modes();
        if remaining.is_empty()
            && !mouse_tracking
            && !sgr_mouse
            && !focus_reporting
            && !enhanced_keyboard
            && !self.output.needs_cleanup()
            && self.control_retry == 0
        {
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
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = self.cleanup_output();
    }

    pub(super) fn cleanup_pending_control(&mut self) -> Result<(), TerminalIoError> {
        let Some(pending) = self.output.pending_control() else { return Ok(()) };
        let bytes = match pending {
            PendingControl::String => STRING_TERMINATOR,
            // Starting a new CSI cancels the prefix without toggling sync or cursor modes.
            PendingControl::Escape | PendingControl::Csi => RESET_STYLE,
        };
        if let Err(error) = self.write_control(bytes) {
            if error.accepted == bytes.len() {
                self.output_fenced = true;
            }
            return Err(error.error);
        }
        Ok(())
    }

    // Lease cleanup belongs to session restoration, not recoverable frame cleanup.
    fn cleanup_mouse_modes(&mut self) -> Result<(), TerminalIoError> {
        if self.enhanced_keyboard || self.control_retry & RETRY_ENHANCED_KEYBOARD != 0 {
            match self.write_control(ENHANCED_KEYBOARD_POP) {
                Ok(()) => {
                    self.enhanced_keyboard = false;
                    self.control_retry &= !RETRY_ENHANCED_KEYBOARD;
                }
                Err(error) => {
                    self.control_retry |= RETRY_ENHANCED_KEYBOARD;
                    return Err(error.error);
                }
            }
        }
        if self.focus_reporting || self.control_retry & RETRY_FOCUS_REPORTING != 0 {
            match self.write_control(FOCUS_REPORTING_DISABLE) {
                Ok(()) => {
                    self.focus_reporting = false;
                    self.control_retry &= !RETRY_FOCUS_REPORTING;
                }
                Err(error) => {
                    self.control_retry |= RETRY_FOCUS_REPORTING;
                    return Err(error.error);
                }
            }
        }
        if self.sgr_mouse || self.control_retry & RETRY_SGR_MOUSE != 0 {
            match self.write_control(self.sgr_mouse_bytes(false)) {
                Ok(()) => {
                    self.sgr_mouse = false;
                    self.control_retry &= !RETRY_SGR_MOUSE;
                }
                Err(error) => {
                    self.control_retry |= RETRY_SGR_MOUSE;
                    return Err(error.error);
                }
            }
        }
        if self.mouse_tracking || self.control_retry & RETRY_MOUSE_TRACKING != 0 {
            match self.write_control(b"\x1b[?1003l") {
                Ok(()) => {
                    self.mouse_tracking = false;
                    self.control_retry &= !RETRY_MOUSE_TRACKING;
                }
                Err(error) => {
                    self.control_retry |= RETRY_MOUSE_TRACKING;
                    return Err(error.error);
                }
            }
        }
        Ok(())
    }

    fn close_pending_control(&mut self) -> Result<(), TerminalIoError> {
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
        Ok(())
    }

    pub(super) fn cleanup_output(&mut self) -> Result<(), TerminalIoError> {
        let had_pending_control = self.output.pending_control().is_some();
        let had_active_control = self.output.synchronized_output()
            || self.output.cursor_hidden()
            || self.output.cursor_colored()
            || self.output.cursor_shaped()
            || self.intent.synchronized_output
            || self.intent.cursor_hidden
            || self.control_retry & (RETRY_SYNCHRONIZED_OUTPUT | RETRY_CURSOR) != 0;

        self.close_pending_control()?;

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
        if self.output.cursor_colored()
            && let Err(error) = self.write_control(RESET_CURSOR_COLOR)
        {
            self.control_retry |= RETRY_OUTPUT;
            return Err(error.error);
        }
        if self.output.cursor_shaped()
            && let Err(error) = self.write_control(RESET_CURSOR_SHAPE)
        {
            self.control_retry |= RETRY_OUTPUT;
            return Err(error.error);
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

    /// Sets how long one setup control write (taking a mouse lease, synchronized output or a
    /// hidden cursor) waits while the terminal does not drain. Progress renews the wait; `0`
    /// makes a stalled write fail at once. The flag from [`Self::set_control_cancel`] ends the
    /// wait immediately.
    /// Releasing and restoring wait only after [`Self::set_cleanup_retry_deadline_ms`].
    pub fn set_control_retry_deadline_ms(&mut self, milliseconds: u64) {
        self.control_retry_deadline_ms = milliseconds;
    }

    /// Makes release and restore controls wait for a slow terminal too; `0` makes them fail at
    /// once. While the session runs they wait like setup controls. Once the flag from
    /// [`Self::set_control_cancel`] is raised they get this window instead, renewed by every
    /// drained byte, so a slow terminal is still restored and a stopped one does not hold the
    /// exit. The platform's mode controls get the same window. A cleanup control that runs out of
    /// time, or [`Self::report_output_stalled`], returns later controls to the short bound.
    pub fn set_cleanup_retry_deadline_ms(&mut self, milliseconds: u64) {
        self.cleanup_retry_deadline_ms = milliseconds;
        let window = (milliseconds > 0).then(|| std::time::Duration::from_millis(milliseconds));
        self.platform.set_control_write_window(window);
    }

    /// Leaving raw mode first waits up to `window` for replies that are still on the way.
    pub fn expect_replies_within(&mut self, window: std::time::Duration) {
        self.platform.expect_replies_within(window);
    }

    /// Records that the terminal stopped draining, so restoring it stays bounded.
    pub fn report_output_stalled(&mut self) {
        self.set_cleanup_retry_deadline_ms(0);
    }

    /// Shares the flag that ends a waiting setup control write; raised on disposal.
    pub fn set_control_cancel(&mut self, cancel: std::sync::Arc<std::sync::atomic::AtomicBool>) {
        self.control_cancel = cancel;
    }

    fn write_control(&mut self, bytes: &[u8]) -> Result<(), ControlWriteError> {
        self.write_control_for(bytes, false)
    }

    fn write_control_for(&mut self, bytes: &[u8], wait: bool) -> Result<(), ControlWriteError> {
        let patient = !wait && self.cleanup_retry_deadline_ms > 0;
        let mut wait_ms = if wait || patient { self.control_retry_deadline_ms } else { 0 };
        let mut closing = false;
        let mut offset = 0;
        let mut deadline = retry_deadline(wait_ms);
        while offset < bytes.len() {
            let written = match self.io.write(&bytes[offset..]) {
                Ok(written) => written,
                Err(TerminalIoError::WouldBlock) => 0,
                Err(error) => return Err(ControlWriteError { error, accepted: offset }),
            };
            if written == 0 {
                // A stalled reader is not a failure: wait for it, bounded by the deadline and,
                // unless this is cleanup, by disposal.
                let disposing = self.control_cancel.load(std::sync::atomic::Ordering::Acquire);
                if patient && disposing && !closing {
                    closing = true;
                    wait_ms = self.cleanup_retry_deadline_ms;
                    deadline = retry_deadline(wait_ms);
                }
                let cancelled = disposing && !patient;
                if !cancelled && wait_for_write_retry(&mut self.io, deadline) {
                    continue;
                }
                if !cancelled && wait_ms > 0 {
                    self.report_output_stalled();
                }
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
            deadline = retry_deadline(wait_ms);
        }
        self.flush_control(offset, wait_ms, patient)
    }

    fn flush_control(
        &mut self,
        accepted: usize,
        wait_ms: u64,
        patient: bool,
    ) -> Result<(), ControlWriteError> {
        let deadline = retry_deadline(wait_ms);
        loop {
            let cancelled =
                !patient && self.control_cancel.load(std::sync::atomic::Ordering::Acquire);
            match self.io.flush() {
                Err(TerminalIoError::WouldBlock)
                    if !cancelled && wait_for_write_retry(&mut self.io, deadline) => {}
                result => {
                    if !cancelled
                        && wait_ms > 0
                        && matches!(result, Err(TerminalIoError::WouldBlock))
                    {
                        self.report_output_stalled();
                    }
                    return result.map_err(|error| ControlWriteError { error, accepted });
                }
            }
        }
    }
}
