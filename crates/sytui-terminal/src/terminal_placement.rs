//! Bounded Kitty placement identities over terminal image residencies.
//!
//! A placement is a terminal-session object, not an application resource.
//! The ledger stores a copyable image-residency token and the geometry needed
//! by a later Kitty lowering pass. Multiple placements can therefore share one
//! image without sharing placement identity or lifecycle.

use std::{collections::BTreeMap, fmt};

use crate::{
    CropRect, KittyPlacementId, PlacementOffset, PlacementSize, TerminalImageResidency,
    TerminalImageResidencyError, TerminalImageResidencyLedger, TerminalImageResidencyState,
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

#[derive(Clone, Copy, Debug)]
struct PlacementEntry {
    image: TerminalImageResidency,
    geometry: TerminalPlacementGeometry,
    crop: Option<CropRect>,
    z_index: i32,
}

/// Bounded terminal-side placement identities for one Kitty session.
#[derive(Clone, Debug)]
pub struct TerminalPlacementLedger {
    limits: TerminalPlacementLimits,
    entries: BTreeMap<KittyPlacementId, PlacementEntry>,
    session_generation: u64,
    next_id: u32,
    id_exhausted: bool,
}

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

    /// Create one placement from complete geometry, crop, and z-index state.
    ///
    /// The live image ledger is checked before admission. The placement keeps
    /// only the image token; it never owns or deletes image bytes.
    ///
    /// # Errors
    ///
    /// Returns an error for a stale/lost image, invalid geometry, exhausted
    /// ids, or a full placement ledger.
    pub fn create(
        &mut self,
        images: &TerminalImageResidencyLedger,
        spec: TerminalPlacementSpec,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.invalidate_stale(images);
        validate_image(images, self.session_generation, spec.image)?;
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

    /// Update one placement while preserving its stable placement id.
    ///
    /// The placement's image token is checked against the live image ledger on
    /// every update. If that image was lost, replaced, or evicted, the stale
    /// placement is removed and the image-ledger error is returned.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, missing, identity, image, geometry, or crop
    /// error when the token or update is not current and valid.
    pub fn update(
        &mut self,
        images: &TerminalImageResidencyLedger,
        token: TerminalPlacement,
        update: TerminalPlacementUpdate,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.check_token(token)?;
        let current = self
            .entries
            .get(&token.id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id: token.id })?;
        let image_validation = validate_image(images, self.session_generation, current.image);
        self.invalidate_stale(images);
        if let Err(error) = image_validation {
            self.entries.remove(&token.id);
            return Err(error);
        }
        let mut geometry = update.geometry.unwrap_or(current.geometry);
        if let Some(position) = update.position {
            geometry = geometry.with_position(position);
        }
        validate_geometry(geometry)?;
        let crop = update.crop.unwrap_or(current.crop);
        validate_crop(current.image, crop)?;
        let entry = PlacementEntry {
            image: current.image,
            geometry,
            crop,
            z_index: update.z_index.unwrap_or(current.z_index),
        };
        self.entries.insert(token.id, entry);
        Ok(self.snapshot(token.id, entry))
    }

    /// Move one placement without changing its size, crop, image, or z-index.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::update`].
    pub fn move_placement(
        &mut self,
        images: &TerminalImageResidencyLedger,
        token: TerminalPlacement,
        position: PlacementOffset,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.update(images, token, TerminalPlacementUpdate::move_to(position))
    }

    /// Delete one placement without affecting its image residency.
    ///
    /// Deletion is token-correlated but does not require a live image: it is
    /// also the cleanup path for placements whose image was lost.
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

    /// Return a current placement by its Kitty id.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalPlacementError::Missing`] when no placement owns the
    /// supplied id.
    pub fn lookup(
        &mut self,
        images: &TerminalImageResidencyLedger,
        placement_id: KittyPlacementId,
    ) -> Result<TerminalPlacement, TerminalPlacementError> {
        self.invalidate_stale(images);
        let entry = self
            .entries
            .get(&placement_id)
            .copied()
            .ok_or(TerminalPlacementError::Missing { placement_id })?;
        Ok(self.snapshot(placement_id, entry))
    }

    /// Return whether a placement id is currently retained.
    #[must_use]
    pub fn contains(
        &mut self,
        images: &TerminalImageResidencyLedger,
        placement_id: KittyPlacementId,
    ) -> bool {
        self.invalidate_stale(images);
        self.entries.contains_key(&placement_id)
    }

    /// Iterate current placements in stable Kitty-id order.
    pub fn placements<'a>(
        &'a mut self,
        images: &'a TerminalImageResidencyLedger,
    ) -> impl Iterator<Item = TerminalPlacement> + 'a {
        self.invalidate_stale(images);
        let session_generation = self.session_generation;
        self.entries.iter().map(move |(id, entry)| {
            // Keep the live image ledger borrowed for the whole observation.
            let _ = images.session_generation();
            TerminalPlacement {
                id: *id,
                image: entry.image,
                geometry: entry.geometry,
                crop: entry.crop,
                z_index: entry.z_index,
                session_generation,
            }
        })
    }

    /// Return bounded placement accounting.
    #[must_use]
    pub fn stats(&mut self, images: &TerminalImageResidencyLedger) -> TerminalPlacementLedgerStats {
        self.invalidate_stale(images);
        TerminalPlacementLedgerStats { placements: self.entries.len() }
    }

    /// Return the number of current placements.
    #[must_use]
    pub fn len(&mut self, images: &TerminalImageResidencyLedger) -> usize {
        self.invalidate_stale(images);
        self.entries.len()
    }

    /// Validate that a bounded sequence of placement creations can reserve
    /// terminal identifiers without mutating this ledger.
    pub(crate) fn validate_ids_available(
        &self,
        count: usize,
    ) -> Result<(), TerminalPlacementError> {
        let mut next_id = self.next_id;
        let mut id_exhausted = self.id_exhausted;
        for _ in 0..count {
            if id_exhausted {
                return Err(TerminalPlacementError::IdExhausted);
            }
            let placement_id =
                KittyPlacementId::new(next_id).map_err(|_| TerminalPlacementError::IdExhausted)?;
            if self.entries.contains_key(&placement_id) {
                return Err(TerminalPlacementError::IdentityCollision { placement_id });
            }
            if next_id == self.limits.max_id {
                id_exhausted = true;
            } else {
                next_id += 1;
            }
        }
        Ok(())
    }

    /// Return whether no current placements exist.
    #[must_use]
    pub fn is_empty(&mut self, images: &TerminalImageResidencyLedger) -> bool {
        self.invalidate_stale(images);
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
    /// Returns [`TerminalPlacementError::SessionGenerationRollback`] when the
    /// requested generation is not newer than the current one.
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

    fn invalidate_stale(&mut self, images: &TerminalImageResidencyLedger) {
        let session_generation = self.session_generation;
        self.entries
            .retain(|_, entry| validate_image(images, session_generation, entry.image).is_ok());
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

fn validate_image(
    images: &TerminalImageResidencyLedger,
    session_generation: u64,
    image: TerminalImageResidency,
) -> Result<(), TerminalPlacementError> {
    if images.session_generation() != session_generation {
        return Err(TerminalPlacementError::StaleSession {
            expected: session_generation,
            actual: images.session_generation(),
        });
    }
    if image.session_generation() != session_generation {
        return Err(TerminalPlacementError::StaleSession {
            expected: session_generation,
            actual: image.session_generation(),
        });
    }
    let current = images.lookup(image.key()).map_err(TerminalPlacementError::ImageResidency)?;
    if current.image_id() != image.image_id() {
        return Err(TerminalPlacementError::IdentityCollision { placement_id: image.image_id() });
    }
    if current.state() == TerminalImageResidencyState::Lost {
        return Err(TerminalPlacementError::ImageLost { image_id: current.image_id() });
    }
    Ok(())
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
        GraphicsResourceLedger, TerminalImageResidencyLedger,
    };

    struct Fixture {
        resources: GraphicsResourceLedger,
        images: TerminalImageResidencyLedger,
        image: TerminalImageResidency,
    }

    fn fixture() -> Fixture {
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
            .expect("resource");
        let mut images = TerminalImageResidencyLedger::new();
        let image = images.upload(key, crate::KittyFormat::Rgba).expect("image");
        Fixture { resources, images, image }
    }

    fn second_image(fixture: &mut Fixture) -> TerminalImageResidency {
        let bytes = [2_u8; 256];
        let key = fixture
            .resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(2).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                8,
                8,
                &bytes,
            ))
            .expect("resource");
        fixture.images.upload(key, crate::KittyFormat::Rgba).expect("image")
    }

    #[test]
    fn create_update_move_and_delete_preserve_identity() {
        let fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let created = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(1, -2, 3, 4),
                )
                .with_crop(CropRect::new(1, 2, 4, 5))
                .with_z_index(-7),
            )
            .expect("placement");
        let updated = ledger
            .update(
                &fixture.images,
                created,
                TerminalPlacementUpdate::empty()
                    .with_position(PlacementOffset::new(5, 6))
                    .with_z_index(9),
            )
            .expect("update");
        assert_eq!(updated.id(), created.id());
        assert_eq!(updated.position(), PlacementOffset::new(5, 6));
        assert_eq!(updated.z_index(), 9);
        let moved = ledger
            .move_placement(&fixture.images, updated, PlacementOffset::new(-3, 4))
            .expect("move");
        assert_eq!(moved.id(), created.id());
        assert_eq!(moved.geometry().size(), PlacementSize::new(3, 4));
        assert_eq!(ledger.delete(moved), Ok(moved));
        assert!(ledger.is_empty(&fixture.images));
    }

    #[test]
    fn multiple_placements_share_image_and_delete_is_independent() {
        let fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let first = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("first");
        let second = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(2, 0, 1, 1),
                ),
            )
            .expect("second");
        assert_ne!(first.id(), second.id());
        assert_eq!(first.image_id(), second.image_id());
        ledger.delete(first).expect("delete");
        assert_eq!(ledger.lookup(&fixture.images, second.id()), Ok(second));
        assert_eq!(fixture.images.lookup(fixture.image.key()), Ok(fixture.image));
    }

    #[test]
    fn reset_fences_old_tokens_and_restarts_ids() {
        let mut fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let old = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("old");
        ledger.reset();
        fixture.images.reset();
        let image = fixture
            .images
            .upload(fixture.image.resource(), crate::KittyFormat::Rgba)
            .expect("current image");
        let current = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
            )
            .expect("current");
        assert_eq!(old.id(), current.id());
        assert_ne!(old.session_generation(), current.session_generation());
        assert!(matches!(ledger.delete(old), Err(TerminalPlacementError::StaleSession { .. })));
        assert_eq!(ledger.lookup(&fixture.images, current.id()), Ok(current));
    }

    #[test]
    fn bounds_are_checked_before_id_allocation() {
        let fixture = fixture();
        let limits = TerminalPlacementLimits::with_bounds(1, 9, 10).expect("limits");
        let mut ledger = TerminalPlacementLedger::with_limits(limits).expect("ledger");
        let first = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("first");
        assert_eq!(
            ledger.create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1)
                ),
            ),
            Err(TerminalPlacementError::PlacementLimitExceeded { actual: 2, maximum: 1 })
        );
        ledger.delete(first).expect("delete");
        let reused = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("reused");
        assert_eq!(reused.id().get(), 10);
    }

    #[test]
    fn id_exhaustion_is_explicit() {
        let fixture = fixture();
        let limits = TerminalPlacementLimits::with_bounds(2, 1, 1).expect("limits");
        let mut ledger = TerminalPlacementLedger::with_limits(limits).expect("ledger");
        let first = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("first");
        assert_eq!(
            ledger.create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(1, 0, 1, 1)
                ),
            ),
            Err(TerminalPlacementError::IdExhausted)
        );
        assert_eq!(ledger.lookup(&fixture.images, first.id()), Ok(first));
    }

    #[test]
    fn invalid_state_does_not_consume_an_id() {
        let fixture = fixture();
        let limits = TerminalPlacementLimits::with_bounds(2, 7, 8).expect("limits");
        let mut ledger = TerminalPlacementLedger::with_limits(limits).expect("ledger");
        assert_eq!(
            ledger.create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 0, 1)
                ),
            ),
            Err(TerminalPlacementError::InvalidGeometry)
        );
        assert_eq!(
            ledger.create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1)
                )
                .with_crop(CropRect::new(7, 7, 2, 2)),
            ),
            Err(TerminalPlacementError::InvalidCrop)
        );
        let placement = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("placement");
        assert_eq!(placement.id().get(), 7);
    }

    #[test]
    fn lost_image_invalidates_existing_placement_on_update() {
        let mut fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let placement = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("placement");
        fixture.images.mark_lost(fixture.image).expect("loss");
        assert_eq!(
            ledger.update(&fixture.images, placement, TerminalPlacementUpdate::empty()),
            Err(TerminalPlacementError::ImageLost { image_id: fixture.image.image_id() })
        );
        assert!(!ledger.contains(&fixture.images, placement.id()));
    }

    #[test]
    fn replaced_image_invalidates_existing_placement_on_update() {
        let mut fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let placement = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("placement");
        let replacement = fixture
            .resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                8,
                8,
                &[2_u8; 256],
            ))
            .expect("replacement");
        fixture.images.upload(replacement, crate::KittyFormat::Rgba).expect("replacement image");
        assert!(matches!(
            ledger.update(&fixture.images, placement, TerminalPlacementUpdate::empty()),
            Err(TerminalPlacementError::ImageResidency(
                TerminalImageResidencyError::StaleGeneration { .. }
            ))
        ));
        assert!(!ledger.contains(&fixture.images, placement.id()));
    }

    #[test]
    fn evicted_image_invalidates_existing_placement_on_update() {
        let mut fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let placement = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("placement");
        fixture.images.reset();
        assert!(matches!(
            ledger.update(&fixture.images, placement, TerminalPlacementUpdate::empty()),
            Err(TerminalPlacementError::StaleSession { .. })
        ));
        assert!(!ledger.contains(&fixture.images, placement.id()));
    }

    #[test]
    fn observations_remove_all_placements_for_a_lost_image() {
        let mut fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let first = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("first");
        let second = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(1, 0, 1, 1),
                ),
            )
            .expect("second");
        fixture.images.mark_lost(fixture.image).expect("loss");

        assert_eq!(ledger.stats(&fixture.images).placements, 0);
        assert_eq!(ledger.len(&fixture.images), 0);
        assert!(!ledger.contains(&fixture.images, first.id()));
        assert!(ledger.placements(&fixture.images).next().is_none());
        assert!(matches!(
            ledger.lookup(&fixture.images, second.id()),
            Err(TerminalPlacementError::Missing { .. })
        ));

        let replacement = fixture
            .images
            .upload(fixture.image.resource(), crate::KittyFormat::Rgba)
            .expect("replacement image");
        let current = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(replacement, TerminalPlacementGeometry::new(2, 0, 1, 1)),
            )
            .expect("replacement placement");
        assert_eq!(current.id().get(), 3);
    }

    #[test]
    fn observations_keep_unrelated_placements_when_an_image_is_replaced() {
        let mut fixture = fixture();
        let other_image = second_image(&mut fixture);
        let mut ledger = TerminalPlacementLedger::new();
        let first = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("first");
        let second = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(1, 0, 1, 1),
                ),
            )
            .expect("second");
        let unrelated = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(other_image, TerminalPlacementGeometry::new(2, 0, 1, 1)),
            )
            .expect("unrelated");
        let replacement = fixture
            .resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                8,
                8,
                &[3_u8; 256],
            ))
            .expect("replacement");
        fixture.images.upload(replacement, crate::KittyFormat::Rgba).expect("replacement image");

        assert!(!ledger.contains(&fixture.images, first.id()));
        assert!(!ledger.contains(&fixture.images, second.id()));
        assert_eq!(ledger.len(&fixture.images), 1);
        assert_eq!(ledger.stats(&fixture.images).placements, 1);
        assert_eq!(ledger.lookup(&fixture.images, unrelated.id()), Ok(unrelated));
        let fresh_image = fixture
            .images
            .upload(replacement, crate::KittyFormat::Rgba)
            .expect("reuse replacement image");
        let fresh = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(fresh_image, TerminalPlacementGeometry::new(3, 0, 1, 1)),
            )
            .expect("fresh");
        assert_eq!(fresh.id().get(), 4);
    }

    #[test]
    fn reset_observation_invalidates_all_and_allows_fenced_id_reuse() {
        let mut fixture = fixture();
        let mut ledger = TerminalPlacementLedger::new();
        let first = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(0, 0, 1, 1),
                ),
            )
            .expect("first");
        let second = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    fixture.image,
                    TerminalPlacementGeometry::new(1, 0, 1, 1),
                ),
            )
            .expect("second");
        fixture.images.reset();
        assert_eq!(ledger.len(&fixture.images), 0);
        assert_eq!(ledger.stats(&fixture.images).placements, 0);
        assert!(ledger.placements(&fixture.images).next().is_none());
        assert!(matches!(
            ledger.lookup(&fixture.images, first.id()),
            Err(TerminalPlacementError::Missing { .. })
        ));

        ledger.reset();
        let image = fixture
            .images
            .upload(fixture.image.resource(), crate::KittyFormat::Rgba)
            .expect("current image");
        let current = ledger
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
            )
            .expect("current");
        assert_eq!(current.id(), first.id());
        assert!(matches!(ledger.delete(second), Err(TerminalPlacementError::StaleSession { .. })));
        assert_eq!(ledger.lookup(&fixture.images, current.id()), Ok(current));
    }
}
