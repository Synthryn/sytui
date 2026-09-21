use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CellDimensions, KittyField, ProbeGeneration, WindowPixels,
    capability_composition::PlacementTextLayer,
};

/// Maximum entries admitted by one Kitty stacking lowering.
pub const MAX_KITTY_STACKING_ENTRIES: usize = 65_536;
/// Maximum candidate comparisons admitted by one text-promotion analysis.
pub const MAX_KITTY_STACKING_COMPARISONS: usize = 16 * 1024 * 1024;
/// Maximum image identity references retained while collecting promotions.
pub const MAX_KITTY_STACKING_PROMOTION_REFERENCES: usize = 1024 * 1024;
/// Kitty's signed z boundary below which images are drawn under cell
/// backgrounds with non-default colors.
pub const KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD: i32 = i32::MIN / 2;

/// Maximum bytes retained for a terminal profile label.
pub const MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES: usize = 64;

/// The authored relationship between a native cell and a graphics underlay.
///
/// `Absent` is distinct from `Default`: absent intent can inherit from an
/// overlapping native-cell entry, while an explicit default intent overrides
/// inheritance. A mixed footprint is never guessed at lowering time.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyCellBackgroundIntent {
    /// No explicit cell-background intent was supplied.
    #[default]
    Absent,
    /// No authored cell background was requested.
    Default,
    /// The surface explicitly intends to reveal its underlay.
    Transparent,
    /// An authored non-default cell background must remain above underlays.
    NonDefault,
    /// Overlapping cells carry incompatible explicit intents.
    Mixed,
}

impl KittyCellBackgroundIntent {
    /// Compatibility spelling for the default intent.
    pub const DEFAULT: Self = Self::Default;
    /// Compatibility spelling for intentional transparency.
    pub const TRANSPARENT: Self = Self::Transparent;
    /// Compatibility spelling for an explicitly transparent intent.
    pub const TRANSPARENT_INTENT: Self = Self::Transparent;
    /// Compatibility spelling for an authored background.
    pub const NON_DEFAULT: Self = Self::NonDefault;
    /// Compatibility spelling for an authored non-default background.
    pub const NON_DEFAULT_BACKGROUND: Self = Self::NonDefault;

    /// Return whether no explicit intent was supplied.
    #[must_use]
    pub const fn is_absent(self) -> bool {
        matches!(self, Self::Absent)
    }

    /// Return whether this intent paints an authored cell background.
    #[must_use]
    pub const fn is_non_default(self) -> bool {
        matches!(self, Self::NonDefault)
    }

    /// Return whether this is an explicit default intent.
    #[must_use]
    pub const fn is_default(self) -> bool {
        matches!(self, Self::Default)
    }

    /// Return whether the intent deliberately reveals an underlay.
    #[must_use]
    pub const fn is_transparent(self) -> bool {
        matches!(self, Self::Transparent)
    }

    /// Return whether the intent contains incompatible footprint state.
    #[must_use]
    pub const fn is_mixed(self) -> bool {
        matches!(self, Self::Mixed)
    }

    /// Return the profile slot used for an explicit or inherited intent.
    const fn profile_intent(self) -> Option<Self> {
        match self {
            Self::Absent => Some(Self::Default),
            Self::Default | Self::Transparent | Self::NonDefault => Some(self),
            Self::Mixed => None,
        }
    }

    /// Return a stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::Default => "default",
            Self::Transparent => "transparent",
            Self::NonDefault => "non-default",
            Self::Mixed => "mixed",
        }
    }
}

impl fmt::Display for KittyCellBackgroundIntent {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Compatibility spelling for native cell background intent.
pub type CellBackgroundIntent = KittyCellBackgroundIntent;
/// Compatibility spelling that emphasizes the native cell owner.
pub type NativeCellBackgroundIntent = KittyCellBackgroundIntent;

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

/// Errors returned while creating or merging cell-background profile evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyCellBackgroundProfileError {
    /// The context's profile label or geometry is invalid.
    InvalidContext,
    /// The evidence belongs to another terminal session generation.
    StaleEvidence { expected: u64, actual: u64 },
    /// The evidence context does not match this profile.
    ContextMismatch,
    /// The evidence source cannot confirm visual layering behavior.
    UntrustedEvidence,
}

