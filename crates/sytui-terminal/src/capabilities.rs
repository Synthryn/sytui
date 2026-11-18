/// The dimensions reported by an injected terminal platform.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalSize {
    /// Number of columns in the viewport.
    pub columns: u16,
    /// Number of rows in the viewport.
    pub rows: u16,
}

/// Color depth established by an explicit terminal probe.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum TerminalColorDepth {
    /// Color is unavailable or was not proven.
    #[default]
    Monochrome,
    /// Sixteen ANSI colors are available.
    Ansi16,
    /// The xterm 256-color palette is available.
    Ansi256,
    /// Direct RGB color is available.
    TrueColor,
}

/// Evidence state used by capability probes. Unknown never upgrades to support.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CapabilityEvidence {
    /// The probe explicitly confirmed support.
    Supported,
    /// The probe explicitly rejected support.
    Unsupported,
    /// No trustworthy probe result was available.
    #[default]
    Unknown,
}

impl CapabilityEvidence {
    const fn supported(self) -> bool {
        matches!(self, Self::Supported)
    }

    /// Returns whether this state proves support.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        self.supported()
    }

    /// Returns whether this state explicitly rejects support.
    #[must_use]
    pub const fn is_unsupported(self) -> bool {
        matches!(self, Self::Unsupported)
    }

    /// Returns whether this state carries no usable evidence.
    #[must_use]
    pub const fn is_unknown(self) -> bool {
        matches!(self, Self::Unknown)
    }
}

/// Alias used by capability APIs that name the value rather than its source.
pub type CapabilityState = CapabilityEvidence;

/// Origin of one capability observation.
///
/// Sources are deliberately generic. A terminal name is only an identity hint
/// and can never establish a rendering capability by itself.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CapabilityEvidenceSource {
    /// No source was supplied.
    #[default]
    Unknown,
    /// An identity-only terminal name hint.
    TerminalName,
    /// A legacy identity declaration with no behavioral proof.
    Identity,
    /// Ambient environment evidence.
    Environment,
    /// Host or platform configuration evidence.
    Configuration,
    /// Operating-system capability evidence.
    Platform,
    /// Terminfo or equivalent static database evidence.
    Terminfo,
    /// A direct capability probe.
    Probe,
    /// A direct probe reply.
    ProbeReply,
    /// A live behavior observation.
    LiveBehavior,
    /// A generic behavior observation.
    Observation,
    /// A visual capture correlated with the current geometry witness.
    Capture,
    /// End-to-end route observation.
    RouteObservation,
    /// An explicit user decision.
    User,
    /// An explicit user disablement.
    UserDisable,
    /// An explicit user force for an optional feature.
    UserForce,
    /// A conservative fallback record.
    Fallback,
}

/// Alias used by callers that shorten evidence source to source.
pub type CapabilitySource = CapabilityEvidenceSource;

impl CapabilityEvidenceSource {
    const fn rank(self) -> u8 {
        match self {
            Self::Unknown | Self::TerminalName | Self::Identity | Self::Fallback => 0,
            Self::Environment => 1,
            Self::Configuration | Self::Platform | Self::Terminfo => 2,
            Self::Probe | Self::ProbeReply => 3,
            Self::LiveBehavior | Self::Observation | Self::RouteObservation | Self::Capture => 4,
            Self::UserForce => 5,
            Self::User | Self::UserDisable => 6,
        }
    }

    const fn proves_support(self) -> bool {
        !matches!(self, Self::Unknown | Self::TerminalName | Self::Identity | Self::Fallback)
    }
}

/// Confidence attached to one capability observation.
///
/// `Hint` is intentionally weaker than direct observation. `Unknown` carries
/// no claim and therefore cannot enable a capability.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CapabilityConfidence {
    /// No confidence was established.
    #[default]
    Unknown,
    /// A weak, non-authoritative hint.
    Hint,
    /// A direct observation or probe result.
    Observed,
    /// An explicit, authoritative confirmation.
    Confirmed,
}

impl CapabilityConfidence {
    const fn rank(self) -> u8 {
        match self {
            Self::Unknown => 0,
            Self::Hint => 1,
            Self::Observed => 2,
            Self::Confirmed => 3,
        }
    }
}

/// A revisioned capability observation shared by every terminal feature.
///
/// Records are scoped to a session generation. A record from an older
/// generation is stale and must not be merged into a current ledger. The
/// revision is an ordering token assigned by the owning ledger; it is never
/// used to let a weaker observation override a stronger one.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CapabilityEvidenceRecord {
    /// State established by this observation.
    pub state: CapabilityState,
    /// Source that produced this observation.
    pub source: CapabilityEvidenceSource,
    /// Confidence in the observation.
    pub confidence: CapabilityConfidence,
    /// Session generation in which this observation was made.
    pub session_generation: u64,
    /// Monotonic revision assigned to this observation.
    pub revision: u64,
}

