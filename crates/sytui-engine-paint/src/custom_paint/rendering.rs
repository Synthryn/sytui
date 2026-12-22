use crate::PaintRect;

use super::model::{
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintFallback, CustomPaintGeometry,
    CustomPaintNode,
};

impl CustomPaintFallback {
    /// Construct a cell fallback.
    #[must_use]
    pub const fn cell(value: CustomPaintCellFallback) -> Self {
        Self::Cell(value)
    }

    /// Construct an explicit capability-gated fallback.
    #[must_use]
    pub const fn unsupported(capability: CustomPaintCapability) -> Self {
        Self::Unsupported { capability }
    }

    /// Return whether this fallback can be represented by cells.
    #[must_use]
    pub const fn is_cell(&self) -> bool {
        matches!(self, Self::Cell(_))
    }

    /// Return the required optional capability, if any.
    #[must_use]
    pub const fn required_capability(&self) -> Option<CustomPaintCapability> {
        match self {
            Self::Cell(_) => None,
            Self::Unsupported { capability } => Some(*capability),
        }
    }
}

impl CustomPaintGeometry {
    /// Return the visible bounds after this node's local clip.
    #[must_use]
    pub fn visible_bounds(self) -> Option<PaintRect> {
        intersect(self.bounds, self.clip)
    }
}

impl CustomPaintNode {
    /// Return visible bounds after the node-local clip.
    #[must_use]
    pub fn visible_bounds(&self) -> Option<PaintRect> {
        self.geometry.visible_bounds()
    }

    /// Return the fallback policy retained by this node.
    #[must_use]
    pub fn fallback(&self) -> Option<&CustomPaintFallback> {
        self.registration.fallback()
    }

    /// Return the portable cell fallback, when one was declared.
    #[must_use]
    pub fn cell_fallback(&self) -> Option<&CustomPaintCellFallback> {
        match self.fallback() {
            Some(CustomPaintFallback::Cell(value)) => Some(value),
            Some(CustomPaintFallback::Unsupported { .. }) | None => None,
        }
    }

    /// Return the optional capability required when no cell fallback exists.
    #[must_use]
    pub fn required_capability(&self) -> Option<CustomPaintCapability> {
        self.fallback().and_then(CustomPaintFallback::required_capability)
    }
}

pub(crate) fn intersect(left: PaintRect, right: Option<PaintRect>) -> Option<PaintRect> {
    let Some(right) = right else { return Some(left) };
    let left_edge = i64::from(left.x) + i64::from(left.width);
    let right_edge = i64::from(right.x) + i64::from(right.width);
    let top_edge = i64::from(left.y) + i64::from(left.height);
    let bottom_edge = i64::from(right.y) + i64::from(right.height);
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_edge.min(right_edge);
    let end_y = top_edge.min(bottom_edge);
    if end_x <= x || end_y <= y {
        return None;
    }
    Some(PaintRect::new(
        i32::try_from(x).ok()?,
        i32::try_from(y).ok()?,
        u32::try_from(end_x - x).ok()?,
        u32::try_from(end_y - y).ok()?,
    ))
}
