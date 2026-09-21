impl KittyRecovery {
    /// Construct a coordinator with default bounded ledgers.
    #[must_use]
    pub fn new(resources: GraphicsResourceLedger) -> Self {
        Self {
            resources,
            images: TerminalImageResidencyLedger::new(),
            placements: TerminalPlacementLedger::new(),
            generation: ProbeGeneration::default(),
            limits: KittyRecoveryLimits::default(),
            state: KittyRecoveryState::Ready,
            resets: 0,
            next_placement: 1,
            intents: BTreeMap::new(),
            current: BTreeMap::new(),
            requested_formats: BTreeMap::new(),
            transmitted: BTreeSet::new(),
            transmitted_placements: BTreeSet::new(),
            pending: Vec::new(),
            next_action: 0,
            cleanup: Vec::new(),
            deleting_placements: BTreeSet::new(),
            retiring_resources: BTreeSet::new(),
            pending_replacements: BTreeMap::new(),
        }
    }

    /// Construct a coordinator with explicit recovery limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` or one of its transfer bounds is invalid.
    pub fn with_limits(
        resources: GraphicsResourceLedger,
        limits: KittyRecoveryLimits,
    ) -> Result<Self, KittyRecoveryError> {
        Self::with_ledger_limits(
            resources,
            crate::TerminalImageResidencyLimits::default(),
            crate::TerminalPlacementLimits::default(),
            limits,
        )
    }

    /// Construct a coordinator with explicit ledgers and recovery limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a ledger or recovery bound is invalid.
    pub fn with_ledger_limits(
        resources: GraphicsResourceLedger,
        image_limits: crate::TerminalImageResidencyLimits,
        placement_limits: crate::TerminalPlacementLimits,
        limits: KittyRecoveryLimits,
    ) -> Result<Self, KittyRecoveryError> {
        limits.validate()?;
        let images = TerminalImageResidencyLedger::with_limits(image_limits)?;
        let placements = TerminalPlacementLedger::with_limits(placement_limits)?;
        Ok(Self { images, placements, limits, ..Self::new(resources) })
    }

    /// Construct a coordinator for an already known terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns an error only if constructing the bounded generation witness
    /// fails; the fixed route marker is always valid.
    pub fn for_session(
        resources: GraphicsResourceLedger,
        session_generation: u64,
    ) -> Result<Self, KittyRecoveryError> {
        let mut recovery = Self::new(resources);
        recovery.images = TerminalImageResidencyLedger::for_session(session_generation);
        recovery.placements = TerminalPlacementLedger::for_session(session_generation);
        recovery.generation = ProbeGeneration::new(session_generation, "0").map_err(|_| {
            KittyRecoveryError::SessionMismatch {
                expected: ProbeGeneration::default(),
                actual: ProbeGeneration::default(),
            }
        })?;
        Ok(recovery)
    }

    /// Construct a coordinator bound to a complete session/route witness.
    #[must_use]
    pub fn for_generation(resources: GraphicsResourceLedger, generation: ProbeGeneration) -> Self {
        let mut recovery = Self::new(resources);
        recovery.images = TerminalImageResidencyLedger::for_session(generation.session());
        recovery.placements = TerminalPlacementLedger::for_session(generation.session());
        recovery.generation = generation;
        recovery
    }

    /// Return the immutable application resource ledger.
    #[must_use]
    pub const fn resources(&self) -> &GraphicsResourceLedger {
        &self.resources
    }

    /// Return the complete session/route witness bound to this coordinator.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Bind the coordinator to a live terminal session witness.
    ///
    /// The initial matching witness is a no-op. A strictly newer witness
    /// performs the bounded reset/rebuild; a route mismatch at the same
    /// session generation is rejected without changing any ledger.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is stale, reset capacity is
    /// exhausted, or a dependency cannot be rebuilt.
    pub fn bind_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.ensure_not_closed()?;
        Self::ensure_live_session(session)?;
        let generation = session.probe_generation();
        if generation == &self.generation {
            self.check_session(session)?;
            return Ok(());
        }
        self.reset_for_generation_local(generation.clone())
    }

    /// Compatibility spelling for [`Self::bind_session`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::bind_session`].
    pub fn bind<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.bind_session(session)
    }

    /// Insert one immutable application resource as a hidden resource.
    ///
    /// # Errors
    ///
    /// Returns the underlying resource or Kitty-format admission error before
    /// any coordinator state is changed.
    fn insert_resource_local(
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
    fn insert_visible_resource_local(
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
    fn release_resource_local(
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
    pub const fn residencies(&self) -> &TerminalImageResidencyLedger {
        &self.images
    }

    /// Compatibility spelling for [`Self::residencies`].
    #[must_use]
    pub const fn images(&self) -> &TerminalImageResidencyLedger {
        self.residencies()
    }

    /// Return the terminal placement ledger.
    #[must_use]
    pub const fn placement_ledger(&self) -> &TerminalPlacementLedger {
        &self.placements
    }

    /// Return the current lifecycle state.
    #[must_use]
    pub const fn state(&self) -> KittyRecoveryState {
        self.state
    }

    /// Return the current terminal session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.images.session_generation()
    }

    /// Return the number of accepted resets.
    #[must_use]
    pub const fn reset_count(&self) -> usize {
        self.resets
    }

    /// Return configured recovery bounds.
    #[must_use]
    pub const fn limits(&self) -> KittyRecoveryLimits {
        self.limits
    }

    /// Return bounded coordinator accounting.
    #[must_use]
    pub fn stats(&mut self) -> KittyRecoveryStats {
        KittyRecoveryStats {
            session_generation: self.session_generation(),
            resets: self.resets,
            resources: self.resources.len(),
            residencies: self.images.len(),
            placements: self.placements.len(&self.images),
            pending_actions: self.pending.len().saturating_sub(self.next_action),
        }
    }

    /// Mark one application resource visible or hidden.
    ///
    /// Visible resources are uploaded once for the current session. Hidden
    /// resources remain available in the application ledger and are uploaded
    /// only when [`Self::ensure_residency`] or a placement requests them.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is stale, its encoding is not a
    /// Kitty format, or the coordinator is waiting for reconnect/closing.
    fn set_visible_local(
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
    fn ensure_residency_local(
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

    fn confirm_residency_local(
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

    fn ensure_residency_internal(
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

    /// Create a placement intent that survives a terminal session reset.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource, image, geometry, crop, or recovery
    /// state is invalid.
    fn create_placement_local(
        &mut self,
        spec: KittyRecoveryPlacementSpec,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Placement)?;
        let metadata = self.resources.lookup(spec.resource)?;
        let expected = kitty_format(metadata.format())?;
        if spec.format != expected {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: metadata.format(),
                requested: spec.format,
            });
        }
        validate_geometry_for_replacement(spec.geometry)?;
        validate_crop_for_replacement(metadata.dimensions(), spec.crop)?;
        let image = self.ensure_residency_internal(spec.resource, spec.format, false)?;
        let id = self.allocate_placement_id()?;
        let placement = self.placements.create(
            &self.images,
            TerminalPlacementSpec {
                image,
                geometry: spec.geometry,
                crop: spec.crop,
                z_index: spec.z_index,
            },
        )?;
        self.intents.insert(id, spec);
        self.current.insert(id, placement);
        self.transmitted_placements.remove(&id);
        self.invalidate_actions();
        Ok(KittyRecoveryPlacement { id, placement })
    }

    /// Create a placement after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::create_placement`].
    pub fn create_placement<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        spec: KittyRecoveryPlacementSpec,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.create_placement_local(spec)
    }

    /// Return the current token for an application placement handle.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::MissingPlacement`] when `id` is unknown.
    pub fn lookup_placement(
        &self,
        id: KittyRecoveryPlacementId,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        let placement =
            self.current.get(&id).copied().ok_or(KittyRecoveryError::MissingPlacement { id })?;
        Ok(KittyRecoveryPlacement { id, placement })
    }

    /// Compatibility spelling for [`Self::lookup_placement`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::lookup_placement`].
    pub fn placement(
        &self,
        id: KittyRecoveryPlacementId,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        self.lookup_placement(id)
    }

    /// Delete one desired placement and its current terminal token.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closing/closed or the terminal
    /// placement token is stale.
    fn delete_placement_local(
        &mut self,
        id: KittyRecoveryPlacementId,
    ) -> Result<bool, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Placement)?;
        if self.deleting_placements.contains(&id) {
            return Ok(false);
        }
        let Some(placement) = self.current.get(&id).copied() else {
            return Ok(false);
        };
        let image = placement.image();
        if self.retiring_resources.contains(&image.resource()) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Placement,
                state: self.state,
            });
        }
        let other_placement = self.current.iter().any(|(other_id, other)| {
            *other_id != id
                && other.image().key() == image.key()
                && other.image_id() == image.image_id()
        });
        let orphan = !other_placement && !self.image_is_desired_except(image, Some(id));
        self.ensure_action_capacity(if orphan { 2 } else { 1 })?;
        let plan = if orphan {
            KittyDeletePlan::for_image(image, [placement])
        } else {
            KittyDeletePlan::for_placement(placement)
        }
        .map_err(|_| KittyRecoveryError::Cleanup)?;
        self.cleanup.push(CleanupWork {
            plan,
            placement: Some(id),
            resource: orphan.then_some(image.resource()),
            replacement: None,
            remove_intents: false,
        });
        self.deleting_placements.insert(id);
        if orphan {
            self.retiring_resources.insert(image.resource());
            self.retire_transmissions(image.resource());
        }
        self.invalidate_actions();
        Ok(true)
    }

    /// Queue placement deletion after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::delete_placement`].
    pub fn delete_placement<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        id: KittyRecoveryPlacementId,
    ) -> Result<bool, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.delete_placement_local(id)
    }

    /// Record a terminal-side residency loss and require a newer session.
    ///
    /// # Errors
    ///
    /// Returns an error when `residency` is stale or the coordinator is closed.
    fn mark_residency_lost_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_not_closed()?;
        self.images.mark_lost(residency)?;
        self.transmitted.remove(&TransmissionToken::new(residency));
        let key = residency.key();
        self.current.retain(|_, placement| placement.image().key() != key);
        self.transmitted_placements.retain(|id| self.current.contains_key(id));
        self.mark_recovery_pending();
        Ok(())
    }

    /// Record a residency loss after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::mark_residency_lost`].
    pub fn mark_residency_lost<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_residency_lost_local(residency)
    }

    /// Record an interrupted/partial upload and require a newer session.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::mark_residency_lost`].
    fn mark_partial_upload_local(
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
    fn mark_backend_error_local(&mut self) {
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
    fn reset_for_generation_local(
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
    fn reset_for_test(&mut self) -> Result<(), KittyRecoveryError> {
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

    fn resource_key(
        &self,
        id: crate::GraphicsResourceId,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        self.resources
            .resources()
            .find(|resource| resource.id() == id)
            .map(GraphicsResourceMetadata::key)
            .ok_or(KittyRecoveryError::Resource(GraphicsResourceError::Missing { id }))
    }

    fn replacement_preflight(
        &mut self,
        input: &GraphicsResourceInput<'_>,
    ) -> Result<
        (GraphicsResourceKey, BTreeSet<KittyFormat>, Vec<CleanupWork>, GraphicsResourceKey),
        KittyRecoveryError,
    > {
        let predicted = self.resources.replacement_key(*input)?;
        let requested = kitty_format(input.format)?;
        let old = self.resource_key(input.id)?;
        if self.retiring_resources.contains(&old) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let requested_formats = self.requested_formats.get(&old).cloned().unwrap_or_default();
        if let Some(format) = requested_formats.iter().copied().find(|format| *format != requested)
        {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: input.format,
                requested: format,
            });
        }
        for spec in self.intents.values().filter(|spec| spec.resource == old) {
            if spec.format != requested {
                return Err(KittyRecoveryError::FormatMismatch {
                    encoding: input.format,
                    requested: spec.format,
                });
            }
            validate_geometry_for_replacement(spec.geometry)?;
            validate_crop_for_replacement(
                crate::GraphicsDimensions {
                    width: input.dimensions.width,
                    height: input.dimensions.height,
                },
                spec.crop,
            )?;
        }
        if predicted == old {
            return Ok((old, requested_formats, Vec::new(), predicted));
        }
        let selection = self.select_resource_cleanup(old);
        let cleanup_actions = cleanup_steps(&selection.images, &selection.placements)?;
        if predicted != old
            && (self.resources.lookup(old)?.is_visible()
                || self.intents.values().any(|spec| spec.resource == old))
        {
            let placements = self.intents.values().filter(|spec| spec.resource == old).count();
            let rebuild_placements = self
                .intents
                .iter()
                .filter(|(id, spec)| spec.resource == old && !self.deleting_placements.contains(id))
                .count();
            let other_placements =
                self.current.values().filter(|placement| placement.resource() != old).count();
            let projected_placements = other_placements.checked_add(placements).ok_or(
                KittyRecoveryError::Placement(TerminalPlacementError::PlacementLimitExceeded {
                    actual: usize::MAX,
                    maximum: self.placements.limits().max_placements,
                }),
            )?;
            if projected_placements > self.placements.limits().max_placements {
                return Err(KittyRecoveryError::Placement(
                    TerminalPlacementError::PlacementLimitExceeded {
                        actual: projected_placements,
                        maximum: self.placements.limits().max_placements,
                    },
                ));
            }
            self.placements.validate_ids_available(rebuild_placements)?;
            self.images.validate_upload(predicted, requested)?;
            let transfer = transfer_chunk_count_for_bytes(
                predicted,
                requested,
                input.bytes,
                self.limits.transfer,
            )?;
            let replacement_actions = transfer.checked_add(placements).ok_or(
                KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                },
            )?;
            let actions = cleanup_actions.checked_add(replacement_actions).ok_or(
                KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                },
            )?;
            self.ensure_action_capacity(actions)?;
        }
        let plans = Self::build_cleanup(selection, None, false)?;
        Ok((old, requested_formats, plans, predicted))
    }

    fn ensure_action_capacity(&self, additional: usize) -> Result<(), KittyRecoveryError> {
        let existing = self.cleanup.iter().map(|work| work.plan.remaining()).sum::<usize>();
        let actions =
            existing.checked_add(additional).ok_or(KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: self.limits.max_actions,
            })?;
        if actions > self.limits.max_actions {
            return Err(KittyRecoveryError::ActionLimitExceeded {
                actions,
                maximum: self.limits.max_actions,
            });
        }
        Ok(())
    }

    fn resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<Vec<CleanupWork>, KittyRecoveryError> {
        let selection = self.select_resource_cleanup(resource);
        let steps = cleanup_steps(&selection.images, &selection.placements)?;
        self.ensure_action_capacity(steps)?;
        Self::build_cleanup(selection, replacement, remove_intents)
    }

    fn select_resource_cleanup(&mut self, resource: GraphicsResourceKey) -> CleanupSelection {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        let placements = self.placements.placements(&self.images).collect::<Vec<_>>();
        CleanupSelection { images, placements }
    }

    fn build_cleanup(
        selection: CleanupSelection,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<Vec<CleanupWork>, KittyRecoveryError> {
        let mut work = Vec::new();
        for image in selection.images {
            let plan = KittyDeletePlan::for_image(image, selection.placements.iter().copied())
                .map_err(map_cleanup_error)?;
            work.push(CleanupWork {
                plan,
                placement: None,
                resource: Some(image.resource()),
                replacement,
                remove_intents,
            });
        }
        Ok(work)
    }

    fn queue_cleanup(&mut self, work: Vec<CleanupWork>) {
        self.cleanup.extend(work);
    }

    fn retire_transmissions(&mut self, resource: GraphicsResourceKey) {
        self.transmitted.retain(|token| token.key.resource() != resource);
    }

    fn finish_resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<(), KittyRecoveryError> {
        self.retire_transmissions(resource);
        self.reclaim_resource_residencies(resource);
        self.requested_formats.remove(&resource);
        self.current.retain(|_, placement| placement.resource() != resource);
        if remove_intents {
            self.intents.retain(|_, spec| spec.resource != resource);
            self.pending_replacements.remove(&resource);
            self.retiring_resources.remove(&resource);
            return Ok(());
        }
        if let Some(replacement) = replacement {
            if let Err(error) = self.rebuild_resource(replacement) {
                self.retiring_resources.insert(resource);
                self.pending_replacements.insert(resource, replacement);
                return Err(error);
            }
            self.pending_replacements.remove(&resource);
        }
        self.retiring_resources.remove(&resource);
        Ok(())
    }

    fn reclaim_resource_residencies(&mut self, resource: GraphicsResourceKey) {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        for image in images {
            let _ = self.images.remove(image);
        }
    }

    fn mark_resource_lost(&mut self, resource: GraphicsResourceKey) {
        self.retire_transmissions(resource);
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        for image in images {
            let _ = self.images.mark_lost(image);
        }
    }

    fn rebuild_resource(
        &mut self,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError> {
        let metadata = self.resources.lookup(resource)?;
        let has_intent = self.intents.values().any(|spec| spec.resource == resource);
        if !metadata.is_visible() && !has_intent {
            return Ok(());
        }
        let format = kitty_format(metadata.format())?;
        let image = self.ensure_residency_internal(resource, format, false)?;
        let intents = self
            .intents
            .iter()
            .filter(|(id, spec)| {
                spec.resource == resource
                    && !self.deleting_placements.contains(id)
                    && !self.current.contains_key(id)
            })
            .map(|(id, spec)| (*id, *spec))
            .collect::<Vec<_>>();
        for (id, spec) in intents {
            let placement = self.placements.create(
                &self.images,
                TerminalPlacementSpec {
                    image,
                    geometry: spec.geometry,
                    crop: spec.crop,
                    z_index: spec.z_index,
                },
            )?;
            self.current.insert(id, placement);
        }
        Ok(())
    }

    fn ensure_not_closed(&self) -> Result<(), KittyRecoveryError> {
        if self.state == KittyRecoveryState::Closed {
            Err(KittyRecoveryError::Closed)
        } else {
            Ok(())
        }
    }

    fn check_generation(&self, generation: &ProbeGeneration) -> Result<(), KittyRecoveryError> {
        if &self.generation != generation
            || self.images.session_generation() != generation.session()
            || self.placements.session_generation() != generation.session()
        {
            return Err(KittyRecoveryError::SessionMismatch {
                expected: self.generation.clone(),
                actual: generation.clone(),
            });
        }
        Ok(())
    }

    fn check_session<IO, PLATFORM>(
        &self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        self.check_generation(session.probe_generation())
    }

    fn ensure_live_session<IO, PLATFORM>(
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        if !session.is_active() {
            return Err(KittyRecoveryError::Session(SessionError::InvalidState {
                operation: crate::Operation::Write,
                state: session.state(),
            }));
        }
        Ok(())
    }

    fn ensure_mutation(&self, operation: KittyRecoveryOperation) -> Result<(), KittyRecoveryError> {
        self.ensure_not_closed()?;
        if self.state == KittyRecoveryState::Closing
            || (self.state == KittyRecoveryState::RecoveryPending
                && operation != KittyRecoveryOperation::Reset)
        {
            return Err(KittyRecoveryError::InvalidState { operation, state: self.state });
        }
        Ok(())
    }

    fn mark_recovery_pending(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        self.state = KittyRecoveryState::RecoveryPending;
    }

    fn write_cleanup_next<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<Option<bool>, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let Some(work) = self.cleanup.first_mut() else {
            return Ok(None);
        };
        let result = work.plan.write_current(session, &mut self.images, &mut self.placements);
        let completed = match result {
            Ok(written) => written,
            Err(error) => {
                if matches!(error, KittyDeleteError::Session(SessionError::OutputFenced)) {
                    self.mark_recovery_pending();
                }
                return Err(map_cleanup_error(error));
            }
        };
        if !completed {
            return Ok(Some(false));
        }
        if !self.cleanup[0].plan.is_complete() {
            return Ok(Some(true));
        }
        let work = self.cleanup.remove(0);
        if let Some(id) = work.placement {
            self.deleting_placements.remove(&id);
            self.intents.remove(&id);
            self.current.remove(&id);
            self.transmitted_placements.remove(&id);
        }
        if let Some(resource) = work.resource {
            let still_pending =
                self.cleanup.iter().any(|pending| pending.resource == Some(resource));
            if !still_pending {
                self.finish_resource_cleanup(resource, work.replacement, work.remove_intents)?;
            }
        }
        Ok(Some(true))
    }

    fn invalidate_actions(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        if self.state == KittyRecoveryState::Ready {
            self.state = KittyRecoveryState::Uploading;
        }
    }

    fn admit_visible_resources(&mut self) -> Result<(), KittyRecoveryError> {
        let visible = self
            .resources
            .visible_resources()
            .map(|metadata| (metadata.key(), kitty_format(metadata.format())))
            .collect::<Vec<_>>();
        for (resource, format) in visible {
            let format = format?;
            let key = TerminalImageResidencyKey::new(resource, format);
            let resident = self.images.lookup(key).is_ok_and(|image| !image.is_lost());
            if !resident {
                self.ensure_residency_internal(resource, format, false)?;
            }
        }
        Ok(())
    }

    fn allocate_placement_id(&mut self) -> Result<KittyRecoveryPlacementId, KittyRecoveryError> {
        let id = KittyRecoveryPlacementId::new(self.next_placement)
            .ok_or(KittyRecoveryError::GenerationExhausted)?;
        self.next_placement =
            self.next_placement.checked_add(1).ok_or(KittyRecoveryError::GenerationExhausted)?;
        Ok(id)
    }

    fn rebuild_plan(
        &self,
        session_generation: u64,
    ) -> Result<BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>, KittyRecoveryError> {
        let mut formats = BTreeMap::<GraphicsResourceKey, BTreeSet<KittyFormat>>::new();
        for metadata in self.resources.visible_resources() {
            let format = kitty_format(metadata.format())?;
            formats.entry(metadata.key()).or_default().insert(format);
        }
        for (resource, requested) in &self.requested_formats {
            if let Ok(metadata) = self.resources.lookup(*resource) {
                let expected = kitty_format(metadata.format())?;
                if requested.iter().any(|format| *format != expected) {
                    return Err(KittyRecoveryError::FormatMismatch {
                        encoding: metadata.format(),
                        requested: requested
                            .iter()
                            .copied()
                            .find(|format| *format != expected)
                            .unwrap_or(expected),
                    });
                }
                // An explicit residency request is a retained dependency even
                // when the resource is hidden. Unrequested hidden resources
                // stay absent and are uploaded only on demand.
                formats.entry(*resource).or_default().extend(requested.iter().copied());
            }
        }
        for (id, spec) in &self.intents {
            if self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&spec.resource)
            {
                continue;
            }
            let metadata = self.resources.lookup(spec.resource)?;
            let expected = kitty_format(metadata.format())?;
            if spec.format != expected {
                return Err(KittyRecoveryError::FormatMismatch {
                    encoding: metadata.format(),
                    requested: spec.format,
                });
            }
            formats.entry(spec.resource).or_default().insert(spec.format);
        }
        if session_generation <= self.session_generation() {
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: session_generation,
            });
        }
        Ok(formats)
    }

    fn build_ledgers(
        &self,
        session_generation: u64,
        formats: &BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>,
    ) -> Result<
        (
            TerminalImageResidencyLedger,
            TerminalPlacementLedger,
            BTreeMap<KittyRecoveryPlacementId, TerminalPlacement>,
        ),
        KittyRecoveryError,
    > {
        let mut images = TerminalImageResidencyLedger::with_limits_for_session(
            self.images.limits(),
            session_generation,
        )?;
        let mut placements = TerminalPlacementLedger::with_limits_for_session(
            self.placements.limits(),
            session_generation,
        )?;
        let mut image_tokens =
            BTreeMap::<(GraphicsResourceKey, KittyFormat), TerminalImageResidency>::new();
        for (resource, resource_formats) in formats {
            for format in resource_formats {
                let image = images.upload(*resource, *format)?;
                image_tokens.insert((*resource, *format), image);
            }
        }
        let mut current = BTreeMap::new();
        for (id, spec) in &self.intents {
            if self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&spec.resource)
            {
                continue;
            }
            let image = image_tokens.get(&(spec.resource, spec.format)).copied().ok_or(
                KittyRecoveryError::Residency(TerminalImageResidencyError::Missing {
                    key: crate::TerminalImageResidencyKey::new(spec.resource, spec.format),
                }),
            )?;
            let placement = placements.create(
                &images,
                TerminalPlacementSpec {
                    image,
                    geometry: spec.geometry,
                    crop: spec.crop,
                    z_index: spec.z_index,
                },
            )?;
            current.insert(*id, placement);
        }
        Ok((images, placements, current))
    }

    fn prepare_actions(&mut self) -> Result<(), KittyRecoveryError> {
        if !self.pending.is_empty() {
            return Ok(());
        }
        let prepared = self.precompute_actions()?;
        let actions = prepared
            .into_iter()
            .map(|action| {
                let transfer = if action.transfer_chunks == 0 {
                    None
                } else {
                    Some(encode_transfer(&self.resources, action.image, self.limits.transfer)?)
                };
                let placement_commands = action
                    .placements
                    .into_iter()
                    .map(|(id, placement)| {
                        Ok((
                            id,
                            absolute_cursor_position(placement.geometry())?,
                            placement_command(placement)?,
                        ))
                    })
                    .collect::<Result<Vec<_>, KittyRecoveryError>>()?;
                Ok(RecoveryAction { image: action.image, transfer, placements: placement_commands })
            })
            .collect::<Result<Vec<_>, KittyRecoveryError>>()?;
        self.pending = actions;
        self.next_action = 0;
        Ok(())
    }

    fn precompute_actions(&self) -> Result<Vec<PreparedAction>, KittyRecoveryError> {
        let mut grouped = BTreeMap::<
            TerminalImageResidencyKey,
            (TerminalImageResidency, usize, Vec<(KittyRecoveryPlacementId, TerminalPlacement)>),
        >::new();
        let mut actions = self.cleanup.iter().map(|work| work.plan.remaining()).sum::<usize>();
        for (id, placement) in &self.current {
            if self.transmitted_placements.contains(id)
                || self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&placement.resource())
            {
                continue;
            }
            let image = placement.image();
            if image.is_lost() {
                continue;
            }
            actions = actions.checked_add(1).ok_or(KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: self.limits.max_actions,
            })?;
            let entry = grouped.entry(image.key()).or_insert((image, 0, Vec::new()));
            entry.2.push((*id, *placement));
        }
        for image in self.images.residencies() {
            if image.is_lost()
                || image.is_confirmed()
                || self.transmitted.contains(&TransmissionToken::new(image))
                || self.retiring_resources.contains(&image.resource())
                || !self.image_is_desired(image)
            {
                continue;
            }
            let chunks = transfer_chunk_count(&self.resources, image, self.limits.transfer)?;
            actions =
                actions.checked_add(chunks).ok_or(KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                })?;
            let entry = grouped.entry(image.key()).or_insert((image, 0, Vec::new()));
            entry.1 = chunks;
        }
        if actions > self.limits.max_actions {
            return Err(KittyRecoveryError::ActionLimitExceeded {
                actions,
                maximum: self.limits.max_actions,
            });
        }
        Ok(grouped
            .into_values()
            .map(|(image, transfer_chunks, placements)| PreparedAction {
                image,
                transfer_chunks,
                placements,
            })
            .collect())
    }

    fn image_is_desired(&self, image: TerminalImageResidency) -> bool {
        self.image_is_desired_except(image, None)
    }

    fn image_is_desired_except(
        &self,
        image: TerminalImageResidency,
        ignored_placement: Option<KittyRecoveryPlacementId>,
    ) -> bool {
        self.resources.lookup(image.resource()).is_ok_and(GraphicsResourceMetadata::is_visible)
            || self
                .requested_formats
                .get(&image.resource())
                .is_some_and(|formats| formats.contains(&image.format()))
            || self.intents.iter().any(|(id, spec)| {
                Some(*id) != ignored_placement
                    && !self.deleting_placements.contains(id)
                    && spec.resource == image.resource()
                    && spec.format == image.format()
            })
    }

    fn finalize_close(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        self.transmitted.clear();
        self.transmitted_placements.clear();
        self.cleanup.clear();
        self.deleting_placements.clear();
        self.retiring_resources.clear();
        self.pending_replacements.clear();
        self.current.clear();
        self.intents.clear();
        self.images.reset();
        self.placements.reset();
        self.state = KittyRecoveryState::Closed;
    }
}

