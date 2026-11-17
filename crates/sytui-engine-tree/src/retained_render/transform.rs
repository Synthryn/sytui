//! CSS `translate` and `scale` on the pixel (Kitty) route.
//!
//! The retained values are applied to placement geometry before paint nodes are built, so a
//! transformed box paints, clips and stacks like any other. Shortcuts, each a deliberate limit:
//! - the origin is the box centre (Tailwind's default); `rotate`, `skew` and 3D are not lowered;
//! - a scaled box and its media scale, but text keeps its glyph size and only follows the
//!   scaled box's centre (the raster text path has no scaled glyph form);
//! - the text of a box whose pixels moved is drawn as pixels where the box is, a surface of
//!   its own text box above it, and returns to cell glyphs the frame the transform ends. The
//!   terminal's default colours are unknown to pixels: default-colour and reverse-video text
//!   moves with its box in the colours `text::assumed_defaults` picks for the colour scheme;
//! - hit testing and layout keep the untransformed box, as `transform` does in CSS for layout;
//! - an ancestor's overflow clip moves with the transform, other clips stay in place;
//! - a flat box (cells at rest) paints its fill and border as a surface of its own while a
//!   transform moves or resizes its device rectangle, or an ancestor's, and returns to cells
//!   the frame that ends. A transform too small to change a pixel (a 0.3 px translate) leaves
//!   it cells. Border edges of unequal width are solid on that surface.
//!
//! The cell route (no pixel geometry) never calls this module: cells keep the layout box.
use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use super::model::{LengthScale, PlacementPaint, contains_rect};
use crate::{NodeKind, PaintRect};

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

    /// The rectangle's size kept, its centre moved.
    fn recentred(self, rect: PaintRect) -> PaintRect {
        let moved = self.rect(rect);
        let corner = |origin: i32, moved_extent: u32, extent: u32| {
            let shift = (i64::from(moved_extent) - i64::from(extent)) / 2;
            i32::try_from(i64::from(origin) + shift).unwrap_or(origin)
        };
        PaintRect::new(
            corner(moved.x, moved.width, rect.width),
            corner(moved.y, moved.height, rect.height),
            rect.width,
            rect.height,
        )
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
    let ty = scale.device(y_px) + y_percent / 100.0 * height + y_ch * f64::from(cell.1);
    let (cx, cy) = (f64::from(bounds.x) + width / 2.0, f64::from(bounds.y) + height / 2.0);
    Affine { sx, sy, tx: cx - sx * cx + tx, ty: cy - sy * cy + ty }
}

/// What a subtree inherits: the composed transform and the untransformed box of the nearest
/// transformed ancestor, whose overflow clip moves with it.
#[derive(Clone, Copy)]
pub(super) struct Inherited {
    affine: Affine,
    owner: PaintRect,
    /// An ancestor is a surface: a box inside it is one too, or that surface covers its cells.
    moved: bool,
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
    let outer = inherited.map_or(Affine::IDENTITY, |inherited| inherited.affine);
    let total = outer.after(local);
    let keeps_size = node.kind == NodeKind::Text;
    let bounds = total.rect(original);
    let content_bounds = if keeps_size {
        total.recentred(record.content_bounds)
    } else {
        total.rect(record.content_bounds)
    };
    // What counts is the device grid: a transform that leaves every pixel of the box where
    // layout put it (a 0.3 px translate) keeps a flat box cells.
    let moved = inherited.is_some_and(|inherited| inherited.moved)
        || bounds != original
        || content_bounds != record.content_bounds;
    let next = (total != Affine::IDENTITY).then(|| Inherited {
        affine: total,
        owner: if transformed {
            original
        } else {
            inherited.map_or(original, |inherited| inherited.owner)
        },
        moved,
    });
    let child_indices = children.get(&record.placement.id).cloned().unwrap_or_default();
    if moved {
        if let Some(record) = records.get_mut(index) {
            record.transformed = true;
            record.bounds = bounds;
            record.content_bounds = content_bounds;
            // An inherited clip inside the transformed ancestor's box is that ancestor's own
            // overflow clip: it moves with the ancestor, an outer clip stays put.
            if let (Some(clip), Some(inherited)) = (record.clip, inherited) {
                if contains_rect(inherited.owner, clip) {
                    record.clip = Some(inherited.affine.rect(clip));
                }
            }
            // A zero scale collapses the box: keep one pixel for admission and paint nothing.
            if record.bounds.width == 0 || record.bounds.height == 0 {
                record.hidden = true;
                record.bounds.width = record.bounds.width.max(1);
                record.bounds.height = record.bounds.height.max(1);
            }
        }
    }
    for child in child_indices {
        apply(state, records, children, child, next);
    }
}