impl CapabilityEvidenceRecord {
    /// Construct one capability observation.
    #[must_use]
    pub const fn new(
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
        session_generation: u64,
        revision: u64,
    ) -> Self {
        Self { state, source, confidence, session_generation, revision }.normalized()
    }

    /// Construct the conservative unknown record for a session generation.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        Self {
            state: CapabilityState::Unknown,
            source: CapabilityEvidenceSource::Unknown,
            confidence: CapabilityConfidence::Unknown,
            session_generation,
            revision: 0,
        }
    }

    /// Returns whether this record belongs to `session_generation`.
    #[must_use]
    pub const fn is_current(self, session_generation: u64) -> bool {
        self.session_generation == session_generation
    }

    /// Returns whether this record can enable a rendering or input feature.
    ///
    /// Identity hints, including terminal names, never establish support.
    #[must_use]
    pub const fn enables(self) -> bool {
        self.state.is_supported()
            && !matches!(self.confidence, CapabilityConfidence::Unknown)
            && self.source.proves_support()
    }

    /// Merge evidence without allowing a weaker observation to override it.
    ///
    /// A newer session generation replaces an older record; an older
    /// generation is ignored. Equal-strength contradictory observations resolve
    /// to unknown so callers fail closed.
    #[must_use]
    pub const fn merge(self, candidate: Self) -> Self {
        if candidate.session_generation > self.session_generation {
            let candidate = candidate.normalized();
            return candidate.with_revision(max_revision(self.revision, candidate.revision));
        }
        if candidate.session_generation < self.session_generation {
            return self;
        }

        let current = self.normalized();
        let candidate = candidate.normalized();
        if candidate.state.is_unknown() {
            if !current.state.is_unknown() {
                return current;
            }
            if candidate.strength() > current.strength()
                || (candidate.strength() == current.strength()
                    && candidate.revision >= current.revision)
            {
                return candidate.with_revision(max_revision(current.revision, candidate.revision));
            }
            return current;
        }
        if current.state.is_unknown() {
            if matches!(current.source, CapabilityEvidenceSource::Unknown)
                && matches!(current.confidence, CapabilityConfidence::Unknown)
            {
                return candidate.with_revision(max_revision(current.revision, candidate.revision));
            }
            if candidate.strength() > current.strength() {
                return candidate.with_revision(max_revision(current.revision, candidate.revision));
            }
            return current;
        }

        let current_strength = current.strength();
        let candidate_strength = candidate.strength();
        if candidate_strength > current_strength {
            return candidate.with_revision(max_revision(current.revision, candidate.revision));
        }
        if candidate_strength < current_strength {
            return current;
        }
        if same_state(candidate.state, current.state) {
            if candidate.revision >= current.revision {
                return candidate;
            }
            return current;
        }

        let provenance = if candidate.revision >= current.revision { candidate } else { current };
        Self {
            state: CapabilityState::Unknown,
            source: provenance.source,
            confidence: provenance.confidence,
            session_generation: self.session_generation,
            revision: max_revision(current.revision, candidate.revision),
        }
    }

    /// Intersect two generation-scoped records for a route.
    ///
    /// A stale, unknown, or unqualified supported record cannot enable the
    /// result. Explicit unsupported evidence remains unsupported because a
    /// route is safe only when every hop preserves the capability.
    #[must_use]
    pub const fn intersect(self, other: Self, session_generation: u64) -> Self {
        if !self.is_current(session_generation) || !other.is_current(session_generation) {
            return Self::unknown(session_generation);
        }
        if self.state.is_unsupported() || other.state.is_unsupported() {
            let record = if self.state.is_unsupported() { self } else { other };
            return Self {
                state: CapabilityState::Unsupported,
                source: record.source,
                confidence: record.confidence,
                session_generation,
                revision: max_revision(self.revision, other.revision),
            };
        }
        if !self.enables() || !other.enables() {
            return Self::unknown(session_generation);
        }
        Self {
            state: CapabilityState::Supported,
            source: weaker_source(self.source, other.source),
            confidence: weaker_confidence(self.confidence, other.confidence),
            session_generation,
            revision: max_revision(self.revision, other.revision),
        }
    }

    const fn with_revision(self, revision: u64) -> Self {
        Self { revision, ..self }
    }

    const fn strength(self) -> u8 {
        self.source.rank().saturating_mul(4).saturating_add(self.confidence.rank())
    }

    const fn normalized(self) -> Self {
        if self.state.is_supported()
            && (!self.source.proves_support()
                || matches!(self.confidence, CapabilityConfidence::Unknown))
        {
            return Self { state: CapabilityState::Unknown, ..self };
        }
        if self.state.is_unknown() || matches!(self.confidence, CapabilityConfidence::Unknown) {
            return Self { state: CapabilityState::Unknown, ..self };
        }
        self
    }
}