impl fmt::Display for KittyCellBackgroundProfileError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidContext => formatter.write_str("Kitty cell-background context is invalid"),
            Self::StaleEvidence { expected, actual } => write!(
                formatter,
                "Kitty cell-background evidence is stale: expected generation {expected}, got {actual}"
            ),
            Self::ContextMismatch => formatter
                .write_str("Kitty cell-background evidence does not match the active context"),
            Self::UntrustedEvidence => formatter
                .write_str("Kitty cell-background evidence requires a validated probe or capture"),
        }
    }
}

impl std::error::Error for KittyCellBackgroundProfileError {}

/// Compatibility spelling for a profile-aware cell-background decision.
pub type CellBackgroundProfileError = KittyCellBackgroundProfileError;

/// Executable safe action for an image whose native cell ordering is unsafe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyCellBackgroundSafeAction {
    /// Suppress the image and retain the overlapping native cells.
    SuppressImageRetainNativeCells,
    /// Suppress native placement and request a complete upstream fallback.
    RequireUpstreamFallback,
}

impl KittyCellBackgroundSafeAction {
    /// Return whether the native-cell fallback is sufficient by itself.
    #[must_use]
    pub const fn retains_native_cells(self) -> bool {
        matches!(self, Self::SuppressImageRetainNativeCells)
    }

    /// Return whether an upstream complete fallback artifact is required.
    #[must_use]
    pub const fn requires_upstream_fallback(self) -> bool {
        matches!(self, Self::RequireUpstreamFallback)
    }
}

/// Compatibility spelling for an executable fallback action.
pub type CellBackgroundSafeAction = KittyCellBackgroundSafeAction;

/// Why a cell-background composition cannot stay native.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyCellBackgroundPromotionReason {
    /// No current behavior evidence exists for this profile/intent pair.
    UnknownProfile,
    /// The profile explicitly rejects this behavior.
    UnsupportedProfile,
    /// The footprint contains incompatible inherited cell intents.
    MixedFootprint,
    /// No bounded injective z-index mapping remained below the threshold.
    MappingUnavailable,
}

impl KittyCellBackgroundPromotionReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UnknownProfile => "unknown_profile",
            Self::UnsupportedProfile => "unsupported_profile",
            Self::MixedFootprint => "mixed_footprint",
            Self::MappingUnavailable => "mapping_unavailable",
        }
    }
}

impl fmt::Display for KittyCellBackgroundPromotionReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Native/raster decision for one image placement around native cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyCellBackgroundDecision {
    /// Keep the image in the Kitty placement path with this effective z-index.
    Native { z_index: i32 },
    /// Do not rely on native cell-background ordering for this placement.
    RasterPromotion { reason: KittyCellBackgroundPromotionReason },
}

impl KittyCellBackgroundDecision {
    /// Return whether this decision keeps the placement native.
    #[must_use]
    pub const fn is_native(self) -> bool {
        matches!(self, Self::Native { .. })
    }

    /// Return the effective z-index for a native decision.
    #[must_use]
    pub const fn z_index(self) -> Option<i32> {
        match self {
            Self::Native { z_index } => Some(z_index),
            Self::RasterPromotion { .. } => None,
        }
    }

    /// Return the promotion reason, if native placement is unsafe.
    #[must_use]
    pub const fn promotion_reason(self) -> Option<KittyCellBackgroundPromotionReason> {
        match self {
            Self::Native { .. } => None,
            Self::RasterPromotion { reason } => Some(reason),
        }
    }
}

/// Compatibility spelling for a profile-aware cell-background decision.
pub type CellBackgroundDecision = KittyCellBackgroundDecision;

/// One image placement that must use an executable safe fallback action.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyCellBackgroundPromotion {
    /// Stable image identity from the stacking input.
    pub identity: u64,
    /// Authored or inherited cell-background intent.
    pub intent: KittyCellBackgroundIntent,
    /// Original requested image z-index.
    pub z_index: i32,
    /// Stable reason for leaving native placement.
    pub reason: KittyCellBackgroundPromotionReason,
    /// Executable fallback action.
    pub action: KittyCellBackgroundSafeAction,
}

impl KittyCellBackgroundPromotion {
    /// Return the promoted image identity.
    #[must_use]
    pub const fn image_id(self) -> u64 {
        self.identity
    }

