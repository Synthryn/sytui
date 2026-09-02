//! Shared, renderer-neutral graphics admission budgets.
//!
//! The budget is deliberately independent of terminal protocols.  It can be
//! checked by a decoder or backend before it allocates, copies, encodes, or
//! starts an upload.  Graphics failures remain ordinary cell-safe errors at
//! the caller boundary.

use std::fmt;

use crate::{
    MAX_CROSS_PLANE_DAMAGE_REGIONS, MAX_PAINT_RESOURCES, MAX_PIXEL_GEOMETRY_PLACEMENTS,
    MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES, MAX_RGBA_SURFACE_PIXELS,
    RGBA_BYTES_PER_PIXEL,
};

/// Maximum decoded RGBA bytes admitted by one graphics frame.
pub const MAX_GRAPHICS_DECODED_BYTES: usize = MAX_RGBA_SURFACE_MEMORY_BYTES;
/// Maximum encoded bytes admitted for one graphics upload.
pub const MAX_GRAPHICS_ENCODED_BYTES: usize = 4 * 1024 * 1024;
/// Maximum width admitted by one graphics surface or resource.
pub const MAX_GRAPHICS_WIDTH: u32 = MAX_RGBA_SURFACE_DIMENSION;
/// Maximum height admitted by one graphics surface or resource.
pub const MAX_GRAPHICS_HEIGHT: u32 = MAX_RGBA_SURFACE_DIMENSION;
/// Maximum pixel area admitted by one graphics surface or resource.
pub const MAX_GRAPHICS_PIXELS: usize = MAX_RGBA_SURFACE_PIXELS;
/// Maximum resource identities admitted by one graphics frame.
pub const MAX_GRAPHICS_RESOURCES: usize = MAX_PAINT_RESOURCES;
/// Maximum placement intents admitted by one graphics frame.
pub const MAX_GRAPHICS_PLACEMENTS: usize = MAX_PIXEL_GEOMETRY_PLACEMENTS;
/// Maximum raster surfaces admitted by one graphics frame.
pub const MAX_GRAPHICS_SURFACES: usize = MAX_GRAPHICS_RESOURCES;
/// Maximum simultaneous uploads admitted by one graphics backend boundary.
pub const MAX_GRAPHICS_IN_FLIGHT_UPLOADS: usize = 1;
/// Maximum damage regions retained by one graphics frame.
pub const MAX_GRAPHICS_DAMAGE_REGIONS: usize = MAX_CROSS_PLANE_DAMAGE_REGIONS;

/// Compatibility spelling for the maximum simultaneous upload count.
pub const MAX_GRAPHICS_INFLIGHT_UPLOADS: usize = MAX_GRAPHICS_IN_FLIGHT_UPLOADS;

/// The graphics budget that rejected a value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsBudgetLimit {
    /// Decoded RGBA bytes.
    DecodedBytes,
    /// Encoded upload bytes.
    EncodedBytes,
    /// Surface width.
    Width,
    /// Surface height.
    Height,
    /// Pixel area.
    Pixels,
    /// Resource identities.
    Resources,
    /// Placement intents.
    Placements,
    /// Raster surfaces.
    Surfaces,
    /// Simultaneous uploads.
    InFlightUploads,
    /// Damage regions.
    DamageRegions,
}

impl GraphicsBudgetLimit {
    /// Return a stable diagnostic label.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::DecodedBytes => "decoded bytes",
            Self::EncodedBytes => "encoded bytes",
            Self::Width => "width",
            Self::Height => "height",
            Self::Pixels => "pixel count",
            Self::Resources => "resource count",
            Self::Placements => "placement count",
            Self::Surfaces => "surface count",
            Self::InFlightUploads => "in-flight upload count",
            Self::DamageRegions => "damage region count",
        }
    }
}

/// Checked arithmetic performed while admitting graphics work.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsBudgetArithmetic {
    /// Width multiplied by height.
    Pixels,
    /// Pixel count multiplied by bytes per pixel.
    DecodedBytes,
    /// Aggregate decoded bytes.
    AggregateDecodedBytes,
    /// Aggregate item count.
    Count,
}