const fn weaker_source(
    left: CapabilityEvidenceSource,
    right: CapabilityEvidenceSource,
) -> CapabilityEvidenceSource {
    if left.rank() <= right.rank() { left } else { right }
}

const fn weaker_confidence(
    left: CapabilityConfidence,
    right: CapabilityConfidence,
) -> CapabilityConfidence {
    if left.rank() <= right.rank() { left } else { right }
}

const fn same_state(left: CapabilityState, right: CapabilityState) -> bool {
    matches!(
        (left, right),
        (CapabilityState::Supported, CapabilityState::Supported)
            | (CapabilityState::Unsupported, CapabilityState::Unsupported)
            | (CapabilityState::Unknown, CapabilityState::Unknown)
    )
}

const fn max_revision(left: u64, right: u64) -> u64 {
    if left >= right { left } else { right }
}

/// Monotonic evidence ledger shared by terminal capabilities.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CapabilityLedger {
    session_generation: u64,
    revision: u64,
    evidence: std::collections::BTreeMap<String, CapabilityEvidenceRecord>,
}

impl CapabilityLedger {
    /// Construct an empty ledger for `session_generation`.
    #[must_use]
    pub const fn new(session_generation: u64) -> Self {
        Self { session_generation, revision: 0, evidence: std::collections::BTreeMap::new() }
    }

    /// Return the active session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the latest monotonic ledger revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Start a new session and discard all prior-session evidence.
    pub fn begin_session(&mut self, session_generation: u64) {
        if session_generation <= self.session_generation {
            return;
        }
        self.session_generation = session_generation;
        self.evidence.clear();
    }

    /// Return resolved evidence, or conservative unknown evidence when absent.
    #[must_use]
    pub fn get(&self, capability: &str) -> CapabilityEvidenceRecord {
        self.evidence
            .get(capability)
            .copied()
            .unwrap_or_else(|| CapabilityEvidenceRecord::unknown(self.session_generation))
    }

    /// Discard evidence for one capability without rewinding the ledger
    /// revision or affecting evidence for other capabilities.
    pub fn clear(&mut self, capability: &str) -> bool {
        self.evidence.remove(capability).is_some()
    }

    /// Iterate over explicitly recorded capability evidence.
    pub fn records(&self) -> impl Iterator<Item = (&str, &CapabilityEvidenceRecord)> + '_ {
        self.evidence.iter().map(|(capability, record)| (capability.as_str(), record))
    }

    /// Merge a caller-supplied observation when it belongs to this session.
    ///
    /// Stale observations are ignored and return the current resolved record.
    #[must_use]
    pub fn merge(
        &mut self,
        capability: impl Into<String>,
        observation: CapabilityEvidenceRecord,
    ) -> CapabilityEvidenceRecord {
        let capability = capability.into();
        if !observation.is_current(self.session_generation) {
            return self.get(&capability);
        }
        self.revision = self.revision.saturating_add(1);
        let observation = observation.with_revision(self.revision);
        let resolved = self.get(&capability).merge(observation);
        self.evidence.insert(capability, resolved);
        resolved
    }

    /// Record one observation using the ledger's next revision.
    #[must_use]
    pub fn observe(
        &mut self,
        capability: impl Into<String>,
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> CapabilityEvidenceRecord {
        let observation = CapabilityEvidenceRecord::new(
            state,
            source,
            confidence,
            self.session_generation,
            self.revision.saturating_add(1),
        );
        self.merge(capability, observation)
    }
}

/// Typed, injected terminal probe results.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalCapabilityProbe {
    /// Color depth reported by the probe, if any.
    pub color_depth: Option<TerminalColorDepth>,
    /// Unicode output evidence.
    pub unicode: CapabilityEvidence,
    /// Keyboard input evidence.
    pub keyboard: CapabilityEvidence,
    /// Cursor control evidence.
    pub cursor: CapabilityEvidence,
    /// Mouse input evidence.
    pub mouse: CapabilityEvidence,
    /// Bracketed-paste evidence.
    pub bracketed_paste: CapabilityEvidence,
    /// Synchronized-output evidence.
    pub synchronized_output: CapabilityEvidence,
    /// Alternate-screen evidence.
    pub alternate_screen: CapabilityEvidence,
    /// Raw-mode evidence.
    pub raw_mode: CapabilityEvidence,
}

