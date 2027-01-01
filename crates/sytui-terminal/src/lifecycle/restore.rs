//! Mouse mode acquisition, release and terminal restoration.

use super::bidi::BIDI_LAYOUT_ENABLE;
use super::changed::{background_bytes, cursor_shape_bytes};
use super::model::{
    CutOutput, LifecycleState, Operation, RETRY_COLOR_SCHEME_REPORTS, RETRY_CURSOR,
    RETRY_FOCUS_REPORTING, RETRY_INPUT_LEASE, RETRY_MOUSE_TRACKING, RETRY_OUTPUT, RETRY_SGR_MOUSE,
    RETRY_SYNCHRONIZED_OUTPUT, RestoreError, RestoreIntent, RestoreOutcome, SessionError,
    SuspendSnapshot, SuspendedInputModes, TerminalSession,
};
use super::mouse_encoding::mouse_tracking_bytes;
use crate::config::shift_click_reported;
use crate::output::{
    CANCEL_SEQUENCE, DISABLE_REVERSE_WRAP, ENABLE_AUTOWRAP, END_SYNCHRONIZED_OUTPUT,
    PendingControl, RESET_CURSOR_COLOR, RESET_SCROLL_REGION, RESET_SIDE_MARGINS, RESET_STYLE,
    SHOW_CURSOR, STRING_TERMINATOR,
};
use crate::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};

