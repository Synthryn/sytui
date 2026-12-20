//! The cell backend: a paint list lowered to a composed cell screen.
//!
//! The walk follows the paint list's own structure. Clip nodes bound
//! everything beneath them, fills become cell backgrounds, gradients are
//! sampled once per cell, border nodes become box-drawing lines or solid
//! edges, and native text anchors place the text the frame laid out for them.
//! Group opacity composites against the nearest opaque fill painted behind it.
//! The compositor then orders the surfaces by layer, z-index and source order
//! and writes the cells.

use std::collections::{BTreeMap, BTreeSet};

use crate::CellInterior;

use super::{
    FramePipelineError, FrameWarning,
    cell_border::{Behind, BorderBox, Joins, palette_style},
    cell_text::{CellSidecar, empty_surface_frame},
};
use crate::{
    AnsiColorDepth, CompositeClip, CompositeFrame, CornerRadii, CustomPaintCellFallback,
    CustomPaintFallback, GradientStop, GraphicsFramePlan, LayoutRect, NativeTextAnchor, PaintColor,
    PaintIR, PaintNode, PaintRect, PaintSurface, PaintTransform, PaletteColor, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnicodeProfile, Veil, VisualLayer,
    compose,
};

mod caps;
mod sample;
mod shading;
use sample::{
    Edges, composite_clip, edges, intersect, layer_of, layout_rect, mul255, paint_rect,
    rgb_background, rgb_foreground, sample_gradient, sample_gradient_at, surround, within,
};

type Rgb = (u8, u8, u8);

/// Most distinct paint orders one frame reports; later ones add no information.
const MAX_FRAME_WARNINGS: usize = 16;

/// The least alpha a cell shadow composites at, so a faint Tailwind shadow stays visible
/// after the colour is quantized to 256 colours.
const MIN_SHADOW_ALPHA: u8 = 64;

const CELL_OPACITY_UNFADED_MESSAGE: &str = "opacity below 100% cannot be composited by ANSI cells \
     without an opaque backdrop; the content is shown without fading; remedy: give an ancestor \
     an opaque background or select a renderer that composites PaintIR opacity";

/// Placement source orders whose rounded, gradient or translucent surface the
/// graphics layer paints, so the cell layer must leave them to it.
pub(super) fn raster_owned_orders(
    pixel_paint: &PaintIR,
    graphics: &GraphicsFramePlan,
    deferred: &BTreeSet<usize>,
) -> BTreeSet<u64> {
    pixel_paint
        .iter()
        .filter(|node| match node {
            PaintNode::ClipChain(chain) => {
                chain.chain.clips().iter().any(|clip| clip.shape().radii().is_some())
            }
            PaintNode::Path(path) => path.is_drawable(),
            PaintNode::RoundedRect(rect) => !rect.outline,
            PaintNode::Gradient(_) => true,
            // A flat translucent fill (a modal scrim) or border edge is an image over the
            // cells it covers; cells would draw their line glyphs under the translucent stroke.
            PaintNode::Rect(rect) => {
                !rect.outline
                    && rect.fill.alpha != 0
                    && rect.fill.alpha != u8::MAX
                    && graphics.has_raster_coverage(node.stacking().order)
            }
            PaintNode::Image(image) => {
                image.decoded.is_some() && graphics.has_raster_coverage(image.stacking.order)
            }
            PaintNode::Shadow(shadow) => graphics.has_raster_coverage(shadow.stacking.order),
            PaintNode::OpacityGroup(group) => {
                group.opacity != u8::MAX
                    && graphics.has_opacity_raster_coverage(group.stacking.order)
            }
            _ => false,
        })
        .map(|node| node.stacking().order)
        // A surface whose image the terminal defers is drawn by cells until it lands.
        .filter(|order| {
            !graphics.raster_coverage_deferred(*order, deferred)
                && !graphics.opacity_raster_coverage_deferred(*order, deferred)
        })
        .collect()
}

/// Placement orders whose text the graphics layer draws into a surface, so
/// the cell layer must not draw it again.
pub(super) fn raster_drawn_text(
    pixel_paint: &PaintIR,
    graphics: &GraphicsFramePlan,
    deferred: &BTreeSet<usize>,
) -> BTreeSet<u64> {
    pixel_paint
        .iter()
        .filter_map(|node| match node {
            PaintNode::NativeTextAnchor(anchor) => Some(anchor.stacking.order),
            _ => None,
        })
        .filter(|order| {
            graphics.has_text_raster_coverage(*order)
                && !graphics.text_raster_coverage_deferred(*order, deferred)
        })
        .collect()
}

