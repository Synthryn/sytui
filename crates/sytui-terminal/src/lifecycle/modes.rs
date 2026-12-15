//! Opening a terminal session and acquiring its modes.

use super::model::{
    LifecycleState, Operation, RestoreIntent, SessionError, TerminalSession, WritePolicy,
    WriteReceipt, restore_error_to_session_error, retry_deadline, wait_for_write_retry,
};
use crate::output::OutputState;
use crate::{
    AsyncProbeCoordinator, DEFAULT_SCREEN_FOOTER_HEIGHT, OpenError, PlatformError, ProbeLimits,
    ProbeMode, TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalScreenGeometry, TerminalScreenMode, TerminalSize,
};
use std::collections::VecDeque;

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Opens a session and records every mode it successfully acquires.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the platform size query, raw-mode setup, or
    /// alternate-screen setup fails.
    pub fn open(io: IO, platform: PLATFORM) -> Result<Self, OpenError> {
        Self::open_with_screen_mode_and_footer_height(
            io,
            platform,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a session with explicit screen ownership.
    ///
    /// Main-screen and split-footer sessions keep the primary screen and do
    /// not acquire alternate-screen ownership.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the input or the current state is rejected.
    pub fn open_with_screen_mode(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
    ) -> Result<Self, OpenError> {
        Self::open_with_screen_mode_and_footer_height(
            io,
            platform,
            screen_mode,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a session with explicit screen ownership and footer height.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the input or the current state is rejected.
    pub fn open_with_screen_mode_and_footer_height(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        Self::open_with_probe_limits_and_screen_mode(
            io,
            platform,
            ProbeLimits::DEFAULT,
            screen_mode,
            footer_height,
        )
    }

    /// Opens a session with an explicitly validated asynchronous probe policy.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError::ProbeCoordination`] before acquiring terminal modes
    /// when the supplied probe limits are invalid.
    pub fn open_with_probe_limits(
        io: IO,
        platform: PLATFORM,
        limits: ProbeLimits,
    ) -> Result<Self, OpenError> {
        Self::open_with_probe_limits_and_screen_mode(
            io,
            platform,
            limits,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a session with explicit probe and screen policies.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the input or the current state is rejected.
    pub fn open_with_probe_limits_and_screen_mode(
        io: IO,
        mut platform: PLATFORM,
        limits: ProbeLimits,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        let probes = AsyncProbeCoordinator::new(limits)
            .map(Box::new)
            .map_err(OpenError::ProbeCoordination)?;
        let capabilities = platform.capabilities();
        let size = platform.size().map_err(OpenError::Size)?;
        if !size.is_valid() {
            return Err(OpenError::InvalidSize(size));
        }
        if !capabilities.raw_mode {
            return Err(OpenError::RawMode {
                error: PlatformError::Unsupported,
                raw_mode_restore: None,
            });
        }

        if let Err(error) = platform.enable_raw_mode() {
            let raw_mode_restore = platform.disable_raw_mode().err();
            return Err(OpenError::RawMode { error, raw_mode_restore });
        }
        let mut intent = RestoreIntent {
            raw_mode: true,
            alternate_screen: false,
            synchronized_output: false,
            cursor_hidden: false,
        };

        if matches!(screen_mode, TerminalScreenMode::AlternateScreen)
            && capabilities.alternate_screen
        {
            if let Err(error) = platform.enter_alternate_screen() {
                let alternate_screen_restore = platform.leave_alternate_screen().err();
                let raw_mode_restore = platform.disable_raw_mode().err();
                return Err(OpenError::AlternateScreen {
                    error,
                    alternate_screen_restore,
                    raw_mode_restore,
                });
            }
            intent.alternate_screen = true;
        }

        let screen_geometry = TerminalScreenGeometry::new(screen_mode, size, footer_height);

        Ok(Self {
            io,
            platform,
            capabilities,
            size,
            screen_mode,
            screen_geometry,
            state: LifecycleState::Active,
            intent,
            physical_mode_session: true,
            mouse_tracking: false,
            sgr_mouse: false,
            focus_reporting: false,
            enhanced_keyboard: false,
            control_retry: 0,
            control_retry_deadline_ms: super::model::DEFAULT_CONTROL_RETRY_DEADLINE_MS,
            cleanup_patient: false,
            control_cancel: std::sync::Arc::default(),
            output: OutputState::default(),
            output_fenced: false,
            suspend_snapshot: None,
            restore_on_drop: true,
            probes,
            probe_input: VecDeque::new(),
            probe_input_bytes: 0,
        })
    }

    /// Opens a session for a headless or already-managed byte boundary.
    ///
    /// This path observes dimensions and capabilities but deliberately does
    /// not acquire raw or alternate-screen modes. It is intended for injected
    /// adapters such as packed native tests; physical terminals must use
    /// [`Self::open`] so every acquired mode has a restore owner.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError::Size`] when the platform cannot report dimensions
    /// or [`OpenError::InvalidSize`] when the reported dimensions are zero.
    pub fn open_headless(io: IO, platform: PLATFORM) -> Result<Self, OpenError> {
        Self::open_headless_with_screen_mode_and_footer_height(
            io,
            platform,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a headless session with explicit screen ownership metadata.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the input or the current state is rejected.
    pub fn open_headless_with_screen_mode(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
    ) -> Result<Self, OpenError> {
        Self::open_headless_with_screen_mode_and_footer_height(
            io,
            platform,
            screen_mode,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a headless session with explicit screen ownership metadata and
    /// footer height.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the input or the current state is rejected.
    pub fn open_headless_with_screen_mode_and_footer_height(
        io: IO,
        platform: PLATFORM,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        Self::open_headless_with_probe_limits_and_screen_mode(
            io,
            platform,
            ProbeLimits::DEFAULT,
            screen_mode,
            footer_height,
        )
    }

    /// Opens a headless session with an explicitly validated probe policy.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError::ProbeCoordination`] when `limits` is invalid.
    pub fn open_headless_with_probe_limits(
        io: IO,
        platform: PLATFORM,
        limits: ProbeLimits,
    ) -> Result<Self, OpenError> {
        Self::open_headless_with_probe_limits_and_screen_mode(
            io,
            platform,
            limits,
            TerminalScreenMode::AlternateScreen,
            DEFAULT_SCREEN_FOOTER_HEIGHT,
        )
    }

    /// Opens a headless session with explicit probe and screen policies.
    ///
    /// # Errors
    ///
    /// Returns [`OpenError`] when the input or the current state is rejected.
    pub fn open_headless_with_probe_limits_and_screen_mode(
        io: IO,
        platform: PLATFORM,
        limits: ProbeLimits,
        screen_mode: TerminalScreenMode,
        footer_height: u16,
    ) -> Result<Self, OpenError> {
        let probes = AsyncProbeCoordinator::new(limits)
            .map(Box::new)
            .map_err(OpenError::ProbeCoordination)?;
        let capabilities = platform.capabilities();
        let size = platform.size().map_err(OpenError::Size)?;
        if !size.is_valid() {
            return Err(OpenError::InvalidSize(size));
        }
        let screen_geometry = TerminalScreenGeometry::new(screen_mode, size, footer_height);
        Ok(Self {
            io,
            platform,
            capabilities,
            size,
            screen_mode,
            screen_geometry,
            state: LifecycleState::Active,
            intent: RestoreIntent::default(),
            physical_mode_session: false,
            mouse_tracking: false,
            sgr_mouse: false,
            focus_reporting: false,
            enhanced_keyboard: false,
            control_retry: 0,
            control_retry_deadline_ms: super::model::DEFAULT_CONTROL_RETRY_DEADLINE_MS,
            cleanup_patient: false,
            control_cancel: std::sync::Arc::default(),
            output: OutputState::default(),
            output_fenced: false,
            suspend_snapshot: None,
            restore_on_drop: true,
            probes,
            probe_input: VecDeque::new(),
            probe_input_bytes: 0,
        })
    }

    /// Returns the current lifecycle state.
    #[must_use]
    pub const fn state(&self) -> LifecycleState {
        self.state
    }

    /// Returns whether input/output and owned terminal modes are active.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.state == LifecycleState::Active
    }

    /// Returns raw, screen, output, and cursor modes represented in the restore view.
    #[must_use]
    pub const fn restore_intent(&self) -> RestoreIntent {
        self.pending_restore_intent()
    }

    /// Returns capabilities captured during opening.
    #[must_use]
    pub const fn capabilities(&self) -> TerminalCapabilities {
        self.capabilities
    }

    /// Record that the terminal answered the synchronized-output query on this route.
    ///
    /// Opening captures environment evidence only, which cannot know this mode.
    pub const fn confirm_synchronized_output(&mut self) {
        self.capabilities.synchronized_output = true;
    }

    /// Returns the probe output mode. Failed probe operations always leave it
    /// in conservative cell mode.
    #[must_use]
    pub const fn probe_mode(&self) -> ProbeMode {
        self.probes.mode()
    }

    /// Returns the active probe count.
    #[must_use]
    pub fn outstanding_probes(&self) -> usize {
        self.probes.outstanding()
    }

    /// Returns the full generation used for newly admitted correlated probes.
    #[must_use]
    pub fn probe_generation(&self) -> &crate::ProbeGeneration {
        self.probes.generation()
    }

    /// Marks validated capability evidence as eligible for optional output.
    pub fn mark_probe_enhanced(&mut self) {
        self.probes.mark_enhanced();
    }

    /// Returns the last successfully observed terminal size.
    #[must_use]
    pub const fn size(&self) -> TerminalSize {
        self.size
    }

    /// Returns the selected screen ownership mode.
    #[must_use]
    pub const fn screen_mode(&self) -> TerminalScreenMode {
        self.screen_mode
    }

    /// Returns terminal and renderer dimensions for the selected screen mode.
    #[must_use]
    pub const fn screen_geometry(&self) -> TerminalScreenGeometry {
        self.screen_geometry
    }

    /// Returns the dimensions exposed to the renderer.
    #[must_use]
    pub const fn render_size(&self) -> TerminalSize {
        self.screen_geometry.render_size()
    }

    /// Borrow the injected byte transport for diagnostics and deterministic tests.
    #[must_use]
    pub const fn io(&self) -> &IO {
        &self.io
    }

    /// Borrow the injected platform adapter for diagnostics and deterministic tests.
    #[must_use]
    pub const fn platform(&self) -> &PLATFORM {
        &self.platform
    }

    #[cfg(test)]
    pub(crate) fn io_mut_for_test(&mut self) -> &mut IO {
        &mut self.io
    }

    #[cfg(test)]
    pub(crate) fn platform_mut_for_test(&mut self) -> &mut PLATFORM {
        &mut self.platform
    }

    /// Reads bytes from the injected input stream.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// input adapter fails.
    pub fn read(&mut self, buffer: &mut [u8]) -> Result<usize, SessionError> {
        self.ensure_active(Operation::Read)?;
        self.io.read(buffer).map_err(SessionError::Io)
    }

    /// Writes bytes to the injected output stream.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// output adapter fails.
    pub fn write(&mut self, bytes: &[u8]) -> Result<usize, SessionError> {
        self.ensure_output_ready(Operation::Write)?;
        match self.io.write(bytes) {
            Ok(written) if written <= bytes.len() => {
                self.output.observe(&bytes[..written]);
                Ok(written)
            }
            Ok(_) => {
                self.output.observe(bytes);
                self.abort_interrupted_output(!bytes.is_empty());
                Err(SessionError::Io(TerminalIoError::Failed))
            }
            Err(error) => {
                if !bytes.is_empty() || self.output.needs_cleanup() {
                    self.abort_interrupted_output(!bytes.is_empty());
                }
                Err(SessionError::Io(error))
            }
        }
    }

    /// Writes one complete ANSI frame and flushes it before returning.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active, a write makes
    /// no progress, or the injected output adapter fails.
    pub fn write_frame(&mut self, bytes: &[u8]) -> Result<(), SessionError> {
        let policy = WritePolicy::new(bytes.len(), bytes.len().max(1));
        self.write_frame_with_policy(bytes, policy).map(|_| ())
    }

    /// Write one frame under explicit byte and syscall budgets.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, the policy is exceeded, or IO fails.
    pub fn write_frame_with_policy(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
    ) -> Result<WriteReceipt, SessionError> {
        self.write_frame_with_policy_cancellable(bytes, policy, || false)
    }

    /// Write one frame under explicit budgets, stopping when `cancelled` is true.
    ///
    /// Any accepted prefix is cleaned up before cancellation or another write
    /// failure is returned. A failed cleanup fences later output until a retry
    /// succeeds.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is inactive, cancellation is requested,
    /// the policy is exceeded, or IO fails.
    pub fn write_frame_with_policy_cancellable<F>(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
        mut cancelled: F,
    ) -> Result<WriteReceipt, SessionError>
    where
        F: FnMut() -> bool,
    {
        self.write_frame_with_policy_cancellable_progress(bytes, policy, &mut cancelled, |_| {})
    }

    pub(crate) fn write_frame_with_progress<F>(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
        mut progress: F,
    ) -> Result<WriteReceipt, SessionError>
    where
        F: FnMut(usize),
    {
        self.write_frame_with_policy_cancellable_progress(bytes, policy, || false, &mut progress)
    }

    pub(crate) fn write_frame_with_policy_cancellable_progress<F, C>(
        &mut self,
        bytes: &[u8],
        policy: WritePolicy,
        mut cancelled: F,
        mut progress: C,
    ) -> Result<WriteReceipt, SessionError>
    where
        F: FnMut() -> bool,
        C: FnMut(usize),
    {
        self.ensure_output_ready(Operation::Write)?;
        if bytes.len() > policy.maximum_bytes || policy.maximum_writes == 0 {
            return Err(SessionError::WriteLimitExceeded { bytes: 0, writes: 0 });
        }
        let mut offset = 0;
        let mut writes = 0;
        // The deadline bounds one stall; progress renews it so a large graphics
        // upload that the terminal keeps draining is not cut off mid-transfer.
        let mut retry_deadline = retry_deadline(policy.retry_deadline_ms);
        // Stalls inside the no-progress window do not spend the write-call budget.
        let waits = policy.retry_deadline_ms > 0;
        while offset < bytes.len() {
            if cancelled() {
                self.abort_interrupted_output(offset > 0);
                return Err(SessionError::WriteCancelled);
            }
            if writes >= policy.maximum_writes {
                self.abort_interrupted_output(offset > 0);
                return Err(SessionError::WriteLimitExceeded { bytes: offset, writes });
            }
            let result = self.io.write(&bytes[offset..]);
            writes += 1;
            let written = match result {
                Ok(written) if written <= bytes.len() - offset => written,
                Ok(_) => {
                    self.output.observe(&bytes[offset..]);
                    progress(bytes.len());
                    self.abort_interrupted_output(true);
                    return Err(SessionError::Io(TerminalIoError::Failed));
                }
                Err(TerminalIoError::WouldBlock) => {
                    if cancelled() {
                        self.abort_interrupted_output(offset > 0);
                        return Err(SessionError::WriteCancelled);
                    }
                    writes -= usize::from(waits);
                    if writes < policy.maximum_writes
                        && wait_for_write_retry(&mut self.io, retry_deadline)
                    {
                        continue;
                    }
                    // The whole no-progress window passed: the cleanup and restoring that
                    // follow stay short.
                    if waits {
                        self.report_output_stalled();
                    }
                    self.abort_interrupted_output(offset > 0);
                    return Err(SessionError::Io(TerminalIoError::WouldBlock));
                }
                Err(error) => {
                    self.abort_interrupted_output(offset > 0);
                    return Err(SessionError::Io(error));
                }
            };
            if written == 0 {
                if cancelled() {
                    self.abort_interrupted_output(offset > 0);
                    return Err(SessionError::WriteCancelled);
                }
                writes -= usize::from(waits);
                if writes < policy.maximum_writes
                    && wait_for_write_retry(&mut self.io, retry_deadline)
                {
                    continue;
                }
                if waits {
                    self.report_output_stalled();
                }
                self.abort_interrupted_output(offset > 0);
                return Err(SessionError::Io(TerminalIoError::WouldBlock));
            }
            self.output.observe(&bytes[offset..offset + written]);
            offset += written;
            progress(offset);
            retry_deadline = super::model::retry_deadline(policy.retry_deadline_ms);
        }
        if cancelled() {
            self.abort_interrupted_output(offset > 0);
            return Err(SessionError::WriteCancelled);
        }
        if let Err(error) = self.io.flush() {
            self.abort_interrupted_output(true);
            return Err(SessionError::Io(error));
        }
        Ok(WriteReceipt { bytes: offset, writes })
    }

    /// Reacquires exactly the modes owned before the last [`Self::suspend`].
    /// Headless sessions resume without acquiring platform modes.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::InvalidState`] unless the session is restored,
    /// or a platform/IO error when a mode cannot be reacquired.
    pub fn reacquire(&mut self) -> Result<(), SessionError> {
        self.reacquire_inner(false)
    }

    /// Reacquires terminal modes while retaining the suspended snapshot until
    /// the owner commits the surrounding continuation turn.
    ///
    /// The owner must call [`Self::commit_reacquire`] after dispatch and output
    /// both succeed. On a later failure, [`Self::suspend`] can then restore the
    /// exact snapshot that preceded this reacquisition.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::reacquire`].
    pub fn reacquire_transactional(&mut self) -> Result<(), SessionError> {
        self.reacquire_inner(true)
    }

    /// Commits a successful [`Self::reacquire_transactional`] turn.
    pub fn commit_reacquire(&mut self) {
        if self.state == LifecycleState::Active {
            self.suspend_snapshot = None;
        }
    }

    fn reacquire_inner(&mut self, retain_snapshot: bool) -> Result<(), SessionError> {
        if self.state == LifecycleState::RestorePending && self.suspend_snapshot.is_some() {
            self.restore_modes(true).map_err(restore_error_to_session_error)?;
        }
        if self.state != LifecycleState::Restored {
            return Err(SessionError::InvalidState {
                operation: Operation::Reacquire,
                state: self.state,
            });
        }
        let Some(snapshot) = self.suspend_snapshot else {
            return Err(SessionError::InvalidState {
                operation: Operation::Reacquire,
                state: self.state,
            });
        };
        let raw_attempted = snapshot.intent.raw_mode;
        let mut raw_acquired = false;
        if raw_attempted {
            if !self.capabilities.raw_mode {
                return Err(SessionError::Platform(PlatformError::Unsupported));
            }
            self.intent.raw_mode = true;
            if let Err(error) = self.platform.enable_raw_mode() {
                return self.rollback_reacquire(
                    SessionError::Platform(error),
                    raw_attempted,
                    false,
                    false,
                );
            }
            raw_acquired = true;
        }

        let alternate_attempted = snapshot.intent.alternate_screen;
        if alternate_attempted {
            if !self.capabilities.alternate_screen {
                return self.rollback_reacquire(
                    SessionError::Platform(PlatformError::Unsupported),
                    raw_attempted,
                    raw_acquired,
                    false,
                );
            }
            self.intent.alternate_screen = true;
            if let Err(error) = self.platform.enter_alternate_screen() {
                return self.rollback_reacquire(
                    SessionError::Platform(error),
                    raw_attempted,
                    raw_acquired,
                    true,
                );
            }
        }

        self.state = LifecycleState::Active;
        // Controls must be restored while ordinary output is still allowed.
        // Reapply the fence only after the synchronized-output and cursor
        // controls have been successfully restored.
        self.output_fenced = false;
        if let Err(error) = self.reacquire_controls(&snapshot) {
            return self.rollback_reacquire(
                error,
                raw_attempted,
                raw_acquired,
                alternate_attempted,
            );
        }
        self.output_fenced = snapshot.output_fenced;
        if !retain_snapshot {
            self.suspend_snapshot = None;
        }
        Ok(())
    }

    fn reacquire_controls(
        &mut self,
        snapshot: &super::model::SuspendSnapshot,
    ) -> Result<(), SessionError> {
        if snapshot.intent.synchronized_output {
            self.set_synchronized_output(true)?;
        }
        // The snapshot only records a hidden cursor that was hidden with capability evidence or by
        // an owner of the whole screen, so reacquiring needs no fresh capability check.
        if snapshot.intent.cursor_hidden {
            self.write_cursor_visibility(false)?;
        }
        if snapshot.mouse_tracking || snapshot.sgr_mouse {
            self.set_mouse_modes(snapshot.mouse_tracking, snapshot.sgr_mouse)?;
        }
        if snapshot.input_modes.focus_reporting {
            self.acquire_focus_reporting()?;
        }
        if snapshot.input_modes.enhanced_keyboard {
            self.acquire_enhanced_keyboard()?;
        }
        Ok(())
    }

    fn rollback_reacquire(
        &mut self,
        error: SessionError,
        raw_attempted: bool,
        raw_acquired: bool,
        alternate_attempted: bool,
    ) -> Result<(), SessionError> {
        let cleanup_error =
            if self.state == LifecycleState::Active { self.cleanup_output().err() } else { None };
        let alternate_error = if alternate_attempted || self.intent.alternate_screen {
            match self.platform.leave_alternate_screen() {
                Ok(()) => {
                    self.intent.alternate_screen = false;
                    None
                }
                Err(error) => Some(error),
            }
        } else {
            None
        };
        let raw_error = if raw_attempted || raw_acquired {
            match self.platform.disable_raw_mode() {
                Ok(()) => {
                    self.intent.raw_mode = false;
                    None
                }
                Err(error) => Some(error),
            }
        } else {
            None
        };
        if let Some(snapshot) = self.suspend_snapshot {
            self.output_fenced = snapshot.output_fenced;
        }
        let remaining = self.pending_restore_intent();
        if cleanup_error.is_some()
            || alternate_error.is_some()
            || raw_error.is_some()
            || !remaining.is_empty()
            || self.output.needs_cleanup()
            || self.control_retry != 0
        {
            self.state = LifecycleState::RestorePending;
        } else {
            self.state = LifecycleState::Restored;
        }
        Err(error)
    }
}