/// Stable classification for graphics budget failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsBudgetErrorKind {
    /// A configured budget is zero or exceeds its hard bound.
    InvalidLimit,
    /// Width or height is zero.
    InvalidDimensions,
    /// Width or height exceeds its configured bound.
    DimensionLimitExceeded,
    /// Pixel area exceeds its configured bound.
    PixelLimitExceeded,
    /// Decoded bytes exceed their configured bound.
    DecodedBytesLimitExceeded,
    /// Encoded bytes exceed their configured bound.
    EncodedBytesLimitExceeded,
    /// Resource count exceeds its configured bound.
    ResourceLimitExceeded,
    /// Placement count exceeds its configured bound.
    PlacementLimitExceeded,
    /// Surface count exceeds its configured bound.
    SurfaceLimitExceeded,
    /// In-flight upload count exceeds its configured bound.
    InFlightUploadLimitExceeded,
    /// Damage region count exceeds its configured bound.
    DamageRegionLimitExceeded,
    /// Checked arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned when graphics work cannot be admitted under a budget.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsBudgetError {
    /// A configured bound is zero or exceeds the engine hard bound.
    InvalidLimit {
        /// The invalid budget.
        limit: GraphicsBudgetLimit,
    },
    /// Width or height is zero.
    InvalidDimensions {
        /// Supplied width.
        width: u32,
        /// Supplied height.
        height: u32,
    },
    /// A dimension exceeds its configured bound.
    DimensionLimitExceeded {
        /// Axis that exceeded its bound.
        limit: GraphicsBudgetLimit,
        /// Supplied dimension.
        actual: u32,
        /// Configured maximum.
        maximum: u32,
    },
    /// Pixel area exceeds its configured bound.
    PixelLimitExceeded {
        /// Supplied pixel area.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Decoded bytes exceed their configured bound.
    DecodedBytesLimitExceeded {
        /// Supplied decoded bytes.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Encoded bytes exceed their configured bound.
    EncodedBytesLimitExceeded {
        /// Supplied encoded bytes.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Resource count exceeds its configured bound.
    ResourceLimitExceeded {
        /// Resulting resource count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Placement count exceeds its configured bound.
    PlacementLimitExceeded {
        /// Resulting placement count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Surface count exceeds its configured bound.
    SurfaceLimitExceeded {
        /// Resulting surface count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// In-flight upload count exceeds its configured bound.
    InFlightUploadLimitExceeded {
        /// Resulting in-flight upload count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Damage region count exceeds its configured bound.
    DamageRegionLimitExceeded {
        /// Resulting damage region count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// Checked arithmetic overflowed.
    ArithmeticOverflow {
        /// Operation that overflowed.
        operation: GraphicsBudgetArithmetic,
    },
}

impl GraphicsBudgetError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> GraphicsBudgetErrorKind {
        match self {
            Self::InvalidLimit { .. } => GraphicsBudgetErrorKind::InvalidLimit,
            Self::InvalidDimensions { .. } => GraphicsBudgetErrorKind::InvalidDimensions,
            Self::DimensionLimitExceeded { .. } => GraphicsBudgetErrorKind::DimensionLimitExceeded,
            Self::PixelLimitExceeded { .. } => GraphicsBudgetErrorKind::PixelLimitExceeded,
            Self::DecodedBytesLimitExceeded { .. } => {
                GraphicsBudgetErrorKind::DecodedBytesLimitExceeded
            }
            Self::EncodedBytesLimitExceeded { .. } => {
                GraphicsBudgetErrorKind::EncodedBytesLimitExceeded
            }
            Self::ResourceLimitExceeded { .. } => GraphicsBudgetErrorKind::ResourceLimitExceeded,
            Self::PlacementLimitExceeded { .. } => GraphicsBudgetErrorKind::PlacementLimitExceeded,
            Self::SurfaceLimitExceeded { .. } => GraphicsBudgetErrorKind::SurfaceLimitExceeded,
            Self::InFlightUploadLimitExceeded { .. } => {
                GraphicsBudgetErrorKind::InFlightUploadLimitExceeded
            }
            Self::DamageRegionLimitExceeded { .. } => {
                GraphicsBudgetErrorKind::DamageRegionLimitExceeded
            }
            Self::ArithmeticOverflow { .. } => GraphicsBudgetErrorKind::ArithmeticOverflow,
        }
    }

    /// Return the budget represented by this error, when applicable.
    #[must_use]
    pub const fn limit(self) -> Option<GraphicsBudgetLimit> {
        match self {
            Self::InvalidLimit { limit } | Self::DimensionLimitExceeded { limit, .. } => {
                Some(limit)
            }
            Self::PixelLimitExceeded { .. } => Some(GraphicsBudgetLimit::Pixels),
            Self::DecodedBytesLimitExceeded { .. } => Some(GraphicsBudgetLimit::DecodedBytes),
            Self::EncodedBytesLimitExceeded { .. } => Some(GraphicsBudgetLimit::EncodedBytes),
            Self::ResourceLimitExceeded { .. } => Some(GraphicsBudgetLimit::Resources),
            Self::PlacementLimitExceeded { .. } => Some(GraphicsBudgetLimit::Placements),
            Self::SurfaceLimitExceeded { .. } => Some(GraphicsBudgetLimit::Surfaces),
            Self::InFlightUploadLimitExceeded { .. } => Some(GraphicsBudgetLimit::InFlightUploads),
            Self::DamageRegionLimitExceeded { .. } => Some(GraphicsBudgetLimit::DamageRegions),
            Self::InvalidDimensions { .. } | Self::ArithmeticOverflow { .. } => None,
        }
    }
}

impl fmt::Display for GraphicsBudgetError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid graphics {} limit", limit.label())
            }
            Self::InvalidDimensions { width, height } => {
                write!(formatter, "graphics dimensions {width}x{height} must be non-zero")
            }
            Self::DimensionLimitExceeded { limit, actual, maximum } => {
                write!(formatter, "graphics {} {actual} exceeds maximum {maximum}", limit.label())
            }
            Self::PixelLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics pixel count {actual} exceeds maximum {maximum}")
            }
            Self::DecodedBytesLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics decoded bytes {actual} exceed maximum {maximum}")
            }
            Self::EncodedBytesLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics encoded bytes {actual} exceed maximum {maximum}")
            }
            Self::ResourceLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics resource count {actual} exceeds maximum {maximum}")
            }
            Self::PlacementLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics placement count {actual} exceeds maximum {maximum}")
            }
            Self::SurfaceLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics surface count {actual} exceeds maximum {maximum}")
            }
            Self::InFlightUploadLimitExceeded { actual, maximum } => write!(
                formatter,
                "graphics in-flight upload count {actual} exceeds maximum {maximum}"
            ),
            Self::DamageRegionLimitExceeded { actual, maximum } => {
                write!(formatter, "graphics damage region count {actual} exceeds maximum {maximum}")
            }
            Self::ArithmeticOverflow { operation } => {
                write!(formatter, "graphics {operation:?} arithmetic overflowed")
            }
        }
    }
}