/// The screen the paint list lowers to.
#[derive(Clone, Copy)]
pub(super) struct Target {
    pub(super) columns: usize,
    pub(super) rows: usize,
    pub(super) profile: UnicodeProfile,
    /// The color depth of the output. Colors the walk computes (gradient
    /// samples, composited groups) are quantized to it so the screen holds what
    /// the terminal shows; with no colors, group opacity has nothing to blend.
    pub(super) depth: AnsiColorDepth,
}

/// Placement source orders whose outline ring the graphics layer paints, so
/// the cell layer does not draw a second box-drawing outline around them.
pub(super) fn raster_owned_outlines(
    pixel_paint: &PaintIR,
    graphics: &GraphicsFramePlan,
    deferred: &BTreeSet<usize>,
) -> BTreeSet<u64> {
    pixel_paint
        .iter()
        .filter_map(|node| match node {
            PaintNode::RoundedRect(rect)
                if rect.outline && graphics.has_raster_coverage(rect.stacking.order) =>
            {
                Some(rect.stacking.order)
            }
            // A ring is a spread-only shadow: the pixels are its frame, so the cell line
            // frame it falls back to must not be drawn as well.
            PaintNode::Shadow(shadow)
                if shadow.spread > 0
                    && shadow.blur_radius == 0
                    && shadow.offset.x == 0
                    && shadow.offset.y == 0
                    && graphics.has_raster_coverage(shadow.stacking.order) =>
            {
                Some(shadow.stacking.order)
            }
            _ => None,
        })
        .filter(|order| {
            !graphics.raster_coverage_deferred(*order, deferred)
                && !graphics.opacity_raster_coverage_deferred(*order, deferred)
        })
        .collect()
}

/// What the graphics layer draws, so the cells beneath leave it alone.
#[derive(Clone, Copy)]
pub(super) struct RasterOwnership<'a> {
    /// Placement orders whose surfaces are pixels.
    pub(super) orders: &'a BTreeSet<u64>,
    /// Placement orders whose outline rings are pixels.
    pub(super) outlines: &'a BTreeSet<u64>,
    /// Text anchors (by placement order) drawn as pixels.
    pub(super) text: &'a BTreeSet<u64>,
    /// Rounded boxes (by placement order) that are pixels only at their corners.
    pub(super) interiors: &'a BTreeMap<u64, CellInterior>,
}

