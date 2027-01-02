//! Output of control sequences and frames through the native terminal.

use std::sync::atomic::{AtomicBool, Ordering};

use sytui_engine::ScrollGrid;
use sytui_terminal::{
    KittyFrameEnvelope, SessionError, TerminalIoError, TerminalSize, WritePolicy, WriteReceipt,
};

use super::margin::BackgroundOrigin;
use super::{
    KittyGraphicsCleanup, NativeMouseModeRestoreStatus, NativeTerminal, NativeTerminalBackend,
};
use crate::{BindingError, BindingResult};

impl NativeTerminal {
    fn transfer_session_restoration_to_owner(&mut self) {
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.transfer_restore_ownership_to_external_owner();
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.transfer_restore_ownership_to_external_owner();
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn fail_next_mouse_mode_release(&mut self) {
        self.fail_mouse_mode_release_once = true;
    }

    pub(crate) fn set_mouse_mode_lease(&mut self, enabled: bool) -> BindingResult<()> {
        self.set_mouse_mode_lease_with_confirmation(enabled, true)
    }

    fn set_mouse_mode_lease_with_confirmation(
        &mut self,
        enabled: bool,
        confirm_release: bool,
    ) -> BindingResult<()> {
        if !enabled && self.restoration_owner.mouse_restore_failed() {
            return Err(BindingError::invalid_state("native mouse mode restoration is unknown"));
        }
        if enabled {
            self.restoration_owner.begin_mouse_mode_acquire();
        } else {
            self.restoration_owner.begin_mouse_mode_release();
        }
        #[cfg(test)]
        if !enabled && std::mem::take(&mut self.fail_mouse_mode_release_once) {
            return Err(BindingError::invalid_state("injected mouse mode release failure"));
        }
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                if !enabled && !session.is_active() {
                    self.restoration_owner.record_mouse_release(confirm_release);
                    return Ok(());
                }
                if enabled {
                    session.acquire_mouse_mode_lease().map_err(|error| {
                        BindingError::invalid_state(format!(
                            "native mouse mode lease failed: {error}"
                        ))
                    })
                } else {
                    match session.release_mouse_mode_lease() {
                        Ok(()) => {
                            self.restoration_owner.record_mouse_release(confirm_release);
                            Ok(())
                        }
                        Err(error) => {
                            self.restoration_owner.record_mouse_recovery_attempt();
                            if session.release_mouse_mode_lease().is_ok() {
                                self.restoration_owner.record_mouse_release(confirm_release);
                            }
                            Err(BindingError::invalid_state(format!(
                                "native mouse mode lease failed: {error}"
                            )))
                        }
                    }
                }
            }
            NativeTerminalBackend::Injected { .. } if enabled => Err(BindingError::invalid_state(
                "native mouse mode lease requires a physical terminal",
            )),
            NativeTerminalBackend::Injected { .. } => {
                self.restoration_owner.record_mouse_release(confirm_release);
                Ok(())
            }
        }
    }

    /// Restore every terminal mode this session owns, keeping what [`Self::resume`] needs.
    ///
    /// A split footer is left on screen with the cursor below it, so the shell's stop notice and
    /// prompt do not overwrite it. Its pictures would stay where they are while the shell scrolls.
    pub(crate) fn suspend(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        if self.split_footer.is_some() {
            self.retire_footer_graphics(cancel);
        }
        self.leave_split_footer(true, cancel)?;
        self.drop_open_probes_for_suspend();
        // The session resets the terminal's background; the repaint after resuming sets it again.
        self.margin_colour = None;
        self.ask_closing_question_before_release();
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.suspend(),
            NativeTerminalBackend::Injected { session, .. } => session.suspend(),
        };
        result.map_err(|error| {
            BindingError::invalid_state(format!("native terminal suspend failed: {error}"))
        })?;
        self.released = true;
        self.note_changes();
        self.forget_discarded_answers()
    }

    /// Take back the modes [`Self::suspend`] released.
    ///
    /// The footer rows were left behind by [`Self::suspend`], so the next frame must be complete.
    pub(crate) fn resume(&mut self) -> BindingResult<()> {
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.reacquire(),
            NativeTerminalBackend::Injected { session, .. } => session.reacquire(),
        };
        result.map_err(|error| {
            BindingError::invalid_state(format!("native terminal resume failed: {error}"))
        })?;
        self.released = false;
        self.note_input_before_questions();
        self.expect_tmux_clients();
        self.displace_split_footer();
        // The shell drew over the screen meanwhile: the next frame must reach the terminal even
        // when its bytes equal the last ones written.
        self.graphics.invalidate_cell_cache();
        self.ask_dropped_probes_after_resume();
        if self.paints_margin() {
            // The shell may have set another background meanwhile.
            self.background_origin = BackgroundOrigin::Unknown;
            self.ask_default_colors()?;
        }
        Ok(())
    }

    /// Say every held terminal mode again and forget what the screen shows.
    ///
    /// For a screen something else wrote over or a terminal that was swapped behind a multiplexer:
    /// the next frame must be complete, and reaches the terminal even when its bytes are unchanged.
    /// A terminal that was only `resized`, to a size it had before, still has the split footer.
    pub(crate) fn replay_modes(&mut self, resized: bool, cancel: &AtomicBool) -> BindingResult<()> {
        let modes = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.mode_replay(),
            NativeTerminalBackend::Injected { session, .. } => session.mode_replay(),
        };
        self.expect_tmux_clients();
        self.forget_tmux_images()?;
        // Whatever overwrote the screen may have taken the background too.
        self.margin_colour = None;
        if !modes.is_empty() {
            self.write_control_sequence(&modes, cancel)?;
        }
        if resized {
            self.repaint_split_footer();
        } else {
            self.displace_split_footer();
        }
        self.graphics.invalidate_cell_cache();
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn write_frame(
        &mut self,
        bytes: &[u8],
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        let envelope = KittyFrameEnvelope::new(bytes.to_vec());
        self.write_envelope(&envelope, None, maximum_writes, cancel)
    }

    /// Write one complete control sequence, such as a clipboard write, through
    /// the same bounded writer as frames. Terminals that forbid VT controls
    /// (`TERM=dumb` or unset) refuse it before any byte is written. The host
    /// wraps the sequence for the route the terminal sits behind.
    pub(crate) fn write_control_sequence(
        &mut self,
        bytes: &[u8],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        if !self.vt_controls_allowed {
            return Err(BindingError::invalid_state(
                "native terminal control sequences are disabled for this terminal",
            ));
        }
        // A question for the background colour must reach the terminal's own, not the margin's.
        let bytes = if bytes.windows(6).any(|window| window == b"\x1b]11;?") {
            self.app_asked_background = true;
            self.around_own_background(bytes.to_vec())
        } else {
            bytes.to_vec()
        };
        let envelope = KittyFrameEnvelope::new(bytes);
        self.write_envelope(&envelope, None, envelope.len().max(1), cancel).map(|_| ())
    }

    /// Write one envelope. A physical terminal that stopped draining is waited for until it
    /// accepts no byte for the no-progress window or `cancel` is raised.
    pub(crate) fn write_envelope(
        &mut self,
        envelope: &KittyFrameEnvelope,
        capability: Option<sytui_terminal::SynchronizedOutputCapability>,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        let maximum_bytes = self.maximum_output()?;
        self.write_envelope_of(envelope, capability, maximum_bytes, maximum_writes, cancel)
    }

    /// As [`Self::write_envelope`], for what cannot be made smaller and goes out as it is, however
    /// long it is.
    pub(super) fn write_whole_envelope(
        &mut self,
        envelope: &KittyFrameEnvelope,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        let length = envelope.len();
        self.write_envelope_of(envelope, None, length, length.max(1), cancel)
    }

    fn write_envelope_of(
        &mut self,
        envelope: &KittyFrameEnvelope,
        capability: Option<sytui_terminal::SynchronizedOutputCapability>,
        maximum_bytes: usize,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        if envelope.len() > maximum_bytes || maximum_writes == 0 {
            return Err(BindingError::invalid_state(
                "native terminal output write budget exhausted",
            ));
        }

        // A synchronized frame carries controls around the envelope.
        let controls =
            if capability.is_some() { sytui_terminal::SYNCHRONIZED_OUTPUT_CONTROLS } else { 0 };
        let policy = WritePolicy::new(maximum_bytes.saturating_add(controls), maximum_writes);
        let policy = if matches!(self.backend, NativeTerminalBackend::Physical { .. }) {
            // A closing session waits no longer than the restore does.
            policy.with_retry_deadline_ms(if self.graphics_evidence_closed {
                crate::config::write_retry_deadline_ms()
            } else {
                crate::config::frame_write_deadline_ms()
            })
        } else {
            policy
        };
        let (clock, until) = (&self.runtime_kitty_clock, self.write_until_ms);
        let ended =
            || cancel.load(Ordering::Acquire) || until.is_some_and(|until| clock.now_ms() > until);
        let result: Result<WriteReceipt, SessionError> = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                envelope.write_to_with_policy_cancellable(session, capability, policy, ended)
            }
            NativeTerminalBackend::Injected { session, .. } => {
                envelope.write_to_with_policy_cancellable(session, capability, policy, ended)
            }
        };
        if result.is_err() {
            // Cleaning up after a failed write resets the background: the next frame sets it again.
            self.margin_colour = None;
        }
        let (output_fenced, cut) = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                (session.output_is_fenced(), session.take_cut_output())
            }
            NativeTerminalBackend::Injected { session, .. } => {
                (session.output_is_fenced(), session.take_cut_output())
            }
        };
        self.note_changes();
        let output_cut = cut.is_some();
        self.cut_output = cut.filter(|_| self.split_footer.is_some());
        if matches!(
            result,
            Err(SessionError::Io(TerminalIoError::WouldBlock) | SessionError::OutputFenced)
        ) || (result.is_err() && output_fenced)
        {
            match &mut self.backend {
                NativeTerminalBackend::Physical { session, .. } => session.report_output_stalled(),
                NativeTerminalBackend::Injected { session, .. } => session.report_output_stalled(),
            }
        }
        let written = result.map_err(|error| match error {
            SessionError::Io(TerminalIoError::WouldBlock) if policy.retry_deadline_ms > 0 => {
                stalled_output(policy.retry_deadline_ms, output_fenced)
            }
            SessionError::OutputFenced => BindingError::output_fenced(
                "terminal output is closed after an interrupted write; restart the session",
            ),
            _ if output_fenced => BindingError::output_fenced(
                "terminal output is closed after an interrupted write; restart the session",
            ),
            SessionError::WriteCancelled => {
                BindingError::invalid_state("native terminal output cancelled during disposal")
            }
            SessionError::WriteLimitExceeded { .. } => {
                BindingError::invalid_state("native terminal output write budget exhausted")
            }
            SessionError::Io(TerminalIoError::WouldBlock) => {
                BindingError::invalid_state("native terminal output made no progress")
            }
            error => BindingError::invalid_state(format!("native terminal output failed: {error}")),
        });
        let receipt = written.map_err(|error| error.with_output_cut(output_cut))?;
        if receipt.bytes != envelope.len() {
            return Err(BindingError::invalid_state(
                "native terminal output byte count did not match the prepared frame",
            ));
        }
        Ok(receipt)
    }

    pub(crate) fn clear_output_fence_after_cleanup(&mut self) -> BindingResult<()> {
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.clear_output_fence_after_cleanup()
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.clear_output_fence_after_cleanup()
            }
        };
        result.map_err(|error| match error {
            SessionError::OutputFenced => {
                BindingError::output_fenced("native terminal output cleanup remains fenced")
            }
            error => BindingError::invalid_state(format!(
                "native terminal output cleanup failed: {error}"
            )),
        })
    }

    /// The screen's size when the next cell frame may move rows with the terminal's own commands:
    /// it owns the whole alternate screen and no picture lies on it. A split footer shares the
    /// screen with the shell's history.
    pub(crate) fn scroll_grid(&self) -> Option<ScrollGrid> {
        let intent = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.restore_intent(),
            NativeTerminalBackend::Injected { session, .. } => session.restore_intent(),
        };
        let owned = intent.alternate_screen
            && self.footer_region().is_none()
            && !self.renders_kitty_graphics()
            && !self.has_graphics_state()
            && !self.static_probe_image_resident();
        owned.then(|| {
            let size = self.session_size();
            ScrollGrid {
                columns: size.columns,
                rows: size.rows,
                side_margins: self.identity.side_margins(),
            }
        })
    }

    pub(crate) fn resize(&mut self, columns: u16, rows: u16) -> BindingResult<TerminalSize> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        // The session's generation moves with the size, so the proof is read before it does.
        let proven = self.proven_kitty();
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.resize().map_err(|error| {
                BindingError::invalid_state(format!(
                    "native physical terminal resize failed: {error}"
                ))
            }),
            NativeTerminalBackend::Injected { session, platform, .. } => {
                platform.set_size(TerminalSize::new(columns, rows))?;
                session.resize().map_err(|error| {
                    BindingError::invalid_state(format!(
                        "injected native terminal resize failed: {error}"
                    ))
                })
            }
        };
        if result.is_ok() {
            self.trusted_graphics = None;
            self.clear_runtime_kitty_frames();
            self.graphics.invalidate_cell_cache();
            self.resize_generation = self.resize_generation.saturating_add(1);
            self.note_split_footer_resize();
            self.expect_tmux_clients();
            self.install_declared_graphics();
            #[cfg(test)]
            if self.test_graphics {
                self.refresh_trusted_graphics_for_worker()?;
            }
            let asked = if proven.is_some_and(|proven| self.carry_kitty_proof(proven)) {
                self.ask_open_questions_after_resize()
            } else if (proven.is_some() && self.trusted_graphics.is_none())
                || self.geometry_probe.is_some()
                || self.cursor_probe.is_some()
                || self.kitty_probe.is_some()
                || self.kitty_static_probe.is_some()
            {
                self.restart_graphics_probes()
            } else {
                self.retry_lost_graphics_after_resize();
                Ok(())
            };
            if let Err(error) = asked {
                self.disable_graphics_probes_after(&error);
            }
        }
        result
    }

    pub(crate) fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        match &self.backend {
            NativeTerminalBackend::Physical { .. } => Ok(Vec::new()),
            NativeTerminalBackend::Injected { io, .. } => io.take_output(maximum),
        }
    }

    pub(crate) fn maximum_output(&self) -> BindingResult<usize> {
        match &self.backend {
            NativeTerminalBackend::Physical { maximum_output, .. } => Ok(*maximum_output),
            NativeTerminalBackend::Injected { io, .. } => io.maximum_output(),
        }
    }

    fn remove_images_before_close(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        self.release_static_probe_unless(cancel);
        let maximum_writes = self.maximum_output()?.max(1);
        self.recover_graphics_cleanup(maximum_writes, cancel)?;
        if self.graphics.has_state() {
            let maximum_output = self.maximum_output()?;
            let generation = self.probe_generation();
            let (candidate, envelope) = self
                .graphics
                .prepare_cleanup_for_generation(&[], maximum_output, &generation)
                .map_err(|error| {
                    BindingError::invalid_input(format!("native graphics cleanup failed: {error}"))
                })?;
            match self.write_envelope(&envelope, None, maximum_writes, cancel) {
                Ok(_) => self.graphics = candidate,
                Err(error) => {
                    let generation = self.probe_generation();
                    self.graphics_cleanup = Some(KittyGraphicsCleanup {
                        source_route_generation: generation.route().to_owned(),
                        candidate,
                        envelope,
                    });
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    /// The close begins: what the terminal has not taken of the opening is dropped, its questions
    /// above all, whose answers would be typed into the shell. A terminal that has had nothing is
    /// as good as released.
    pub(crate) fn discard_unsent_opening(&mut self) {
        if let NativeTerminalBackend::Physical { session, .. } = &mut self.backend {
            self.released |= session.discard_unsent_opening();
        }
    }

    /// Restore the terminal and end the session.
    ///
    /// After [`Self::suspend`] the modes are already restored and the screen is not ours, so
    /// nothing is written.
    pub(crate) fn close(&mut self) -> BindingResult<()> {
        self.discard_unsent_opening();
        if self.restoration_owner.mouse_restore_failed() {
            self.transfer_session_restoration_to_owner();
            return Err(BindingError::invalid_state("native mouse mode restoration is unknown"));
        }
        self.graphics_evidence_closed = true;
        self.cancel_graphics_retry();
        self.host_route_witness = None;
        self.trusted_graphics = None;
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.clear_cursor_probe();
        self.clear_runtime_kitty_frames();
        let cancel = AtomicBool::new(false);
        if !self.released {
            // Freeing the images must never hold up the restore: a terminal that stopped
            // reading keeps them, and its own quota takes them back.
            if let Err(error) = self.remove_images_before_close(&cancel) {
                tracing::debug!(event = "sytui.terminal.images-kept", reason = error.message());
            }
            // Without it an answer still on the way is typed into the shell.
            self.ask_closing_question_before_release();
        }
        // Hand raw/alternate restoration back to the shared owner if one retry failed.
        let mouse_release = self.set_mouse_mode_lease_with_confirmation(false, false);
        let exit_footer =
            if self.released { Ok(()) } else { self.leave_split_footer(false, &cancel) };
        let terminal_restore = if self.restoration_owner.mouse_restore_failed() {
            self.transfer_session_restoration_to_owner();
            Err(BindingError::invalid_state("native mouse mode restoration is unknown"))
        } else {
            match &mut self.backend {
                NativeTerminalBackend::Physical { session, .. } => session
                    .close()
                    .map_err(|error| {
                        BindingError::internal(format!(
                            "native physical terminal restore failed: {error}"
                        ))
                    })
                    .map(|_| ()),
                NativeTerminalBackend::Injected { session, io, platform } => (|| {
                    session.close().map_err(|error| {
                        BindingError::internal(format!(
                            "injected native terminal restore failed: {error}"
                        ))
                    })?;
                    io.close()?;
                    platform.close()?;
                    Ok(())
                })(),
            }
        };
        self.note_changes();
        let terminal_restore = exit_footer.and(terminal_restore);
        if terminal_restore.is_ok() {
            self.restoration_owner
                .record_mouse_mode_restore_status(NativeMouseModeRestoreStatus::ConfirmedRestored);
        }
        match (mouse_release, terminal_restore) {
            (Ok(()), result) => result,
            (Err(_), Ok(())) => Ok(()),
            (Err(mouse), Err(restore)) => Err(BindingError::internal(format!(
                "native mouse mode release failed: {mouse:?}; terminal restore failed: {restore:?}"
            ))),
        }
    }
}

fn stalled_output(deadline_ms: u64, output_fenced: bool) -> BindingError {
    let message = format!("the terminal stopped reading for {deadline_ms} ms");
    if output_fenced {
        BindingError::output_fenced(message)
    } else {
        BindingError::invalid_state(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stalled_terminal_is_reported_with_how_long_it_stopped_reading() {
        let error = stalled_output(2000, true);

        assert!(error.is_output_fenced());
        assert_eq!(error.message(), "the terminal stopped reading for 2000 ms");
    }
}