fn map_cleanup_error(error: KittyDeleteError) -> KittyRecoveryError {
    match error {
        KittyDeleteError::Session(error) => KittyRecoveryError::Session(error),
        _ => KittyRecoveryError::Cleanup,
    }
}

fn write_cleanup_plan_commands<IO, PLATFORM>(
    plan: &KittyDeletePlan,
    session: &mut TerminalSession<IO, PLATFORM>,
) -> Result<(), KittyRecoveryError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    for command in plan.commands() {
        let bytes = command.encode().map_err(KittyRecoveryError::Command)?;
        session.write_frame(&bytes).map_err(KittyRecoveryError::Session)?;
    }
    Ok(())
}

fn cleanup_steps(
    images: &[TerminalImageResidency],
    placements: &[TerminalPlacement],
) -> Result<usize, KittyRecoveryError> {
    images.iter().try_fold(0usize, |steps, image| {
        let placements = placements
            .iter()
            .filter(|placement| {
                placement.image().key() == image.key() && placement.image_id() == image.image_id()
            })
            .count();
        steps.checked_add(placements).and_then(|steps| steps.checked_add(1)).ok_or(
            KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: MAX_KITTY_RECOVERY_ACTIONS,
            },
        )
    })
}

fn kitty_format(encoding: GraphicsEncoding) -> Result<KittyFormat, KittyRecoveryError> {
    match encoding {
        GraphicsEncoding::RawRgb => Ok(KittyFormat::Rgb),
        GraphicsEncoding::RawRgba => Ok(KittyFormat::Rgba),
        GraphicsEncoding::Png => Ok(KittyFormat::Png),
        other => Err(KittyRecoveryError::UnsupportedFormat { encoding: other }),
    }
}

