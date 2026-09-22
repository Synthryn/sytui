use std::fmt;

use crate::{GraphicsEncoding, GraphicsResourceId, KittyImageId};

use super::{
    ids::{
        DEFAULT_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_RESIDENCIES,
        TerminalImageResidencyKey,
    },
    model::TerminalImageResidencyState,
};

/// The bound that rejected a residency configuration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalImageResidencyLimit {
    /// Maximum active residency count.
    Residencies,
    /// First allocatable image id.
    FirstId,
    /// Last allocatable image id.
    MaxId,
}

/// Bounds for one terminal image residency ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalImageResidencyLimits {
    /// Maximum active app-resource/format residencies.
    pub max_residencies: usize,
    /// First image id allocated by this ledger.
    pub first_id: u32,
    /// Last image id allocated by this ledger.
    pub max_id: u32,
}

impl TerminalImageResidencyLimits {
    /// Construct limits with the default image-id range.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] for a zero or
    /// overlarge residency bound.
    pub const fn new(max_residencies: usize) -> Result<Self, TerminalImageResidencyError> {
        Self::with_bounds(max_residencies, DEFAULT_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_ID)
    }

    /// Construct limits with an explicit inclusive image-id range.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] when a bound is
    /// zero, outside the hard bound, or ordered incorrectly.
    pub const fn with_bounds(
        max_residencies: usize,
        first_id: u32,
        max_id: u32,
    ) -> Result<Self, TerminalImageResidencyError> {
        let limits = Self { max_residencies, first_id, max_id };
        match limits.validate() {
            Ok(()) => Ok(limits),
            Err(error) => Err(error),
        }
    }

    /// Validate these limits against the hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] for invalid
    /// values.
    pub const fn validate(self) -> Result<(), TerminalImageResidencyError> {
        if self.max_residencies == 0 || self.max_residencies > MAX_TERMINAL_IMAGE_RESIDENCIES {
            return Err(TerminalImageResidencyError::InvalidLimit {
                limit: TerminalImageResidencyLimit::Residencies,
            });
        }
        if self.first_id == 0 {
            return Err(TerminalImageResidencyError::InvalidLimit {
                limit: TerminalImageResidencyLimit::FirstId,
            });
        }
        if self.max_id == 0 || self.max_id < self.first_id {
            return Err(TerminalImageResidencyError::InvalidLimit {
                limit: TerminalImageResidencyLimit::MaxId,
            });
        }
        Ok(())
    }
}

impl Default for TerminalImageResidencyLimits {
    fn default() -> Self {
        Self {
            max_residencies: MAX_TERMINAL_IMAGE_RESIDENCIES,
            first_id: DEFAULT_TERMINAL_IMAGE_ID,
            max_id: MAX_TERMINAL_IMAGE_ID,
        }
    }
}

/// A stable classification for residency failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalImageResidencyErrorKind {
    /// A configured bound is invalid.
    InvalidLimit,
    /// No image identifier remains in the configured namespace.
    IdExhausted,
    /// The active residency bound would be exceeded.
    ResidencyLimitExceeded,
    /// The requested residency is not retained.
    Missing,
    /// The supplied application resource generation is stale.
    StaleGeneration,
    /// The supplied terminal session generation is stale.
    StaleSession,
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback,
    /// An identifier does not match the retained residency.
    IdentityCollision,
    /// A requested state transition is not valid.
    InvalidTransition,
    /// The requested graphics encoding has no Kitty format.
    UnsupportedFormat,
}

