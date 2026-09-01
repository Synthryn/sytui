//! Bounded Kitty placement identities over terminal image residencies.
//!
//! Placements are terminal-session objects, not application resources.  The
//! ledger therefore stores only a copyable residency token and the small
//! amount of geometry needed by a later Kitty lowering pass.  Several
//! placements may point at one image without affecting the image residency's
//! lifetime.

use std::{collections::BTreeMap, fmt};

use crate::{
    CropRect, KittyPlacementId, PlacementOffset, PlacementSize, TerminalImageResidency,
    TerminalImageResidencyState,
};

/// Maximum number of terminal placements retained by one ledger.
pub const MAX_TERMINAL_PLACEMENTS: usize = 65_536;
/// First placement identifier allocated by a default ledger.
pub const DEFAULT_TERMINAL_PLACEMENT_ID: u32 = 1;
/// Maximum Kitty placement identifier represented by this ledger.
pub const MAX_TERMINAL_PLACEMENT_ID: u32 = u32::MAX;

/// Compatibility spelling for the terminal placement bound.
pub const MAX_PLACEMENTS: usize = MAX_TERMINAL_PLACEMENTS;
/// Compatibility spelling for the terminal placement count bound.
pub const MAX_TERMINAL_PLACEMENT_COUNT: usize = MAX_TERMINAL_PLACEMENTS;
/// Compatibility spelling for the first terminal placement id.
pub const DEFAULT_PLACEMENT_ID: u32 = DEFAULT_TERMINAL_PLACEMENT_ID;
/// Compatibility spelling for the maximum terminal placement id.
pub const MAX_PLACEMENT_ID: u32 = MAX_TERMINAL_PLACEMENT_ID;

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

    /// Replace only the destination cell footprint.
    #[must_use]
    pub const fn with_size(mut self, size: PlacementSize) -> Self {
        self.columns = size.width;
        self.rows = size.height;
        self
    }
}

/// Compatibility spelling for placement cell geometry.
pub type KittyPlacementGeometry = TerminalPlacementGeometry;
/// Compatibility spelling for a placement rectangle.
pub type TerminalPlacementRect = TerminalPlacementGeometry;
/// Compatibility spelling for Kitty placement rectangles.
pub type KittyPlacementRect = TerminalPlacementGeometry;
/// Compatibility spelling for placement source crops.
pub type TerminalPlacementCrop = CropRect;
/// Compatibility spelling for Kitty placement source crops.
pub type KittyPlacementCrop = CropRect;
/// Compatibility spelling for placement ids.
pub type TerminalPlacementId = KittyPlacementId;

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
    /// Replacement image residency, when the placement changes images.
    pub image: Option<TerminalImageResidency>,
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
        Self { image: None, geometry: None, position: None, crop: None, z_index: None }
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

    /// Set an image residency replacement.
    #[must_use]
    pub const fn with_image(mut self, image: TerminalImageResidency) -> Self {
        self.image = Some(image);
        self
    }

    /// Compatibility spelling for [`Self::with_image`].
    #[must_use]
    pub const fn with_residency(self, image: TerminalImageResidency) -> Self {
        self.with_image(image)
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
    id: KittyPlacementId,
    image: TerminalImageResidency,
    geometry: TerminalPlacementGeometry,
    crop: Option<CropRect>,
    z_index: i32,
    session_generation: u64,
}

impl TerminalPlacement {
    /// Return the stable Kitty placement id.
    #[must_use]
    pub const fn id(self) -> KittyPlacementId {
        self.id
    }

    /// Compatibility spelling for [`Self::id`].
    #[must_use]
    pub const fn placement_id(self) -> KittyPlacementId {
        self.id()
    }

    /// Return the image residency displayed by this placement.
    #[must_use]
    pub const fn image(self) -> TerminalImageResidency {
        self.image
    }

    /// Compatibility spelling for [`Self::image`].
    #[must_use]
    pub const fn residency(self) -> TerminalImageResidency {
        self.image()
    }

    /// Return the terminal image id used by this placement.
    #[must_use]
    pub const fn image_id(self) -> crate::KittyImageId {
        self.image.image_id()
    }

