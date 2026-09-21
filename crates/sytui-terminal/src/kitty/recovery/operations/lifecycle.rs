use super::super::*;
use super::protocol::{cleanup_steps, map_cleanup_error, write_action};

impl KittyRecovery {
    pub(in crate::kitty::recovery) fn mark_partial_upload_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError> {
        self.mark_residency_lost_local(residency)
    }

    /// Record a partial upload after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::mark_partial_upload`].
    pub fn mark_partial_upload<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_partial_upload_local(residency)
    }

    /// Record a backend failure without discarding application resources.
    pub(in crate::kitty::recovery) fn mark_backend_error_local(&mut self) {
        if !matches!(self.state, KittyRecoveryState::Closed) {
            self.mark_recovery_pending();
        }
    }

    /// Record a backend error after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] without changing
    /// coordinator state when `session` is not bound to this coordinator.
    pub fn mark_backend_error<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_backend_error_local();
        Ok(())
    }

    /// Record a session error after validating its live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] without changing
    /// coordinator state when `session` is not bound to this coordinator.
    pub fn on_session_error<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        _error: SessionError,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_backend_error_local();
        Ok(())
    }

    /// Reset terminal-owned ledgers for a complete newer session/route witness.
    ///
    /// # Errors
    ///
    /// Returns an error when the witness is not newer, the reset bound is
    /// exhausted, or a dependency cannot be rebuilt.
    pub(in crate::kitty::recovery) fn reset_for_generation_local(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Reset)?;
        if generation.session() < self.session_generation() {
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: generation.session(),
            });
        }
        if generation.session() == self.session_generation() {
            if generation != self.generation {
                return Err(KittyRecoveryError::SessionMismatch {
                    expected: self.generation.clone(),
                    actual: generation,
                });
            }
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: generation.session(),
            });
        }
        if self.resets >= self.limits.max_resets {
            return Err(KittyRecoveryError::ResetLimitExceeded {
                resets: self.resets,
                maximum: self.limits.max_resets,
            });
        }

        let plan = self.rebuild_plan(generation.session())?;
        let (images, placements, current) = self.build_ledgers(generation.session(), &plan)?;
        self.images = images;
        self.placements = placements;
        self.current = current;
        self.generation = generation;
        for id in std::mem::take(&mut self.deleting_placements) {
            self.intents.remove(&id);
            self.current.remove(&id);
            self.transmitted_placements.remove(&id);
        }
        for resource in std::mem::take(&mut self.retiring_resources) {
            self.intents.retain(|_, spec| spec.resource != resource);
            self.current.retain(|_, placement| placement.resource() != resource);
            self.requested_formats.remove(&resource);
            self.retire_transmissions(resource);
        }
        self.pending_replacements.clear();
        self.cleanup.clear();
        self.transmitted.clear();
        self.transmitted_placements.clear();
        self.pending.clear();
        self.next_action = 0;
        self.resets = self.resets.saturating_add(1);
        self.state = KittyRecoveryState::Uploading;
        Ok(())
    }

    #[cfg(test)]
    pub(in crate::kitty::recovery) fn reset_for_test(&mut self) -> Result<(), KittyRecoveryError> {
        let session_generation = self
            .session_generation()
            .checked_add(1)
            .ok_or(KittyRecoveryError::GenerationExhausted)?;
        let generation = ProbeGeneration::new(session_generation, self.generation.route())
            .unwrap_or_else(|_| panic!("generation"));
        self.reset_for_generation_local(generation)
    }

    /// Reconnect from a live terminal session's current witness.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset_for_generation`].
    pub fn reconnect_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        let generation = session.probe_generation().clone();
        // Replaying a successful reconnect is harmless. A pending recovery
        // still requires a newer endpoint, so do not let a repeated call
        // make the same uncertain terminal state look healthy.
        if generation == self.generation
            && matches!(self.state, KittyRecoveryState::Ready | KittyRecoveryState::Uploading)
        {
            return Ok(());
        }
        self.reset_for_generation_local(generation)
    }

    /// Reset from a live terminal session's current witness.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset_for_generation`].
    pub fn reset_for_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        self.reset_for_generation_local(session.probe_generation().clone())
    }

    /// Reset from the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset_for_session`].
    pub fn reset<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reset_for_session(session)
    }

    /// Reconnect and rebuild from the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reconnect_session`].
    pub fn reconnect<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reconnect_session(session)
    }

    /// Recover from the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset`].
    pub fn recover<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reset_for_session(session)
    }

    /// Reconnect using the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reconnect`].
    pub fn on_reconnect<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reconnect_session(session)
    }

    /// Write one complete pending transfer/placement frame.
    ///
    /// # Errors
    ///
    /// Returns an error when the session rejects output, a pending payload is
    /// invalid, or recovery is waiting for reconnect/closing.
    pub fn write_next<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<bool, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.ensure_mutation(KittyRecoveryOperation::Write)?;
        if self.state == KittyRecoveryState::Ready {
            if let Err(error) = self.admit_visible_resources() {
                self.mark_recovery_pending();
                return Err(error);
            }
        }
        if self.state == KittyRecoveryState::Ready {
            return Ok(false);
        }
        if let Some(written) = self.write_cleanup_next(session)? {
            return Ok(written);
        }
        if let Err(error) = self.prepare_actions() {
            self.mark_recovery_pending();
            return Err(error);
        }
        let Some(action) = self.pending.get(self.next_action) else {
            self.state = KittyRecoveryState::Ready;
            return Ok(false);
        };
        let image = action.image;
        if let Err(error) = write_action(session, action) {
            self.transmitted.remove(&TransmissionToken::new(image));
            let _ = self.images.mark_lost(image);
            self.mark_recovery_pending();
            return Err(error);
        }
        self.transmitted.insert(TransmissionToken::new(action.image));
        for (id, _, _) in &action.placements {
            self.transmitted_placements.insert(*id);
        }
        self.next_action += 1;
        if self.next_action == self.pending.len() {
            self.pending.clear();
            self.next_action = 0;
            self.state = KittyRecoveryState::Ready;
        }
        Ok(true)
    }

    /// Write all pending recovery frames.
    ///
    /// # Errors
    ///
    /// Returns the first frame or session error encountered.
    pub fn write_pending<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<usize, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let mut written = 0;
        while self.write_next(session)? {
            written += 1;
        }
        Ok(written)
    }

    /// Close without terminal writes, fencing all terminal tokens.
    pub fn abandon_local(&mut self) -> KittyRecoveryCloseOutcome {
        if self.state == KittyRecoveryState::Closed {
            return KittyRecoveryCloseOutcome::AlreadyClosed;
        }
        self.finalize_close();
        KittyRecoveryCloseOutcome::Closed
    }

    /// Delete current terminal placements/images before closing.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::Cleanup`] when a cleanup plan or terminal
    /// write fails. The closing state remains retryable.
    pub fn close_with_session<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<KittyRecoveryCloseOutcome, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        if self.state == KittyRecoveryState::Closed {
            return Ok(KittyRecoveryCloseOutcome::AlreadyClosed);
        }
        self.check_session(session)?;
        self.ensure_not_closed()?;
        while self.write_cleanup_next(session)?.is_some() {}
        let images = self.images.residencies().collect::<Vec<_>>();
        let placements = self.placements.placements(&self.images).collect::<Vec<_>>();
        let actions = cleanup_steps(&images, &placements)?;
        self.ensure_action_capacity(actions)?;
        let mut plans = Vec::new();
        for image in images {
            plans.push(
                KittyDeletePlan::for_image(image, placements.iter().copied())
                    .map_err(|_| KittyRecoveryError::Cleanup)?,
            );
        }
        self.state = KittyRecoveryState::Closing;
        for mut plan in plans {
            plan.write_pending(session, &mut self.images, &mut self.placements)
                .map_err(map_cleanup_error)?;
        }
        self.finalize_close();
        Ok(KittyRecoveryCloseOutcome::Closed)
    }

    /// Close after validating the live terminal session witness.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::close_with_session`].
    pub fn close<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<KittyRecoveryCloseOutcome, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.close_with_session(session)
    }

    /// Compatibility spelling for [`Self::close_with_session`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::close_with_session`].
    pub fn shutdown<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<KittyRecoveryCloseOutcome, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.close_with_session(session)
    }
}
