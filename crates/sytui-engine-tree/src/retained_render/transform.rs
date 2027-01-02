//! CSS `translate` and `scale` on the pixel (Kitty) route.
//!
//! The retained values are applied to placement geometry before paint nodes are built, so a
//! transformed box paints, clips and stacks like any other. Shortcuts, each a deliberate limit:
//! - the origin is the box centre (Tailwind's default); `rotate`, `skew` and 3D are not lowered;
//! - a scaled box, its media and its text scale about the same centre (text through
//!   [`inherited_scale`], which `text::TextRaster::draw` applies to its glyphs and cells);
//! - the text of a box whose pixels moved is drawn as pixels where the box is, a surface of
//!   its own text box above it, and returns to cell glyphs the frame the transform ends. The
//!   terminal's default colours are unknown to pixels: default-colour and reverse-video text
//!   moves with its box in the colours `text::assumed_defaults` picks for the colour scheme;
//! - layout keeps the untransformed box, as `transform` does in CSS. The cells under the pictures and
//!   what a pointer hits follow the same transforms (`tree::snapshot::cells_under`); the host is told
//!   of `translate` only (`tree::snapshot::cell_translate`);
//! - a box whose children the cell grid left a part of a row off their CSS place (`paint_lift`,
//!   a centred line on an odd number of free rows) moves its own decorations that part of a row
//!   while its text stays on cells; hit testing keeps the layout box. Where text is drawn as
//!   pixels the box stays on its rows and its content moves that part of a row instead;
//! - centred text left with half a free column (`column_shift`) moves that half column where text
//!   is drawn as pixels; boxes keep their columns;
//! - a box centred on a half row beside boxes that are not (`row_shift`, a badge beside a
//!   button) moves that half row with everything in it where text is drawn as pixels. Hit testing
//!   follows these half rows of boxes and their content (`half_rows`);
//! - an ancestor's overflow clip moves with the transform, other clips stay in place;
//! - a flat box (cells at rest) paints its fill and border as a surface of its own while a
//!   transform moves or resizes its device rectangle, or an ancestor's, and returns to cells
//!   the frame that ends. A transform too small to change a pixel (a 0.3 px translate) leaves
//!   it cells. Border edges of unequal width are solid on that surface.
//!
//! The cell route (no pixel geometry) never calls this module: cells keep the layout box.
use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use super::half_rows;
use super::model::{LengthScale, Moved, PlacementPaint, contains_rect};
use super::moved_clip::{Going, Movers, Passed, Way};
use crate::{FramePipelineError, PaintRect};

const TRANSLATE_NUMBERS: usize = 6;
const SCALE_NUMBERS: usize = 2;
/// Device coordinates stay far from `i32` overflow even at the largest scale.
const COORDINATE_LIMIT: f64 = 1.0e9;

/// `x' = sx * x + tx`, `y' = sy * y + ty`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Affine {
    sx: f64,
    sy: f64,
    tx: f64,
    ty: f64,
}

impl Affine {
    pub(super) const IDENTITY: Self = Self { sx: 1.0, sy: 1.0, tx: 0.0, ty: 0.0 };

    /// `self` applied after `inner`.
    fn after(self, inner: Self) -> Self {
        Self {
            sx: self.sx * inner.sx,
            sy: self.sy * inner.sy,
            tx: self.sx * inner.tx + self.tx,
            ty: self.sy * inner.ty + self.ty,
        }
    }

    /// The same without `grid` of its move.
    pub(super) fn without(self, grid: (f64, f64)) -> Self {
        Self { tx: self.tx - grid.0, ty: self.ty - grid.1, ..self }
    }

    pub(super) fn rect(self, rect: PaintRect) -> PaintRect {
        let (left, right) =
            span(self.sx, self.tx, i64::from(rect.x), i64::from(rect.x) + i64::from(rect.width));
        let (top, bottom) =
            span(self.sy, self.ty, i64::from(rect.y), i64::from(rect.y) + i64::from(rect.height));
        PaintRect::new(left, top, extent(right, left), extent(bottom, top))
    }
}

#[expect(clippy::cast_possible_truncation, reason = "clamped to the coordinate limit first")]
pub(super) fn device(value: f64) -> i32 {
    value.clamp(-COORDINATE_LIMIT, COORDINATE_LIMIT).round() as i32
}