    /// Return the executable safe action.
    #[must_use]
    pub const fn safe_action(self) -> KittyCellBackgroundSafeAction {
        self.action
    }

    /// Return whether the caller must provide a complete upstream fallback.
    #[must_use]
    pub const fn requires_upstream_fallback(self) -> bool {
        self.action.requires_upstream_fallback()
    }
}

/// A bounded rectangular footprint used when checking text/graphics overlap.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyStackingBounds {
    /// Signed column origin.
    pub x: i32,
    /// Signed row origin.
    pub y: i32,
    /// Covered columns.
    pub width: u32,
    /// Covered rows.
    pub height: u32,
}

impl KittyStackingBounds {
    /// Construct a footprint. Empty footprints never overlap another entry.
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    /// Return whether this footprint has a visible area.
    #[must_use]
    pub const fn is_non_empty(self) -> bool {
        self.width != 0 && self.height != 0
    }

    fn overlaps(self, other: Self) -> bool {
        if !self.is_non_empty() || !other.is_non_empty() {
            return false;
        }
        let left = i64::from(self.x).max(i64::from(other.x));
        let top = i64::from(self.y).max(i64::from(other.y));
        let right = i64::from(self.x)
            .saturating_add(i64::from(self.width))
            .min(i64::from(other.x).saturating_add(i64::from(other.width)));
        let bottom = i64::from(self.y)
            .saturating_add(i64::from(self.height))
            .min(i64::from(other.y).saturating_add(i64::from(other.height)));
        right > left && bottom > top
    }
}

impl Default for KittyStackingBounds {
    fn default() -> Self {
        Self::new(0, 0, 1, 1)
    }
}

/// The native surface kind participating in a Kitty stacking decision.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyStackingKind {
    /// Native text that can be raster-promoted when Kitty cannot interleave it.
    NativeText,
    /// Native cell content, including its cell background.
    NativeCell,
    /// A Kitty image placement.
    #[default]
    Image,
}

impl KittyStackingKind {
    /// Return whether this kind is native text.
    #[must_use]
    pub const fn is_native_text(self) -> bool {
        matches!(self, Self::NativeText)
    }

    /// Return whether this kind is a Kitty image placement.
    #[must_use]
    pub const fn is_image(self) -> bool {
        matches!(self, Self::Image)
    }

    /// Return whether this kind is native cell content.
    #[must_use]
    pub const fn is_native_cell(self) -> bool {
        matches!(self, Self::NativeCell)
    }
}

/// Deterministic key copied from a paint order's stacking metadata.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct KittyStackingKey {
    /// Signed z-index, preserving negative values.
    pub z_index: i32,
    /// Explicit stacking/source-order hint.
    pub order: u64,
    /// Unique paint preorder position used as the final tie-breaker.
    pub source_order: u64,
}

impl KittyStackingKey {
    /// Construct a key from signed z, explicit order, and paint source order.
    #[must_use]
    pub const fn new(z_index: i32, order: u64, source_order: u64) -> Self {
        Self { z_index, order, source_order }
    }
}

/// One paint-order item admitted by Kitty lowering.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyStackingEntry {
    /// Stable caller-owned identity used in diagnostics and promotion output.
    pub identity: u64,
    /// Native or graphics surface kind.
    pub kind: KittyStackingKind,
    /// Signed z-index copied from paint stacking metadata.
    pub z_index: i32,
    /// Explicit stacking/source-order hint.
    pub order: u64,
    /// Unique source order from paint traversal.
    pub source_order: u64,
    /// Effective image alpha. Zero-alpha images do not affect text ordering.
    pub alpha: u8,
    /// Cell footprint used for interleaving diagnostics.
    pub bounds: KittyStackingBounds,
    /// Explicit below/above-text placement relation for image entries.
    pub text_layer: PlacementTextLayer,
    /// Cell-background intent used when this entry participates in a
    /// profile-aware lowering. It is ignored for non-image entries.
    pub cell_background: KittyCellBackgroundIntent,
    effective_z_index: Option<i32>,
    native_eligible: bool,
}

impl KittyStackingEntry {
    /// Construct an opaque entry with a below-text image relation.
    #[must_use]
    pub const fn new(
        identity: u64,
        kind: KittyStackingKind,
        z_index: i32,
        order: u64,
        source_order: u64,
        bounds: KittyStackingBounds,
    ) -> Self {
        Self {
            identity,
            kind,
            z_index,
            order,
            source_order,
            alpha: u8::MAX,
            bounds,
            text_layer: PlacementTextLayer::BelowText,
            cell_background: KittyCellBackgroundIntent::Absent,
            effective_z_index: None,
            native_eligible: true,
        }
    }

