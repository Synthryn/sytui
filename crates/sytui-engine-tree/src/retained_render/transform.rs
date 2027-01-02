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
//!   button) moves that half row with everything in it where text is drawn as pixels. Hit testing
//!   follows these half rows of boxes and their content (`half_rows`);
//! - an ancestor's overflow clip moves with the transform, other clips stay in place;
//! - a flat box (cells at rest) paints its fill and border as a surface of its own while a
//!   transform moves or resizes its device rectangle, or an ancestor's, and returns to cells
//!   the frame that ends. A transform too small to change a pixel (a 0.3 px translate) leaves
//!   it cells. Border edges of unequal width are solid on that surface.
//!
//! The cell route (no pixel geometry) never calls this module: cells keep the layout box. The cells
//! under the pictures follow [`Affine`] too (`cell_translate`), to leave room where a box is drawn.
use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{NodeId, PropertyValue};

use super::half_rows;
use super::model::{LengthScale, Moved, PlacementPaint, contains_rect, intersect_rect, paint_rect};
use super::validation::{output_bounds, reaches_past, style_clip};
use crate::{
    EngineState, FramePipelineError, LayoutPlacement, LayoutRect, LayoutResult, PaintRect,
    PixelDimensions, PixelGeometry,
};

/// A clip that leaves everything in view.
pub(crate) const UNCLIPPED: LayoutRect =
    LayoutRect { x: -1_000_000, y: -1_000_000, width: 2_000_000, height: 2_000_000 };
const TRANSLATE_NUMBERS: usize = 6;
const SCALE_NUMBERS: usize = 2;
/// Device coordinates stay far from `i32` overflow even at the largest scale.
const COORDINATE_LIMIT: f64 = 1.0e9;

/// `x' = sx * x + tx`, `y' = sy * y + ty`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Affine {
    sx: f64,
    sy: f64,
    tx: f64,
    ty: f64,
}

impl Affine {
    pub(crate) const IDENTITY: Self = Self { sx: 1.0, sy: 1.0, tx: 0.0, ty: 0.0 };

    pub(crate) const fn shift(tx: f64, ty: f64) -> Self {
        Self { tx, ty, ..Self::IDENTITY }
    }

    /// How many device pixels `rows` of them are once scaled.
    pub(super) fn rows(self, rows: i32) -> i32 {
        device(self.sy * f64::from(rows))
    }

    /// The `translate` and `scale` of `node` about the centre of `bounds`, where a cell is `cell`
    /// device pixels.
    pub(crate) fn of(
        node: &crate::node::RetainedNode,
        bounds: PaintRect,
        cell: crate::PixelDimensions,
    ) -> Self {
        own(node, bounds, LengthScale::new(cell.height()), (cell.width(), cell.height()))
    }

    /// `self` applied after `inner`.
    pub(crate) fn after(self, inner: Self) -> Self {
        Self {
            sx: self.sx * inner.sx,
            sy: self.sy * inner.sy,
            tx: self.sx * inner.tx + self.tx,
            ty: self.sy * inner.ty + self.ty,
        }
    }