#[expect(clippy::too_many_lines, reason = "one lowering pass: walk, borders, rings, caps")]
pub(super) fn lower_to_composite(
    paint: &PaintIR,
    sidecar: &CellSidecar,
    raster: &RasterOwnership<'_>,
    target: Target,
) -> Result<CompositeFrame, FramePipelineError> {
    let Target { columns, rows, profile, depth } = target;
    let viewport = PaintRect::new(
        0,
        0,
        u32::try_from(columns).unwrap_or(u32::MAX),
        u32::try_from(rows).unwrap_or(u32::MAX),
    );
    let mut lowering = Lowering {
        sidecar,
        raster_orders: raster.orders,
        raster_outlines: raster.outlines,
        raster_text: raster.text,
        interiors: raster.interiors,
        profile,
        depth,
        surfaces: Vec::new(),
        caps_drawn: Vec::new(),
        text_extents: Vec::new(),
        cap_cells: BTreeMap::new(),
        placements: BTreeMap::new(),
        raster_boxes: Vec::new(),
        borders: BTreeMap::new(),
        pre_fill: BTreeMap::new(),
        backdrop: Backdrop::new(columns, rows),
        empty: empty_surface_frame(profile)?,
        warnings: Vec::new(),
    };
    lowering.visit_all(paint.nodes(), Scope::new(viewport))?;
    let Lowering {
        mut surfaces, borders, pre_fill, caps_drawn, text_extents, depth, warnings, ..
    } = lowering;
    let (mut outlines, mut borders): (Vec<_>, Vec<_>) =
        borders.into_iter().partition(|(_, border)| border.yields_to_content());
    // A ring or outline around a bordered box merges into the border: one frame, ring-coloured.
    outlines.retain(|((order, _), ring)| {
        let framed = borders.iter_mut().find(|((at, _), border)| at == order && border.is_frame());
        framed.is_none_or(|(_, border)| {
            border.absorb(ring);
            false
        })
    });
    for ((order, _), border) in borders {
        border.append(
            &mut surfaces,
            order,
            layer_of(sidecar, order),
            profile,
            depth,
            &|_| false,
            &mut Joins::new(),
            pre_fill.get(&order),
        )?;
    }
    if outlines.is_empty() && caps_drawn.is_empty() {
        return Ok(compose(columns, rows, &surfaces)?.with_warnings(warnings));
    }
    // Rings, outlines and caps are decoration: CSS never draws them over content text. The
    // content is composed first, and a decoration yields the cells (a ring side, a cap) that hold
    // a glyph.
    let content = compose(columns, rows, &surfaces)?;
    let content_text = |x: i32, y: i32| {
        let (Ok(column), Ok(row)) = (usize::try_from(x), usize::try_from(y)) else { return None };
        content.screen().text_at(row, column)
    };
    let holds_glyph =
        |x: i32, y: i32| content_text(x, y).is_some_and(|text| !text.trim().is_empty());
    let side_blocked = |edge: crate::LayoutRect| {
        (0..edge.height).any(|dy| {
            (0..edge.width).any(|dx| {
                let at = |origin: i32, step: u32| {
                    origin.saturating_add(i32::try_from(step).unwrap_or(i32::MAX))
                };
                holds_glyph(at(edge.x, dx), at(edge.y, dy))
            })
        })
    };
    let mut joins = Joins::new();
    for ((order, _), border) in outlines {
        border.append(
            &mut surfaces,
            order,
            layer_of(sidecar, order),
            profile,
            depth,
            &side_blocked,
            &mut joins,
            None,
        )?;
    }
    for DrawnCap { cell, bounds, order, z_index, at_box, raised } in caps_drawn {
        match content_text(cell.x, cell.y) {
            None => surfaces.extend(at_box),
            // A blank of text painted above the box is that text's: no cap shows through it.
            // shortcut: text laid out inside the box counts as the box's own, whatever its source.
            Some(text) if text.trim().is_empty() => {
                let above = text_extents.iter().any(|text| {
                    (text.z_index, text.order) > (z_index, order)
                        && intersect(text.cells, cell) == Some(cell)
                        && !within(text.cells, bounds)
                });
                if !above {
                    surfaces.extend(raised);
                }
            }
            Some(_) => {}
        }
    }
    Ok(compose(columns, rows, &surfaces)?.with_warnings(warnings))
}

/// The surfaces of a cap cell and the box that owns it.
struct DrawnCap {
    cell: PaintRect,
    bounds: PaintRect,
    order: u64,
    z_index: i32,
    /// Composed only where no glyph sits: at the box's paint order.
    at_box: Vec<PaintSurface>,
    /// Raised above a blank of the box's own text.
    raised: Vec<PaintSurface>,
}

/// The cells a text placement paints, with its stacking.
struct TextExtent {
    cells: PaintRect,
    order: u64,
    z_index: i32,
}

/// What the walk has established about the nodes beneath a paint node.
#[derive(Clone, Copy)]
struct Scope {
    clip: PaintRect,
    /// Product of the enclosing group opacities; `u8::MAX` outside any group.
    alpha: u8,
    /// Raster fills only occlude ANSI text when every enclosing group is opaque.
    opaque_groups: bool,
    /// The opaque color behind the outermost enclosing group, taken when the
    /// group opened. Outside any group the backdrop is read per cell from
    /// what the walk has painted there.
    base: Option<Rgb>,
    /// The unfaded color of the content painted so far inside the group.
    layer: Option<Rgb>,
    /// An enclosing translucent group is one image of the graphics layer. Its fills are
    /// in that image, so cells paint none of them; cell glyphs sit above it and are faded.
    pixels: bool,
}

impl Scope {
    const fn new(clip: PaintRect) -> Self {
        Self { clip, alpha: u8::MAX, opaque_groups: true, base: None, layer: None, pixels: false }
    }

    const fn in_group(&self) -> bool {
        self.alpha != u8::MAX
    }
}