impl TerminalCapabilityProbe {
    /// Return an all-unknown probe that resolves conservatively.
    #[must_use]
    pub const fn unknown() -> Self {
        Self {
            color_depth: None,
            unicode: CapabilityEvidence::Unknown,
            keyboard: CapabilityEvidence::Unknown,
            cursor: CapabilityEvidence::Unknown,
            mouse: CapabilityEvidence::Unknown,
            bracketed_paste: CapabilityEvidence::Unknown,
            synchronized_output: CapabilityEvidence::Unknown,
            alternate_screen: CapabilityEvidence::Unknown,
            raw_mode: CapabilityEvidence::Unknown,
        }
    }
}

impl TerminalSize {
    /// Creates a terminal size. Validation of zero dimensions belongs to the
    /// platform adapter because some probes use zero as an unavailable value.
    #[must_use]
    pub const fn new(columns: u16, rows: u16) -> Self {
        Self { columns, rows }
    }

    /// Returns whether both dimensions can address a terminal cell.
    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.columns > 0 && self.rows > 0
    }
}

/// Capabilities observed by a platform adapter.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The platform reports independent terminal capabilities, so an enum would lose information."
)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalCapabilities {
    /// Whether the platform can enter raw input mode.
    pub raw_mode: bool,
    /// Whether the platform supports an alternate screen buffer.
    pub alternate_screen: bool,
    /// Whether color sequences are supported.
    pub color: bool,
    /// Color depth proven by the terminal probe.
    pub color_depth: TerminalColorDepth,
    /// Whether Unicode text output was proven.
    pub unicode: bool,
    /// Whether keyboard input was proven.
    pub keyboard: bool,
    /// Whether the cursor can be controlled.
    pub cursor: bool,
    /// Whether synchronized output is supported.
    pub synchronized_output: bool,
    /// Whether mouse reports are supported.
    pub mouse: bool,
    /// Whether bracketed paste reports are supported.
    pub bracketed_paste: bool,
}

impl TerminalCapabilities {
    /// Returns a fully supported capability fixture for deterministic tests.
    #[must_use]
    pub const fn supported() -> Self {
        Self {
            raw_mode: true,
            alternate_screen: true,
            color: true,
            color_depth: TerminalColorDepth::TrueColor,
            unicode: true,
            keyboard: true,
            cursor: true,
            synchronized_output: true,
            mouse: true,
            bracketed_paste: true,
        }
    }

    /// Returns a capability set with every optional feature unavailable.
    #[must_use]
    pub const fn unavailable() -> Self {
        Self {
            raw_mode: false,
            alternate_screen: false,
            color: false,
            color_depth: TerminalColorDepth::Monochrome,
            unicode: false,
            keyboard: false,
            cursor: false,
            synchronized_output: false,
            mouse: false,
            bracketed_paste: false,
        }
    }

    /// Resolve explicitly probed capabilities without guessing unknown features.
    #[must_use]
    pub const fn from_probe(probe: TerminalCapabilityProbe) -> Self {
        let color_depth = match probe.color_depth {
            Some(depth) => depth,
            None => TerminalColorDepth::Monochrome,
        };
        Self {
            raw_mode: probe.raw_mode.supported(),
            alternate_screen: probe.alternate_screen.supported(),
            color: !matches!(color_depth, TerminalColorDepth::Monochrome),
            color_depth,
            unicode: probe.unicode.supported(),
            keyboard: probe.keyboard.supported(),
            cursor: probe.cursor.supported(),
            synchronized_output: probe.synchronized_output.supported(),
            mouse: probe.mouse.supported(),
            bracketed_paste: probe.bracketed_paste.supported(),
        }
    }

    /// Intersect capabilities, retaining only behavior supported by both sets.
    #[must_use]
    pub const fn intersect(self, other: Self) -> Self {
        let color_depth = if self.color && other.color {
            min_color_depth(self.color_depth, other.color_depth)
        } else {
            TerminalColorDepth::Monochrome
        };
        Self {
            raw_mode: self.raw_mode && other.raw_mode,
            alternate_screen: self.alternate_screen && other.alternate_screen,
            color: self.color
                && other.color
                && !matches!(color_depth, TerminalColorDepth::Monochrome),
            color_depth,
            unicode: self.unicode && other.unicode,
            keyboard: self.keyboard && other.keyboard,
            cursor: self.cursor && other.cursor,
            synchronized_output: self.synchronized_output && other.synchronized_output,
            mouse: self.mouse && other.mouse,
            bracketed_paste: self.bracketed_paste && other.bracketed_paste,
        }
    }