impl std::error::Error for GraphicsBudgetError {}

/// Configurable hard limits for renderer-neutral graphics work.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsBudget {
    /// Maximum decoded RGBA bytes across one frame.
    pub max_decoded_bytes: usize,
    /// Maximum encoded bytes in one upload.
    pub max_encoded_bytes: usize,
    /// Maximum surface width.
    pub max_width: u32,
    /// Maximum surface height.
    pub max_height: u32,
    /// Maximum pixels in one surface.
    pub max_pixels: usize,
    /// Maximum resource identities in one frame.
    pub max_resources: usize,
    /// Maximum placement intents in one frame.
    pub max_placements: usize,
    /// Maximum raster surfaces in one frame.
    pub max_surfaces: usize,
    /// Maximum simultaneous uploads.
    pub max_in_flight_uploads: usize,
}

/// Compatibility spelling for the renderer-neutral graphics limits.
pub type GraphicsFrameLimits = GraphicsBudget;

impl GraphicsBudget {
    /// Return the engine-wide default budget from a const context.
    #[must_use]
    pub const fn default_budget() -> Self {
        Self::new(
            MAX_GRAPHICS_DECODED_BYTES,
            MAX_GRAPHICS_ENCODED_BYTES,
            MAX_GRAPHICS_WIDTH,
            MAX_GRAPHICS_HEIGHT,
            MAX_GRAPHICS_PIXELS,
            MAX_GRAPHICS_RESOURCES,
            MAX_GRAPHICS_PLACEMENTS,
            MAX_GRAPHICS_SURFACES,
            MAX_GRAPHICS_IN_FLIGHT_UPLOADS,
        )
    }