    /// Construct an entry from paint stacking values and an alpha channel.
    #[must_use]
    pub const fn from_stacking(
        identity: u64,
        kind: KittyStackingKind,
        z_index: i32,
        order: u64,
        source_order: u64,
        alpha: u8,
        bounds: KittyStackingBounds,
    ) -> Self {
        Self::new(identity, kind, z_index, order, source_order, bounds).with_alpha(alpha)
    }

    /// Replace the effective alpha without changing stacking metadata.
    #[must_use]
    pub const fn with_alpha(mut self, alpha: u8) -> Self {
        self.alpha = alpha;
        self
    }

    /// Replace the explicit image/text relation.
    #[must_use]
    pub const fn with_text_layer(mut self, text_layer: PlacementTextLayer) -> Self {
        self.text_layer = text_layer;
        self
    }

    /// Attach the authored cell-background intent for profile-aware lowering.
    #[must_use]
    pub const fn with_cell_background_intent(mut self, intent: KittyCellBackgroundIntent) -> Self {
        self.cell_background = intent;
        self
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_background_intent(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_cell_background(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_native_cell_background(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Alias for [`Self::with_cell_background_intent`].
    #[must_use]
    pub const fn with_background(self, intent: KittyCellBackgroundIntent) -> Self {
        self.with_cell_background_intent(intent)
    }

    /// Mark this image as below native text.
    #[must_use]
    pub const fn below_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::BelowText)
    }

    /// Mark this image as above native text.
    #[must_use]
    pub const fn above_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::AboveText)
    }

    /// Return the complete deterministic key.
    #[must_use]
    pub const fn key(self) -> KittyStackingKey {
        KittyStackingKey::new(self.z_index, self.order, self.source_order)
    }

    /// Return the effective z-index that will be emitted for this entry.
    #[must_use]
    pub const fn effective_z_index(self) -> i32 {
        match self.effective_z_index {
            Some(z_index) => z_index,
            None => self.z_index,
        }
    }

    /// Return the signed z value as a typed Kitty field.
    #[must_use]
    pub fn z_field(self) -> KittyField {
        KittyField::ZIndex(i64::from(self.effective_z_index()))
    }

    /// Alias for [`Self::z_field`] emphasizing emission semantics.
    #[must_use]
    pub fn effective_z_field(self) -> KittyField {
        self.z_field()
    }

    /// Return whether Kitty draws this image under native text.
    #[must_use]
    pub const fn is_below_text(self) -> bool {
        self.kind.is_image() && self.effective_z_index() < 0
    }

    /// Return whether this image can be drawn above native text.
    #[must_use]
    pub const fn is_above_text(self) -> bool {
        self.kind.is_image() && self.effective_z_index() >= 0
    }

    /// Return whether Kitty's signed z value preserves this image's explicit
    /// below/above-text relation.
    #[must_use]
    pub const fn preserves_text_layer(self) -> bool {
        if !self.kind.is_image() {
            return true;
        }
        match self.text_layer {
            PlacementTextLayer::BelowText => self.z_index < 0,
            PlacementTextLayer::AboveText => self.z_index >= 0,
        }
    }

    /// Return whether the image's text-layer relation disagrees with `z`.
    #[must_use]
    pub const fn has_text_layer_mismatch(self) -> bool {
        !self.preserves_text_layer()
    }

    /// Return the cell-background intent attached to this entry.
    #[must_use]
    pub const fn cell_background_intent(self) -> KittyCellBackgroundIntent {
        self.cell_background
    }

    /// Resolve native versus raster lowering for this image entry.
    #[must_use]
    pub fn cell_background_decision(
        self,
        profile: &KittyCellBackgroundProfile,
    ) -> KittyCellBackgroundDecision {
        lower_cell_background(self.z_index, self.alpha, self.cell_background, profile)
    }

    /// Return whether this image is below non-default native cell backgrounds.
    #[must_use]
    pub const fn is_below_cell_background(self) -> bool {
        self.kind.is_image() && self.effective_z_index() < KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }

