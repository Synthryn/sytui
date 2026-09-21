use super::super::*;
use super::protocol::{kitty_format, map_cleanup_error, write_cleanup_plan_commands};

impl KittyRecovery {
    pub(in crate::kitty::recovery) fn insert_resource_local(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        kitty_format(input.format)?;
        let key = self.resources.insert(input)?;
        self.invalidate_actions();
        Ok(key)
    }

    /// Insert an immutable resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::insert_resource`].
    pub fn insert_resource<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.insert_resource_local(input)
    }

    /// Insert one immutable resource and mark it visible for this session.
    ///
    /// # Errors
    ///
    /// Returns the underlying resource or Kitty-format admission error before
    /// any coordinator state is changed.
    pub(in crate::kitty::recovery) fn insert_visible_resource_local(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        let key = self.insert_resource_local(input)?;
        if let Err(error) = self.set_visible_local(key, true) {
            let _ = self.resources.release(key);
            return Err(error);
        }
        Ok(key)
    }

    /// Insert and show a resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::insert_visible_resource`].
    pub fn insert_visible_resource<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.insert_visible_resource_local(input)
    }

    /// Replace a resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::replace_resource`].
    pub fn replace_resource<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        let (old, requested_formats, mut plans, predicted) = self.replacement_preflight(&input)?;
        if predicted == old {
            return Ok(old);
        }
        for plan in &mut plans {
            if let Err(error) = write_cleanup_plan_commands(&plan.plan, session) {
                if matches!(error, KittyRecoveryError::Session(SessionError::OutputFenced)) {
                    self.mark_recovery_pending();
                } else {
                    self.invalidate_actions();
                }
                return Err(error);
            }
        }
        for plan in &mut plans {
            let steps = plan.plan.len();
            for _ in 0..steps {
                plan.plan
                    .acknowledge_current(&mut self.images, &mut self.placements)
                    .map_err(map_cleanup_error)?;
            }
        }
        self.reclaim_resource_residencies(old);
        self.current.retain(|_, placement| placement.resource() != old);
        let replacement = self.resources.replace(input)?;
        self.requested_formats.remove(&old);
        if !requested_formats.is_empty() {
            self.requested_formats.insert(replacement, requested_formats);
        }
        for spec in self.intents.values_mut() {
            if spec.resource == old {
                spec.resource = replacement;
            }
        }
        self.retire_transmissions(old);
        self.rebuild_resource(replacement)?;
        self.invalidate_actions();
        Ok(replacement)
    }

    /// Release one logical resource reference and reconcile terminal state.
    ///
    /// # Errors
    ///
    /// Returns an error before releasing when the resource is stale or cleanup
    /// capacity is exhausted.
    pub(in crate::kitty::recovery) fn release_resource_local(
        &mut self,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        self.resources.lookup(resource)?;
        if self.retiring_resources.contains(&resource) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let metadata = self.resources.lookup(resource)?;
        let work = if metadata.references() == 1 {
            self.resource_cleanup(resource, None, true)?
        } else {
            Vec::new()
        };
        self.ensure_action_capacity(work.iter().map(|work| work.plan.remaining()).sum())?;
        self.resources.release(resource)?;
        if metadata.references() == 1 {
            self.mark_resource_lost(resource);
            self.retiring_resources.insert(resource);
            self.queue_cleanup(work);
            if self.cleanup.is_empty() {
                self.finish_resource_cleanup(resource, None, true)?;
            }
        }
        self.invalidate_actions();
        Ok(())
    }

    /// Release a resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::release_resource`].
    pub fn release_resource<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.release_resource_local(resource)
    }

    /// Return the terminal image residency ledger.
    #[must_use]
    pub(in crate::kitty::recovery) fn set_visible_local(
        &mut self,
        resource: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        let prior_visible = self.resources.lookup(resource)?.is_visible();
        let format = visible.then(|| kitty_format(resource.format())).transpose()?;
        if self.retiring_resources.contains(&resource) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let placement_uses_resource = self.intents.values().any(|spec| spec.resource == resource);
        let work = if !visible && !placement_uses_resource {
            self.resource_cleanup(resource, None, false)?
        } else {
            Vec::new()
        };
        self.ensure_action_capacity(work.iter().map(|work| work.plan.remaining()).sum())?;
        self.resources.set_visible(resource, visible)?;
        if let Some(format) = format {
            if let Err(error) = self.ensure_residency_internal(resource, format, false) {
                let _ = self.resources.set_visible(resource, prior_visible);
                return Err(error);
            }
        } else if !placement_uses_resource {
            self.mark_resource_lost(resource);
            self.retire_transmissions(resource);
            self.retiring_resources.insert(resource);
            self.queue_cleanup(work);
            if self.cleanup.is_empty() {
                self.finish_resource_cleanup(resource, None, false)?;
            }
            self.invalidate_actions();
        } else {
            self.retire_transmissions(resource);
            self.invalidate_actions();
        }
        Ok(())
    }

    /// Mark one resource visible or hidden after validating a live session.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not the coordinator's bound witness, or the
    /// errors from [`Self::set_visible`].
    pub fn set_visible<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        resource: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.set_visible_local(resource, visible)
    }

    /// Explicitly make one resource resident in the current session.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource or terminal residency is stale, or
    /// the coordinator is waiting for reconnect/closing.
    pub(in crate::kitty::recovery) fn ensure_residency_local(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        self.ensure_residency_internal(resource, format, true)
    }

    /// Explicitly make one resource resident after validating a live session.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::ensure_residency`].
    pub fn ensure_residency<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.ensure_residency_local(resource, format)
    }

    /// Return a current residency for an application resource and format.
    ///
    /// # Errors
    ///
    /// Returns the underlying residency lookup error when no current token is
    /// retained.
    pub fn lookup_residency(
        &self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        self.images
            .lookup(TerminalImageResidencyKey::new(resource, format))
            .map_err(KittyRecoveryError::Residency)
    }

    /// Confirm a terminal upload using its generation-correlated token.
    ///
    /// The token must have been written successfully by this coordinator in
    /// the same live session and route. A premature acknowledgement is
    /// rejected before the residency ledger is touched.
    ///
    /// # Errors
    ///
    /// Returns an error when `session` is stale/inactive, the token was not
    /// written by this coordinator, or the residency transition is invalid.
    pub fn confirm_residency<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.confirm_residency_local(residency)
    }

    pub(in crate::kitty::recovery) fn confirm_residency_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        self.ensure_not_closed()?;
        if !self.transmitted.contains(&TransmissionToken::new(residency)) {
            return Err(KittyRecoveryError::NotTransmitted {
                image_id: residency.image_id(),
                session_generation: residency.session_generation(),
            });
        }
        let confirmed = self.images.confirm(residency).map_err(KittyRecoveryError::Residency)?;
        self.transmitted.insert(TransmissionToken::new(confirmed));
        self.invalidate_actions();
        Ok(confirmed)
    }

    /// Confirm an upload after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::confirm_residency`].
    pub fn confirm_residency_for_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.confirm_residency_local(residency)
    }

    pub(in crate::kitty::recovery) fn ensure_residency_internal(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
        retain_request: bool,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        let metadata = self.resources.lookup(resource)?;
        let expected = kitty_format(metadata.format())?;
        if format != expected {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: metadata.format(),
                requested: format,
            });
        }
        let key = TerminalImageResidencyKey::new(resource, format);
        let previous = self.images.lookup(key).ok();
        let residency = self.images.upload(resource, format)?;
        if retain_request {
            self.requested_formats.entry(resource).or_default().insert(format);
        }
        if previous != Some(residency) {
            self.retire_transmissions(resource);
        }
        self.invalidate_actions();
        Ok(residency)
    }
}