    /// Construct explicit budget values without performing validation.
    #[expect(
        clippy::too_many_arguments,
        reason = "One constructor keeps all independent hard budget knobs explicit."
    )]
    #[must_use]
    pub const fn new(
        max_decoded_bytes: usize,
        max_encoded_bytes: usize,
        max_width: u32,
        max_height: u32,
        max_pixels: usize,
        max_resources: usize,
        max_placements: usize,
        max_surfaces: usize,
        max_in_flight_uploads: usize,
    ) -> Self {
        Self {
            max_decoded_bytes,
            max_encoded_bytes,
            max_width,
            max_height,
            max_pixels,
            max_resources,
            max_placements,
            max_surfaces,
            max_in_flight_uploads,
        }
    }

    /// Construct and validate explicit budget values.
    ///
    /// # Errors
    ///
    /// Returns an error when any supplied bound is zero or exceeds its engine
    /// hard bound.
    #[expect(
        clippy::too_many_arguments,
        reason = "One constructor keeps all independent hard budget knobs explicit."
    )]
    pub fn with_bounds(
        max_decoded_bytes: usize,
        max_encoded_bytes: usize,
        max_width: u32,
        max_height: u32,
        max_pixels: usize,
        max_resources: usize,
        max_placements: usize,
        max_surfaces: usize,
        max_in_flight_uploads: usize,
    ) -> Result<Self, GraphicsBudgetError> {
        let budget = Self::new(
            max_decoded_bytes,
            max_encoded_bytes,
            max_width,
            max_height,
            max_pixels,
            max_resources,
            max_placements,
            max_surfaces,
            max_in_flight_uploads,
        );
        budget.validate().map(|()| budget)
    }

    /// Validate configured values against engine hard bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when any configured bound is zero or exceeds its
    /// engine hard bound.
    pub const fn validate(self) -> Result<(), GraphicsBudgetError> {
        if self.max_decoded_bytes == 0 || self.max_decoded_bytes > MAX_GRAPHICS_DECODED_BYTES {
            return Err(GraphicsBudgetError::InvalidLimit {
                limit: GraphicsBudgetLimit::DecodedBytes,
            });
        }
        if self.max_encoded_bytes == 0 || self.max_encoded_bytes > MAX_GRAPHICS_ENCODED_BYTES {
            return Err(GraphicsBudgetError::InvalidLimit {
                limit: GraphicsBudgetLimit::EncodedBytes,
            });
        }
        if self.max_width == 0 || self.max_width > MAX_GRAPHICS_WIDTH {
            return Err(GraphicsBudgetError::InvalidLimit { limit: GraphicsBudgetLimit::Width });
        }
        if self.max_height == 0 || self.max_height > MAX_GRAPHICS_HEIGHT {
            return Err(GraphicsBudgetError::InvalidLimit { limit: GraphicsBudgetLimit::Height });
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_GRAPHICS_PIXELS {
            return Err(GraphicsBudgetError::InvalidLimit { limit: GraphicsBudgetLimit::Pixels });
        }
        if self.max_resources == 0 || self.max_resources > MAX_GRAPHICS_RESOURCES {
            return Err(GraphicsBudgetError::InvalidLimit {
                limit: GraphicsBudgetLimit::Resources,
            });
        }
        if self.max_placements == 0 || self.max_placements > MAX_GRAPHICS_PLACEMENTS {
            return Err(GraphicsBudgetError::InvalidLimit {
                limit: GraphicsBudgetLimit::Placements,
            });
        }
        if self.max_surfaces == 0 || self.max_surfaces > MAX_GRAPHICS_SURFACES {
            return Err(GraphicsBudgetError::InvalidLimit { limit: GraphicsBudgetLimit::Surfaces });
        }
        if self.max_in_flight_uploads == 0
            || self.max_in_flight_uploads > MAX_GRAPHICS_IN_FLIGHT_UPLOADS
        {
            return Err(GraphicsBudgetError::InvalidLimit {
                limit: GraphicsBudgetLimit::InFlightUploads,
            });
        }
        Ok(())
    }

    /// Check dimensions and return their pixel area before allocation.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions or pixel area exceed the budget.
    pub fn check_dimensions(self, width: u32, height: u32) -> Result<usize, GraphicsBudgetError> {
        if width == 0 || height == 0 {
            return Err(GraphicsBudgetError::InvalidDimensions { width, height });
        }
        if width > self.max_width {
            return Err(GraphicsBudgetError::DimensionLimitExceeded {
                limit: GraphicsBudgetLimit::Width,
                actual: width,
                maximum: self.max_width,
            });
        }
        if height > self.max_height {
            return Err(GraphicsBudgetError::DimensionLimitExceeded {
                limit: GraphicsBudgetLimit::Height,
                actual: height,
                maximum: self.max_height,
            });
        }
        let pixels = usize::try_from(width)
            .ok()
            .and_then(|width| {
                usize::try_from(height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or(GraphicsBudgetError::ArithmeticOverflow {
                operation: GraphicsBudgetArithmetic::Pixels,
            })?;
        self.check_pixels(pixels)?;
        Ok(pixels)
    }

    /// Check a pixel count independently of dimensions.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the pixel budget.
    pub fn check_pixels(self, pixels: usize) -> Result<(), GraphicsBudgetError> {
        if pixels > self.max_pixels {
            return Err(GraphicsBudgetError::PixelLimitExceeded {
                actual: pixels,
                maximum: self.max_pixels,
            });
        }
        Ok(())
    }

    /// Check decoded bytes before copying or retaining them.
    ///
    /// # Errors
    ///
    /// Returns an error when the byte count exceeds the decoded-byte budget.
    pub fn check_decoded_bytes(self, bytes: usize) -> Result<(), GraphicsBudgetError> {
        if bytes > self.max_decoded_bytes {
            return Err(GraphicsBudgetError::DecodedBytesLimitExceeded {
                actual: bytes,
                maximum: self.max_decoded_bytes,
            });
        }
        Ok(())
    }

    /// Check encoded bytes before framing or writing an upload.
    ///
    /// # Errors
    ///
    /// Returns an error when the byte count exceeds the encoded-byte budget.
    pub fn check_encoded_bytes(self, bytes: usize) -> Result<(), GraphicsBudgetError> {
        if bytes > self.max_encoded_bytes {
            return Err(GraphicsBudgetError::EncodedBytesLimitExceeded {
                actual: bytes,
                maximum: self.max_encoded_bytes,
            });
        }
        Ok(())
    }

    /// Check one decoded surface before allocation.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, pixel area, or decoded bytes exceed
    /// the budget.
    pub fn check_surface(self, width: u32, height: u32) -> Result<usize, GraphicsBudgetError> {
        let pixels = self.check_dimensions(width, height)?;
        let bytes = pixels.checked_mul(RGBA_BYTES_PER_PIXEL).ok_or(
            GraphicsBudgetError::ArithmeticOverflow {
                operation: GraphicsBudgetArithmetic::DecodedBytes,
            },
        )?;
        self.check_decoded_bytes(bytes)?;
        Ok(bytes)
    }

    /// Check a decoded resource declaration before its bytes are copied.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions or decoded bytes exceed the budget.
    pub fn check_resource(
        self,
        width: u32,
        height: u32,
        decoded_bytes: usize,
    ) -> Result<(), GraphicsBudgetError> {
        self.check_dimensions(width, height)?;
        self.check_decoded_bytes(decoded_bytes)?;
        Ok(())
    }

    /// Check a resource count.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the resource budget.
    pub fn check_resources(self, count: usize) -> Result<(), GraphicsBudgetError> {
        if count > self.max_resources {
            return Err(GraphicsBudgetError::ResourceLimitExceeded {
                actual: count,
                maximum: self.max_resources,
            });
        }
        Ok(())
    }

    /// Check a placement count.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the placement budget.
    pub fn check_placements(self, count: usize) -> Result<(), GraphicsBudgetError> {
        if count > self.max_placements {
            return Err(GraphicsBudgetError::PlacementLimitExceeded {
                actual: count,
                maximum: self.max_placements,
            });
        }
        Ok(())
    }

    /// Check a raster surface count.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the surface budget.
    pub fn check_surfaces(self, count: usize) -> Result<(), GraphicsBudgetError> {
        if count > self.max_surfaces {
            return Err(GraphicsBudgetError::SurfaceLimitExceeded {
                actual: count,
                maximum: self.max_surfaces,
            });
        }
        Ok(())
    }

    /// Check the number of uploads currently being encoded or written.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the in-flight-upload budget.
    pub fn check_in_flight_uploads(self, count: usize) -> Result<(), GraphicsBudgetError> {
        if count > self.max_in_flight_uploads {
            return Err(GraphicsBudgetError::InFlightUploadLimitExceeded {
                actual: count,
                maximum: self.max_in_flight_uploads,
            });
        }
        Ok(())
    }

    /// Check a damage region count.
    ///
    /// # Errors
    ///
    /// Returns an error when the count exceeds the damage-region budget.
    pub fn check_damage_regions(self, count: usize) -> Result<(), GraphicsBudgetError> {
        if count > MAX_GRAPHICS_DAMAGE_REGIONS {
            return Err(GraphicsBudgetError::DamageRegionLimitExceeded {
                actual: count,
                maximum: MAX_GRAPHICS_DAMAGE_REGIONS,
            });
        }
        Ok(())
    }
}

impl Default for GraphicsBudget {
    fn default() -> Self {
        Self::default_budget()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn budget() -> GraphicsBudget {
        GraphicsBudget::with_bounds(16, 8, 4, 4, 16, 2, 3, 2, 1).expect("budget")
    }

    #[test]
    fn every_scalar_budget_reports_its_exact_limit() {
        let budget = budget();
        assert_eq!(
            budget.check_decoded_bytes(17),
            Err(GraphicsBudgetError::DecodedBytesLimitExceeded { actual: 17, maximum: 16 })
        );
        assert_eq!(
            budget.check_encoded_bytes(9),
            Err(GraphicsBudgetError::EncodedBytesLimitExceeded { actual: 9, maximum: 8 })
        );
        assert_eq!(
            budget.check_resources(3),
            Err(GraphicsBudgetError::ResourceLimitExceeded { actual: 3, maximum: 2 })
        );
        assert_eq!(
            budget.check_placements(4),
            Err(GraphicsBudgetError::PlacementLimitExceeded { actual: 4, maximum: 3 })
        );
        assert_eq!(
            budget.check_surfaces(3),
            Err(GraphicsBudgetError::SurfaceLimitExceeded { actual: 3, maximum: 2 })
        );
        assert_eq!(
            budget.check_in_flight_uploads(2),
            Err(GraphicsBudgetError::InFlightUploadLimitExceeded { actual: 2, maximum: 1 })
        );
        assert_eq!(
            budget.check_damage_regions(3),
            Err(GraphicsBudgetError::DamageRegionLimitExceeded {
                actual: 3,
                maximum: MAX_GRAPHICS_DAMAGE_REGIONS,
            })
        );
    }

    #[test]
    fn dimensions_and_pixel_area_are_checked_before_byte_accounting() {
        let budget = budget();
        assert_eq!(
            budget.check_dimensions(5, 1),
            Err(GraphicsBudgetError::DimensionLimitExceeded {
                limit: GraphicsBudgetLimit::Width,
                actual: 5,
                maximum: 4,
            })
        );
        assert_eq!(
            budget.check_dimensions(1, 5),
            Err(GraphicsBudgetError::DimensionLimitExceeded {
                limit: GraphicsBudgetLimit::Height,
                actual: 5,
                maximum: 4,
            })
        );
        assert_eq!(
            budget.check_dimensions(0, 1),
            Err(GraphicsBudgetError::InvalidDimensions { width: 0, height: 1 })
        );
        assert_eq!(
            GraphicsBudget::with_bounds(16, 8, 4, 4, 3, 2, 3, 2, 1)
                .expect("pixel budget")
                .check_dimensions(2, 2),
            Err(GraphicsBudgetError::PixelLimitExceeded { actual: 4, maximum: 3 })
        );
    }

    #[test]
    fn invalid_budget_values_are_rejected() {
        let invalid = GraphicsBudget::new(0, 8, 4, 4, 16, 2, 3, 2, 1);
        assert_eq!(
            invalid.validate(),
            Err(GraphicsBudgetError::InvalidLimit { limit: GraphicsBudgetLimit::DecodedBytes })
        );
        let invalid_uploads = GraphicsBudget::new(16, 8, 4, 4, 16, 2, 3, 2, 2);
        assert_eq!(
            invalid_uploads.validate(),
            Err(GraphicsBudgetError::InvalidLimit { limit: GraphicsBudgetLimit::InFlightUploads })
        );
    }
}