/// A color as it shows on the screen, and as the group's content before fading.
#[derive(Clone, Copy)]
struct Shaded {
    visible: Rgb,
    content: Rgb,
    /// The color is translucent but nothing opaque lies behind it, so it shows as authored.
    unfaded: bool,
}

/// The visible color of every cell the walk has painted so far: the backdrop
/// a later translucent paint composites against. It is per cell, so a paint
/// is never composited against a sibling it does not overlap.
struct Backdrop {
    columns: usize,
    rows: usize,
    cells: Vec<Option<Rgb>>,
}

impl Backdrop {
    fn new(columns: usize, rows: usize) -> Self {
        Self { columns, rows, cells: vec![None; columns.saturating_mul(rows)] }
    }

    fn index(&self, x: i32, y: i32) -> Option<usize> {
        let (x, y) = (usize::try_from(x).ok()?, usize::try_from(y).ok()?);
        (x < self.columns && y < self.rows).then(|| y * self.columns + x)
    }

    /// The color at the middle cell of `rect`.
    fn at(&self, rect: PaintRect) -> Option<Rgb> {
        let middle_x = rect.x.saturating_add(i32::try_from(rect.width / 2).unwrap_or(0));
        let middle_y = rect.y.saturating_add(i32::try_from(rect.height / 2).unwrap_or(0));
        self.cells.get(self.index(middle_x, middle_y)?).copied().flatten()
    }

    fn paint(&mut self, rect: PaintRect, color: Rgb) {
        self.set(rect, Some(color));
    }

    fn clear(&mut self, rect: PaintRect) {
        self.set(rect, None);
    }

    fn set(&mut self, rect: PaintRect, color: Option<Rgb>) {
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                if let Some(index) = self.index(x, y) {
                    self.cells[index] = color;
                }
            }
        }
    }
}

/// Composite one color of alpha `alpha` into the scope.
///
/// Outside a group the color blends over `backdrop`, what lies behind it on
/// screen. Inside a group it blends over the group's content so far, then the
/// whole group fades into the color behind the group. Without an opaque color
/// behind it the color shows as authored and is marked `unfaded`.
/// Returns `None` for a fully transparent color.
fn shade(scope: &Scope, backdrop: Option<Rgb>, color: Rgb, alpha: u8) -> Option<Shaded> {
    if alpha == 0 {
        return None;
    }
    let unfaded = Shaded { visible: color, content: color, unfaded: true };
    if !scope.in_group() {
        return Some(match backdrop {
            _ if alpha == u8::MAX => Shaded { unfaded: false, ..unfaded },
            Some(under) => {
                let visible = mix(color, under, alpha);
                Shaded { visible, content: visible, unfaded: false }
            }
            None => unfaded,
        });
    }
    // A group only opens over a known backdrop.
    let Some(base) = scope.base else { return Some(unfaded) };
    let content = match scope.layer {
        Some(layer) => mix(color, layer, alpha),
        None if alpha == u8::MAX => color,
        None => mix(color, base, alpha),
    };
    Some(Shaded { visible: mix(content, base, scope.alpha), content, unfaded: false })
}

/// Make a painted color the content later paint in the same group blends over.
const fn adopt(scope: &mut Scope, shaded: Shaded) {
    if scope.in_group() {
        scope.layer = Some(shaded.content);
    }
}

/// `over` at `alpha` on top of `under`, rounded to the nearest channel value.
fn mix(over: Rgb, under: Rgb, alpha: u8) -> Rgb {
    let channel = |over: u8, under: u8| {
        let alpha = u16::from(alpha);
        let value = (u16::from(over) * alpha + u16::from(under) * (255 - alpha) + 127) / 255;
        u8::try_from(value).unwrap_or(u8::MAX)
    };
    (channel(over.0, under.0), channel(over.1, under.1), channel(over.2, under.2))
}

/// Record that the paint of `order` shows unfaded for want of a backdrop.
fn note_unfaded(warnings: &mut Vec<FrameWarning>, order: u64) {
    if warnings.len() < MAX_FRAME_WARNINGS && warnings.iter().all(|w| w.source_order() != order) {
        warnings.push(FrameWarning::new(
            super::STYLE_UNSUPPORTED_PROPERTY_CODE,
            order,
            CELL_OPACITY_UNFADED_MESSAGE,
        ));
    }
}

/// What the walk has learned about one placement from its own paint nodes.
#[derive(Clone, Copy, Default)]
struct PlacementState {
    radii: CornerRadii,
    boxed: bool,
}

