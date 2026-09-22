use super::{
    model::{KittyCellBackgroundIntent, MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES},
    validation::KittyCellBackgroundProfileError,
};
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CellDimensions, ProbeGeneration, WindowPixels,
};

/// Session, route, terminal-profile, and geometry identity for one visual
/// cell-background observation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyCellBackgroundContext {
    generation: ProbeGeneration,
    terminal_profile: String,
    cell_dimensions: CellDimensions,
    window_pixels: WindowPixels,
}

impl KittyCellBackgroundContext {
    /// Construct a validated visual-observation context.
    ///
    /// # Errors
    ///
    /// Returns an error when the terminal profile is empty/too long or either
    /// geometry witness is invalid.
    pub fn new(
        generation: ProbeGeneration,
        terminal_profile: impl Into<String>,
        cell_dimensions: CellDimensions,
        window_pixels: WindowPixels,
    ) -> Result<Self, KittyCellBackgroundProfileError> {
        let terminal_profile = terminal_profile.into();
        if terminal_profile.is_empty()
            || terminal_profile.len() > MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES
        {
            return Err(KittyCellBackgroundProfileError::InvalidContext);
        }
        if !cell_dimensions.is_valid() || !window_pixels.is_valid() {
            return Err(KittyCellBackgroundProfileError::InvalidContext);
        }
        Ok(Self { generation, terminal_profile, cell_dimensions, window_pixels })
    }

    /// Construct a context from current observed terminal geometry.
    ///
    /// # Errors
    ///
    /// Returns [`KittyCellBackgroundProfileError::InvalidContext`] when the
    /// geometry capability set has no complete current observation.
    pub fn from_geometry(
        generation: ProbeGeneration,
        terminal_profile: impl Into<String>,
        geometry: &crate::TerminalTextGeometryCapabilities,
    ) -> Result<Self, KittyCellBackgroundProfileError> {
        if !geometry.supports_compositing() || geometry.session_generation() != generation.session()
        {
            return Err(KittyCellBackgroundProfileError::InvalidContext);
        }
        let cell_dimensions = geometry
            .observed
            .cell_dimensions
            .ok_or(KittyCellBackgroundProfileError::InvalidContext)?;
        let window_pixels = geometry
            .observed
            .window_pixels
            .ok_or(KittyCellBackgroundProfileError::InvalidContext)?;
        Self::new(generation, terminal_profile, cell_dimensions, window_pixels)
    }

    /// Return the session and route generation.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the terminal profile label supplied by the host.
    #[must_use]
    pub fn terminal_profile(&self) -> &str {
        &self.terminal_profile
    }

    /// Return observed cell dimensions.
    #[must_use]
    pub const fn cell_dimensions(&self) -> CellDimensions {
        self.cell_dimensions
    }

    /// Return observed terminal-window dimensions.
    #[must_use]
    pub const fn window_pixels(&self) -> WindowPixels {
        self.window_pixels
    }
}

/// Evidence that one terminal profile preserves Kitty cell-background rules.
///
/// The state is intentionally private. A profile is enabled only by a
/// generation-, route-, terminal-profile-, and geometry-bound observation or
/// an explicit user override; terminal names alone cannot create support.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyCellBackgroundProfile {
    context: Option<KittyCellBackgroundContext>,
    session_generation: u64,
    evidence: [CapabilityEvidenceRecord; 3],
    validated: [bool; 3],
    user_overrides: [bool; 3],
    revision: u64,
}

