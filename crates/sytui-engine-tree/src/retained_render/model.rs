use sytui_protocol::NodeId;

use crate::PaintRect;
use crate::StyleIR;

#[derive(Clone, Debug)]
pub(super) struct PlacementPaint {
    pub(super) placement: crate::LayoutPlacement,
    pub(super) node_id: NodeId,
    pub(super) style: StyleIR,
    pub(super) bounds: PaintRect,
    pub(super) content_bounds: PaintRect,
    pub(super) clip: Option<PaintRect>,
    pub(super) scale: LengthScale,
    pub(super) pixel: bool,
    /// CSS `visibility: hidden` resolved through inheritance: layout stays, paint is skipped.
    pub(super) hidden: bool,
    /// A `translate` or `scale` moves or resizes this box's device pixels (pixel route only).
    pub(super) transformed: bool,
    /// Resolved once every record exists.
    pub(super) levels: super::stacking::StackLevels,
}

/// Converts authored paint lengths (radius, border, shadow) to device pixels.
///
/// One authored unit is one logical pixel: a sixteenth of the observed cell
/// height, so effects keep their proportion across fonts and display density.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct LengthScale {
    cell_height: u32,
}

impl LengthScale {
    pub(crate) const LOGICAL_PIXELS_PER_CELL_HEIGHT: u32 = 16;

    pub(crate) const fn new(cell_height: u32) -> Self {
        Self { cell_height }
    }

    /// A shadow blur in device pixels, capped so an authored value never fails a frame.
    pub(crate) fn blur_px(self, value: u32) -> u32 {
        self.px(value).min(sytui_engine_paint::MAX_SHADOW_BLUR_RADIUS)
    }

    pub(crate) fn px(self, value: u32) -> u32 {
        let scaled = (u64::from(value) * u64::from(self.cell_height)
            + u64::from(Self::LOGICAL_PIXELS_PER_CELL_HEIGHT / 2))
            / u64::from(Self::LOGICAL_PIXELS_PER_CELL_HEIGHT);
        u32::try_from(scaled).unwrap_or(u32::MAX)
    }

    /// Authored pixels (fractional, signed) in device pixels, unrounded.
    pub(crate) fn device(self, value: f64) -> f64 {
        value * f64::from(self.cell_height) / f64::from(Self::LOGICAL_PIXELS_PER_CELL_HEIGHT)
    }

    pub(crate) fn signed_px(self, value: i32) -> i32 {
        let magnitude = i32::try_from(self.px(value.unsigned_abs())).unwrap_or(i32::MAX);
        if value < 0 { -magnitude } else { magnitude }
    }
}

pub(super) struct RasterizedContext {
    pub(super) source_order: usize,
    /// Position of the first paint node this surface owns in the global
    /// painter order; surfaces are stacked by it.
    pub(super) painter_position: usize,
    pub(super) visible: Option<PaintRect>,
    pub(super) opacity_orders: Vec<u64>,
    /// Placement orders of the text anchors drawn into this surface.
    pub(super) text_orders: Vec<u64>,
    pub(super) placement_orders: Vec<u64>,
    /// Destination of the whole raster surface.
    pub(super) bounds: PaintRect,
    /// Content-addressed pixels, shared with the raster cache.
    pub(super) resource: crate::GraphicsFrameResource,
    /// The placement, opacity and text orders of the paint this surface draws for other
    /// surfaces. It covers them only when no surface of their own does.
    pub(super) inside: [Vec<u64>; 3],
}

pub(super) struct DirectRasterGroup<'a> {
    pub(super) context: crate::PaintContextId,
    pub(super) source_order: usize,
    pub(super) bounds: PaintRect,
    pub(super) entries: Vec<crate::PaintOrderEntry<'a>>,
    /// Paint of other surfaces that this corner surface of a rounded box draws for them
    /// (see `corner_split`); empty for every other surface.
    pub(super) inside: Vec<crate::PaintOrderEntry<'a>>,
}

impl<'a> DirectRasterGroup<'a> {
    /// Everything the surface draws, in painter order.
    pub(super) fn drawn(
        &self,
        order: &crate::PaintOrder<'_>,
    ) -> std::borrow::Cow<'_, [crate::PaintOrderEntry<'a>]> {
        if self.inside.is_empty() {
            return std::borrow::Cow::Borrowed(&self.entries);
        }
        order
            .entries()
            .iter()
            .filter_map(|entry| {
                let mut drawn = self.entries.iter().chain(&self.inside);
                drawn.find(|drawn| drawn.source_order == entry.source_order).copied()
            })
            .collect()
    }
}

/// What a surface shares with the corner surfaces of the rounded boxes around it.
#[derive(Clone, Copy, Default)]
pub(super) struct Shared<'a> {
    /// The surface is a corner of a box and draws the translucent paint inside it.
    pub(super) corner: bool,
    /// The corner blocks of boxes around this surface that draw its paint for it.
    pub(super) holes: &'a [PaintRect],
}

pub(super) fn paint_rect(rect: crate::PixelRect) -> PaintRect {
    PaintRect::new(rect.x(), rect.y(), rect.width(), rect.height())
}

pub(super) fn intersect_rect(left: PaintRect, right: PaintRect) -> Option<PaintRect> {
    let left_right = i64::from(left.x).checked_add(i64::from(left.width))?;
    let right_right = i64::from(right.x).checked_add(i64::from(right.width))?;
    let left_bottom = i64::from(left.y).checked_add(i64::from(left.height))?;
    let right_bottom = i64::from(right.y).checked_add(i64::from(right.height))?;
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let max_x = left_right.min(right_right);
    let max_y = left_bottom.min(right_bottom);
    if max_x <= i64::from(x) || max_y <= i64::from(y) {
        return None;
    }
    Some(PaintRect::new(
        x,
        y,
        u32::try_from(max_x.checked_sub(i64::from(x))?).ok()?,
        u32::try_from(max_y.checked_sub(i64::from(y))?).ok()?,
    ))
}

pub(super) fn union_rect(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let left_right = i64::from(left.x) + i64::from(left.width);
            let right_right = i64::from(right.x) + i64::from(right.width);
            let left_bottom = i64::from(left.y) + i64::from(left.height);
            let right_bottom = i64::from(right.y) + i64::from(right.height);
            let x = left.x.min(right.x);
            let y = left.y.min(right.y);
            Some(PaintRect::new(
                x,
                y,
                u32::try_from(left_right.max(right_right) - i64::from(x)).ok()?,
                u32::try_from(left_bottom.max(right_bottom) - i64::from(y)).ok()?,
            ))
        }
    }
}

pub(super) fn contains_rect(container: PaintRect, value: PaintRect) -> bool {
    let container_right = i64::from(container.x) + i64::from(container.width);
    let container_bottom = i64::from(container.y) + i64::from(container.height);
    let value_right = i64::from(value.x) + i64::from(value.width);
    let value_bottom = i64::from(value.y) + i64::from(value.height);
    i64::from(value.x) >= i64::from(container.x)
        && i64::from(value.y) >= i64::from(container.y)
        && value_right <= container_right
        && value_bottom <= container_bottom
}

#[cfg(test)]
mod tests {
    use super::LengthScale;

    #[test]
    fn shadow_blur_is_capped_not_rejected() {
        // `shadow-2xl` is a 94 logical-pixel blur: 223 px at a 38 px cell, past the raster cap.
        let scale = LengthScale::new(38);
        assert_eq!(scale.blur_px(94), sytui_engine_paint::MAX_SHADOW_BLUR_RADIUS);
        assert_eq!(scale.blur_px(8), scale.px(8));
    }
}