    /// Alias for [`Self::intersect`] using noun-style terminology.
    #[must_use]
    pub const fn intersection(self, other: Self) -> Self {
        self.intersect(other)
    }
}

const fn min_color_depth(
    left: TerminalColorDepth,
    right: TerminalColorDepth,
) -> TerminalColorDepth {
    match (left, right) {
        (TerminalColorDepth::Monochrome, _) | (_, TerminalColorDepth::Monochrome) => {
            TerminalColorDepth::Monochrome
        }
        (TerminalColorDepth::Ansi16, _) | (_, TerminalColorDepth::Ansi16) => {
            TerminalColorDepth::Ansi16
        }
        (TerminalColorDepth::Ansi256, _) | (_, TerminalColorDepth::Ansi256) => {
            TerminalColorDepth::Ansi256
        }
        (TerminalColorDepth::TrueColor, TerminalColorDepth::TrueColor) => {
            TerminalColorDepth::TrueColor
        }
    }
}

impl Default for TerminalCapabilities {
    fn default() -> Self {
        Self::unavailable()
    }
}

#[cfg(test)]
mod tests {
    use super::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, CapabilityLedger,
    };

    #[test]
    fn unknown_and_identity_hints_never_enable_support() {
        let unknown = CapabilityEvidenceRecord::unknown(7);
        assert!(!unknown.enables());

        let terminal_name = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::TerminalName,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        assert_eq!(terminal_name.state, CapabilityEvidence::Unknown);
        assert!(!terminal_name.enables());
    }

    #[test]
    fn weak_hints_cannot_override_stronger_evidence() {
        let mut ledger = CapabilityLedger::new(1);
        let rejected = ledger.observe(
            "mouse",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        let still_rejected = ledger.observe(
            "mouse",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Environment,
            CapabilityConfidence::Hint,
        );

        assert_eq!(rejected.state, CapabilityEvidence::Unsupported);
        assert_eq!(still_rejected.state, CapabilityEvidence::Unsupported);
        assert_eq!(still_rejected.source, CapabilityEvidenceSource::ProbeReply);
    }

    #[test]
    fn equal_strength_conflicts_resolve_to_unknown() {
        let mut ledger = CapabilityLedger::new(1);
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = ledger.observe(
            "cursor",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let resolved = ledger.observe(
            "cursor",
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );

        assert_eq!(resolved.state, CapabilityEvidence::Unknown);
        assert!(!resolved.enables());

        let weak_environment = ledger.observe(
            "cursor",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Environment,
            CapabilityConfidence::Hint,
        );
        assert_eq!(weak_environment.state, CapabilityEvidence::Unknown);
        assert_eq!(weak_environment.source, CapabilityEvidenceSource::Probe);

        let weak_terminal_name = ledger.observe(
            "cursor",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::TerminalName,
            CapabilityConfidence::Confirmed,
        );
        assert_eq!(weak_terminal_name.state, CapabilityEvidence::Unknown);
        assert_eq!(weak_terminal_name.source, CapabilityEvidenceSource::Probe);
    }

    #[test]
    fn new_session_discards_prior_evidence_and_keeps_revision_monotonic() {
        let mut ledger = CapabilityLedger::new(1);
        let first = ledger.observe(
            "unicode",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let revision = ledger.revision();

        ledger.begin_session(0);
        assert_eq!(ledger.get("unicode").state, CapabilityEvidence::Supported);

        ledger.begin_session(2);

        let unknown = ledger.get("unicode");
        assert_eq!(unknown.state, CapabilityEvidence::Unknown);
        assert_eq!(unknown.session_generation, 2);
        assert_eq!(ledger.revision(), revision);

        let stale = ledger.merge(
            "unicode",
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::Probe,
                CapabilityConfidence::Confirmed,
                1,
                first.revision.saturating_add(1),
            ),
        );
        assert_eq!(stale.state, CapabilityEvidence::Unknown);
        assert_eq!(ledger.revision(), revision);
    }

    #[test]
    fn ledger_revisions_increase_for_current_observations() {
        let mut ledger = CapabilityLedger::new(4);
        let first = ledger.observe(
            "color",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Observed,
        );
        let second = ledger.observe(
            "color",
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::Probe,
            CapabilityConfidence::Confirmed,
        );

        assert!(second.revision > first.revision);
        assert_eq!(ledger.revision(), second.revision);
    }
}
