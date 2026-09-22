use std::fmt;

use crate::{
    CropRect, KittyPlacementId, PlacementOffset, PlacementSize, TerminalImageResidency,
    TerminalImageResidencyError,
};

/// Maximum number of terminal placements retained by one ledger.
pub const MAX_TERMINAL_PLACEMENTS: usize = 65_536;
/// First placement identifier allocated by a default ledger.
pub const DEFAULT_TERMINAL_PLACEMENT_ID: u32 = 1;
/// Maximum Kitty placement identifier represented by this ledger.
pub const MAX_TERMINAL_PLACEMENT_ID: u32 = u32::MAX;

/// The bound that rejected a placement configuration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalPlacementLimit {
    /// Maximum active placement count.
    Placements,
    /// First allocatable placement id.
    FirstId,
    /// Last allocatable placement id.
    MaxId,
}

/// Bounds for one terminal placement ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalPlacementLimits {
    /// Maximum active placements.
    pub max_placements: usize,
    /// First placement id allocated by this ledger.
    pub first_id: u32,
    /// Last placement id allocated by this ledger.
    pub max_id: u32,
}

impl TerminalPlacementLimits {
    /// Construct limits with the default placement-id range.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] for an invalid bound.
    pub const fn new(max_placements: usize) -> Result<Self, TerminalPlacementError> {
        Self::with_bounds(max_placements, DEFAULT_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENT_ID)
    }

    /// Construct limits with an explicit inclusive placement-id range.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] when a bound is zero,
    /// outside the hard bound, or ordered incorrectly.
    pub const fn with_bounds(
        max_placements: usize,
        first_id: u32,
        max_id: u32,
    ) -> Result<Self, TerminalPlacementError> {
        let limits = Self { max_placements, first_id, max_id };
        match limits.validate() {
            Ok(()) => Ok(limits),
            Err(error) => Err(error),
        }
    }

    /// Validate these limits against the hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] for invalid values.
    pub const fn validate(self) -> Result<(), TerminalPlacementError> {
        if self.max_placements == 0 || self.max_placements > MAX_TERMINAL_PLACEMENTS {
            return Err(TerminalPlacementError::InvalidLimit {
                limit: TerminalPlacementLimit::Placements,
            });
        }
        if self.first_id == 0 {
            return Err(TerminalPlacementError::InvalidLimit {
                limit: TerminalPlacementLimit::FirstId,
            });
        }
        if self.max_id == 0 || self.max_id < self.first_id {
            return Err(TerminalPlacementError::InvalidLimit {
                limit: TerminalPlacementLimit::MaxId,
            });
        }
        Ok(())
    }
}

impl Default for TerminalPlacementLimits {
    fn default() -> Self {
        Self {
            max_placements: MAX_TERMINAL_PLACEMENTS,
            first_id: DEFAULT_TERMINAL_PLACEMENT_ID,
            max_id: MAX_TERMINAL_PLACEMENT_ID,
        }
    }
}

/// Cell-relative destination geometry retained for one placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalPlacementGeometry {
    /// Signed destination column origin.
    pub x: i32,
    /// Signed destination row origin.
    pub y: i32,
    /// Destination column count.
    pub columns: u32,
    /// Destination row count.
    pub rows: u32,
}

impl TerminalPlacementGeometry {
    /// Construct non-empty cell geometry.
    #[must_use]
    pub const fn new(x: i32, y: i32, columns: u32, rows: u32) -> Self {
        Self { x, y, columns, rows }
    }

    /// Construct geometry from the shared signed offset and cell-size types.
    #[must_use]
    pub const fn from_parts(position: PlacementOffset, size: PlacementSize) -> Self {
        Self::new(position.x, position.y, size.width, size.height)
    }

    /// Return the signed destination origin.
    #[must_use]
    pub const fn position(self) -> PlacementOffset {
        PlacementOffset::new(self.x, self.y)
    }

    /// Return the destination cell footprint.
    #[must_use]
    pub const fn size(self) -> PlacementSize {
        PlacementSize::new(self.columns, self.rows)
    }

    /// Return whether both destination extents are non-zero.
    #[must_use]
    pub const fn is_non_empty(self) -> bool {
        self.columns != 0 && self.rows != 0
    }

    /// Replace only the destination origin.
    #[must_use]
    pub const fn with_position(mut self, position: PlacementOffset) -> Self {
        self.x = position.x;
        self.y = position.y;
        self
    }
}