/// More than sums of device coordinates are ever off by, and far less than anyone sees.
const SUM_ERROR: f64 = 1e-6;

/// The device pixel nearest to an edge on the screen. Half a pixel always goes right and down, so that
/// a box keeps its size, and its picture, as it slides past the edge of the screen.
///
/// The picture, the cells under it and what is hit come to the same edge by other sums, so half a
/// pixel is half a pixel however the last bits of them fell.
pub(crate) fn device_edge(value: f64) -> i32 {
    device((value + 0.5 + SUM_ERROR).floor())
}

#[expect(clippy::cast_precision_loss, reason = "device coordinates are far below 2^52")]
fn span(scale: f64, shift: f64, start: i64, end: i64) -> (i32, i32) {
    (device_edge(scale * start as f64 + shift), device_edge(scale * end as f64 + shift))
}

fn extent(end: i32, start: i32) -> u32 {
    u32::try_from(i64::from(end) - i64::from(start)).unwrap_or(0)
}

fn numbers<const N: usize>(node: &crate::node::RetainedNode, key: &str) -> Option<[f64; N]> {
    let Some(PropertyValue::Text(text)) = node.styles.get(key) else { return None };
    let parsed: Vec<f64> = text.as_str().split(' ').filter_map(|part| part.parse().ok()).collect();
    parsed.try_into().ok()
}

/// How far the node's `translate` moves a box that is `size` large, right and down. `pixel` is an
/// authored pixel and `column` the width of a column, each across and down in what the box is
/// measured in.
fn translation(
    node: &crate::node::RetainedNode,
    size: (f64, f64),
    pixel: (f64, f64),
    column: (f64, f64),
) -> (f64, f64) {
    let [x_px, x_percent, x_ch, y_px, y_percent, y_ch] =
        numbers::<TRANSLATE_NUMBERS>(node, "translate").unwrap_or([0.0; TRANSLATE_NUMBERS]);
    (
        x_px * pixel.0 + x_percent / 100.0 * size.0 + x_ch * column.0,
        y_px * pixel.1 + y_percent / 100.0 * size.1 + y_ch * column.1,
    )
}

/// How far right and down of its layout box, in device pixels of a `cell`, the node is drawn by its
/// own `translate`, for a box that is `size` pixels large.
pub(crate) fn translated_pixels(
    node: &crate::node::RetainedNode,
    size: (f64, f64),
    cell: crate::PixelDimensions,
) -> (f64, f64) {
    let pixel = LengthScale::new(cell.height()).device(1.0);
    let column = f64::from(cell.width());
    translation(node, size, (pixel, pixel), (column, column))
}

/// The node's own transform about the centre of a box at `start` that is `size` large; `pixel`
/// and `column` are those of [`translation`].
fn own(
    node: &crate::node::RetainedNode,
    (start, size): ((f64, f64), (f64, f64)),
    pixel: (f64, f64),
    column: (f64, f64),
) -> Affine {
    let [sx, sy] = numbers::<SCALE_NUMBERS>(node, "scale").unwrap_or([1.0; SCALE_NUMBERS]);
    let (tx, ty) = translation(node, size, pixel, column);
    let (cx, cy) = (start.0 + size.0 / 2.0, start.1 + size.1 / 2.0);
    Affine { sx, sy, tx: cx - sx * cx + tx, ty: cy - sy * cy + ty }
}

pub(super) fn is_transformed(node: &crate::node::RetainedNode) -> bool {
    node.styles.contains_key("translate") || node.styles.contains_key("scale")
}

/// The pixels across and down a cell that pictures are drawn by, also before the terminal has told.
pub(super) fn cell_for_drawing(state: &crate::EngineState) -> (u32, u32) {
    state.cell_pixel_metrics.map_or((8, 16), |cell| (cell.width(), cell.height()))
}

/// [`as_drawn`] for the cell that pictures are drawn by.
pub(crate) fn drawn_boxes(
    state: &crate::EngineState,
    placements: &crate::LayoutPlacements,
) -> Option<crate::LayoutPlacements> {
    let (width, height) = cell_for_drawing(state);
    as_drawn(state, placements, crate::PixelDimensions::try_new(width, height).ok()?)
}