    /// Return whether non-zero alpha can reveal a native cell background.
    #[must_use]
    pub const fn alpha_blends_with_native_cells(self) -> bool {
        self.kind.is_image()
            && self.alpha != 0
            && self.effective_z_index() >= KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD
    }

    const fn with_effective_z_index(mut self, z_index: i32) -> Self {
        self.effective_z_index = Some(z_index);
        self
    }

    const fn suppress_native(mut self) -> Self {
        self.native_eligible = false;
        self
    }

    const fn is_native_eligible(self) -> bool {
        self.native_eligible
    }
}

/// Lower one image z-index against an authored native cell background.
///
/// A zero-alpha image has no visible interaction with cells. Positive z
/// values are already above both text and cell backgrounds. For a visible
/// negative-z image, the profile must prove the relevant behavior; otherwise
/// callers receive an explicit raster-promotion decision instead of relying on
/// a terminal identity or an assumed palette. A bound profile may explicitly
/// opt into a user override; that override is not reported as confirmation.
/// Bulk lowering uses a monotonic injective mapping for multiple under-cell
/// images.
#[must_use]
pub fn lower_cell_background(
    z_index: i32,
    alpha: u8,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> KittyCellBackgroundDecision {
    if alpha == 0 || z_index >= 0 {
        return KittyCellBackgroundDecision::Native { z_index };
    }
    if intent.is_mixed() {
        return KittyCellBackgroundDecision::RasterPromotion {
            reason: KittyCellBackgroundPromotionReason::MixedFootprint,
        };
    }
    if !profile.is_enabled(intent) {
        let evidence = profile.evidence(intent);
        let reason = if evidence.state.is_unsupported() {
            KittyCellBackgroundPromotionReason::UnsupportedProfile
        } else {
            KittyCellBackgroundPromotionReason::UnknownProfile
        };
        return KittyCellBackgroundDecision::RasterPromotion { reason };
    }
    let z_index = if intent.is_non_default() && z_index >= KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD {
        KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD.saturating_sub(1)
    } else {
        z_index
    };
    KittyCellBackgroundDecision::Native { z_index }
}

/// Alias emphasizing that this operation only changes the placement z-index.
#[must_use]
pub fn lower_cell_background_z(
    z_index: i32,
    alpha: u8,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> KittyCellBackgroundDecision {
    lower_cell_background(z_index, alpha, intent, profile)
}

/// Compatibility spelling for the profile-aware cell-background lowering.
#[must_use]
pub fn resolve_cell_background(
    z_index: i32,
    alpha: u8,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> KittyCellBackgroundDecision {
    lower_cell_background(z_index, alpha, intent, profile)
}

/// Why native text must be raster-promoted before Kitty placement.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum KittyRasterPromotionReason {
    /// Graphics and native text cannot retain their requested paint relation.
    InterleavedStacking,
    /// The explicit below/above-text relation disagrees with signed z.
    TextLayerMismatch,
}

/// A native text item whose source stacking or requested text layer cannot be
/// represented by one Kitty image z-order.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyRasterPromotion {
    /// Identity of the text item to promote.
    pub text_identity: u64,
    /// Graphics identities before the text in paint order.
    pub before_graphics: Vec<u64>,
    /// Graphics identities after the text in paint order.
    pub after_graphics: Vec<u64>,
    /// Stable promotion reason.
    pub reason: KittyRasterPromotionReason,
}

impl KittyRasterPromotion {
    /// Return the promoted text identity.
    #[must_use]
    pub const fn text_id(&self) -> u64 {
        self.text_identity
    }

    /// Return whether this promotion was caused by text interleaving.
    #[must_use]
    pub const fn is_text_interleaving(&self) -> bool {
        matches!(self.reason, KittyRasterPromotionReason::InterleavedStacking)
    }

    /// Return whether signed z disagrees with the explicit text layer.
    #[must_use]
    pub const fn is_text_layer_mismatch(&self) -> bool {
        matches!(self.reason, KittyRasterPromotionReason::TextLayerMismatch)
    }
}

/// Classification for Kitty stacking admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyStackingErrorKind {
    /// More than [`MAX_KITTY_STACKING_ENTRIES`] entries were supplied.
    EntryLimitExceeded,
    /// Two entries use the same caller identity.
    DuplicateIdentity,
    /// Two entries use the same source-order tie breaker.
    DuplicateSourceOrder,
    /// Promotion analysis would inspect too many candidate pairs.
    ComparisonLimitExceeded,
    /// Promotion analysis would retain too many image identity references.
    PromotionReferenceLimitExceeded,
}