    pub(crate) fn rect(self, rect: PaintRect) -> PaintRect {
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
struct Inherited {
    affine: Affine,
    owner: PaintRect,
    /// An ancestor is a surface: a box inside it is one too, or that surface covers its cells.
    moved: bool,
    /// Only half rows moved the ancestors, so a half row of the box's own adds to theirs.
    half_rows: bool,
    /// The overflow clip of the nearest ancestor that moves and has one.
    clip: Option<MovedClip>,
    /// `affine` without the parts of a cell the grid left over.
    exact: Affine,
}

/// The clip around a box. Parts of a cell the grid left over cut nothing off a box the clip shows
/// whole, so the cut is decided without them.
#[derive(Clone, Copy)]
struct Window {
    /// Where the transforms alone have it.
    exact: PaintRect,
    /// Where it is drawn.
    drawn: PaintRect,
}

impl Window {
    const fn still(at_rest: PaintRect) -> Self {
        Self { exact: at_rest, drawn: at_rest }
    }
}

impl Inherited {
    /// Where the clip that layout put `at_rest` around a box inside is once the ancestors moved.
    /// One inside the transformed ancestor's box is that ancestor's own overflow clip: it moves
    /// with the ancestor, an outer clip stays put.
    fn window(self, at_rest: PaintRect) -> Window {
        match self.clip {
            Some(clip) if clip.at_rest == at_rest => clip.moved,
            _ if contains_rect(self.owner, at_rest) => {
                Window { exact: self.exact.rect(at_rest), drawn: self.affine.rect(at_rest) }
            }
            _ => Window::still(at_rest),
        }
    }
}

/// An overflow clip that moves with its box. Layout cut it by the clips around the box where it
/// placed that, so what those hid there is missing from the clip it gives the boxes inside.
#[derive(Clone, Copy)]
struct MovedClip {
    /// As layout gives it to the boxes inside.
    at_rest: PaintRect,
    /// The whole clip where the box is drawn, cut by what is around it there.
    moved: Window,
}

impl MovedClip {
    /// The clip for the boxes that `affine` moves, `exact` without the parts of a cell. It goes
    /// with what its box holds; the half rows of the boxes inside leave it where it is.
    fn around(self, affine: Affine, exact: Affine) -> Self {
        let left_over = Affine::shift(affine.tx - exact.tx, affine.ty - exact.ty);
        let drawn = left_over.rect(self.moved.exact);
        Self { moved: Window { drawn, ..self.moved }, ..self }
    }
}

/// What every box of a frame is drawn on.
#[derive(Clone, Copy)]
struct Surface<'a> {
    state: &'a EngineState,
    screen: PaintRect,
    cell: PixelDimensions,
}

impl Surface<'_> {
    /// The overflow clip of the box of `node` at `placement`, which `total` moves. Layout let the box
    /// show through `at_rest`, and it shows through `window` where `total` has it. The screen does
    /// not cut the clip, so that the pictures inside are kept while it slides.
    fn clip_of(
        self,
        (node, placement): (NodeId, &LayoutPlacement),
        total: Affine,
        (at_rest, window): (PaintRect, PaintRect),
    ) -> Option<MovedClip> {
        let layout = self.state.layout_cache.node(node.get(), placement.generation)?;
        let clip = layout.child_clip(placement.content_rect, Some(UNCLIPPED))?;
        if clip == UNCLIPPED {
            return None;
        }
        let (width, height) = (self.cell.width(), self.cell.height());
        let at =
            |start: i32, cell: u32| start.saturating_mul(i32::try_from(cell).unwrap_or(i32::MAX));
        let whole = PaintRect::new(
            at(clip.x, width),
            at(clip.y, height),
            clip.width.saturating_mul(width),
            clip.height.saturating_mul(height),
        );
        let moved = total.rect(whole);
        let moved = if contains_rect(window, self.screen) {
            moved
        } else {
            intersect_rect(moved, window).unwrap_or(PaintRect::new(moved.x, moved.y, 0, 0))
        };
        Some(MovedClip { at_rest: intersect_rect(whole, at_rest)?, moved: Window::still(moved) })
    }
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
/// One of twice its own height, by its `scale`, is already over what was above it: it rises by all
/// of its row.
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

/// The clip of the box of `record`, whose border and content boxes the transforms alone have at
/// `bounds` and `content`; `None` for one the `window` cuts nothing off.
fn cut(
    record: &PlacementPaint,
    [bounds, content]: [PaintRect; 2],
    window: Window,
    screen: PaintRect,
    reaches_past: bool,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let (style, scale) = (&record.style, record.scale);
    if style_clip(style, bounds, content, window.exact, scale, reaches_past)?.is_none() {
        return Ok(None);
    }
    if record.clip.is_some() {
        return Ok(Some(window.drawn));
    }
    let reach = output_bounds(style, bounds, scale)?;
    Ok(Some(cut_sides(window, &[bounds, content, reach], screen)))
}

/// The clip of a box that layout showed whole and that `reach`es past the `window` where it is
/// drawn. A side it does not reach past stays open: what is in it may be painted half a row off
/// there, as it is at rest.
fn cut_sides(window: Window, reach: &[PaintRect], screen: PaintRect) -> PaintRect {
    let edges = |rect: PaintRect| {
        let end = |start: i32, length: u32| start.saturating_add_unsigned(length);
        [rect.x, rect.y, end(rect.x, rect.width), end(rect.y, rect.height)]
    };
    let ([left, top, right, bottom], drawn) = (edges(window.exact), edges(window.drawn));
    let open = edges(screen);
    let past = |past: &dyn Fn([i32; 4]) -> bool| reach.iter().any(|rect| past(edges(*rect)));
    let start =
        |cut: bool, side: usize| if cut { drawn[side] } else { drawn[side].min(open[side]) };
    let end = |cut: bool, side: usize| if cut { drawn[side] } else { drawn[side].max(open[side]) };
    let (x, y) = (start(past(&|to| to[0] < left), 0), start(past(&|to| to[1] < top), 1));
    let (to_x, to_y) = (end(past(&|to| to[2] > right), 2), end(past(&|to| to[3] > bottom), 3));
    PaintRect::new(x, y, extent(to_x, x), extent(to_y, y))
}

pub(super) fn shifted(rect: PaintRect, rows: i32) -> PaintRect {
    PaintRect::new(rect.x, rect.y.saturating_add(rows), rect.width, rect.height)
}

/// The boxes a transform starts at, and the boxes that follow each box. An overlay placement
/// names its own source as owner, so the box it sits in is found through the tree. `children`
/// itself stays as it is: overlay boxes paint one by one.
fn forest(
    state: &EngineState,
    records: &[PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    normal_ids: &BTreeSet<u64>,
) -> (Vec<usize>, BTreeMap<u64, Vec<usize>>) {
    let overlays = records
        .iter()
        .filter(|record| record.placement.is_overlay)
        .map(|record| (record.node_id, record.placement.id))
        .collect::<BTreeMap<_, _>>();
    let mut linked = children.clone();
    let mut roots = Vec::new();
    for (index, record) in records.iter().enumerate() {
        if record.placement.is_overlay {
            let parent = state.nodes.get(&record.node_id).and_then(|node| node.parent);
            match parent.and_then(|parent| overlays.get(&parent)) {
                Some(owner) => linked.entry(*owner).or_default().push(index),
                None => roots.push(index),
            }
        } else if !record.placement.owner_id.is_some_and(|owner| normal_ids.contains(&owner)) {
            roots.push(index);
        }
    }
    (roots, linked)
}

/// The transforms of the boxes around one whose own parent has no record: a box without a size, or
/// one that a clip hides, paints nothing and still moves what is in it.
struct Unpainted<'a> {
    surface: Surface<'a>,
    layout: &'a LayoutResult,
    geometry: &'a PixelGeometry,
    /// The places of the boxes by node, and whether they are in an overlay.
    places: BTreeMap<(u64, bool), usize>,
}

impl<'a> Unpainted<'a> {
    fn new(surface: Surface<'a>, layout: &'a LayoutResult, geometry: &'a PixelGeometry) -> Self {
        let places = layout.placements.iter().enumerate();
        let places = places
            .filter_map(|(index, box_)| Some(((box_.paint_source_id()?, box_.is_overlay), index)))
            .collect();
        Self { surface, layout, geometry, places }
    }

