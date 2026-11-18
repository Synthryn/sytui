use std::fmt;

use sytui_engine::MotionInterpolationError;

use crate::clock::DeadlineError;

/// Errors returned by the native transition owner.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum MotionOwnerError {
    /// The owner has been closed.
    Closed,
    /// The transition identity is already retained.
    Duplicate,
    /// The owner has reached its bounded timeline capacity.
    Capacity,
    /// The transition request is empty or outside its bounds.
    InvalidRequest,
    /// The transition or session handle is stale.
    StaleHandle,
    /// The requested frame is no longer the owning in-flight frame.
    StaleFrame,
    /// The owner could not represent a new issue generation.
    GenerationOverflow,
    /// The owner could not represent a new session epoch.
    SessionEpochOverflow,
    /// A deadline queue operation failed.
    Deadline(DeadlineError),
    /// Engine sampling rejected a typed value or timing contract.
    Sampling(MotionInterpolationError),
}

impl fmt::Display for MotionOwnerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => f.write_str("native motion owner is closed"),
            Self::Duplicate => f.write_str("motion identity is already active"),
            Self::Capacity => f.write_str("motion owner capacity is exhausted"),
            Self::InvalidRequest => f.write_str("motion request is invalid"),
            Self::StaleHandle => f.write_str("motion handle is stale"),
            Self::StaleFrame => f.write_str("motion frame is stale"),
            Self::GenerationOverflow => f.write_str("motion generation overflowed"),
            Self::SessionEpochOverflow => f.write_str("motion session epoch overflowed"),
            Self::Deadline(error) => error.fmt(f),
            Self::Sampling(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for MotionOwnerError {}

impl From<DeadlineError> for MotionOwnerError {
    fn from(error: DeadlineError) -> Self {
        Self::Deadline(error)
    }
}

impl From<MotionInterpolationError> for MotionOwnerError {
    fn from(error: MotionInterpolationError) -> Self {
        Self::Sampling(error)
    }
}