/// Error returned when stacking metadata cannot be represented safely.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyStackingError {
    /// The bounded entry limit was exceeded.
    EntryLimitExceeded { actual: usize, maximum: usize },
    /// A caller identity was repeated.
    DuplicateIdentity { identity: u64 },
    /// A source order was repeated, so a deterministic tie cannot be formed.
    DuplicateSourceOrder { source_order: u64 },
    /// Promotion analysis would inspect too many candidate pairs.
    ComparisonLimitExceeded { comparisons: usize, maximum: usize },
    /// Promotion analysis would retain too many image identity references.
    PromotionReferenceLimitExceeded { references: usize, maximum: usize },
}

impl KittyStackingError {
    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(self) -> KittyStackingErrorKind {
        match self {
            Self::EntryLimitExceeded { .. } => KittyStackingErrorKind::EntryLimitExceeded,
            Self::DuplicateIdentity { .. } => KittyStackingErrorKind::DuplicateIdentity,
            Self::DuplicateSourceOrder { .. } => KittyStackingErrorKind::DuplicateSourceOrder,
            Self::ComparisonLimitExceeded { .. } => KittyStackingErrorKind::ComparisonLimitExceeded,
            Self::PromotionReferenceLimitExceeded { .. } => {
                KittyStackingErrorKind::PromotionReferenceLimitExceeded
            }
        }
    }
}

impl fmt::Display for KittyStackingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EntryLimitExceeded { actual, maximum } => {
                write!(formatter, "Kitty stacking entries {actual} exceed maximum {maximum}")
            }
            Self::DuplicateIdentity { identity } => {
                write!(formatter, "Kitty stacking identity {identity} is repeated")
            }
            Self::DuplicateSourceOrder { source_order } => {
                write!(formatter, "Kitty stacking source order {source_order} is repeated")
            }
            Self::ComparisonLimitExceeded { comparisons, maximum } => write!(
                formatter,
                "Kitty stacking promotion comparisons {comparisons} exceed maximum {maximum}"
            ),
            Self::PromotionReferenceLimitExceeded { references, maximum } => write!(
                formatter,
                "Kitty stacking promotion references {references} exceed maximum {maximum}"
            ),
        }
    }
}

impl std::error::Error for KittyStackingError {}

/// Proven-native Kitty placements and explicit fallback diagnostics.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyStackingPlan {
    entries: Vec<KittyStackingEntry>,
    promotions: Vec<KittyRasterPromotion>,
    cell_background_promotions: Vec<KittyCellBackgroundPromotion>,
}

impl KittyStackingPlan {
    /// Return proven-native entries in deterministic authored-key order.
    #[must_use]
    pub fn entries(&self) -> &[KittyStackingEntry] {
        &self.entries
    }