struct Lowering<'a> {
    sidecar: &'a CellSidecar,
    raster_orders: &'a BTreeSet<u64>,
    raster_outlines: &'a BTreeSet<u64>,
    /// Text anchors (by placement order) the graphics layer draws as pixels.
    raster_text: &'a BTreeSet<u64>,
    interiors: &'a BTreeMap<u64, CellInterior>,
    profile: UnicodeProfile,
    depth: AnsiColorDepth,
    surfaces: Vec<PaintSurface>,
    /// The surfaces of each cap cell, composed only where no glyph sits: at the box's paint order,
    /// and raised above a blank of the box's own text.
    caps_drawn: Vec<DrawnCap>,
    /// The cells each text placement covers, to tell a blank of the box's own text from one
    /// painted above the box.
    text_extents: Vec<TextExtent>,
    /// The rounded end drawn at a cap cell: its glyph, the fill it shows, and what lies beyond it.
    cap_cells: BTreeMap<(i32, i32), (char, Rgb, Option<Rgb>)>,
    placements: BTreeMap<u64, PlacementState>,
    /// Boxes of placements the graphics layer owns, in paint order.
    raster_boxes: Vec<PaintRect>,
    /// Borders and outlines by placement order; an outline is its own box.
    borders: BTreeMap<(u64, bool), BorderBox>,
    /// The perimeter colours behind each filled box, taken just before its first fill: what its
    /// drawn border lines sit on.
    pre_fill: BTreeMap<u64, Behind>,
    backdrop: Backdrop,
    empty: TextFrame,
    warnings: Vec<FrameWarning>,
}

