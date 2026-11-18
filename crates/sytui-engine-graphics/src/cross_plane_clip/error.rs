use crate::{PaintError, PaintErrorKind};
use std::{
    fmt,
    sync::atomic::{AtomicU64, Ordering},
};

/// Most clips one cross-plane resolution may carry.
pub const MAX_CROSS_PLANE_CLIPS: usize = crate::MAX_PAINT_CLIPS;
/// The largest mask allocation admitted by one rounded cross-plane clip.
///
/// Masks use one byte per pixel so their coverage remains directly usable by
/// the RGBA raster path without a second expansion allocation.
pub const MAX_CROSS_PLANE_MASK_PIXELS: usize = crate::MAX_RGBA_SURFACE_PIXELS;
/// The largest resident byte allocation admitted by one rounded clip mask.
pub const MAX_CROSS_PLANE_MASK_BYTES: usize = MAX_CROSS_PLANE_MASK_PIXELS;
/// The largest clip depth admitted while building a rounded mask.
pub const MAX_CROSS_PLANE_MASK_DEPTH: usize = crate::MAX_PAINT_CLIP_DEPTH;
/// The largest pixel/rounded-entry work budget for one mask build.
pub const MAX_CROSS_PLANE_MASK_WORK_PIXELS: usize = 4 * 1024 * 1024;
/// The bounded number of old/new regions retained by one damage result.
pub const MAX_CROSS_PLANE_DAMAGE_REGIONS: usize = 2;
/// The maximum number of paint nodes admitted to one damage comparison.
pub const MAX_CROSS_PLANE_DAMAGE_NODES: usize = crate::MAX_PAINT_NODES;

static NEXT_CROSS_PLANE_SHAPE_GENERATION: AtomicU64 = AtomicU64::new(1);

/// Classification for cross-plane clip admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum CrossPlaneClipErrorKind {
    /// A supplied rectangle or chain is malformed.
    InvalidInput,
    /// A rectangle is outside the bounded paint coordinate domain.
    InvalidGeometry,
    /// The chain contains a clip shape unsupported by this lowerer.
    UnsupportedShape,
    /// The chain contains a shear or rotation that is not rectangular.
    UnsupportedTransform,
    /// A clip or conversion bound was exceeded.
    LimitExceeded,
    /// Checked rectangle arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned while resolving cross-plane visibility.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipError {
    kind: CrossPlaneClipErrorKind,
    message: String,
}

impl CrossPlaneClipError {
    pub(super) fn new(kind: CrossPlaneClipErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn from_paint(error: &PaintError) -> Self {
        let kind = match error.kind() {
            PaintErrorKind::InvalidInput | PaintErrorKind::InvalidResource => {
                CrossPlaneClipErrorKind::InvalidInput
            }
            PaintErrorKind::InvalidGeometry => CrossPlaneClipErrorKind::InvalidGeometry,
            PaintErrorKind::LimitExceeded => CrossPlaneClipErrorKind::LimitExceeded,
            PaintErrorKind::ArithmeticOverflow => CrossPlaneClipErrorKind::ArithmeticOverflow,
            _ => CrossPlaneClipErrorKind::InvalidInput,
        };
        Self::new(kind, error.message())
    }

    /// Create an invalid-input error.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::InvalidInput, message)
    }

    pub(super) fn geometry(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::InvalidGeometry, message)
    }

    pub(super) fn unsupported_transform(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::UnsupportedTransform, message)
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::ArithmeticOverflow, message)
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> CrossPlaneClipErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for CrossPlaneClipError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CrossPlaneClipError {}

impl From<PaintError> for CrossPlaneClipError {
    fn from(error: PaintError) -> Self {
        Self::from_paint(&error)
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn next_shape_generation() -> Result<u64, CrossPlaneClipError> {
    NEXT_CROSS_PLANE_SHAPE_GENERATION
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |current| current.checked_add(1))
        .map_err(|_| {
            CrossPlaneClipError::new(
                CrossPlaneClipErrorKind::LimitExceeded,
                "cross-plane clip shape generation is exhausted",
            )
        })
}
