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
//! - hit testing and layout keep the untransformed box, as `transform` does in CSS for layout;
//! - a box whose children the cell grid left a part of a row off their CSS place (`paint_lift`,
//!   a centred line on an odd number of free rows) moves its own decorations that part of a row
//!   while its text stays on cells; hit testing keeps the layout box. Where text is drawn as
//!   pixels the box stays on its rows and its content moves that part of a row instead;
//! - centred text left with half a free column (`column_shift`) moves that half column where text
//!   is drawn as pixels; boxes keep their columns;
//! - a box centred on a half row beside boxes that are not (`row_shift`, a badge beside a
//!   button) moves that half row with everything in it where text is drawn as pixels. One that
//!   holds an input stays on its row, where its caret is;
//! - an ancestor's overflow clip moves with the transform, other clips stay in place;
//! - a flat box (cells at rest) paints its fill and border as a surface of its own while a
//!   transform moves or resizes its device rectangle, or an ancestor's, and returns to cells
//!   the frame that ends. A transform too small to change a pixel (a 0.3 px translate) leaves
//!   it cells. Border edges of unequal width are solid on that surface.
//!
//! The cell route (no pixel geometry) never calls this module: cells keep the layout box.
use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use super::model::{LengthScale, Moved, PlacementPaint, contains_rect};
use super::stacking::keyword;
use crate::PaintRect;

const TRANSLATE_NUMBERS: usize = 6;
const SCALE_NUMBERS: usize = 2;
/// Device coordinates stay far from `i32` overflow even at the largest scale.
const COORDINATE_LIMIT: f64 = 1.0e9;

/// `x' = sx * x + tx`, `y' = sy * y + ty`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Affine {
    sx: f64,
    sy: f64,
    tx: f64,
    ty: f64,
}

impl Affine {
    const IDENTITY: Self = Self { sx: 1.0, sy: 1.0, tx: 0.0, ty: 0.0 };

    /// `self` applied after `inner`.
    fn after(self, inner: Self) -> Self {
        Self {
            sx: self.sx * inner.sx,
            sy: self.sy * inner.sy,
            tx: self.sx * inner.tx + self.tx,
            ty: self.sy * inner.ty + self.ty,
        }
    }

    fn rect(self, rect: PaintRect) -> PaintRect {
        let (left, right) =
            span(self.sx, self.tx, i64::from(rect.x), i64::from(rect.x) + i64::from(rect.width));
        let (top, bottom) =
            span(self.sy, self.ty, i64::from(rect.y), i64::from(rect.y) + i64::from(rect.height));
        PaintRect::new(left, top, extent(right, left), extent(bottom, top))
    }
}

#[expect(clippy::cast_possible_truncation, reason = "clamped to the coordinate limit first")]
fn device(value: f64) -> i32 {
    value.clamp(-COORDINATE_LIMIT, COORDINATE_LIMIT).round() as i32
}

#[expect(clippy::cast_precision_loss, reason = "device coordinates are far below 2^52")]
fn span(scale: f64, shift: f64, start: i64, end: i64) -> (i32, i32) {
    (device(scale * start as f64 + shift), device(scale * end as f64 + shift))
}

fn extent(end: i32, start: i32) -> u32 {
    u32::try_from(i64::from(end) - i64::from(start)).unwrap_or(0)
}

fn numbers<const N: usize>(node: &crate::node::RetainedNode, key: &str) -> Option<[f64; N]> {
    let Some(PropertyValue::Text(text)) = node.styles.get(key) else { return None };
    let parsed: Vec<f64> = text.as_str().split(' ').filter_map(|part| part.parse().ok()).collect();
    parsed.try_into().ok()
}

/// The node's own transform about the centre of `bounds`, in device pixels.
fn own(
    node: &crate::node::RetainedNode,
    bounds: PaintRect,
    scale: LengthScale,
    cell: (u32, u32),
) -> Affine {
    let [x_px, x_percent, x_ch, y_px, y_percent, y_ch] =
        numbers::<TRANSLATE_NUMBERS>(node, "translate").unwrap_or([0.0; TRANSLATE_NUMBERS]);
    let [sx, sy] = numbers::<SCALE_NUMBERS>(node, "scale").unwrap_or([1.0; SCALE_NUMBERS]);
    let (width, height) = (f64::from(bounds.width), f64::from(bounds.height));
    let tx = scale.device(x_px) + x_percent / 100.0 * width + x_ch * f64::from(cell.0);
    let ty = scale.device(y_px) + y_percent / 100.0 * height + y_ch * f64::from(cell.0);
    let (cx, cy) = (f64::from(bounds.x) + width / 2.0, f64::from(bounds.y) + height / 2.0);
    Affine { sx, sy, tx: cx - sx * cx + tx, ty: cy - sy * cy + ty }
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
    affine: Affine,
    owner: PaintRect,
    /// An ancestor is a surface: a box inside it is one too, or that surface covers its cells.
    moved: bool,
    /// Only half rows moved the ancestors, so a half row of the box's own adds to theirs.
    half_rows: bool,
}

/// The placement's `paint_lift` in device rows of pixels; zero on the cell route.
fn lift_pixels(record: &PlacementPaint) -> i32 {
    if !record.pixel || record.placement.paint_lift == 0 {
        return 0;
    }
    device(record.scale.device(f64::from(record.placement.paint_lift) / 4.0))
}