/// `placements` with what is in view told by where the transforms of `state` draw the boxes, where
/// a cell is `cell` pixels; `None` when the same boxes are.
pub(crate) fn as_drawn(
    state: &crate::EngineState,
    placements: &crate::LayoutPlacements,
    cell: crate::PixelDimensions,
) -> Option<crate::LayoutPlacements> {
    let units = placements.units();
    let (width, height) = (f64::from(cell.width()), f64::from(cell.height()));
    let (across, down) = (f64::from(units.columns) / width, f64::from(units.rows) / height);
    let pixel = LengthScale::new(cell.height()).device(1.0);
    placements.transformed(|id, rect| {
        let node = state.nodes.get(&sytui_protocol::NodeId::new(id).ok()?)?;
        if !is_transformed(node) {
            return None;
        }
        let bounds = (
            (f64::from(rect.x), f64::from(rect.y)),
            (f64::from(rect.width), f64::from(rect.height)),
        );
        let drawn =
            own(node, bounds, (pixel * across, pixel * down), (width * across, width * down));
        (drawn != Affine::IDENTITY).then_some(crate::LayoutTransform {
            scale: (drawn.sx, drawn.sy),
            shift: (drawn.tx, drawn.ty),
        })
    })
}

/// The product of the `scale` of `node` and its ancestors: how much its text grows on the
/// pixel route, horizontally and vertically.
pub(super) fn inherited_scale(
    state: &crate::EngineState,
    node: &crate::node::RetainedNode,
) -> (f32, f32) {
    let (mut sx, mut sy) = (1.0, 1.0);
    let mut current = Some(node);
    // The chain cannot be longer than the tree; the bound only stops a corrupt cycle.
    for _ in 0..=state.nodes.len() {
        let Some(node) = current else { break };
        if let Some([x, y]) = numbers::<SCALE_NUMBERS>(node, "scale") {
            sx *= x;
            sy *= y;
        }
        current = node.parent.and_then(|id| state.nodes.get(&id)).map(|node| &**node);
    }
    (narrow(sx), narrow(sy))
}

#[expect(clippy::cast_possible_truncation, reason = "a display scale needs no f64 precision")]
fn narrow(value: f64) -> f32 {
    value as f32
}

/// What a subtree inherits: the composed transform and the untransformed box of the nearest
/// transformed ancestor, whose overflow clip moves with it.
#[derive(Clone, Copy)]
pub(super) struct Inherited {
    way: Way,
    owner: PaintRect,
    /// An ancestor is a surface: a box inside it is one too, or that surface covers its cells.
    moved: bool,
    /// Only half rows moved the ancestors, so a half row of the box's own adds to theirs.
    half_rows: bool,
    /// The clip around the box that goes with the same frame.
    clip: Option<Passed>,
    /// The number of the frame the innermost ancestor with a transform moves.
    mover: Option<usize>,
}

/// The placement's `paint_lift` in device rows of pixels; zero on the cell route.
fn lift_pixels(record: &PlacementPaint) -> i32 {
    if record.pixel { half_rows::lift_pixels(record.scale, &record.placement) } else { 0 }
}

/// What a cell-grid remainder (`paint_lift`) moves at `index`, in device pixels: the box, and its
/// content. A transform moves both along, so a box in motion looks as it does at rest.
///
/// The box alone follows the remainder where its content stays on its cells. Text drawn as pixels
/// can stand on a half row itself: the box keeps the rows layout gave it and its content moves the
/// other way. A box that only follows its one filling child leaves that to the child
/// (`filling_child_lift`).
fn half_row_of(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
) -> (i32, i32) {
    let Some(record) = records.get(index) else { return (0, 0) };
    let lift = lift_pixels(record);
    if lift == 0 || !state.pixel_text {
        return (lift, 0);
    }
    let inside = children.get(&record.placement.id).map_or(&[][..], Vec::as_slice);
    let follows = matches!(inside, [only] if records
        .get(*only)
        .is_some_and(|child| half_rows::follows(&record.placement, &child.placement)));
    (0, if follows { 0 } else { -lift })
}