    /// Iterate entries in deterministic order.
    pub fn iter(&self) -> std::slice::Iter<'_, KittyStackingEntry> {
        self.entries.iter()
    }

    /// Return proven-native image entries in deterministic authored-key order.
    pub fn images(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_image())
    }

    /// Return proven-native image entries in authored-key order.
    pub fn native_images(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_image())
    }

    /// Return signed z fields for image placements in placement order.
    #[must_use]
    pub fn z_fields(&self) -> Vec<KittyField> {
        self.images().map(|entry| entry.z_field()).collect()
    }

    /// Return proven-native cell entries in deterministic authored-key order.
    pub fn native_cells(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_native_cell())
    }

    /// Return proven-native text entries in deterministic authored-key order.
    pub fn native_text(&self) -> impl Iterator<Item = &KittyStackingEntry> {
        self.entries.iter().filter(|entry| entry.kind.is_native_text())
    }

    /// Return explicit raster-promotion diagnostics.
    #[must_use]
    pub fn promotions(&self) -> &[KittyRasterPromotion] {
        &self.promotions
    }

    /// Return image candidates whose cell-background ordering was not proven.
    #[must_use]
    pub fn cell_background_promotions(&self) -> &[KittyCellBackgroundPromotion] {
        &self.cell_background_promotions
    }

    /// Return the identities of image candidates requiring a cell fallback.
    pub fn promoted_image_ids(&self) -> impl Iterator<Item = u64> + '_ {
        self.cell_background_promotions.iter().map(|promotion| promotion.identity)
    }

    /// Return whether any image requires a cell-background fallback.
    #[must_use]
    pub fn requires_cell_background_promotion(&self) -> bool {
        !self.cell_background_promotions.is_empty()
    }

    /// Return whether the caller must retain the native cell fallback for one
    /// or more image entries.
    #[must_use]
    pub fn requires_cell_fallback(&self) -> bool {
        self.requires_cell_background_promotion()
    }

    /// Return the identities of all text entries requiring raster promotion.
    pub fn promoted_text_ids(&self) -> impl Iterator<Item = u64> + '_ {
        self.promotions.iter().map(|promotion| promotion.text_identity)
    }

    /// Return whether the plan contains a text-interleaving promotion.
    #[must_use]
    pub fn requires_text_promotion(&self) -> bool {
        !self.promotions.is_empty()
    }

    /// Return whether every admitted image preserves its text-layer relation.
    #[must_use]
    pub fn is_representable(&self) -> bool {
        self.promotions.is_empty() && self.cell_background_promotions.is_empty()
    }

    /// Return the number of ordered entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no entries were admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl<'a> IntoIterator for &'a KittyStackingPlan {
    type Item = &'a KittyStackingEntry;
    type IntoIter = std::slice::Iter<'a, KittyStackingEntry>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

/// Lower a paint-order sequence into proven-native Kitty ordering.
///
/// The input is already the structural result of the engine's paint-order
/// analysis. This boundary deliberately takes plain metadata rather than a
/// dependency on the engine crate, keeping terminal protocol code below the
/// renderer. Equal z/order values are resolved by `source_order`; repeated
/// source orders are rejected rather than silently reordered.
///
/// The legacy entry point has no behavior profile, so overlapping negative-z
/// images are conservatively suppressed and reported as fallback candidates.
///
/// # Errors
///
/// Returns an error for duplicate identities, duplicate source orders, or an
/// input larger than the bounded representation.
pub fn lower_kitty_stacking(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let profile = KittyCellBackgroundProfile::unknown(0);
    lower_kitty_stacking_inner(entries, &profile)
}

/// Lower an image-only frame while preserving below-text placement intent.
///
/// The regular lowerer must fail closed when cell-background behavior is not
/// proven. An image-only frame has no native stacking entries to analyze, so
/// its below-text images can instead use bounded negative z slots. Slots are
/// assigned in authored-key order, retaining image order while ensuring every
/// `BelowText` image is emitted below text and above Kitty's cell-background
/// threshold.
pub(crate) fn lower_kitty_image_only_stacking(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let mut ordered = collect_stacking_entries(entries)?;
    ordered.sort_by_key(|entry| entry.key());
    remap_image_only_below_text_z(&mut ordered);
    build_stacking_plan(ordered, Vec::new())
}

/// Lower stacking while applying an explicit cell-background intent and
/// behavior profile.
///
/// The profile is required only for visible negative-z images. Unknown or
/// unsupported behavior is retained as bounded promotion metadata; no image
/// is silently moved across a cell background and no readability claim is
/// made for native text.
///
/// # Errors
///
/// Returns the same bounded duplicate, limit, and promotion-analysis errors as
/// [`lower_kitty_stacking`].
pub fn lower_kitty_stacking_with_cell_background(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
    intent: KittyCellBackgroundIntent,
    profile: &KittyCellBackgroundProfile,
) -> Result<KittyStackingPlan, KittyStackingError> {
    let entries = entries.into_iter().map(move |entry| {
        if intent.is_absent() { entry } else { entry.with_cell_background_intent(intent) }
    });
    lower_kitty_stacking_inner(entries, profile)
}

/// Lower stacking from per-entry cell-background intents and one profile.
///
/// # Errors
///
/// Returns the same bounded duplicate, limit, and promotion-analysis errors as
/// [`lower_kitty_stacking`].
pub fn lower_kitty_stacking_with_profile(
    entries: impl IntoIterator<Item = KittyStackingEntry>,
    profile: &KittyCellBackgroundProfile,
) -> Result<KittyStackingPlan, KittyStackingError> {
    lower_kitty_stacking_inner(entries, profile)
}
