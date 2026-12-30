use sytui_engine::SharedPixels;

use crate::{GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind};

use super::model::{
    GraphicsResourceError, GraphicsResourceLimit, MAX_GRAPHICS_RESOURCE_BYTES,
    MAX_GRAPHICS_RESOURCE_COUNT, MAX_GRAPHICS_RESOURCE_DIMENSION,
    MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES, MAX_GRAPHICS_RESOURCE_PIXELS,
};

/// Input used to admit one application-owned resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsResourceInput {
    /// Stable application identity.
    pub id: GraphicsResourceId,
    /// Semantic kind of the resource.
    pub kind: GraphicsResourceKind,
    /// Declared payload format.
    pub format: GraphicsEncoding,
    /// Pixel dimensions supplied by the caller.
    pub dimensions: GraphicsDimensions,
    /// Payload bytes, which the ledger shares instead of copying.
    pub bytes: SharedPixels,
}

impl GraphicsResourceInput {
    /// Construct a resource description.
    #[must_use]
    pub fn new(
        id: GraphicsResourceId,
        kind: GraphicsResourceKind,
        format: GraphicsEncoding,
        width: u32,
        height: u32,
        bytes: impl Into<SharedPixels>,
    ) -> Self {
        let bytes = bytes.into();
        Self { id, kind, format, dimensions: GraphicsDimensions { width, height }, bytes }
    }
}

/// Configurable bounds for one application graphics resource ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResourceLimits {
    /// Maximum number of resource identities.
    pub max_resources: usize,
    /// Maximum total unique content bytes.
    pub max_bytes: usize,
    /// Maximum bytes in one content value.
    pub max_payload_bytes: usize,
    /// Maximum width.
    pub max_width: u32,
    /// Maximum height.
    pub max_height: u32,
    /// Maximum pixel area.
    pub max_pixels: u64,
}

impl GraphicsResourceLimits {
    /// Construct limits with default dimension and payload bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either supplied bound is zero or exceeds its hard
    /// ledger bound.
    pub fn new(max_resources: usize, max_bytes: usize) -> Result<Self, GraphicsResourceError> {
        let limits = Self {
            max_resources,
            max_bytes,
            max_payload_bytes: max_bytes.min(MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES),
            max_width: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_height: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_pixels: MAX_GRAPHICS_RESOURCE_PIXELS,
        };
        limits.validate().map(|()| limits)
    }

    /// Construct every bound explicitly.
    ///
    /// # Errors
    ///
    /// Returns an error when a supplied bound is zero or exceeds its hard
    /// ledger bound.
    pub fn with_bounds(
        max_resources: usize,
        max_bytes: usize,
        max_payload_bytes: usize,
        max_width: u32,
        max_height: u32,
        max_pixels: u64,
    ) -> Result<Self, GraphicsResourceError> {
        let limits =
            Self { max_resources, max_bytes, max_payload_bytes, max_width, max_height, max_pixels };
        limits.validate().map(|()| limits)
    }

    /// Validate these limits against the hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`GraphicsResourceError::InvalidLimit`] when any bound is zero
    /// or outside the hard bound.
    pub const fn validate(self) -> Result<(), GraphicsResourceError> {
        if self.max_resources == 0 || self.max_resources > MAX_GRAPHICS_RESOURCE_COUNT {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Resources,
            });
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_GRAPHICS_RESOURCE_BYTES {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Bytes,
            });
        }
        if self.max_payload_bytes == 0
            || self.max_payload_bytes > MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES
        {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::PayloadBytes,
            });
        }
        if self.max_width == 0 || self.max_width > MAX_GRAPHICS_RESOURCE_DIMENSION {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Width,
            });
        }
        if self.max_height == 0 || self.max_height > MAX_GRAPHICS_RESOURCE_DIMENSION {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Height,
            });
        }
        if self.max_pixels == 0 || self.max_pixels > MAX_GRAPHICS_RESOURCE_PIXELS {
            return Err(GraphicsResourceError::InvalidLimit {
                limit: GraphicsResourceLimit::Pixels,
            });
        }
        Ok(())
    }
}

impl Default for GraphicsResourceLimits {
    fn default() -> Self {
        Self {
            max_resources: MAX_GRAPHICS_RESOURCE_COUNT,
            max_bytes: MAX_GRAPHICS_RESOURCE_BYTES,
            max_payload_bytes: MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES,
            max_width: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_height: MAX_GRAPHICS_RESOURCE_DIMENSION,
            max_pixels: MAX_GRAPHICS_RESOURCE_PIXELS,
        }
    }
}