/// `bounds` of the box at `index` moved by `lift`. A box that rises stops at what something above
/// it in the page already takes, and keeps its height: it does not paint over the text of a label.
/// One drawn twice as high or more is not below what was above it any more: its half row is a row,
/// and it rises by all of that.
fn lifted(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    index: usize,
    bounds: PaintRect,
    (lift, scale): (i32, f64),
) -> PaintRect {
    let risen = shifted(bounds, lift);
    let Some(record) = records.get(index).filter(|_| lift < 0 && scale < 2.0) else { return risen };
    let own = record.placement.rect;
    let right = |rect: PaintRect| i64::from(rect.x) + i64::from(rect.width);
    let bottom = |rect: PaintRect| rect.y.saturating_add_unsigned(rect.height);
    let top = records
        .iter()
        .filter(|other| {
            let above = other.placement.rect;
            i64::from(above.y) + i64::from(above.height) <= i64::from(own.y)
                && other.placement.is_overlay == record.placement.is_overlay
                && i64::from(other.bounds.x) < right(risen)
                && i64::from(risen.x) < right(other.bounds)
                && shows(state, other)
        })
        .map(|other| bottom(other.bounds))
        .filter(|&taken| taken <= bounds.y)
        .max()
        .map_or(risen.y, |taken| taken.max(risen.y));
    PaintRect::new(risen.x, top, risen.width, risen.height)
}

/// Whether the box paints something of its own: words, a fill or an edge.
fn shows(state: &crate::EngineState, record: &PlacementPaint) -> bool {
    let paint = record.style.paint();
    !record.hidden
        && (paint.background().alpha != 0
            || paint.border() != crate::StyleBorder::none()
            || paint.shadow().is_some()
            || paint.gradient().is_some()
            || state.nodes.get(&record.node_id).is_some_and(|node| {
                crate::layout_mapping::LayoutMapper::node_text(node)
                    .is_some_and(|text| !text.trim().is_empty())
            }))
}

/// The placement's `column_shift` in device pixels; zero where text is drawn as cells.
fn column_pixels(state: &crate::EngineState, record: &PlacementPaint, cell_width: u32) -> f64 {
    if !record.pixel || !state.pixel_text {
        return 0.0;
    }
    f64::from(record.placement.column_shift) / 64.0 * f64::from(cell_width)
}

/// The placement's `row_shift` in device rows of pixels; zero where text is drawn as cells.
fn row_pixels(state: &crate::EngineState, record: &PlacementPaint) -> i32 {
    if !record.pixel || !state.pixel_text {
        return 0;
    }
    half_rows::row_pixels(record.scale, &record.placement)
}

fn shifted(rect: PaintRect, rows: i32) -> PaintRect {
    PaintRect::new(rect.x, rect.y.saturating_add(rows), rect.width, rect.height)
}

/// The boxes a transform can be applied to, and the window they are in.
#[derive(Clone, Copy)]
pub(super) struct Forest<'a> {
    pub(super) state: &'a crate::EngineState,
    pub(super) children: &'a BTreeMap<u64, Vec<usize>>,
    pub(super) window: PaintRect,
}

/// How the transform of `node` moves the box of `record`, in a cell so many pixels wide.
fn own_of(node: &crate::node::RetainedNode, record: &PlacementPaint, cell: u32) -> Affine {
    let PaintRect { x, y, width, height } = record.bounds;
    let bounds = ((f64::from(x), f64::from(y)), (f64::from(width), f64::from(height)));
    let (pixel, column) = (record.scale.device(1.0), f64::from(cell));
    own(node, bounds, (pixel, pixel), (column, column))
}

/// A zero scale collapses a box, and some have no size but hold others: keep one pixel for admission
/// and paint nothing.
fn hide_when_empty(record: &mut PlacementPaint) {
    if record.bounds.width == 0 || record.bounds.height == 0 {
        record.hidden = true;
        record.bounds.width = record.bounds.width.max(1);
        record.bounds.height = record.bounds.height.max(1);
    }
}

