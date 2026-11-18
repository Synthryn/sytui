use std::{fmt, num::NonZeroU64};

/// Maximum number of graphics resources one ledger admits.
pub const MAX_COMPOSITION_RESOURCES: usize = 65_536;

/// Identity of one retained graphics resource.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct GraphicsResourceId(NonZeroU64);

impl GraphicsResourceId {
    /// Construct a non-zero identifier.
    ///
    /// # Errors
    ///
    /// Returns [`CompositionError::InvalidId`] when `value` is zero.
    pub const fn new(value: u64) -> Result<Self, CompositionError> {
        match NonZeroU64::new(value) {
            Some(value) => Ok(Self(value)),
            None => Err(CompositionError::InvalidId),
        }
    }

    /// Return the numeric identifier.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// The kind of resource retained by a composition.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum GraphicsResourceKind {
    /// One media asset, without any implied composition behavior.
    Media,
    /// An explicitly authored static group of resources and placements.
    Composition,
}

impl GraphicsResourceKind {
    /// Compatibility spelling for a static media resource.
    pub const STATIC_MEDIA: Self = Self::Media;
    /// Compatibility spelling for a static composition resource.
    pub const STATIC_COMPOSITION: Self = Self::Composition;
}

/// Signed placement translation in terminal-cell coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PlacementOffset {
    /// Horizontal translation.
    pub x: i32,
    /// Vertical translation.
    pub y: i32,
}

impl PlacementOffset {
    /// Construct a signed translation.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Non-negative placement dimensions in terminal cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PlacementSize {
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

impl PlacementSize {
    /// Construct a non-empty size.
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }
}

/// Source rectangle used to crop a resource before placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CropRect {
    /// Source horizontal origin.
    pub x: u32,
    /// Source vertical origin.
    pub y: u32,
    /// Cropped width.
    pub width: u32,
    /// Cropped height.
    pub height: u32,
}

impl CropRect {
    /// Construct a crop rectangle. Bounds are checked on placement admission.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }
}

/// Whether a graphics placement is traversed below or above native text.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PlacementTextLayer {
    /// Paint the graphics placement below text.
    #[default]
    BelowText,
    /// Paint the graphics placement above text.
    AboveText,
}

impl PlacementTextLayer {
    /// Compatibility spelling for the below-text layer.
    pub const BELOW_TEXT: Self = Self::BelowText;
    /// Compatibility spelling for the above-text layer.
    pub const ABOVE_TEXT: Self = Self::AboveText;
}

/// Error returned when a graphics resource identity is zero.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum CompositionError {
    /// An identifier was zero.
    InvalidId,
}

impl fmt::Display for CompositionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidId => f.write_str("graphics resource identifier must be non-zero"),
        }
    }
}

impl std::error::Error for CompositionError {}
