use std::fmt;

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

/// Classification for Kitty stacking admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyStackingErrorKind {
    /// More than [`crate::MAX_KITTY_STACKING_ENTRIES`] entries were supplied.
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
