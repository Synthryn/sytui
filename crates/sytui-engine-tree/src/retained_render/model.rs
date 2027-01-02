//! Paint records of the placements a retained frame lowers, and the length and rectangle helpers they share.

use sytui_protocol::NodeId;

use crate::PaintRect;
use crate::StyleIR;

/// What moved a box's pixels off its layout cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Moved {
    No,
    /// Only the placement's `paint_lift`: decorations sit off the grid, the text stays on cells.
    Lift,
    /// A `translate` or `scale`: the box, its media and its text move or resize.
    Transform,
}

impl Moved {
    /// The box's own paint is surfaces rather than cells.
    pub(super) fn is_surface(self) -> bool {
        self != Self::No
    }
}

#[derive(Clone, Debug)]
pub(super) struct PlacementPaint {
    pub(super) placement: crate::LayoutPlacement,
    /// The parts of an inline box or text on the lines it shares.
    pub(super) parts: Option<std::sync::Arc<[crate::InlineFragment]>>,
    pub(super) node_id: NodeId,
    pub(super) style: StyleIR,
    pub(super) bounds: PaintRect,
    pub(super) content_bounds: PaintRect,
    pub(super) clip: Option<PaintRect>,
    pub(super) scale: LengthScale,
    pub(super) pixel: bool,
    /// CSS `visibility: hidden` resolved through inheritance: layout stays, paint is skipped.
    pub(super) hidden: bool,
    /// How far this box's device pixels left the cell grid (pixel route only).
    pub(super) moved: Moved,
    /// The corners, clockwise from the top-left, that a line break cuts square.
    pub(super) cut_corners: [bool; 4],
    /// Until its transform is applied, what clips a box that one moves. Its boxes are whole and
    /// `clip` is empty for as long.
    pub(super) moved_clips: Option<super::moved_clip::DeviceClips>,
    /// Resolved once every record exists.
    pub(super) levels: super::stacking::StackLevels,
}

impl PlacementPaint {
    /// Moves the edges of an inline box on one line from its cells to where its text, measured in
    /// pixels, begins and ends.
    pub(super) fn fit_to_text(&mut self) {
        if let Some([part]) = self.parts.as_deref()
            && part.edges != (0, 0)
        {
            let columns = self.placement.rect.width;
            (self.bounds, self.moved) = self.around_text(self.bounds, part, columns);
        }
    }

    /// `bounds`, the cells of `part`, with its exact edges, and what that makes of the box, which
    /// covers `columns` in all.
    fn around_text(
        &self,
        bounds: PaintRect,
        part: &crate::InlineFragment,
        columns: u32,
    ) -> (PaintRect, Moved) {
        let pixels = |edge: i32| {
            let cells = i64::from(edge) * i64::from(self.bounds.width);
            let nearest =
                (cells + 32 * i64::from(columns)).div_euclid(64 * i64::from(columns.max(1)));
            i32::try_from(nearest).unwrap_or(0)
        };
        let (left, right) = (pixels(part.edges.0), pixels(part.edges.1));
        if !self.pixel || (left, right) == (0, 0) {
            return (bounds, self.moved);
        }
        let width = i64::from(bounds.width) - i64::from(left) + i64::from(right);
        let width = u32::try_from(width).unwrap_or(0).max(1);
        let moved = if self.moved == Moved::No { Moved::Lift } else { self.moved };
        (PaintRect::new(bounds.x.saturating_add(left), bounds.y, width, bounds.height), moved)
    }

