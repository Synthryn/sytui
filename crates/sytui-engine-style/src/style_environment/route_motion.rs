//! Route kind and motion preference evidence for style conditions.

use super::StyleMotionKind;

/// A route category derived from observed transport behaviour.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleRouteKind {
    /// No route has been proven.
    #[default]
    Unknown,
    /// A direct local route.
    Local,
    /// A remote route without a narrower classification.
    Remote,
    /// An SSH route.
    Ssh,
    /// A tmux route.
    Tmux,
    /// A zellij route.
    Zellij,
    /// A mosh route.
    Mosh,
    /// A ConPTY route.
    Conpty,
    /// A nested route.
    Nested,
    /// A route with constrained bandwidth.
    BandwidthConstrained,
}

impl StyleRouteKind {
    /// Return the stable route spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Local => "local",
            Self::Remote => "remote",
            Self::Ssh => "ssh",
            Self::Tmux => "tmux",
            Self::Zellij => "zellij",
            Self::Mosh => "mosh",
            Self::Conpty => "conpty",
            Self::Nested => "nested",
            Self::BandwidthConstrained => "bandwidth-constrained",
        }
    }

    /// Return whether this route is remote.
    #[must_use]
    pub const fn is_remote(self) -> bool {
        matches!(self, Self::Remote | Self::Ssh | Self::Mosh)
    }
}

/// Stable reason codes for route predicates.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleRouteReasonCode {
    /// No route evidence is available.
    Unknown,
    /// Route evidence belongs to another session generation.
    StaleGeneration,
    /// The current route does not match the requested route predicate.
    Mismatch,
}

impl StyleRouteReasonCode {
    /// Return the stable machine-readable code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "route-unknown",
            Self::StaleGeneration => "route-stale-generation",
            Self::Mismatch => "route-mismatch",
        }
    }
}

/// One generation-scoped observed route.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleRouteEvidence {
    kind: StyleRouteKind,
    generation: u64,
}

impl StyleRouteEvidence {
    /// Construct route evidence.
    #[must_use]
    pub const fn new(kind: StyleRouteKind, generation: u64) -> Self {
        Self { kind, generation }
    }

    /// Construct unknown route evidence.
    #[must_use]
    pub const fn unknown(generation: u64) -> Self {
        Self::new(StyleRouteKind::Unknown, generation)
    }

    /// Return the observed route category.
    #[must_use]
    pub const fn kind(self) -> StyleRouteKind {
        self.kind
    }

    /// Return the route/session generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return whether this route belongs to `generation`.
    #[must_use]
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    pub(super) fn reason_for(
        self,
        prefix: &str,
        expected_generation: u64,
    ) -> Option<StyleRouteReasonCode> {
        if !self.is_current(expected_generation) {
            return Some(StyleRouteReasonCode::StaleGeneration);
        }
        if matches!(self.kind, StyleRouteKind::Unknown) {
            return Some(StyleRouteReasonCode::Unknown);
        }
        let matches = match prefix {
            "local" => self.kind == StyleRouteKind::Local,
            "remote" => self.kind.is_remote(),
            "ssh" => self.kind == StyleRouteKind::Ssh,
            "tmux" => self.kind == StyleRouteKind::Tmux,
            "zellij" => self.kind == StyleRouteKind::Zellij,
            "mosh" => self.kind == StyleRouteKind::Mosh,
            "conpty" => self.kind == StyleRouteKind::Conpty,
            "nested" => self.kind == StyleRouteKind::Nested,
            "bandwidth-constrained" => self.kind == StyleRouteKind::BandwidthConstrained,
            _ => false,
        };
        (!matches).then_some(StyleRouteReasonCode::Mismatch)
    }
}

/// Reduced-motion preference derived from generation-scoped evidence.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleMotionPreference {
    /// No current preference evidence is available.
    #[default]
    Unknown,
    /// Decorative motion is allowed.
    Standard,
    /// Decorative motion must be suppressed.
    Reduced,
}

/// Stable reason codes for reduced-motion predicates.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleMotionReasonCode {
    /// No preference evidence is available.
    Unknown,
    /// Preference evidence belongs to another profile generation.
    StaleGeneration,
    /// The preference does not match the requested motion variant.
    Mismatch,
}

impl StyleMotionReasonCode {
    /// Return the stable machine-readable code.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "motion-unknown",
            Self::StaleGeneration => "motion-stale-generation",
            Self::Mismatch => "motion-mismatch",
        }
    }
}

/// One generation-scoped reduced-motion observation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleMotionEvidence {
    preference: StyleMotionPreference,
    generation: u64,
}

impl StyleMotionEvidence {
    /// Construct a motion preference observation.
    #[must_use]
    pub const fn new(preference: StyleMotionPreference, generation: u64) -> Self {
        Self { preference, generation }
    }

    /// Construct unknown preference evidence.
    #[must_use]
    pub const fn unknown(generation: u64) -> Self {
        Self::new(StyleMotionPreference::Unknown, generation)
    }

    /// Return the motion preference this evidence records.
    #[must_use]
    pub const fn preference(self) -> StyleMotionPreference {
        self.preference
    }

    /// Return the profile generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return whether this observation belongs to `generation`.
    #[must_use]
    pub const fn is_current(self, generation: u64) -> bool {
        self.generation == generation
    }

    /// Return whether a motion kind is allowed for the current preference.
    #[must_use]
    pub const fn allows(self, kind: StyleMotionKind, expected_generation: u64) -> bool {
        if matches!(kind, StyleMotionKind::Functional) {
            return true;
        }
        if !self.is_current(expected_generation) {
            return false;
        }
        !matches!(
            (self.preference, kind),
            (StyleMotionPreference::Reduced, StyleMotionKind::Decorative)
                | (StyleMotionPreference::Unknown, _)
        )
    }

    pub(super) fn reason_for(
        self,
        prefix: &str,
        expected_generation: u64,
    ) -> Option<StyleMotionReasonCode> {
        if !self.is_current(expected_generation) {
            return Some(StyleMotionReasonCode::StaleGeneration);
        }
        let expected = match prefix {
            "motion-safe" => StyleMotionPreference::Standard,
            "motion-reduce" => StyleMotionPreference::Reduced,
            _ => return None,
        };
        if self.preference == StyleMotionPreference::Unknown {
            Some(StyleMotionReasonCode::Unknown)
        } else {
            (self.preference != expected).then_some(StyleMotionReasonCode::Mismatch)
        }
    }
}