/// A complete placement description admitted by the ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalPlacementSpec {
    /// Image residency displayed by this placement.
    pub image: TerminalImageResidency,
    /// Destination cell geometry.
    pub geometry: TerminalPlacementGeometry,
    /// Optional source-pixel crop.
    pub crop: Option<CropRect>,
    /// Signed terminal z-index.
    pub z_index: i32,
}

impl TerminalPlacementSpec {
    /// Construct a placement with no crop and a neutral z-index.
    #[must_use]
    pub const fn new(image: TerminalImageResidency, geometry: TerminalPlacementGeometry) -> Self {
        Self { image, geometry, crop: None, z_index: 0 }
    }

    /// Set the optional source crop.
    #[must_use]
    pub const fn with_crop(mut self, crop: CropRect) -> Self {
        self.crop = Some(crop);
        self
    }

    /// Set the signed z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }
}

/// A retained placement update. `Some(None)` clears an optional crop.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TerminalPlacementUpdate {
    /// Replacement complete destination geometry.
    pub geometry: Option<TerminalPlacementGeometry>,
    /// Replacement destination origin, applied after `geometry`.
    pub position: Option<PlacementOffset>,
    /// Replacement source crop, or `Some(None)` to clear it.
    pub crop: Option<Option<CropRect>>,
    /// Replacement signed z-index.
    pub z_index: Option<i32>,
}

impl TerminalPlacementUpdate {
    /// Construct an empty update.
    #[must_use]
    pub const fn empty() -> Self {
        Self { geometry: None, position: None, crop: None, z_index: None }
    }

    /// Construct a movement-only update.
    #[must_use]
    pub const fn move_to(position: PlacementOffset) -> Self {
        Self { position: Some(position), ..Self::empty() }
    }

    /// Set a complete geometry replacement.
    #[must_use]
    pub const fn with_geometry(mut self, geometry: TerminalPlacementGeometry) -> Self {
        self.geometry = Some(geometry);
        self
    }

    /// Set a destination-origin replacement.
    #[must_use]
    pub const fn with_position(mut self, position: PlacementOffset) -> Self {
        self.position = Some(position);
        self
    }

    /// Set a source crop replacement.
    #[must_use]
    pub const fn with_crop(mut self, crop: CropRect) -> Self {
        self.crop = Some(Some(crop));
        self
    }

    /// Clear the current source crop.
    #[must_use]
    pub const fn without_crop(mut self) -> Self {
        self.crop = Some(None);
        self
    }

    /// Set a signed z-index replacement.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = Some(z_index);
        self
    }
}

/// A stable placement identity and its current terminal state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalPlacement {
    pub(super) id: KittyPlacementId,
    pub(super) image: TerminalImageResidency,
    pub(super) geometry: TerminalPlacementGeometry,
    pub(super) crop: Option<CropRect>,
    pub(super) z_index: i32,
    pub(super) session_generation: u64,
}

impl TerminalPlacement {
    /// Return the stable Kitty placement id.
    #[must_use]
    pub const fn id(self) -> KittyPlacementId {
        self.id
    }

    /// Return the image residency displayed by this placement.
    #[must_use]
    pub const fn image(self) -> TerminalImageResidency {
        self.image
    }

    /// Return the terminal image id used by this placement.
    #[must_use]
    pub const fn image_id(self) -> crate::KittyImageId {
        self.image.image_id()
    }

    /// Return the destination geometry.
    #[must_use]
    pub const fn geometry(self) -> TerminalPlacementGeometry {
        self.geometry
    }

    /// Return the signed destination origin.
    #[must_use]
    pub const fn position(self) -> PlacementOffset {
        self.geometry.position()
    }

    /// Return the optional source crop.
    #[must_use]
    pub const fn crop(self) -> Option<CropRect> {
        self.crop
    }

    /// Return the signed z-index.
    #[must_use]
    pub const fn z_index(self) -> i32 {
        self.z_index
    }

    /// Return the terminal session generation that allocated this placement.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.session_generation
    }

    /// Return the application resource key displayed by this placement.
    #[must_use]
    pub const fn resource(self) -> crate::GraphicsResourceKey {
        self.image.resource()
    }
}

/// Snapshot of bounded placement accounting.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TerminalPlacementLedgerStats {
    /// Number of active placements.
    pub placements: usize,
}