impl KittyCellBackgroundProfile {
    /// Construct an unproven profile for a session generation.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            context: None,
            session_generation,
            evidence: [unknown, unknown, unknown],
            validated: [false, false, false],
            user_overrides: [false, false, false],
            revision: 0,
        }
    }

    /// Construct a profile bound to a validated terminal context.
    #[must_use]
    pub fn new(context: KittyCellBackgroundContext) -> Self {
        let session_generation = context.generation.session();
        Self {
            context: Some(context),
            session_generation,
            evidence: [CapabilityEvidenceRecord::unknown(session_generation); 3],
            validated: [false; 3],
            user_overrides: [false; 3],
            revision: 0,
        }
    }

    /// Alias for [`Self::new`] using explicit observation terminology.
    #[must_use]
    pub fn from_context(context: KittyCellBackgroundContext) -> Self {
        Self::new(context)
    }

    /// Return an explicit supported fixture for unit tests only.
    #[cfg(test)]
    #[must_use]
    pub fn kitty_protocol(session_generation: u64) -> Self {
        let generation = ProbeGeneration::new(session_generation, "synthetic").unwrap_or_default();
        let context = KittyCellBackgroundContext::new(
            generation,
            "synthetic-kitty",
            CellDimensions::new(8, 16),
            WindowPixels::new(80, 80),
        )
        .unwrap_or_else(|_| unreachable!("synthetic context is valid"));
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Capture,
            CapabilityConfidence::Observed,
            session_generation,
            1,
        );
        Self {
            context: Some(context),
            session_generation,
            evidence: [supported, supported, supported],
            validated: [true; 3],
            user_overrides: [false; 3],
            revision: 1,
        }
    }

    /// Alias for the test-only supported fixture.
    #[cfg(test)]
    #[must_use]
    pub fn standard(session_generation: u64) -> Self {
        Self::kitty_protocol(session_generation)
    }

    /// Alias for the test-only supported fixture.
    #[cfg(test)]
    #[must_use]
    pub fn supported(session_generation: u64) -> Self {
        Self::kitty_protocol(session_generation)
    }

    /// Return the bound terminal context, if one exists.
    #[must_use]
    pub const fn context(&self) -> Option<&KittyCellBackgroundContext> {
        self.context.as_ref()
    }

    /// Return the session generation attached to this profile.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the latest profile evidence revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return evidence for one authored cell-background intent.
    #[must_use]
    pub const fn evidence(&self, intent: KittyCellBackgroundIntent) -> CapabilityEvidenceRecord {
        match intent.profile_intent() {
            Some(KittyCellBackgroundIntent::Default) => self.evidence[0],
            Some(KittyCellBackgroundIntent::Transparent) => self.evidence[1],
            Some(KittyCellBackgroundIntent::NonDefault) => self.evidence[2],
            Some(KittyCellBackgroundIntent::Absent | KittyCellBackgroundIntent::Mixed) | None => {
                CapabilityEvidenceRecord::unknown(self.session_generation)
            }
        }
    }

    /// Return evidence for an unstyled/default cell background.
    #[must_use]
    pub const fn default_background(&self) -> CapabilityEvidenceRecord {
        self.evidence[0]
    }

    /// Return evidence for an explicitly transparent surface.
    #[must_use]
    pub const fn transparent_intent(&self) -> CapabilityEvidenceRecord {
        self.evidence[1]
    }

    /// Return evidence for an authored non-default background.
    #[must_use]
    pub const fn non_default_background(&self) -> CapabilityEvidenceRecord {
        self.evidence[2]
    }

    /// Return whether one intent's behavior is confirmed by a valid probe or
    /// capture for this bound context.
    #[must_use]
    pub fn supports(&self, intent: KittyCellBackgroundIntent) -> bool {
        let evidence = self.evidence(intent);
        let Some(index) = profile_index(intent) else { return false };
        self.context.is_some()
            && self.validated[index]
            && evidence.is_current(self.session_generation)
            && evidence.state.is_supported()
            && matches!(
                evidence.source,
                CapabilityEvidenceSource::Probe
                    | CapabilityEvidenceSource::ProbeReply
                    | CapabilityEvidenceSource::Capture
            )
            && matches!(
                evidence.confidence,
                CapabilityConfidence::Observed | CapabilityConfidence::Confirmed
            )
    }

    /// Return whether one intent has validated probe/capture confirmation.
    #[must_use]
    pub fn is_confirmed(&self, intent: KittyCellBackgroundIntent) -> bool {
        self.supports(intent)
    }

    /// Return whether default-background ordering is proven.
    #[must_use]
    pub fn supports_default(&self) -> bool {
        self.supports(KittyCellBackgroundIntent::Default)
    }

    /// Return whether transparent-intent ordering is proven.
    #[must_use]
    pub fn supports_transparent(&self) -> bool {
        self.supports(KittyCellBackgroundIntent::Transparent)
    }

    /// Return whether non-default ordering is proven.
    #[must_use]
    pub fn supports_non_default(&self) -> bool {
        self.supports(KittyCellBackgroundIntent::NonDefault)
    }

    /// Return whether one intent is enabled by confirmation or user override.
    #[must_use]
    pub fn is_enabled(&self, intent: KittyCellBackgroundIntent) -> bool {
        self.supports(intent)
            || match intent.profile_intent() {
                Some(KittyCellBackgroundIntent::Default) => {
                    self.context.is_some() && self.user_overrides[0]
                }
                Some(KittyCellBackgroundIntent::Transparent) => {
                    self.context.is_some() && self.user_overrides[1]
                }
                Some(KittyCellBackgroundIntent::NonDefault) => {
                    self.context.is_some() && self.user_overrides[2]
                }
                Some(KittyCellBackgroundIntent::Absent | KittyCellBackgroundIntent::Mixed)
                | None => false,
            }
    }

    /// Return whether one intent is enabled only by an explicit user override.
    #[must_use]
    pub fn is_user_overridden(&self, intent: KittyCellBackgroundIntent) -> bool {
        match intent.profile_intent() {
            Some(KittyCellBackgroundIntent::Default) => self.user_overrides[0],
            Some(KittyCellBackgroundIntent::Transparent) => self.user_overrides[1],
            Some(KittyCellBackgroundIntent::NonDefault) => self.user_overrides[2],
            Some(KittyCellBackgroundIntent::Absent | KittyCellBackgroundIntent::Mixed) | None => {
                false
            }
        }
    }

    /// Return a copy with a user override set without changing evidence.
    #[must_use]
    pub fn with_user_override(mut self, intent: KittyCellBackgroundIntent, enabled: bool) -> Self {
        self.set_user_override(intent, enabled);
        self
    }

    /// Set one explicit user override without upgrading confirmation evidence.
    pub fn set_user_override(&mut self, intent: KittyCellBackgroundIntent, enabled: bool) {
        match intent.profile_intent() {
            Some(KittyCellBackgroundIntent::Default) => self.user_overrides[0] = enabled,
            Some(KittyCellBackgroundIntent::Transparent) => self.user_overrides[1] = enabled,
            Some(KittyCellBackgroundIntent::NonDefault) => self.user_overrides[2] = enabled,
            Some(KittyCellBackgroundIntent::Absent | KittyCellBackgroundIntent::Mixed) | None => {}
        }
    }

    /// Record one observation for this profile's bound context.
    pub fn observe(
        &mut self,
        intent: KittyCellBackgroundIntent,
        state: CapabilityEvidence,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> CapabilityEvidenceRecord {
        self.revision = self.revision.saturating_add(1);
        let candidate = CapabilityEvidenceRecord::new(
            state,
            source,
            confidence,
            self.session_generation,
            self.revision,
        );
        self.merge_record(intent, candidate)
    }

    /// Record evidence after validating its session, route, terminal profile,
    /// and geometry identity against this profile.
    ///
    /// # Errors
    ///
    /// Returns an error when the context or evidence is stale, untrusted, or
    /// belongs to another profile.
    pub fn observe_for(
        &mut self,
        intent: KittyCellBackgroundIntent,
        context: &KittyCellBackgroundContext,
        evidence: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, KittyCellBackgroundProfileError> {
        if !evidence.is_current(context.generation.session()) {
            return Err(KittyCellBackgroundProfileError::StaleEvidence {
                expected: context.generation.session(),
                actual: evidence.session_generation,
            });
        }
        if self.context.as_ref() != Some(context) {
            return Err(KittyCellBackgroundProfileError::ContextMismatch);
        }
        if !matches!(
            evidence.source,
            CapabilityEvidenceSource::Probe
                | CapabilityEvidenceSource::ProbeReply
                | CapabilityEvidenceSource::Capture
        ) {
            return Err(KittyCellBackgroundProfileError::UntrustedEvidence);
        }
        self.revision = self.revision.max(evidence.revision).saturating_add(1);
        let record = self.merge_record(intent, evidence);
        if let Some(index) = profile_index(intent) {
            self.validated[index] = true;
        }
        Ok(record)
    }

    /// Merge one generation-scoped evidence record.
    ///
    /// # Errors
    ///
    /// Returns [`KittyCellBackgroundProfileError::StaleEvidence`] when the
    /// record belongs to another terminal session.
    pub fn merge(
        &mut self,
        intent: KittyCellBackgroundIntent,
        evidence: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, KittyCellBackgroundProfileError> {
        if !evidence.is_current(self.session_generation) {
            return Err(KittyCellBackgroundProfileError::StaleEvidence {
                expected: self.session_generation,
                actual: evidence.session_generation,
            });
        }
        self.revision = self.revision.max(evidence.revision).saturating_add(1);
        Ok(self.merge_record(intent, evidence))
    }

    /// Apply a pre-built generation-scoped observation.
    ///
    /// # Errors
    ///
    /// Returns the same stale-evidence error as [`Self::merge`].
    pub fn observe_evidence(
        &mut self,
        intent: KittyCellBackgroundIntent,
        evidence: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, KittyCellBackgroundProfileError> {
        self.merge(intent, evidence)
    }

    fn merge_record(
        &mut self,
        intent: KittyCellBackgroundIntent,
        evidence: CapabilityEvidenceRecord,
    ) -> CapabilityEvidenceRecord {
        let Some(intent) = intent.profile_intent() else {
            return CapabilityEvidenceRecord::unknown(self.session_generation);
        };
        let index = match intent {
            KittyCellBackgroundIntent::Default => 0,
            KittyCellBackgroundIntent::Transparent => 1,
            KittyCellBackgroundIntent::NonDefault => 2,
            KittyCellBackgroundIntent::Absent | KittyCellBackgroundIntent::Mixed => {
                return evidence;
            }
        };
        let record = self.evidence[index].merge(evidence);
        self.evidence[index] = record;
        record
    }
}

fn profile_index(intent: KittyCellBackgroundIntent) -> Option<usize> {
    match intent.profile_intent() {
        Some(KittyCellBackgroundIntent::Default) => Some(0),
        Some(KittyCellBackgroundIntent::Transparent) => Some(1),
        Some(KittyCellBackgroundIntent::NonDefault) => Some(2),
        Some(KittyCellBackgroundIntent::Absent | KittyCellBackgroundIntent::Mixed) | None => None,
    }
}

impl Default for KittyCellBackgroundProfile {
    fn default() -> Self {
        Self::unknown(0)
    }
}

/// Compatibility spelling for a terminal cell-background profile.
pub type CellBackgroundProfile = KittyCellBackgroundProfile;
/// Compatibility spelling for a native cell-background profile.
pub type NativeCellBackgroundProfile = KittyCellBackgroundProfile;