/// Apply every transform in the subtree at `index` to the placement records.
pub(super) fn apply(
    forest: Forest<'_>,
    records: &mut [PlacementPaint],
    movers: &mut Movers,
    index: usize,
    inherited: Option<Inherited>,
) -> Result<(), FramePipelineError> {
    let Forest { state, children, window } = forest;
    let Some(record) = records.get(index) else { return Ok(()) };
    let Some(node) = state.nodes.get(&record.node_id) else { return Ok(()) };
    let cell = cell_for_drawing(state);
    let (original, at_rest_content) = (record.bounds, record.content_bounds);
    let transformed = is_transformed(node);
    let local = if transformed { own_of(node, record, cell.0) } else { Affine::IDENTITY };
    // What is placed on the viewport ignores the half rows of the page around it.
    let inherited =
        inherited.filter(|inherited| !(inherited.half_rows && half_rows::is_on_the_viewport(node)));
    let around = inherited.map_or(Way::STAYS, |inherited| inherited.way);
    let mut outer = around.affine;
    let rows = outer.sy * f64::from(row_pixels(state, record));
    let columns = outer.sx * column_pixels(state, record, cell.0);
    let grid = (around.grid.0 + columns, around.grid.1 + rows);
    outer.ty += rows;
    let mut total = outer.after(local);
    total.tx += columns;
    let bounds = total.rect(original);
    let own = Way { affine: total, grid };
    let content_bounds = total.rect(at_rest_content);
    // What counts is the device grid: a transform that leaves every pixel of the box where
    // layout put it (a 0.3 px translate) keeps a flat box cells.
    let moved = inherited.is_some_and(|inherited| inherited.moved)
        || bounds != original
        || content_bounds != record.content_bounds;
    // Half rows add up: a button in a centred card still centres its own label.
    let half_rows = inherited.is_none_or(|inherited| inherited.half_rows)
        && outer.rect(original) == bounds
        && outer.rect(record.content_bounds) == content_bounds;
    let child_indices = children.get(&record.placement.id).cloned().unwrap_or_default();
    let (lift, drop) = half_row_of(state, records, children, index);
    let risen = (device(total.sy * f64::from(lift)), total.sy);
    let bounds = lifted(state, records, index, bounds, risen);
    let moved_by = record
        .moved_clips
        .as_ref()
        .and_then(|clips| clips.moves)
        .or_else(|| inherited.and_then(|inherited| inherited.mover));
    let around = |clip: PaintRect, goes_with: Option<usize>| {
        // A clip between the box and the innermost transform around it goes as the box it is of
        // would; one outside all transforms only follows the half rows of its own box.
        let inherited = inherited.filter(|inherited| inherited.mover == goes_with)?;
        (goes_with.is_some() || contains_rect(inherited.owner, clip))
            .then(|| Passed::way_of(inherited.clip, clip, inherited.way))
    };
    let clips = record.moved_clips.as_ref();
    let clip = clips.and_then(|clips| clips.with(moved_by)).and_then(|clip| {
        let itself = clips.is_some_and(|clips| clips.moves.is_some());
        let way = if itself { own } else { around(clip, moved_by)? };
        Some(Passed::new(clip, way))
    });
    let owner = inherited.filter(|_| !transformed).map_or(original, |inherited| inherited.owner);
    let held = Inherited { way: own, owner, moved, half_rows, mover: moved_by, clip };
    let at_rest = (total != Affine::IDENTITY).then_some(held);
    let dropped = (drop != 0).then(|| Inherited {
        way: own.dropped(total.sy * f64::from(drop)),
        // The overflow clip of a box a transform moves goes with everything inside it.
        owner: at_rest.filter(|_| !half_rows).map_or(original, |moving| moving.owner),
        moved: true,
        ..held
    });
    if (moved || lift != 0)
        && let Some(record) = records.get_mut(index)
    {
        record.moved = if moved { Moved::Transform } else { Moved::Lift };
        record.bounds = bounds;
        record.content_bounds = content_bounds;
        // An inherited clip inside the transformed ancestor's box is that ancestor's own
        // overflow clip: it moves with the ancestor, an outer clip stays put.
        if let (Some(clip), Some(inherited)) = (record.clip, inherited)
            && contains_rect(inherited.owner, clip)
        {
            record.clip = Some(inherited.way.affine.rect(clip));
        }
    }
    if let Some(record) = records.get_mut(index) {
        let content = dropped.or(at_rest).map_or(own, |content| content.way);
        let at_rest = (original, at_rest_content);
        movers.settle(record, node, window, &Going { at_rest, own, content, around: &around })?;
        hide_when_empty(record);
    }
    for child in child_indices {
        let out_of_flow = records
            .get(child)
            .and_then(|record| state.nodes.get(&record.node_id))
            .is_some_and(|node| half_rows::is_out_of_flow(node));
        let next = if out_of_flow { at_rest } else { dropped.or(at_rest) };
        apply(forest, records, movers, child, next)?;
    }
    Ok(())
}