    /// Compatibility spelling for [`Self::image`].
    #[must_use]
    pub const fn asset(self) -> TerminalImageResidency {
        self.image()
    }

    /// Return the destination geometry.
    #[must_use]
    pub const fn geometry(self) -> TerminalPlacementGeometry {
        self.geometry
    }

    /// Compatibility spelling for [`Self::geometry`].
    #[must_use]
    pub const fn rect(self) -> TerminalPlacementGeometry {
        self.geometry()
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

    /// Compatibility spelling for [`Self::crop`].
    #[must_use]
    pub const fn source_crop(self) -> Option<CropRect> {
        self.crop()
    }

    /// Return the signed z-index.
    #[must_use]
    pub const fn z_index(self) -> i32 {
        self.z_index
    }

    /// Compatibility spelling for [`Self::z_index`].
    #[must_use]
    pub const fn z(self) -> i32 {
        self.z_index()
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
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback,
    /// A placement token does not match the retained identity.
    IdentityCollision,
    /// Placement geometry is empty.
    InvalidGeometry,
    /// The crop is empty, overflows, or exceeds the image dimensions.
    InvalidCrop,
    /// The image residency is known to be lost.
    ImageLost,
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
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback {
        /// Current terminal session generation.
        current: u64,
        /// Requested reset generation.
        requested: u64,
    },
    /// A token id does not match the current placement's image identity.
    IdentityCollision {
        /// Colliding placement id.
        placement_id: KittyPlacementId,
    },
    /// Placement geometry has a zero extent.
    InvalidGeometry,
    /// Placement crop is invalid for its source image.
    InvalidCrop,
    /// The image residency is known to be lost.
    ImageLost {
        /// Lost image id.
        image_id: crate::KittyImageId,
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
            Self::SessionGenerationRollback { .. } => {
                TerminalPlacementErrorKind::SessionGenerationRollback
            }
            Self::IdentityCollision { .. } => TerminalPlacementErrorKind::IdentityCollision,
            Self::InvalidGeometry => TerminalPlacementErrorKind::InvalidGeometry,
            Self::InvalidCrop => TerminalPlacementErrorKind::InvalidCrop,
            Self::ImageLost { .. } => TerminalPlacementErrorKind::ImageLost,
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
            Self::SessionGenerationRollback { current, requested } => write!(
                formatter,
                "terminal placement reset generation {requested} must be greater than current {current}"
            ),
            Self::IdentityCollision { placement_id } => {
                write!(formatter, "terminal placement {placement_id:?} collides")
            }
            Self::InvalidGeometry => formatter.write_str("terminal placement geometry is empty"),
            Self::InvalidCrop => formatter.write_str("terminal placement crop is invalid"),
            Self::ImageLost { image_id } => {
                write!(formatter, "terminal image {image_id:?} is lost")
            }
        }
    }
}

impl std::error::Error for TerminalPlacementError {}

#[derive(Clone, Copy, Debug)]
struct PlacementEntry {
    image: TerminalImageResidency,
    geometry: TerminalPlacementGeometry,
    crop: Option<CropRect>,
    z_index: i32,
}

/// Bounded terminal-side placement identities for one Kitty session.
pub struct TerminalPlacementLedger {
    limits: TerminalPlacementLimits,
    entries: BTreeMap<KittyPlacementId, PlacementEntry>,
    session_generation: u64,
    next_id: u32,
    id_exhausted: bool,
}

/// Compatibility spelling for the terminal graphics placement ledger.
pub type GraphicsPlacementLedger = TerminalPlacementLedger;
/// Compatibility spelling for a retained graphics placement.
pub type GraphicsTerminalPlacement = TerminalPlacement;

impl Default for TerminalPlacementLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalPlacementLedger {
    /// Construct an empty ledger with default hard bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits_and_session(TerminalPlacementLimits::default(), 0)
    }

    /// Construct an empty ledger for an explicit terminal session generation.
    #[must_use]
    pub fn for_session(session_generation: u64) -> Self {
        Self::with_limits_and_session(TerminalPlacementLimits::default(), session_generation)
    }

