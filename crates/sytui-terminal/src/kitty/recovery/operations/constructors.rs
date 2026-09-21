use super::super::*;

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
}