/// Stable classification for placement failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalPlacementErrorKind {
    /// A configured bound is invalid.
    InvalidLimit,
    /// No placement identifier remains in the configured namespace.
    IdExhausted,
    /// The active placement bound would be exceeded.
    PlacementLimitExceeded,
    /// The requested placement is not retained.
    Missing,
    /// The supplied terminal session generation is stale.
    StaleSession,
    /// A placement token does not match the retained identity.
    IdentityCollision,
    /// The image residency lookup failed.
    ImageResidency,
    /// The image residency is known to be lost.
    ImageLost,
    /// Placement geometry is empty.
    InvalidGeometry,
    /// The crop is empty, overflows, or exceeds the image dimensions.
    InvalidCrop,
    /// A reset attempted to reuse or roll back a session generation.
    SessionGenerationRollback,
}

/// Error returned by bounded terminal placement operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalPlacementError {
    /// A configured bound is invalid.
    InvalidLimit {
        /// Bound that failed validation.
        limit: TerminalPlacementLimit,
    },
    /// The finite placement-id namespace is exhausted.
    IdExhausted,
    /// The active placement bound would be exceeded.
    PlacementLimitExceeded {
        /// Projected active placement count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// No placement exists for this id.
    Missing {
        /// Requested placement id.
        placement_id: KittyPlacementId,
    },
    /// A token belongs to an earlier or later terminal session.
    StaleSession {
        /// Current terminal session generation.
        expected: u64,
        /// Supplied token generation.
        actual: u64,
    },
    /// A token id does not match the retained placement's image identity.
    IdentityCollision {
        /// Colliding placement id.
        placement_id: KittyPlacementId,
    },
    /// The live image residency rejected the supplied image token.
    ImageResidency(TerminalImageResidencyError),
    /// The live image residency is known to be lost.
    ImageLost {
        /// Lost image id.
        image_id: crate::KittyImageId,
    },
    /// Placement geometry has a zero extent.
    InvalidGeometry,
    /// Placement crop is invalid for its source image.
    InvalidCrop,
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback {
        /// Current terminal session generation.
        current: u64,
        /// Requested reset generation.
        requested: u64,
    },
}

impl TerminalPlacementError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> TerminalPlacementErrorKind {
        match self {
            Self::InvalidLimit { .. } => TerminalPlacementErrorKind::InvalidLimit,
            Self::IdExhausted => TerminalPlacementErrorKind::IdExhausted,
            Self::PlacementLimitExceeded { .. } => {
                TerminalPlacementErrorKind::PlacementLimitExceeded
            }
            Self::Missing { .. } => TerminalPlacementErrorKind::Missing,
            Self::StaleSession { .. } => TerminalPlacementErrorKind::StaleSession,
            Self::IdentityCollision { .. } => TerminalPlacementErrorKind::IdentityCollision,
            Self::ImageResidency(_) => TerminalPlacementErrorKind::ImageResidency,
            Self::ImageLost { .. } => TerminalPlacementErrorKind::ImageLost,
            Self::InvalidGeometry => TerminalPlacementErrorKind::InvalidGeometry,
            Self::InvalidCrop => TerminalPlacementErrorKind::InvalidCrop,
            Self::SessionGenerationRollback { .. } => {
                TerminalPlacementErrorKind::SessionGenerationRollback
            }
        }
    }
}

impl fmt::Display for TerminalPlacementError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid terminal placement {limit:?} limit")
            }
            Self::IdExhausted => {
                formatter.write_str("terminal placement id namespace is exhausted")
            }
            Self::PlacementLimitExceeded { actual, maximum } => {
                write!(formatter, "terminal placements {actual} exceed maximum {maximum}")
            }
            Self::Missing { placement_id } => {
                write!(formatter, "terminal placement {placement_id:?} is missing")
            }
            Self::StaleSession { expected, actual } => write!(
                formatter,
                "terminal placement session generation {actual} is stale; expected {expected}"
            ),
            Self::IdentityCollision { placement_id } => {
                write!(formatter, "terminal placement {placement_id:?} collides")
            }
            Self::ImageResidency(error) => error.fmt(formatter),
            Self::ImageLost { image_id } => {
                write!(formatter, "terminal image {image_id:?} is lost")
            }
            Self::InvalidGeometry => formatter.write_str("terminal placement geometry is empty"),
            Self::InvalidCrop => formatter.write_str("terminal placement crop is invalid"),
            Self::SessionGenerationRollback { current, requested } => write!(
                formatter,
                "terminal placement reset generation {requested} must be greater than current {current}"
            ),
        }
    }
}

impl std::error::Error for TerminalPlacementError {}