fn transfer_chunk_count(
    resources: &GraphicsResourceLedger,
    image: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<usize, KittyRecoveryError> {
    let key = image.resource();
    let bytes = resources.bytes(key)?;
    transfer_chunk_count_for_bytes(key, image.format(), bytes, limits)
}

fn transfer_chunk_count_for_bytes(
    key: GraphicsResourceKey,
    format: KittyFormat,
    bytes: &[u8],
    limits: TransferLimits,
) -> Result<usize, KittyRecoveryError> {
    let encoding = key.format();
    let expected = kitty_format(encoding)?;
    if format != expected {
        return Err(KittyRecoveryError::FormatMismatch { encoding, requested: format });
    }
    let payload_bytes = bytes.len();
    match format {
        KittyFormat::Rgb => {
            let expected = u64::from(key.dimensions().width)
                .checked_mul(u64::from(key.dimensions().height))
                .and_then(|pixels| pixels.checked_mul(3))
                .ok_or(KittyRecoveryError::Payload(KittyPayloadError::ArithmeticOverflow {
                    operation: crate::KittyPayloadArithmetic::PayloadBytes,
                }))?;
            if expected != u64::try_from(payload_bytes).unwrap_or(u64::MAX) {
                return Err(KittyRecoveryError::Payload(
                    KittyPayloadError::PayloadLengthMismatch {
                        expected: usize::try_from(expected).unwrap_or(usize::MAX),
                        actual: payload_bytes,
                    },
                ));
            }
        }
        KittyFormat::Rgba => {
            let expected = u64::from(key.dimensions().width)
                .checked_mul(u64::from(key.dimensions().height))
                .and_then(|pixels| pixels.checked_mul(4))
                .ok_or(KittyRecoveryError::Payload(KittyPayloadError::ArithmeticOverflow {
                    operation: crate::KittyPayloadArithmetic::PayloadBytes,
                }))?;
            if expected != u64::try_from(payload_bytes).unwrap_or(u64::MAX) {
                return Err(KittyRecoveryError::Payload(
                    KittyPayloadError::PayloadLengthMismatch {
                        expected: usize::try_from(expected).unwrap_or(usize::MAX),
                        actual: payload_bytes,
                    },
                ));
            }
        }
        KittyFormat::Png if payload_bytes == 0 => {
            return Err(KittyRecoveryError::Payload(KittyPayloadError::EmptyPayload));
        }
        KittyFormat::Png => {}
    }
    if !limits.is_valid() {
        return Err(KittyRecoveryError::Framing(KittyFramingError::InvalidLimits { limits }));
    }
    if payload_bytes == 0 {
        return Err(KittyRecoveryError::Framing(KittyFramingError::EmptyPayload));
    }
    if payload_bytes > limits.max_payload_bytes {
        return Err(KittyRecoveryError::Framing(KittyFramingError::PayloadTooLarge {
            bytes: payload_bytes,
            maximum: limits.max_payload_bytes,
        }));
    }
    let encoded_limit = limits.max_chunk_bytes.min(crate::MAX_KITTY_BASE64_CHUNK_BYTES);
    let full_raw = (encoded_limit / 4)
        .checked_mul(3)
        .ok_or(KittyRecoveryError::Framing(KittyFramingError::ArithmeticOverflow))?;
    if full_raw == 0 {
        return Err(KittyRecoveryError::Framing(KittyFramingError::ChunkLimitTooSmall {
            maximum: encoded_limit,
        }));
    }
    payload_bytes
        .checked_add(full_raw - 1)
        .map(|length| length / full_raw)
        .ok_or(KittyRecoveryError::Framing(KittyFramingError::ArithmeticOverflow))
}

fn encode_transfer(
    resources: &GraphicsResourceLedger,
    image: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<EncodedTransfer, KittyRecoveryError> {
    let key = image.resource();
    let encoding = key.format();
    let expected = kitty_format(encoding)?;
    if image.format() != expected {
        return Err(KittyRecoveryError::FormatMismatch { encoding, requested: image.format() });
    }
    let bytes = resources.bytes(key)?;
    let dimensions = key.dimensions();
    let payload = match image.format() {
        KittyFormat::Rgb => KittyTransferPayload::rgb(dimensions.width, dimensions.height, bytes)?,
        KittyFormat::Rgba => {
            KittyTransferPayload::rgba(dimensions.width, dimensions.height, bytes)?
        }
        KittyFormat::Png => KittyTransferPayload::png(bytes)?,
    };
    let frame = KittyTransferFrame::new(&payload, limits)?;
    patch_transfer_image_id(&frame, image.image_id())
}

fn patch_transfer_image_id(
    frame: &KittyTransferFrame,
    image_id: KittyImageId,
) -> Result<EncodedTransfer, KittyRecoveryError> {
    let chunks = frame.chunks().collect::<Vec<_>>();
    let first = chunks.first().copied().ok_or(KittyRecoveryError::Cleanup)?;
    let marker = b",m=";
    let marker_at = first
        .windows(marker.len())
        .position(|window| window == marker)
        .ok_or(KittyRecoveryError::Cleanup)?;
    let insertion = format!(",i={}", image_id.get());
    let first_len = first.len().saturating_add(insertion.len());
    let mut output = Vec::new();
    output
        .try_reserve_exact(frame.len().saturating_add(insertion.len()))
        .map_err(|_| KittyRecoveryError::Cleanup)?;
    output.extend_from_slice(&first[..marker_at]);
    output.extend_from_slice(insertion.as_bytes());
    output.extend_from_slice(&first[marker_at..]);
    for chunk in chunks.iter().skip(1) {
        output.extend_from_slice(chunk);
    }
    let mut non_final_boundaries = Vec::new();
    if chunks.len() > 1 {
        non_final_boundaries.push(first_len);
    }
    let mut boundary = first_len;
    for (index, chunk) in chunks.iter().skip(1).enumerate() {
        boundary += chunk.len();
        if index + 2 < chunks.len() {
            non_final_boundaries.push(boundary);
        }
    }
    Ok(EncodedTransfer { bytes: output, non_final_boundaries })
}

fn placement_command(placement: TerminalPlacement) -> Result<KittyCommand, KittyRecoveryError> {
    let geometry = placement.geometry();
    let mut fields = vec![
        KittyField::ImageId(placement.image_id()),
        KittyField::PlacementId(placement.id()),
        KittyField::Columns(u64::from(geometry.columns)),
        KittyField::Rows(u64::from(geometry.rows)),
    ];
    if let Some(crop) = placement.crop() {
        fields.extend([
            KittyField::SourceX(u64::from(crop.x)),
            KittyField::SourceY(u64::from(crop.y)),
            KittyField::SourceWidth(u64::from(crop.width)),
            KittyField::SourceHeight(u64::from(crop.height)),
        ]);
    }
    if placement.z_index() != 0 {
        fields.push(KittyField::ZIndex(i64::from(placement.z_index())));
    }
    fields.push(KittyField::CursorMovement(KittyCursorMovement::Stay));
    Ok(KittyCommand::new(KittyAction::Put).with_fields(fields)?)
}

fn absolute_cursor_position(
    geometry: TerminalPlacementGeometry,
) -> Result<Vec<u8>, KittyRecoveryError> {
    if geometry.x < 0 || geometry.y < 0 {
        return Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry));
    }
    let column = u64::try_from(geometry.x)
        .ok()
        .and_then(|column| column.checked_add(1))
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))?;
    let row = u64::try_from(geometry.y)
        .ok()
        .and_then(|row| row.checked_add(1))
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))?;
    let column = column.to_string();
    let row = row.to_string();
    let mut bytes = Vec::with_capacity(3 + row.len() + column.len());
    bytes.extend_from_slice(b"\x1b[");
    bytes.extend_from_slice(row.as_bytes());
    bytes.push(b';');
    bytes.extend_from_slice(column.as_bytes());
    bytes.push(b'H');
    Ok(bytes)
}

