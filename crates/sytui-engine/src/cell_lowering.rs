//! Paint geometry shared with raster promotion, and the explicit cell
//! fallback of a validated style.
//!
//! The cell screen itself is lowered from the paint list by the frame
//! pipeline's cell backend; this module no longer records per-node cell
//! operations.

mod geometry;
mod model;
#[cfg(test)]
mod validation;

pub(crate) use geometry::{Footprint, axis_aligned, world_footprints};
pub(crate) use model::CellLoweringError;
#[cfg(test)]
pub(crate) use validation::lower_style;

use crate::PaintNodeKind;

/// Whether a paint node kind draws pixels rather than structure or text.
pub(crate) const fn is_graphical(kind: PaintNodeKind) -> bool {
    matches!(
        kind,
        PaintNodeKind::Rect
            | PaintNodeKind::Path
            | PaintNodeKind::RoundedRect
            | PaintNodeKind::Gradient
            | PaintNodeKind::Shadow
            | PaintNodeKind::Image
    )
}