    /// Construct an empty ledger with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits(limits: TerminalPlacementLimits) -> Result<Self, TerminalPlacementError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, 0))
    }

    /// Construct an empty ledger with explicit bounds and session generation.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits_for_session(
        limits: TerminalPlacementLimits,
        session_generation: u64,
    ) -> Result<Self, TerminalPlacementError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, session_generation))
    }

    fn with_limits_and_session(limits: TerminalPlacementLimits, session_generation: u64) -> Self {
        Self {
            limits,
            entries: BTreeMap::new(),
            session_generation,
            next_id: limits.first_id,
            id_exhausted: false,
        }
    }

    /// Return the configured placement and id bounds.
    #[must_use]
    pub const fn limits(&self) -> TerminalPlacementLimits {
        self.limits
    }

    /// Return the current terminal session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Create one placement with no crop and a neutral z-index.
    ///
    /// The supplied image residency is retained by value only; this operation
    /// never owns or deletes the application image bytes.
    ///
    /// # Errors
    ///
    /// Returns an error for a stale/lost image, invalid geometry, exhausted
    /// ids, or a full placement ledger.
    pub fn create(
        &mut self,
        image: TerminalImageResidency,
        geometry: TerminalPlacementGeometry,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.create_spec(TerminalPlacementSpec::new(image, geometry))
    }

    /// Create one placement from complete geometry, crop, and z-index state.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::create`].
    pub fn create_spec(
        &mut self,
        spec: TerminalPlacementSpec,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.validate_image(spec.image)?;
        validate_geometry(spec.geometry)?;
        validate_crop(spec.image, spec.crop)?;
        if self.entries.len() >= self.limits.max_placements {
            return Err(TerminalPlacementError::PlacementLimitExceeded {
                actual: self.entries.len().saturating_add(1),
                maximum: self.limits.max_placements,
            });
        }

        // Admission checks happen before id allocation, so a rejected create
        // cannot consume an id or mutate an existing placement.
        let id = self.allocate_id()?;
        let entry = PlacementEntry {
            image: spec.image,
            geometry: spec.geometry,
            crop: spec.crop,
            z_index: spec.z_index,
        };
        self.entries.insert(id, entry);
        Ok(self.snapshot(id, entry))
    }

    /// Create one placement with an explicit crop and z-index.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::create`].
    pub fn create_with_state(
        &mut self,
        image: TerminalImageResidency,
        geometry: TerminalPlacementGeometry,
        crop: Option<CropRect>,
        z_index: i32,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.create_spec(TerminalPlacementSpec { image, geometry, crop, z_index })
    }

    /// Compatibility spelling for [`Self::create`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::create`].
    pub fn insert(
        &mut self,
        image: TerminalImageResidency,
        geometry: TerminalPlacementGeometry,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.create(image, geometry)
    }

    /// Compatibility spelling for [`Self::create`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::create`].
    pub fn insert_placement(
        &mut self,
        image: TerminalImageResidency,
        geometry: TerminalPlacementGeometry,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.create(image, geometry)
    }

    /// Update one placement while preserving its stable placement id.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, missing, identity, image, geometry, or crop
    /// error when the token or update is not current and valid.
    pub fn update(
        &mut self,
        token: TerminalPlacement,
        update: TerminalPlacementUpdate,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.check_token(token)?;
        let current = self
            .entries
            .get(&token.id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        let image = update.image.unwrap_or(current.image);
        self.validate_image(image)?;
        let mut geometry = update.geometry.unwrap_or(current.geometry);
        if let Some(position) = update.position {
            geometry = geometry.with_position(position);
        }
        validate_geometry(geometry)?;
        let crop = update.crop.unwrap_or(current.crop);
        validate_crop(image, crop)?;
        let entry = PlacementEntry {
            image,
            geometry,
            crop,
            z_index: update.z_index.unwrap_or(current.z_index),
        };
        self.entries.insert(token.id, entry);
        Ok(self.snapshot(token.id, entry))
    }

    /// Update a current placement by id.
    ///
    /// This convenience form is for callers that already obtained the id
    /// from the current ledger. Use [`Self::update`] for stale-token fencing.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update`].
    pub fn update_id(
        &mut self,
        placement_id: KittyPlacementId,
        update: TerminalPlacementUpdate,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        let token = self.lookup(placement_id)?;
        self.update(token, update)
    }

    /// Compatibility spelling for [`Self::update`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update`].
    pub fn update_placement(
        &mut self,
        token: TerminalPlacement,
        update: TerminalPlacementUpdate,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.update(token, update)
    }

    /// Move one placement without changing its size, crop, image, or z-index.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update`].
    pub fn move_placement(
        &mut self,
        token: TerminalPlacement,
        position: PlacementOffset,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.update(token, TerminalPlacementUpdate::move_to(position))
    }

    /// Compatibility spelling for [`Self::move_placement`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::move_placement`].
    pub fn move_to(
        &mut self,
        token: TerminalPlacement,
        position: PlacementOffset,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.move_placement(token, position)
    }

    /// Move a current placement by id.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::move_placement`].
    pub fn move_placement_id(
        &mut self,
        placement_id: KittyPlacementId,
        position: PlacementOffset,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        let token = self.lookup(placement_id)?;
        self.move_placement(token, position)
    }

    /// Delete one placement without affecting its image residency.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, missing, or identity error when `token` is no
    /// longer current.
    pub fn delete(
        &mut self,
        token: TerminalPlacement,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.check_token(token)?;
        let entry = self
            .entries
            .remove(&token.id)
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        Ok(self.snapshot(token.id, entry))
    }

    /// Delete a current placement by id.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete`].
    pub fn delete_id(
        &mut self,
        placement_id: KittyPlacementId,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        let token = self.lookup(placement_id)?;
        self.delete(token)
    }

    /// Compatibility spelling for [`Self::delete`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete`].
    pub fn delete_placement(
        &mut self,
        token: TerminalPlacement,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.delete(token)
    }

    /// Compatibility spelling for [`Self::delete`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete`].
    pub fn remove(
        &mut self,
        token: TerminalPlacement,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.delete(token)
    }

    /// Compatibility spelling for [`Self::delete`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete`].
    pub fn remove_placement(
        &mut self,
        token: TerminalPlacement,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.delete(token)
    }

    /// Return a current placement by its Kitty id.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::Missing`] when no placement owns the
    /// supplied id.
    pub fn lookup(
        &self,
        placement_id: KittyPlacementId,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        let entry = self
            .entries
            .get(&placement_id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id })?;
        Ok(self.snapshot(placement_id, entry))
    }

    /// Compatibility spelling for [`Self::lookup`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::lookup`].
    pub fn lookup_id(
        &self,
        placement_id: KittyPlacementId,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.lookup(placement_id)
    }

    /// Return whether a placement id is currently retained.
    #[must_use]
    pub fn contains(&self, placement_id: KittyPlacementId) -> bool {
        self.entries.contains_key(&placement_id)
    }

    /// Iterate current placements in stable Kitty-id order.
    pub fn placements(&self) -> impl Iterator<Item = TerminalPlacement> + '_ {
        self.entries.iter().map(move |(id, entry)| self.snapshot(*id, *entry))
    }

    /// Return bounded placement accounting.
    #[must_use]
    pub fn stats(&self) -> TerminalPlacementLedgerStats {
        TerminalPlacementLedgerStats { placements: self.entries.len() }
    }

    /// Return the number of current placements.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no current placements exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Reset terminal placements and advance the session generation.
    pub fn reset(&mut self) {
        self.entries.clear();
        if let Some(next_generation) = self.session_generation.checked_add(1) {
            self.session_generation = next_generation;
            self.next_id = self.limits.first_id;
            self.id_exhausted = false;
        }
    }

    /// Reset placements for an explicitly supplied, strictly newer session.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::StaleSession`] when the requested
    /// generation is not newer than the current one.
    pub fn reset_for(&mut self, session_generation: u64) -> Result<(), TerminalPlacementError> {
        if session_generation <= self.session_generation {
            return Err(TerminalPlacementError::SessionGenerationRollback {
                current: self.session_generation,
                requested: session_generation,
            });
        }
        self.entries.clear();
        self.session_generation = session_generation;
        self.next_id = self.limits.first_id;
        self.id_exhausted = false;
        Ok(())
    }

    /// Compatibility spelling for [`Self::reset`].
    pub fn clear(&mut self) {
        self.reset();
    }

    fn snapshot(&self, id: KittyPlacementId, entry: PlacementEntry) -> TerminalPlacement {
        TerminalPlacement {
            id,
            image: entry.image,
            geometry: entry.geometry,
            crop: entry.crop,
            z_index: entry.z_index,
            session_generation: self.session_generation,
        }
    }

    fn check_token(&self, token: TerminalPlacement) -> Result<(), TerminalPlacementError> {
        if token.session_generation != self.session_generation {
            return Err(TerminalPlacementError::StaleSession {
                expected: self.session_generation,
                actual: token.session_generation,
            });
        }
        let current = self
            .entries
            .get(&token.id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        if current.image.key() != token.image.key()
            || current.image.image_id() != token.image.image_id()
        {
            return Err(TerminalPlacementError::IdentityCollision { placement_id: token.id });
        }
        Ok(())
    }

    fn validate_image(&self, image: TerminalImageResidency) -> Result<(), TerminalPlacementError> {
        if image.session_generation() != self.session_generation {
            return Err(TerminalPlacementError::StaleSession {
                expected: self.session_generation,
                actual: image.session_generation(),
            });
        }
        if image.state() == TerminalImageResidencyState::Lost {
            return Err(TerminalPlacementError::ImageLost { image_id: image.image_id() });
        }
        Ok(())
    }

    fn allocate_id(&mut self) -> Result<KittyPlacementId, TerminalPlacementError> {
        if self.id_exhausted {
            return Err(TerminalPlacementError::IdExhausted);
        }
        let id = KittyPlacementId::new(self.next_id).map_err(|_| {
            self.id_exhausted = true;
            TerminalPlacementError::IdExhausted
        })?;
        if self.entries.contains_key(&id) {
            return Err(TerminalPlacementError::IdentityCollision { placement_id: id });
        }
        if self.next_id == self.limits.max_id {
            self.id_exhausted = true;
        } else {
            self.next_id += 1;
        }
        Ok(id)
    }
}