/// Error returned by bounded terminal image residency operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalImageResidencyError {
    /// A configured bound is invalid.
    InvalidLimit {
        /// Bound that failed validation.
        limit: TerminalImageResidencyLimit,
    },
    /// The finite image-id namespace is exhausted.
    IdExhausted,
    /// The active residency bound would be exceeded.
    ResidencyLimitExceeded {
        /// Projected active residency count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// No residency exists for this key.
    Missing {
        /// Requested residency key.
        key: TerminalImageResidencyKey,
    },
    /// No residency currently owns this terminal image id.
    MissingId {
        /// Requested terminal image id.
        image_id: KittyImageId,
    },
    /// The application resource generation is not current.
    StaleGeneration {
        /// Stable application identity.
        id: GraphicsResourceId,
        /// Current generation retained by the ledger.
        expected: u64,
        /// Supplied generation.
        actual: u64,
    },
    /// The token belongs to an earlier or later terminal session.
    StaleSession {
        /// Current terminal session generation.
        expected: u64,
        /// Supplied token generation.
        actual: u64,
    },
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback {
        /// Current terminal session generation.
        current: u64,
        /// Requested reset generation.
        requested: u64,
    },
    /// A token id does not match the current key's terminal id.
    IdentityCollision {
        /// Stable application identity involved in the collision.
        id: GraphicsResourceId,
    },
    /// A newly allocated id is already owned by another residency.
    IdCollision {
        /// Colliding terminal image id.
        image_id: KittyImageId,
    },
    /// A state transition is not valid for the current state.
    InvalidTransition {
        /// Current state.
        from: TerminalImageResidencyState,
        /// Requested state.
        to: TerminalImageResidencyState,
    },
    /// A graphics encoding cannot be represented by Kitty.
    UnsupportedFormat {
        /// Encoding that was requested.
        encoding: GraphicsEncoding,
    },
}

impl TerminalImageResidencyError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> TerminalImageResidencyErrorKind {
        match self {
            Self::InvalidLimit { .. } => TerminalImageResidencyErrorKind::InvalidLimit,
            Self::IdExhausted => TerminalImageResidencyErrorKind::IdExhausted,
            Self::ResidencyLimitExceeded { .. } => {
                TerminalImageResidencyErrorKind::ResidencyLimitExceeded
            }
            Self::Missing { .. } | Self::MissingId { .. } => {
                TerminalImageResidencyErrorKind::Missing
            }
            Self::StaleGeneration { .. } => TerminalImageResidencyErrorKind::StaleGeneration,
            Self::StaleSession { .. } => TerminalImageResidencyErrorKind::StaleSession,
            Self::SessionGenerationRollback { .. } => {
                TerminalImageResidencyErrorKind::SessionGenerationRollback
            }
            Self::IdentityCollision { .. } | Self::IdCollision { .. } => {
                TerminalImageResidencyErrorKind::IdentityCollision
            }
            Self::InvalidTransition { .. } => TerminalImageResidencyErrorKind::InvalidTransition,
            Self::UnsupportedFormat { .. } => TerminalImageResidencyErrorKind::UnsupportedFormat,
        }
    }
}

impl fmt::Display for TerminalImageResidencyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid terminal image residency {limit:?} limit")
            }
            Self::IdExhausted => formatter.write_str("terminal image id namespace is exhausted"),
            Self::ResidencyLimitExceeded { actual, maximum } => {
                write!(formatter, "terminal image residencies {actual} exceed maximum {maximum}")
            }
            Self::Missing { key } => {
                write!(formatter, "terminal image residency {key:?} is missing")
            }
            Self::MissingId { image_id } => {
                write!(formatter, "terminal image id {image_id:?} is missing")
            }
            Self::StaleGeneration { id, expected, actual } => write!(
                formatter,
                "terminal image resource {id:?} generation {actual} is stale; expected {expected}"
            ),
            Self::StaleSession { expected, actual } => write!(
                formatter,
                "terminal image session generation {actual} is stale; expected {expected}"
            ),
            Self::SessionGenerationRollback { current, requested } => write!(
                formatter,
                "terminal image reset generation {requested} must be greater than current {current}"
            ),
            Self::IdentityCollision { id } => {
                write!(formatter, "terminal image identity for resource {id:?} collides")
            }
            Self::IdCollision { image_id } => {
                write!(formatter, "terminal image id {image_id:?} collides")
            }
            Self::InvalidTransition { from, to } => {
                write!(formatter, "terminal image residency cannot transition {from} -> {to}")
            }
            Self::UnsupportedFormat { encoding } => {
                write!(formatter, "graphics encoding {encoding:?} has no Kitty format")
            }
        }
    }
}

impl std::error::Error for TerminalImageResidencyError {}