    fn around(&self, record: &PlacementPaint) -> Option<Inherited> {
        let nodes = &self.surface.state.nodes;
        let mut around = Vec::new();
        let mut parent = nodes.get(&record.node_id)?.parent;
        while let Some(id) = parent {
            let Some(index) = self.places.get(&(id.get(), record.placement.is_overlay)) else {
                break;
            };
            let node = nodes.get(&id)?;
            around.push((id, node, self.layout.placements.get(*index)?));
            parent = node.parent;
        }
        let mut inherited: Option<Inherited> = None;
        for (id, node, placement) in around.into_iter().rev() {
            let pixels = self.geometry.placements().get(placement.source_order)?;
            let bounds = paint_rect(pixels.rect().device());
            let own = Affine::of(node, bounds, self.surface.cell);
            let affine = inherited.map_or(own, |inherited| inherited.affine.after(own));
            if affine == Affine::IDENTITY && inherited.is_none() {
                continue;
            }
            let clip = pixels.inherited_clip().and_then(|clip| {
                let at_rest = paint_rect(clip.device());
                let window = inherited
                    .map_or_else(|| Window::still(at_rest), |inherited| inherited.window(at_rest));
                self.surface.clip_of((id, placement), affine, (at_rest, window.exact))
            });
            inherited = Some(Inherited {
                affine,
                owner: inherited
                    .filter(|_| own == Affine::IDENTITY)
                    .map_or(bounds, |inherited| inherited.owner),
                moved: true,
                half_rows: false,
                clip: clip.or_else(|| inherited.and_then(|inherited| inherited.clip)),
                exact: affine,
            });
        }
        inherited
    }
}

/// Apply every transform to the placement records. Returns the boxes that follow each box.
pub(super) fn apply_all(
    (state, layout, geometry): (&EngineState, &LayoutResult, &PixelGeometry),
    records: &mut [PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    normal_ids: &BTreeSet<u64>,
) -> Result<BTreeMap<u64, Vec<usize>>, FramePipelineError> {
    let (roots, linked) = forest(state, records, children, normal_ids);
    let surface = Surface {
        state,
        screen: paint_rect(geometry.device_bounds()),
        cell: geometry.identity().cell_dimensions(),
    };
    let moving = state.nodes.moving();
    let mut unpainted = None;
    for index in roots {
        // The root of the page has nothing around it, so most frames do not list the places.
        let inner = records.get(index).filter(|record| {
            (moving.translate || moving.scale)
                && state.nodes.get(&record.node_id).is_some_and(|node| node.parent.is_some())
        });
        let around = inner.and_then(|record| {
            unpainted
                .get_or_insert_with(|| Unpainted::new(surface, layout, geometry))
                .around(record)
        });
        apply(surface, records, &linked, index, around)?;
    }
    Ok(linked)
}

/// Apply every transform in the subtree at `index` to the placement records.
fn apply(
    surface: Surface<'_>,
    records: &mut [PlacementPaint],
    children: &BTreeMap<u64, Vec<usize>>,
    index: usize,
    inherited: Option<Inherited>,
) -> Result<(), FramePipelineError> {
    let Surface { state, screen, .. } = surface;
    let Some(record) = records.get(index) else { return Ok(()) };
    let Some(node) = state.nodes.get(&record.node_id) else { return Ok(()) };
    let cell = state.cell_pixel_metrics.map_or((8, 16), |cell| (cell.width(), cell.height()));
    let original = record.bounds;
    let transformed = node.styles.contains_key("translate") || node.styles.contains_key("scale");
    let local =
        if transformed { own(node, original, record.scale, cell) } else { Affine::IDENTITY };
    // What is placed on the viewport ignores the half rows of the page around it.
    let inherited =
        inherited.filter(|inherited| !(inherited.half_rows && half_rows::is_on_the_viewport(node)));
    let mut outer = inherited.map_or(Affine::IDENTITY, |inherited| inherited.affine);
    let exact = inherited.map_or(Affine::IDENTITY, |inherited| inherited.exact).after(local);
    outer.ty += outer.sy * f64::from(row_pixels(state, record));
    let mut total = outer.after(local);
    total.tx += outer.sx * column_pixels(state, record, cell.0);
    let bounds = total.rect(original);
    let rest_content = record.content_bounds;
    let content_bounds = total.rect(rest_content);
    // What counts is the device grid: a transform that leaves every pixel of the box where
    // layout put it (a 0.3 px translate) keeps a flat box cells.
    let moved = inherited.is_some_and(|inherited| inherited.moved)
        || bounds != original
        || content_bounds != record.content_bounds;
    // Half rows add up: a button in a centred card still centres its own label.
    let half_rows = inherited.is_none_or(|inherited| inherited.half_rows)
        && outer.rect(original) == bounds
        && outer.rect(record.content_bounds) == content_bounds;
    let window = inherited
        .map_or_else(|| Window::still(record.window), |inherited| inherited.window(record.window));
    // Transforms that cancel out bring a box back, and not the clip that moved around it.
    let transforms =
        exact != Affine::IDENTITY || inherited.is_some_and(|inherited| inherited.clip.is_some());
    let clip = transforms
        .then(|| {
            let at = (record.window, window.exact);
            surface.clip_of((record.node_id, &record.placement), exact, at)
        })
        .flatten();
    let clip_for = |affine: Affine| {
        let own = clip.map(|clip| clip.around(affine, exact));
        own.or_else(|| inherited.and_then(|inherited| inherited.clip))
    };
    let child_indices = children.get(&record.placement.id).cloned().unwrap_or_default();
    let (lift, drop) = half_row_of(state, records, children, index);
    let lift = (total.rows(lift), local.sy);
    let bounds = lifted(state, records, index, bounds, lift);
    let at_rest = (transforms || total != Affine::IDENTITY).then(|| Inherited {
        affine: total,
        owner: if transformed {
            original
        } else {
            inherited.map_or(original, |inherited| inherited.owner)
        },
        moved,
        half_rows,
        clip: clip_for(total),
        exact,
    });
    let below = Affine { ty: total.ty + total.sy * f64::from(drop), ..total };
    let dropped = (drop != 0).then(|| Inherited {
        affine: below,
        // The overflow clip of a box a transform moves goes with everything inside it.
        owner: at_rest.filter(|_| !half_rows).map_or(original, |moving| moving.owner),
        moved: true,
        half_rows,
        clip: clip_for(below),
        exact,
    });
    if (moved || lift.0 != 0)
        && let Some(record) = records.get_mut(index)
    {
        record.moved = if moved { Moved::Transform } else { Moved::Lift };
        record.bounds = bounds;
        record.content_bounds = content_bounds;
        // A box that was whole where layout put it may reach past the clip where it is drawn. What
        // only the screen cuts stays whole, so that its picture is kept while it slides.
        record.clip = if record.clip.is_none() && contains_rect(record.window, screen) {
            None
        } else if window.exact.width == 0 || window.exact.height == 0 {
            Some(window.drawn)
        } else {
            let boxes = [original, rest_content].map(|rect| exact.rect(rect));
            cut(record, boxes, window, screen, reaches_past(node))?
        };
        // A zero scale collapses the box, or the clip around it: keep one pixel for admission and
        // paint nothing.
        for rect in [Some(&mut record.bounds), record.clip.as_mut()].into_iter().flatten() {
            if rect.width == 0 || rect.height == 0 {
                record.hidden = true;
                rect.width = rect.width.max(1);
                rect.height = rect.height.max(1);
            }
        }
    }
    for child in child_indices {
        let out_of_flow = records
            .get(child)
            .and_then(|record| state.nodes.get(&record.node_id))
            .is_some_and(|node| half_rows::is_out_of_flow(node));
        let next = if out_of_flow { at_rest } else { dropped.or(at_rest) };
        apply(surface, records, children, child, next)?;
    }
    Ok(())
}