fn validate_geometry_for_replacement(
    geometry: TerminalPlacementGeometry,
) -> Result<(), KittyRecoveryError> {
    if geometry.is_non_empty() {
        Ok(())
    } else {
        Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))
    }
}

fn validate_crop_for_replacement(
    dimensions: crate::GraphicsDimensions,
    crop: Option<crate::CropRect>,
) -> Result<(), KittyRecoveryError> {
    let Some(crop) = crop else { return Ok(()) };
    let right = crop
        .x
        .checked_add(crop.width)
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop))?;
    let bottom = crop
        .y
        .checked_add(crop.height)
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop))?;
    if crop.width == 0 || crop.height == 0 || right > dimensions.width || bottom > dimensions.height
    {
        return Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop));
    }
    Ok(())
}

fn write_action<IO, PLATFORM>(
    session: &mut TerminalSession<IO, PLATFORM>,
    action: &RecoveryAction,
) -> Result<(), KittyRecoveryError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    let mut envelope = crate::kitty_frame::KittyFrameEnvelope::new(Vec::new());
    if let Some(transfer) = &action.transfer {
        envelope.push_graphics(&transfer.bytes);
    }
    for (_, cursor, command) in &action.placements {
        envelope.push_graphics(cursor);
        envelope.push_command(command)?;
    }
    let bytes = envelope.into_bytes();
    if bytes.is_empty() {
        return Err(KittyRecoveryError::Cleanup);
    }
    let boundaries = action
        .transfer
        .as_ref()
        .map_or(&[] as &[usize], |transfer| transfer.non_final_boundaries.as_slice());
    let mut accepted = 0;
    let result = session
        .write_frame_with_progress(
            &bytes,
            crate::WritePolicy::new(bytes.len(), bytes.len().max(1)),
            |offset| accepted = offset,
        )
        .map(|_| ())
        .map_err(KittyRecoveryError::Session);
    if result.is_err() && boundaries.iter().any(|boundary| *boundary <= accepted) {
        session.fence_output();
    }
    result
}