fn validate_geometry(geometry: TerminalPlacementGeometry) -> Result<(), TerminalPlacementError> {
    if geometry.is_non_empty() { Ok(()) } else { Err(TerminalPlacementError::InvalidGeometry) }
}

fn validate_crop(
    image: TerminalImageResidency,
    crop: Option<CropRect>,
) -> Result<(), TerminalPlacementError> {
    let Some(crop) = crop else {
        return Ok(());
    };
    let dimensions = image.dimensions();
    let Some(right) = crop.x.checked_add(crop.width) else {
        return Err(TerminalPlacementError::InvalidCrop);
    };
    let Some(bottom) = crop.y.checked_add(crop.height) else {
        return Err(TerminalPlacementError::InvalidCrop);
    };
    if crop.width == 0 || crop.height == 0 || right > dimensions.width || bottom > dimensions.height
    {
        return Err(TerminalPlacementError::InvalidCrop);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind,
    };
    use crate::{GraphicsResourceLedger, TerminalImageResidencyLedger};

    fn image() -> TerminalImageResidency {
        image_for_session(0)
    }

    fn image_for_session(session_generation: u64) -> TerminalImageResidency {
        let mut resources = GraphicsResourceLedger::new();
        let bytes = [1_u8; 256];
        let key = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                8,
                8,
                &bytes,
            ))
            .unwrap_or_else(|_| panic!("resource"));
        TerminalImageResidencyLedger::for_session(session_generation)
            .upload(key, crate::KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("image"))
    }

    #[test]
    fn create_update_move_and_delete_preserve_identity() {
        let image = image();
        let mut ledger = TerminalPlacementLedger::new();
        let created = ledger
            .create_spec(
                TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(1, -2, 3, 4))
                    .with_crop(CropRect::new(1, 2, 4, 5))
                    .with_z_index(-7),
            )
            .unwrap_or_else(|_| panic!("placement"));
        let updated = ledger
            .update(
                created,
                TerminalPlacementUpdate::empty()
                    .with_position(PlacementOffset::new(5, 6))
                    .with_z_index(9),
            )
            .unwrap_or_else(|_| panic!("update"));
        assert_eq!(updated.id(), created.id());
        assert_eq!(updated.position(), PlacementOffset::new(5, 6));
        assert_eq!(updated.z_index(), 9);
        let moved = ledger
            .move_placement(updated, PlacementOffset::new(-3, 4))
            .unwrap_or_else(|_| panic!("move"));
        assert_eq!(moved.id(), created.id());
        assert_eq!(moved.geometry().size(), PlacementSize::new(3, 4));
        assert_eq!(ledger.delete(moved), Ok(moved));
        assert!(ledger.is_empty());
    }

    #[test]
    fn multiple_placements_share_image_and_delete_is_independent() {
        let image = image();
        let mut ledger = TerminalPlacementLedger::new();
        let first = ledger
            .create(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
            .unwrap_or_else(|_| panic!("first"));
        let second = ledger
            .create(image, TerminalPlacementGeometry::new(2, 0, 1, 1))
            .unwrap_or_else(|_| panic!("second"));
        assert_ne!(first.id(), second.id());
        assert_eq!(first.image_id(), second.image_id());
        ledger.delete(first).unwrap_or_else(|_| panic!("delete"));
        assert_eq!(ledger.lookup(second.id()), Ok(second));
        assert_eq!(second.image_id(), image.image_id());
    }

    #[test]
    fn reset_fences_old_tokens_and_restarts_ids() {
        let image = image();
        let mut ledger = TerminalPlacementLedger::new();
        let old = ledger
            .create(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
            .unwrap_or_else(|_| panic!("old"));
        ledger.reset();
        let current = ledger
            .create(
                image_for_session(ledger.session_generation()),
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            )
            .unwrap_or_else(|_| panic!("current"));
        assert_eq!(old.id(), current.id());
        assert_ne!(old.session_generation(), current.session_generation());
        assert!(matches!(ledger.delete(old), Err(TerminalPlacementError::StaleSession { .. })));
        assert_eq!(ledger.lookup(current.id()), Ok(current));
    }

    #[test]
    fn bounds_are_checked_before_id_allocation() {
        let limits =
            TerminalPlacementLimits::with_bounds(1, 9, 10).unwrap_or_else(|_| panic!("limits"));
        let mut ledger =
            TerminalPlacementLedger::with_limits(limits).unwrap_or_else(|_| panic!("ledger"));
        let image = image();
        let first = ledger
            .create(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
            .unwrap_or_else(|_| panic!("first"));
        assert_eq!(
            ledger.create(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
            Err(TerminalPlacementError::PlacementLimitExceeded { actual: 2, maximum: 1 })
        );
        ledger.delete(first).unwrap_or_else(|_| panic!("delete"));
        let reused = ledger
            .create(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
            .unwrap_or_else(|_| panic!("reused"));
        assert_eq!(reused.id().get(), 10);
    }

    #[test]
    fn id_exhaustion_is_explicit() {
        let limits =
            TerminalPlacementLimits::with_bounds(2, 1, 1).unwrap_or_else(|_| panic!("limits"));
        let mut ledger =
            TerminalPlacementLedger::with_limits(limits).unwrap_or_else(|_| panic!("ledger"));
        let image = image();
        let first = ledger
            .create(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
            .unwrap_or_else(|_| panic!("first"));
        assert_eq!(
            ledger.create(image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
            Err(TerminalPlacementError::IdExhausted)
        );
        assert_eq!(ledger.lookup(first.id()), Ok(first));
    }

    #[test]
    fn invalid_state_does_not_consume_an_id() {
        let limits =
            TerminalPlacementLimits::with_bounds(2, 7, 8).unwrap_or_else(|_| panic!("limits"));
        let mut ledger =
            TerminalPlacementLedger::with_limits(limits).unwrap_or_else(|_| panic!("ledger"));
        let image = image();
        assert_eq!(
            ledger.create(image, TerminalPlacementGeometry::new(0, 0, 0, 1)),
            Err(TerminalPlacementError::InvalidGeometry)
        );
        assert_eq!(
            ledger.create_spec(
                TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
                    .with_crop(CropRect::new(7, 7, 2, 2)),
            ),
            Err(TerminalPlacementError::InvalidCrop)
        );
        let placement = ledger
            .create(image, TerminalPlacementGeometry::new(0, 0, 1, 1))
            .unwrap_or_else(|_| panic!("placement"));
        assert_eq!(placement.id().get(), 7);
    }
}
