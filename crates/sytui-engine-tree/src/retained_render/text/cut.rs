//! Whether terminal cells can show a text box exactly, or a surface has to draw it.

use crate::{
    CornerRadii, PaintClipShape, PaintNode, PaintOrder, PaintOrderEntry, PaintRect,
    PaintStackingScope, PaintTransform, PixelDimensions, RasterPromotionReason,
};

/// Cells draw glyph ink at least this fraction of the cell in from its sides
/// (1/8 of the width) and top and bottom (1/5 of the height), rounded up to
/// whole pixels.
const INK_MARGIN_X_DIVISOR: u32 = 8;
const INK_MARGIN_Y_DIVISOR: u32 = 5;

/// The rows of pixels under the last letters of a box of text on cells that hold no ink, for a box
/// of `cells` drawn at `bounds`.
pub(in super::super) fn ink_margin(cells: crate::LayoutRect, bounds: PaintRect) -> i32 {
    let cell = bounds.height / cells.height.max(1);
    i32::try_from(cell / INK_MARGIN_Y_DIVISOR).unwrap_or(0)
}

/// Whether terminal cells could not show this text exactly, so a surface that
/// can draw it should: group opacity or a transform above it, a clip that cuts
/// into its box (a rounded corner, or any clip it does not fit inside), or
/// authored display typography. Text fully inside its clips stays on cells.
///
/// A rounded corner cuts text only where glyph ink can reach it: cells leave
/// a margin around their ink, so a one-row label that fills a rounded box
/// still shows exactly on cells when the arcs stay clear of its glyphs.
pub(in super::super) fn needs_pixels(
    order: &PaintOrder<'_>,
    entry: &PaintOrderEntry<'_>,
    cell: PixelDimensions,
) -> bool {
    let PaintNode::NativeTextAnchor(anchor) = entry.node else { return false };
    if anchor.promotion.as_ref().is_some_and(|reasons| {
        reasons.contains(RasterPromotionReason::DisplayTypography)
            || reasons.contains(RasterPromotionReason::Transform)
    }) {
        return true;
    }
    let margin =
        (cell.width().div_ceil(INK_MARGIN_X_DIVISOR), cell.height().div_ceil(INK_MARGIN_Y_DIVISOR));
    let mut current = Some(entry.context);
    while let Some(id) = current {
        let Some(context) = order.context(id) else { return false };
        if context.opacity() != u8::MAX || context.transform() != PaintTransform::identity() {
            return true;
        }
        let cuts = match context.scope() {
            Some(PaintStackingScope::Clip(rect)) => {
                !fits(anchor.bounds, rect, CornerRadii::default(), margin)
            }
            Some(PaintStackingScope::ClipChain(chain)) => {
                chain.clips().iter().any(|clip| match clip.shape() {
                    PaintClipShape::Rect(rect) => {
                        !fits(anchor.bounds, rect, CornerRadii::default(), margin)
                    }
                    PaintClipShape::RoundedRect { bounds, radii } => {
                        !fits(anchor.bounds, bounds, radii, margin)
                    }
                    PaintClipShape::Empty => true,
                })
            }
            None => false,
        };
        if cuts {
            return true;
        }
        current = context.parent();
    }
    false
}

/// Whether `inner` lies inside `outer` with its corners rounded by `radii`, fitted to the box
/// as the raster draws them. A rounded corner only has to clear the part of `inner` that is
/// `margin` (columns, rows of pixels) in from the box edges: the glyph ink.
fn fits(inner: PaintRect, outer: PaintRect, radii: CornerRadii, margin: (u32, u32)) -> bool {
    let edge = |origin: i32, extent: u32| i64::from(origin) + i64::from(extent);
    let (left, top) = (i64::from(inner.x), i64::from(inner.y));
    let (right, bottom) = (edge(inner.x, inner.width), edge(inner.y, inner.height));
    let (outer_left, outer_top) = (i64::from(outer.x), i64::from(outer.y));
    let (outer_right, outer_bottom) = (edge(outer.x, outer.width), edge(outer.y, outer.height));
    if left < outer_left || top < outer_top || right > outer_right || bottom > outer_bottom {
        return false;
    }
    // Ink stays this far inside the box, never past its middle.
    let ink_x = i64::from(margin.0).min((right - left) / 2);
    let ink_y = i64::from(margin.1).min((bottom - top) / 2);
    let (ink_left, ink_top, ink_right, ink_bottom) =
        (left + ink_x, top + ink_y, right - ink_x, bottom - ink_y);
    let radii = radii.fitted(outer.width, outer.height);
    // Each rounded corner leaves out the part of the box beyond its arc.
    let corners = [
        ((ink_left, ink_top), (outer_left, outer_top), (1, 1), radii.top_left),
        ((ink_right, ink_top), (outer_right, outer_top), (-1, 1), radii.top_right),
        ((ink_right, ink_bottom), (outer_right, outer_bottom), (-1, -1), radii.bottom_right),
        ((ink_left, ink_bottom), (outer_left, outer_bottom), (1, -1), radii.bottom_left),
    ];
    corners.into_iter().all(|(point, corner, (sign_x, sign_y), radius)| {
        if radius.is_zero() {
            return true;
        }
        let (across, down) = (i64::from(radius.x), i64::from(radius.y));
        let center = (corner.0 + sign_x * across, corner.1 + sign_y * down);
        let (dx, dy) = (center.0 - point.0, center.1 - point.1);
        // Outside the arc's square the box edge itself bounds the point.
        if dx * sign_x <= 0 || dy * sign_y <= 0 {
            return true;
        }
        let (x, y) = (i128::from(dx * down), i128::from(dy * across));
        let reach = i128::from(across * down);
        x * x + y * y <= reach * reach
    })
}