/// What a cell-grid remainder (`paint_lift`) moves at `index`, in device pixels: the box, and its
/// content. A transform moves both along, so a box in motion looks as it does at rest.
///
/// The box alone follows the remainder where its content stays on its cells. Text drawn as pixels
/// can stand on a half row itself: the box keeps the rows layout gave it and its content moves the
/// other way. A box that only follows its one filling child leaves that to the child
/// (`filling_child_lift`), and a field's text stays on its cells, where the terminal's caret
/// stands.
fn half_row_of(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
) -> (i32, i32) {
    let Some(record) = records.get(index) else { return (0, 0) };
    let lift = lift_pixels(record);
    if lift == 0 || !state.pixel_text || holds_input(state, records, children, index) {
        return (lift, 0);
    }
    let inside = children.get(&record.placement.id).map_or(&[][..], Vec::as_slice);
    let follows = matches!(inside, [only] if records.get(*only).is_some_and(|child| {
        child.placement.paint_lift == record.placement.paint_lift
            && child.placement.rect.height == record.placement.content_rect.height
    }));
    (0, if follows { 0 } else { -lift })
}

/// `bounds` of the box at `index` moved by `lift`. A box that rises gives up at its top what
/// something above it in the page already takes: it does not paint over the text of a label.
fn lifted(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    index: usize,
    bounds: PaintRect,
    lift: i32,
) -> PaintRect {
    let risen = shifted(bounds, lift);
    let Some(record) = records.get(index).filter(|_| lift < 0) else { return risen };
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
    PaintRect::new(risen.x, top, risen.width, extent(bottom(risen), top))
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

/// The placement's `column_shift` in device pixels; zero where text is drawn as cells
/// and in an input.
fn column_pixels(state: &crate::EngineState, record: &PlacementPaint, cell_width: u32) -> f64 {
    if !record.pixel || !state.pixel_text || is_input(state, record) {
        return 0.0;
    }
    f64::from(record.placement.column_shift) / 64.0 * f64::from(cell_width)
}

/// The placement's `row_shift` in device rows of pixels; zero where text is drawn as cells.
fn row_pixels(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
) -> i32 {
    let Some(record) = records.get(index) else { return 0 };
    let shift = record.placement.row_shift;
    if !record.pixel
        || !state.pixel_text
        || shift == 0
        || holds_input(state, records, children, index)
    {
        return 0;
    }
    device(record.scale.device(f64::from(shift) / 4.0))
}

fn holds_input(
    state: &crate::EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
) -> bool {
    let Some(record) = records.get(index) else { return false };
    is_input(state, record)
        || children.get(&record.placement.id).is_some_and(|inside| {
            inside.iter().any(|&child| holds_input(state, records, children, child))
        })
}

/// Whether the caret can stand in this box: it only stands on whole cells.
fn is_input(state: &crate::EngineState, record: &PlacementPaint) -> bool {
    // An uncontrolled input has no `value`, only the focus marker.
    state.nodes.get(&record.node_id).is_some_and(|node| {
        node.properties.contains_key("value") || node.properties.contains_key("inputFocused")
    })
}

fn shifted(rect: PaintRect, rows: i32) -> PaintRect {
    PaintRect::new(rect.x, rect.y.saturating_add(rows), rect.width, rect.height)
}

fn is_on_the_viewport(node: &crate::node::RetainedNode) -> bool {
    keyword(node, "position") == Some("fixed")
        || node.properties.get("overlay") == Some(&PropertyValue::Bool(true))
}

/// Apply every transform in the subtree at `index` to the placement records.
pub(super) fn apply(
    state: &crate::EngineState,
    records: &mut [PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
    inherited: Option<Inherited>,
) {
    let Some(record) = records.get(index) else { return };
    let Some(node) = state.nodes.get(&record.node_id) else { return };
    let cell = state.cell_pixel_metrics.map_or((8, 16), |cell| (cell.width(), cell.height()));
    let original = record.bounds;
    let transformed = node.styles.contains_key("translate") || node.styles.contains_key("scale");
    let local =
        if transformed { own(node, original, record.scale, cell) } else { Affine::IDENTITY };
    // What is placed on the viewport ignores the half rows of the page around it.
    let inherited =
        inherited.filter(|inherited| !(inherited.half_rows && is_on_the_viewport(node)));
    let mut outer = inherited.map_or(Affine::IDENTITY, |inherited| inherited.affine);
    outer.ty += outer.sy * f64::from(row_pixels(state, records, children, index));
    let mut total = outer.after(local);
    total.tx += outer.sx * column_pixels(state, record, cell.0);
    let bounds = total.rect(original);
    let content_bounds = total.rect(record.content_bounds);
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
    let bounds = lifted(state, records, index, bounds, device(total.sy * f64::from(lift)));
    let at_rest = (total != Affine::IDENTITY).then(|| Inherited {
        affine: total,
        owner: if transformed {
            original
        } else {
            inherited.map_or(original, |inherited| inherited.owner)
        },
        moved,
        half_rows,
    });
    let dropped = (drop != 0).then(|| Inherited {
        affine: Affine { ty: total.ty + total.sy * f64::from(drop), ..total },
        // The overflow clip of a box a transform moves goes with everything inside it.
        owner: at_rest.filter(|_| !half_rows).map_or(original, |moving| moving.owner),
        moved: true,
        half_rows,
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
            record.clip = Some(inherited.affine.rect(clip));
        }
        // A zero scale collapses the box: keep one pixel for admission and paint nothing.
        if record.bounds.width == 0 || record.bounds.height == 0 {
            record.hidden = true;
            record.bounds.width = record.bounds.width.max(1);
            record.bounds.height = record.bounds.height.max(1);
        }
    }
    for child in child_indices {
        let out_of_flow = records
            .get(child)
            .and_then(|record| state.nodes.get(&record.node_id))
            .is_some_and(|node| matches!(keyword(node, "position"), Some("absolute" | "fixed")));
        let next = if out_of_flow { at_rest } else { dropped.or(at_rest) };
        apply(state, records, children, child, next);
    }
}