/// The input lease, held whenever the application owns input, mouse or not: pasted text is
/// delimited, and modified Enter, Tab and Backspace are told apart from the plain keys.
/// `CSI = flags ; 1 u` sets (not pushes) flags 1 and 4 so a retried write stays idempotent; flag 4
/// adds the US key at the pressed position, which shortcuts need on Cyrillic and Greek layouts; the
/// alternate screen has its own flag stack, and terminals without the protocol ignore the sequence.
/// A terminal that has not answered the keyboard question gets xterm's `modifyOtherKeys` level 1
/// instead (`CSI > 4 ; 1 m`, reset by `CSI > 4 m`), which reports Shift+Enter and leaves typed text
/// alone.
const PASTE_ENABLE: &[u8] = b"\x1b[?2004h\x1b[>4;1m";
const PASTE_DISABLE: &[u8] = b"\x1b[?2004l\x1b[>4m";
const PASTE_AND_KEYS_ENABLE: &[u8] = b"\x1b[?2004h\x1b[=5;1u";
const KEYBOARD_DISAMBIGUATE: &[u8] = b"\x1b[>4m\x1b[=5;1u";
/// The same flags for the other screen, which has its own, while it is shown in between.
pub const SET_KEYBOARD_FLAGS: &[u8] = b"\x1b[=5;1u";
/// Takes them off that screen again, for the next program that shows it.
pub const CLEAR_KEYBOARD_FLAGS: &[u8] = b"\x1b[=0;1u";
/// DEC focus reporting (`?1004h` / `?1004l`).
const FOCUS_REPORTING_ENABLE: &[u8] = b"\x1b[?1004h";
const FOCUS_REPORTING_DISABLE: &[u8] = b"\x1b[?1004l";
/// Reports of a changed light or dark preference (`?2031h` / `?2031l`).
const COLOR_SCHEME_REPORTS_ENABLE: &[u8] = b"\x1b[?2031h";
const COLOR_SCHEME_REPORTS_DISABLE: &[u8] = b"\x1b[?2031l";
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

    /// Asks the terminal to report a changed light or dark preference (`CSI ? 2031 h`).
    /// Release, suspend, and restore switch the reports off.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn acquire_color_scheme_reports(&mut self) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_COLOR_SCHEME_REPORTS)?;
        if self.color_scheme_reports && self.control_retry & RETRY_COLOR_SCHEME_REPORTS == 0 {
            return Ok(());
        }
        match self.write_control_for(COLOR_SCHEME_REPORTS_ENABLE, true) {
            Ok(()) => {
                self.color_scheme_reports = true;
                self.control_retry &= !RETRY_COLOR_SCHEME_REPORTS;
                Ok(())
            }
            Err(error) => {
                self.color_scheme_reports |= error.accepted > 0;
                self.control_retry |= RETRY_COLOR_SCHEME_REPORTS;
                Err(SessionError::Io(error.error))
            }
        }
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

    /// Acquires the input lease: bracketed paste and the keyboard flags. Release, suspend, and
    /// restore give it back.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn acquire_input_lease(&mut self) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_INPUT_LEASE)?;
        if self.input_lease && self.control_retry & RETRY_INPUT_LEASE == 0 {
            return Ok(());
        }
        match self.write_control_for(self.input_lease_bytes(), true) {
            Ok(()) => {
                self.input_lease = true;
                self.control_retry &= !RETRY_INPUT_LEASE;
                Ok(())
            }
            Err(error) => {
                self.input_lease |= error.accepted > 0;
                self.control_retry |= RETRY_INPUT_LEASE;
                Err(SessionError::Io(error.error))
            }
        }
    }

    /// Records that the terminal answered the keyboard-protocol question. Only then does the
    /// input lease set the keyboard flags, starting with one already held.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the flags cannot be written.
    pub fn confirm_keyboard_protocol(&mut self) -> Result<(), SessionError> {
        if self.keyboard_confirmed {
            return Ok(());
        }
        self.keyboard_confirmed = true;
        if !self.input_lease {
            return Ok(());
        }
        self.ensure_control_ready(Operation::Write, RETRY_INPUT_LEASE)?;
        self.write_control(KEYBOARD_DISAMBIGUATE).map_err(|error| SessionError::Io(error.error))
    }

    /// Whether the keyboard flags are set, so the terminal sends Escape as its own sequence.
    #[must_use]
    pub const fn keys_disambiguated(&self) -> bool {
        self.keyboard_confirmed && self.input_lease
    }

    const fn input_lease_bytes(&self) -> &'static [u8] {
        if self.keyboard_confirmed { PASTE_AND_KEYS_ENABLE } else { PASTE_ENABLE }
    }

    /// The main screen's keyboard flags may belong to the program that started this one, so the ones
    /// found at start are written back.
    fn input_release_bytes(&self) -> Vec<u8> {
        if self.keyboard_confirmed {
            format!("\x1b[?2004l\x1b[={};1u", self.outer_key_flags).into_bytes()
        } else {
            PASTE_DISABLE.to_vec()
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
            (self.mouse_tracking, mouse_tracking_bytes(true, shift_click_reported())),
            (self.sgr_mouse, self.sgr_mouse_bytes(true)),
            (self.input_lease, self.input_lease_bytes()),
            (self.focus_reporting, FOCUS_REPORTING_ENABLE),
            (self.color_scheme_reports, COLOR_SCHEME_REPORTS_ENABLE),
            (self.bidi_layout, BIDI_LAYOUT_ENABLE),
        ]
        .into_iter()
        .filter(|(held, _)| *held)
        .flat_map(|(_, bytes)| bytes.iter().copied())
        .chain(self.pointer_shape_replay())
        .collect()
    }

    /// The control that gives the cursor the `#rrggbb` colour it was last given (OSC 12); `None`
    /// while it has the terminal's own.
    #[must_use]
    pub fn cursor_color_sequence(&self) -> Option<Vec<u8>> {
        let color = self.output.cursor_color()?;
        Some([b"\x1b]12;", &color[..], STRING_TERMINATOR].concat())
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
            (
                self.mouse_tracking,
                RETRY_MOUSE_TRACKING,
                mouse_tracking_bytes(true, shift_click_reported()),
                mouse_tracking_bytes(false, shift_click_reported()),
            )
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
            let focus_reporting = self.pending_focus_reporting();
            self.suspend_snapshot = Some(SuspendSnapshot {
                intent: RestoreIntent {
                    // One that the last write left open ends here: nothing goes on with it.
                    synchronized_output: self.owns_synchronized_output(),
                    ..self.pending_restore_intent()
                },
                mouse_modes: (mouse_tracking, sgr_mouse),
                input_lease: self.pending_input_lease(),
                input_modes: SuspendedInputModes {
                    focus_reporting,
                    color_scheme_reports: self.pending_color_scheme_reports(),
                    bidi_layout: self.pending_bidi_layout(),
                },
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

        // A closed terminal keeps no modes, so failing to write to it is not a failure to restore.
        if !preserve_probes && self.platform.hung_up() {
            self.state = LifecycleState::Restored;
            self.close_probes();
            self.suspend_snapshot = None;
            return Ok(RestoreOutcome::Restored);
        }

        let remaining = self.pending_restore_intent();
        let (mouse_tracking, sgr_mouse) = self.pending_mouse_modes();
        let focus_reporting = self.pending_focus_reporting();
        if remaining.is_empty()
            && !mouse_tracking
            && !sgr_mouse
            && !focus_reporting
            && !self.pending_color_scheme_reports()
            && !self.pending_bidi_layout()
            && !self.pending_pointer_shape()
            && !self.pending_input_lease()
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

    /// A frame write failed after the terminal took `taken` of its `bytes`.
    pub(super) fn cut_frame_short(&mut self, bytes: &[u8], taken: usize) {
        self.output_cut = (taken > 0).then(|| CutOutput { bytes: bytes.to_vec(), taken });
        self.abort_interrupted_output(taken > 0);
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
            PendingControl::String => STRING_TERMINATOR.to_vec(),
            // This toggles no sync or cursor mode.
            PendingControl::Escape | PendingControl::Csi => [CANCEL_SEQUENCE, RESET_STYLE].concat(),
        };
        if let Err(error) = self.write_control(&bytes) {
            if error.accepted == bytes.len() {
                self.output_fenced = true;
            }
            return Err(error.error);
        }
        Ok(())
    }

    // Lease cleanup belongs to session restoration, not recoverable frame cleanup.
    fn cleanup_mouse_modes(&mut self) -> Result<(), TerminalIoError> {
        self.reset_pointer_shape()?;
        self.release_bidi_layout()?;
        if self.pending_color_scheme_reports() {
            match self.write_control(COLOR_SCHEME_REPORTS_DISABLE) {
                Ok(()) => {
                    self.color_scheme_reports = false;
                    self.control_retry &= !RETRY_COLOR_SCHEME_REPORTS;
                }
                Err(error) => {
                    self.control_retry |= RETRY_COLOR_SCHEME_REPORTS;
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
        if self.pending_input_lease() {
            match self.write_control(&self.input_release_bytes()) {
                Ok(()) => {
                    self.input_lease = false;
                    self.control_retry &= !RETRY_INPUT_LEASE;
                }
                Err(error) => {
                    self.control_retry |= RETRY_INPUT_LEASE;
                    return Err(error.error);
                }
            }
        }
        if self.mouse_tracking || self.control_retry & RETRY_MOUSE_TRACKING != 0 {
            match self.write_control(mouse_tracking_bytes(false, shift_click_reported())) {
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
                PendingControl::String => STRING_TERMINATOR.to_vec(),
                PendingControl::Escape | PendingControl::Csi => {
                    let end = if closes_sync {
                        END_SYNCHRONIZED_OUTPUT
                    } else if closes_cursor {
                        SHOW_CURSOR
                    } else {
                        RESET_STYLE
                    };
                    [CANCEL_SEQUENCE, end].concat()
                }
            };
            if let Err(error) = self.write_control(&bytes) {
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
            || self.output.background_colored()
            || self.shape_to_restore().is_some()
            || self.output.scroll_region()
            || self.output.side_margins()
            || self.output.autowrap_off()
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
        if self.output.background_colored() {
            if let Err(error) = self.write_control(&background_bytes(self.outer_background)) {
                self.control_retry |= RETRY_OUTPUT;
                return Err(error.error);
            }
            self.output.background_restored();
        }
        if self.output.cursor_colored()
            && let Err(error) = self.write_control(RESET_CURSOR_COLOR)
        {
            self.control_retry |= RETRY_OUTPUT;
            return Err(error.error);
        }
        if let Some(shape) = self.shape_to_restore() {
            if let Err(error) = self.write_control(&cursor_shape_bytes(shape)) {
                self.control_retry |= RETRY_OUTPUT;
                return Err(error.error);
            }
            self.output.cursor_shape_restored();
        }
        // A frame cut short inside a scroll region would leave the shell scrolling in a strip,
        // and one cut with autowrap off would leave it overwriting the last column. With reverse wrap on, a
        // backspace at the start of a line goes on in the one above.
        for (left_set, reset) in [
            (self.output.autowrap_off(), ENABLE_AUTOWRAP),
            (self.output.reverse_wrap(), DISABLE_REVERSE_WRAP),
            (self.output.side_margins(), RESET_SIDE_MARGINS),
            (self.output.scroll_region(), RESET_SCROLL_REGION),
        ] {
            if left_set && let Err(error) = self.write_control(reset) {
                self.control_retry |= RETRY_OUTPUT;
                return Err(error.error);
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
}