    /// The boxes an inline box draws its background, border and shadow on when it is on several
    /// lines, one for each; empty for any other box. The first has the left edge of the box, or
    /// the right one when it begins `from_right`.
    pub(super) fn line_boxes(&self, from_right: bool) -> Vec<Self> {
        let parts = match self.parts.as_deref() {
            Some(parts) if parts.len() > 1 => parts,
            _ => return Vec::new(),
        };
        let rect = self.placement.rect;
        // The box may have moved or grown with a transform since its layout.
        let along = |start: i32, cells: u32, length: u32, of: u32| {
            let offset = u64::from(cells) * u64::from(length) / u64::from(of.max(1));
            start.saturating_add(i32::try_from(offset).unwrap_or(i32::MAX))
        };
        let last = parts.len() - 1;
        // The part with the left edge of the box, and the one with the right edge.
        let (left_end, right_end) = if from_right { (last, 0) } else { (0, last) };
        let on_line = |(index, part): (usize, &crate::InlineFragment)| {
            let x = |cells| along(self.bounds.x, cells, self.bounds.width, rect.width);
            let y = |cells| along(self.bounds.y, cells, self.bounds.height, rect.height);
            let (left, top) = (x(part.x), y(part.y));
            let bounds = PaintRect::new(
                left,
                top,
                x(part.x + part.width).abs_diff(left),
                y(part.y + part.height).abs_diff(top),
            );
            let (bounds, moved) = self.around_text(bounds, part, rect.width);
            Self {
                bounds,
                moved,
                style: self.style.on_line(index == left_end, index == right_end),
                parts: None,
                cut_corners: [
                    index != left_end,
                    index != right_end,
                    index != right_end,
                    index != left_end,
                ],
                ..self.clone()
            }
        };
        parts.iter().enumerate().map(on_line).collect()
    }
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

/// What a shadow, ring or outline may add on each side of a box that paints whole.
const ROOM: u32 = 1024;

/// A box past the paint limit (a long list or tool output) keeps only the part near `clip`, so
/// it still paints and scrolls instead of failing the frame. The margin keeps rounded corners,
/// borders and shadows of the cut edges beyond what the clip shows. A cut lies a whole number of
/// margins from the start of the box, so scrolling by less leaves the paint as it was.
/// `None`: nothing of it is visible.
pub(super) fn fit_paint_rect(rect: PaintRect, clip: PaintRect) -> Option<PaintRect> {
    let most = sytui_engine_paint::MAX_PAINT_DIMENSION - 2 * ROOM;
    let limit = i64::from(sytui_engine_paint::MAX_PAINT_DIMENSION - ROOM);
    let fits = rect.width <= most
        && rect.height <= most
        && [
            i64::from(rect.x),
            i64::from(rect.y),
            i64::from(rect.x) + i64::from(rect.width),
            i64::from(rect.y) + i64::from(rect.height),
        ]
        .iter()
        .all(|edge| edge.abs() <= limit);
    if fits { Some(rect) } else { part_near(rect, clip) }
}

/// The part of `rect` that [`fit_paint_rect`] keeps of a box past the paint limit.
#[cold]
fn part_near(rect: PaintRect, clip: PaintRect) -> Option<PaintRect> {
    const MARGIN: u32 = 2048;
    let margin = i64::from(MARGIN);
    let near = |start: i32, clip: i32, length: u32| {
        let (start, clip) = (i64::from(start), i64::from(clip));
        let from = start + (clip - margin - start).div_euclid(margin) * margin;
        let to = clip + i64::from(length) + margin;
        let to = start + (to - start + margin - 1).div_euclid(margin) * margin;
        Some((i32::try_from(from).ok()?, u32::try_from(to - from).ok()?))
    };
    let (x, width) = near(rect.x, clip.x, clip.width)?;
    let (y, height) = near(rect.y, clip.y, clip.height)?;
    intersect_rect(rect, PaintRect::new(x, y, width, height))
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
    use super::{LengthScale, fit_paint_rect};
    use crate::PaintRect;

    #[test]
    fn tall_boxes_keep_the_part_near_the_clip() {
        let clip = PaintRect::new(0, 0, 800, 600);
        let small = PaintRect::new(0, 0, 100, 100);
        assert_eq!(fit_paint_rect(small, clip), Some(small));
        let fitted = fit_paint_rect(PaintRect::new(0, 0, 800, 60_000), clip).expect("top visible");
        assert_eq!((fitted.x, fitted.y, fitted.width, fitted.height), (0, 0, 800, 2 * 2048));
        // Scrolled so that its middle crosses the viewport, the cut stays around the clip and,
        // from one row to the next, at the same place in the box.
        for scrolled in [30_000, 30_038] {
            let tall = PaintRect::new(0, -scrolled, 800, 60_000);
            let middle = fit_paint_rect(tall, clip).expect("middle");
            assert_eq!((middle.y + scrolled, middle.height), (13 * 2048, 3 * 2048));
        }
        // Entirely above the viewport (and past the window): nothing to paint.
        assert_eq!(fit_paint_rect(PaintRect::new(0, -50_000, 800, 40_000), clip), None);
    }

    #[test]
    fn shadow_blur_is_capped_not_rejected() {
        // `shadow-2xl` is a 94 logical-pixel blur: 223 px at a 38 px cell, past the raster cap.
        let scale = LengthScale::new(38);
        assert_eq!(scale.blur_px(94), sytui_engine_paint::MAX_SHADOW_BLUR_RADIUS);
        assert_eq!(scale.blur_px(8), scale.px(8));
    }
}