impl Lowering<'_> {
    fn visit_all(
        &mut self,
        nodes: &[PaintNode],
        mut scope: Scope,
    ) -> Result<(), FramePipelineError> {
        for node in nodes {
            self.visit(node, &mut scope)?;
        }
        Ok(())
    }

    fn visit(&mut self, node: &PaintNode, scope: &mut Scope) -> Result<(), FramePipelineError> {
        let stacking = node.stacking();
        let order = stacking.order;
        if self.sidecar.hidden_fallback_orders.contains(&order) {
            return Ok(());
        }
        match node {
            PaintNode::Clip(clip) => {
                if let Some(clip) = intersect(scope.clip, clip.rect) {
                    self.visit_all(node.children(), Scope { clip, ..*scope })?;
                }
            }
            PaintNode::ClipChain(chain) => {
                if chain.chain.is_effectively_empty() {
                    return Ok(());
                }
                let state = self.placements.entry(order).or_default();
                for radii in chain.chain.clips().iter().filter_map(|clip| clip.shape().radii()) {
                    state.radii = radii;
                }
                let clip = match chain.chain.effective_bounds() {
                    Some(bounds) => intersect(scope.clip, bounds),
                    None => Some(scope.clip),
                };
                if let Some(clip) = clip {
                    self.visit_all(node.children(), Scope { clip, ..*scope })?;
                }
            }
            PaintNode::Transform(transform) => {
                // Cells cannot be transformed; only an identity transform has a cell meaning.
                if transform.transform == PaintTransform::identity() {
                    self.visit_all(node.children(), *scope)?;
                }
            }
            PaintNode::OpacityGroup(group) => {
                let mut inner = *scope;
                inner.opaque_groups &= group.opacity == u8::MAX;
                if group.opacity != u8::MAX {
                    self.note_box(order, group.bounds);
                    inner.pixels |= self.raster_orders.contains(&order);
                    // Without colors there is nothing to blend, so the group's
                    // content shows as authored.
                    if self.depth != AnsiColorDepth::Monochrome {
                        if !scope.in_group() {
                            inner.base = intersect(scope.clip, group.bounds)
                                .and_then(|visible| self.backdrop.at(visible));
                        }
                        // Over an unknown backdrop there is nothing to fade
                        // into: the content shows as authored.
                        if scope.in_group() || inner.base.is_some() {
                            inner.alpha = mul255(scope.alpha, group.opacity);
                            inner.layer = None;
                        } else if !inner.pixels {
                            note_unfaded(&mut self.warnings, order);
                        }
                    }
                }
                self.visit_all(node.children(), inner)?;
            }
            PaintNode::Rect(_)
            | PaintNode::RoundedRect(_)
            | PaintNode::Gradient(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::Path(_)
            | PaintNode::Custom(_)
            | PaintNode::Image(_)
            | PaintNode::Shadow(_)
            | PaintNode::CellSurface(_) => self.visit_leaf(node, scope)?,
        }
        Ok(())
    }

    /// Paint one node that owns no children.
    fn visit_leaf(
        &mut self,
        node: &PaintNode,
        scope: &mut Scope,
    ) -> Result<(), FramePipelineError> {
        let stacking = node.stacking();
        let order = stacking.order;
        let z_index = stacking.z_index;
        match node {
            PaintNode::Rect(rect) => match rect.border_edge {
                Some(edge) => {
                    if let Some(border) = self.border(
                        order,
                        rect.outline,
                        scope,
                        z_index,
                        rect.bounds,
                        rect.fill,
                        rect.ascii_lines,
                    ) {
                        border.set_edge(edge, rect.bounds, rect.line_style);
                        if !rect.outline {
                            self.restore_behind(order, rect.bounds, scope.clip);
                        }
                    }
                }
                None => self.fill(order, z_index, scope, rect.bounds, rect.fill),
            },
            PaintNode::RoundedRect(rect) => {
                self.placements.entry(order).or_default().radii = rect.radii;
                if rect.stroke == 0 {
                    self.note_box(order, rect.bounds);
                    let caps = self.caps(order, scope, rect.bounds, rect.fill, rect.cell_caps);
                    self.fill(order, z_index, scope, rect.bounds, rect.fill);
                    self.draw_caps(order, z_index, rect.bounds, rect.fill, caps)?;
                } else if let Some(ring) = self.border(
                    order,
                    false,
                    scope,
                    z_index,
                    rect.bounds,
                    rect.fill,
                    rect.ascii_lines,
                ) {
                    ring.set_ring(rect.bounds, rect.stroke, rect.radii, rect.line_style);
                    if rect.stroke == 1 {
                        self.restore_ring_behind(order, rect.bounds, scope.clip);
                    }
                }
            }
            PaintNode::Gradient(gradient) => {
                self.note_box(order, gradient.bounds);
                self.gradient(order, z_index, scope, gradient);
            }
            PaintNode::NativeTextAnchor(anchor) => self.text(anchor, scope),
            PaintNode::Path(path) => {
                if !self.raster_orders.contains(&order)
                    && let Some(alt) = &path.alt
                {
                    let (bounds, summary) = self
                        .sidecar
                        .icon_cells
                        .get(&order)
                        .map_or((path.bounds, alt.as_str()), |(bounds, glyph)| {
                            (*bounds, glyph.as_deref().unwrap_or(alt))
                        });
                    self.summary(order, z_index, scope, bounds, summary, TextStyle::default())?;
                }
            }
            PaintNode::Custom(custom) => self.custom(order, z_index, scope, custom)?,
            PaintNode::Image(image) => {
                if !self.raster_orders.contains(&order) {
                    self.summary(
                        order,
                        z_index,
                        scope,
                        image.bounds,
                        image.alt.as_deref().unwrap_or("Image"),
                        TextStyle::default(),
                    )?;
                }
            }
            PaintNode::Shadow(shadow) => self.shadow(order, z_index, scope, shadow),
            PaintNode::CellSurface(_)
            | PaintNode::Clip(_)
            | PaintNode::ClipChain(_)
            | PaintNode::Transform(_)
            | PaintNode::OpacityGroup(_) => {}
        }
        Ok(())
    }

    /// Record the box of a placement the graphics layer owns.
    fn note_box(&mut self, order: u64, bounds: PaintRect) {
        if !self.raster_orders.contains(&order) {
            return;
        }
        let state = self.placements.entry(order).or_default();
        if !state.boxed {
            state.boxed = true;
            self.raster_boxes.push(bounds);
        }
    }

    /// The border being gathered for a placement, unless the graphics layer
    /// paints it or its color is transparent. A border authored in the
    /// terminal's own foreground is transparent paint that still draws.
    #[expect(clippy::too_many_arguments, reason = "one border edge needs its whole paint context")]
    fn border(
        &mut self,
        order: u64,
        outline: bool,
        scope: &Scope,
        z_index: i32,
        bounds: PaintRect,
        color: PaintColor,
        ascii: bool,
    ) -> Option<&mut BorderBox> {
        if (!outline && self.raster_orders.contains(&order))
            || (outline && self.raster_outlines.contains(&order))
        {
            return None;
        }
        let radii = self.placements.get(&order).map(|state| state.radii);
        let border = match self.borders.entry((order, outline)) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                if color.alpha == 0 && color.palette == Some(PaletteColor::Default) {
                    entry.insert(BorderBox::terminal_default(scope.clip, z_index))
                } else {
                    let rgb = (color.red, color.green, color.blue);
                    let behind =
                        intersect(scope.clip, bounds).and_then(|visible| self.backdrop.at(visible));
                    let shaded = shade(scope, behind, rgb, color.alpha)?;
                    if shaded.unfaded {
                        note_unfaded(&mut self.warnings, order);
                    }
                    let (red, green, blue) = shaded.visible;
                    entry.insert(BorderBox::new(
                        PaintColor::rgb(red, green, blue),
                        color.palette,
                        scope.clip,
                        z_index,
                    ))
                }
            }
        };
        border.set_ascii(ascii);
        if outline {
            border.yield_to_content();
        }
        if let Some(radii) = radii
            && !border.has_radii()
        {
            border.set_radii(radii);
        }
        Some(border)
    }

    /// Paint each cell of `rect` with the color already behind it, in runs of equal cells.
    fn keep_behind(&mut self, order: u64, z_index: i32, rect: PaintRect) {
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            let mut run: Option<(PaintRect, Option<Rgb>)> = None;
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                let cell = PaintRect::new(x, y, 1, 1);
                let behind = self.backdrop.at(cell);
                run = match run {
                    Some((cells, color)) if color == behind => {
                        Some((PaintRect::new(cells.x, y, cells.width + 1, 1), color))
                    }
                    previous => {
                        if let Some((cells, color)) = previous {
                            self.push_behind(order, z_index, cells, color);
                        }
                        Some((cell, behind))
                    }
                };
            }
            if let Some((cells, color)) = run {
                self.push_behind(order, z_index, cells, color);
            }
        }
    }

    fn push_behind(&mut self, order: u64, z_index: i32, rect: PaintRect, behind: Option<Rgb>) {
        let style = behind.map_or_else(
            || TextStyle::new(crate::COMPACT_STYLE_MARKER),
            |behind| rgb_background(behind, self.depth),
        );
        self.push_background(order, z_index, rect, style);
    }

    /// Fade the glyphs of the text cells painted before this translucent fill. With an image
    /// drawing the fill the glyphs would stay bright, as images sit below them; without one
    /// (`background`) the cell backgrounds fade too, so the page keeps its text under the fill.
    fn push_veil(
        &mut self,
        order: u64,
        z_index: i32,
        rect: PaintRect,
        color: PaintColor,
        background: bool,
    ) {
        if self.depth == AnsiColorDepth::Monochrome {
            return;
        }
        let veil = Veil {
            bounds: layout_rect(rect),
            color: (color.red, color.green, color.blue),
            alpha: u8::MAX - color.alpha,
            depth: self.depth,
            background,
        };
        self.surfaces.push(
            PaintSurface::new(self.empty.clone(), layer_of(self.sidecar, order), order)
                .with_z_index(z_index)
                .with_origin(rect.x, rect.y)
                .with_veil(veil),
        );
    }

    fn push_background(&mut self, order: u64, z_index: i32, rect: PaintRect, style: TextStyle) {
        let surface = self.background_surface(order, z_index, rect, style);
        self.surfaces.push(surface);
    }

    fn background_surface(
        &self,
        order: u64,
        z_index: i32,
        rect: PaintRect,
        style: TextStyle,
    ) -> PaintSurface {
        let clip = composite_clip(rect);
        PaintSurface::new(self.empty.clone(), layer_of(self.sidecar, order), order)
            .with_z_index(z_index)
            .with_origin(rect.x, rect.y)
            .with_clip(clip)
            .with_background(layout_rect(rect), style)
            .with_background_clip(clip)
    }

    fn text(&mut self, anchor: &NativeTextAnchor, scope: &Scope) {
        let order = anchor.stacking.order;

        let Some(frame) = self.sidecar.text(order) else { return };
        let frame = frame.clone();
        let mut bounds = anchor.bounds;
        if self.sidecar.is_overflowing(order) {
            // A fallback line is one grapheme per cell, wider than the shaped box it replaces;
            // the scope's clip still bounds it.
            bounds.width = bounds.width.max(u32::try_from(frame.columns()).unwrap_or(u32::MAX));
        }
        self.push_text(order, anchor.stacking.z_index, scope, bounds, frame);
    }

    fn push_text(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        bounds: PaintRect,
        frame: TextFrame,
    ) {
        // Text never paints outside the anchor's box, however the frame wrapped.
        let Some(clip) = intersect(scope.clip, bounds) else { return };
        let laid = PaintRect::new(
            bounds.x,
            bounds.y,
            u32::try_from(frame.columns()).unwrap_or(u32::MAX),
            u32::try_from(frame.rows()).unwrap_or(u32::MAX),
        );
        if let Some(cells) = intersect(clip, laid) {
            self.text_extents.push(TextExtent { cells, order, z_index });
        }
        let mut surface = PaintSurface::new(frame, layer_of(self.sidecar, order), order)
            .with_z_index(z_index)
            .with_origin(bounds.x, bounds.y)
            .with_clip(composite_clip(clip));
        if self.raster_orders.contains(&order) {
            self.note_box(order, bounds);
            // The image draws the box's fill and rounds its corners; a cell background of the
            // same colour would square the corner cell the text sits in.
            surface = surface.with_fill_hidden();
        }
        if self.raster_boxes.iter().any(|raster| within(bounds, *raster)) {
            surface = surface.with_inverse_hidden();
        }
        let concealed = self.raster_text.contains(&order);
        if concealed {
            // The surface draws the glyphs; the cells keep the text so
            // selection, copy and the native frame still read it.
            surface = surface.with_concealed();
        }
        // A group that is one image holds the background of its text, at the group's
        // opacity; a glyph the cells draw above it takes the faded colour itself. Over
        // an unknown backdrop the alpha is whole and only the background goes.
        if scope.pixels || (scope.in_group() && !concealed) {
            surface = surface.with_fade(crate::Fade {
                backdrop: scope.base.unwrap_or_default(),
                alpha: scope.alpha,
                depth: self.depth,
                background: !scope.pixels,
            });
        }
        self.surfaces.push(surface);
    }

    /// Lower a custom paint node to the cell fallback its author declared, or
    /// to a one-line semantic summary when it declared none.
    fn custom(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        custom: &crate::CustomPaintNode,
    ) -> Result<(), FramePipelineError> {
        let bounds = custom.bounds();
        let scope_clip = custom.clip().map_or(Some(scope.clip), |clip| intersect(scope.clip, clip));
        let Some(clip) = scope_clip else { return Ok(()) };
        let scope_here = Scope { clip, ..*scope };
        match custom.registration().fallback() {
            Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color })) => {
                let mut inner = scope_here;
                self.fill(order, z_index, &mut inner, bounds, *color);
                Ok(())
            }
            Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
                text,
                foreground,
                background,
            })) => {
                let mut style =
                    rgb_foreground((foreground.red, foreground.green, foreground.blue), self.depth);
                if background.alpha == u8::MAX {
                    let background = rgb_background(
                        (background.red, background.green, background.blue),
                        self.depth,
                    );
                    style = TextStyle::new(style.id() | background.id());
                }
                self.summary(order, z_index, &scope_here, bounds, text, style)
            }
            Some(CustomPaintFallback::Unsupported { .. }) | None => {
                let semantics = custom.semantics();
                let summary = match semantics.value() {
                    Some(value) => format!("{}: {value}", semantics.label()),
                    None => semantics.label().to_owned(),
                };
                if summary.is_empty() {
                    return Ok(());
                }
                self.summary(order, z_index, &scope_here, bounds, &summary, TextStyle::default())
            }
        }
    }

    fn summary(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        bounds: PaintRect,
        text: &str,
        style: TextStyle,
    ) -> Result<(), FramePipelineError> {
        if bounds.width == 0 || bounds.height == 0 || text.is_empty() {
            return Ok(());
        }
        let run = TextRun::new(text, style)?;
        let width = usize::try_from(bounds.width).unwrap_or(usize::MAX);
        let frame = TextRunBuffer::new(&[run], self.profile)?
            .layout(width, TextLayoutOptions::default())?;
        self.push_text(order, z_index, scope, bounds, frame);
        Ok(())
    }
}

#[cfg(test)]
mod tests;
