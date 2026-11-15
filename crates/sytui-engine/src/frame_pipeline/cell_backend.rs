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

use crate::graphics_frame::CellInterior;

use super::{
    FramePipelineError, FrameWarning,
    cell_border::{BorderBox, palette_style},
    cell_text::{CellSidecar, empty_surface_frame},
};
use crate::{
    AnsiColorDepth, CompositeClip, CompositeFrame, CornerRadii, CustomPaintCellFallback,
    CustomPaintFallback, GradientStop, GraphicsFramePlan, LayoutRect, NativeTextAnchor, PaintColor,
    PaintIR, PaintNode, PaintRect, PaintSurface, PaintTransform, PaletteColor, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnicodeProfile, VisualLayer, compose,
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
            PaintNode::RoundedRect(_) | PaintNode::Gradient(_) => true,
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

/// What the graphics layer draws, so the cells beneath leave it alone.
#[derive(Clone, Copy)]
pub(super) struct RasterOwnership<'a> {
    /// Placement orders whose surfaces are pixels.
    pub(super) orders: &'a BTreeSet<u64>,
    /// Text anchors (by placement order) drawn as pixels.
    pub(super) text: &'a BTreeSet<u64>,
    /// Rounded boxes (by placement order) that are pixels only at their corners.
    pub(super) interiors: &'a BTreeMap<u64, CellInterior>,
}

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
        raster_text: raster.text,
        interiors: raster.interiors,
        profile,
        depth,
        surfaces: Vec::new(),
        placements: BTreeMap::new(),
        raster_boxes: Vec::new(),
        borders: BTreeMap::new(),
        backdrop: Backdrop::new(columns, rows),
        empty: empty_surface_frame(profile)?,
        warnings: Vec::new(),
    };
    lowering.visit_all(paint.nodes(), Scope::new(viewport))?;
    let Lowering { mut surfaces, borders, depth, warnings, .. } = lowering;
    for ((order, _), border) in borders {
        border.append(&mut surfaces, order, layer_of(sidecar, order), profile, depth)?;
    }
    Ok(compose(columns, rows, &surfaces)?.with_warnings(warnings))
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
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                if let Some(index) = self.index(x, y) {
                    self.cells[index] = Some(color);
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
    /// Text anchors (by placement order) the graphics layer draws as pixels.
    raster_text: &'a BTreeSet<u64>,
    interiors: &'a BTreeMap<u64, CellInterior>,
    profile: UnicodeProfile,
    depth: AnsiColorDepth,
    surfaces: Vec<PaintSurface>,
    placements: BTreeMap<u64, PlacementState>,
    /// Boxes of placements the graphics layer owns, in paint order.
    raster_boxes: Vec<PaintRect>,
    /// Borders and outlines by placement order; an outline is its own box.
    borders: BTreeMap<(u64, bool), BorderBox>,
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
        let z_index = stacking.z_index;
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
                    )? {
                        border.set_edge(edge, rect.bounds, rect.line_style);
                    }
                }
                None => self.fill(order, z_index, scope, rect.bounds, rect.fill)?,
            },
            PaintNode::RoundedRect(rect) => {
                self.placements.entry(order).or_default().radii = rect.radii;
                if rect.stroke == 0 {
                    self.note_box(order, rect.bounds);
                    self.fill(order, z_index, scope, rect.bounds, rect.fill)?;
                } else if let Some(ring) = self.border(
                    order,
                    false,
                    scope,
                    z_index,
                    rect.bounds,
                    rect.fill,
                    rect.ascii_lines,
                )? {
                    ring.set_ring(rect.bounds, rect.stroke, rect.radii, rect.line_style);
                }
            }
            PaintNode::Gradient(gradient) => {
                self.note_box(order, gradient.bounds);
                self.gradient(order, z_index, scope, gradient)?;
            }
            PaintNode::NativeTextAnchor(anchor) => self.text(anchor, scope)?,
            PaintNode::Path(path) => {
                if !self.raster_orders.contains(&order) {
                    if let Some(alt) = &path.alt {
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
            PaintNode::CellSurface(_) => {}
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
    ) -> Result<Option<&mut BorderBox>, FramePipelineError> {
        // The graphics layer draws no outline, so cells always do; it does draw the borders it owns.
        if !outline && self.raster_orders.contains(&order) {
            return Ok(None);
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
                    let Some(shaded) = shade(scope, behind, rgb, color.alpha) else {
                        return Ok(None);
                    };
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
        if let Some(radii) = radii {
            if !border.has_radii() {
                border.set_radii(radii);
            }
        }
        Ok(Some(border))
    }

    fn fill(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        bounds: PaintRect,
        color: PaintColor,
    ) -> Result<(), FramePipelineError> {
        let Some(rect) = intersect(scope.clip, bounds) else { return Ok(()) };
        // Cells fill a box whose pixels are only its corners. A corner cell
        // keeps the color behind the box: its image sits above cell backgrounds
        // and is transparent outside the arc. A box the pixel route moved is
        // not this one.
        let interiors = self.interiors;
        let interior = interiors.get(&order).filter(|interior| {
            interior.bounds == bounds
                && self.raster_orders.contains(&order)
                && scope.opaque_groups
                && color.alpha == u8::MAX
        });
        if let Some(interior) = interior {
            let mut corners = Vec::new();
            for corner in interior.corners.iter().filter_map(|corner| intersect(rect, *corner)) {
                for row in 0..corner.height {
                    for column in 0..corner.width {
                        let cell = PaintRect::new(
                            corner.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX)),
                            corner.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX)),
                            1,
                            1,
                        );
                        corners.push((cell, self.backdrop.at(cell)));
                    }
                }
            }
            self.fill_cells(order, z_index, scope, rect, color);
            for (cell, behind) in corners {
                let style = behind.map_or_else(
                    || TextStyle::new(crate::render::COMPACT_STYLE_MARKER),
                    |behind| rgb_background(behind, self.depth),
                );
                self.push_background(order, z_index, cell, style);
                if let Some(behind) = behind {
                    self.backdrop.paint(cell, behind);
                }
            }
            return Ok(());
        }
        if self.raster_orders.contains(&order) {
            // Graphics sit below ANSI glyphs, so opaque fills must erase the
            // underlay. The cells keep the color behind the box, which shows
            // wherever its image is transparent (outside a rounded corner).
            if scope.opaque_groups && color.alpha == u8::MAX {
                let style = self.backdrop.at(rect).map_or_else(
                    || TextStyle::new(crate::render::COMPACT_STYLE_MARKER),
                    |behind| rgb_background(behind, self.depth),
                );
                self.push_background(order, z_index, rect, style);
            }
            return Ok(());
        }
        if scope.pixels {
            // The group's image holds the fill at the group's opacity. The cells keep what
            // is behind the group, and an opaque fill still drops the glyphs it covers.
            if color.alpha == u8::MAX {
                self.keep_behind(order, z_index, rect);
            }
            return Ok(());
        }
        if color.alpha == 0 {
            // Only an explicit `default` fills: it clears what lies beneath
            // with the terminal's own background. Plain transparency does not.
            if color.palette == Some(PaletteColor::Default) {
                let style = TextStyle::new(crate::render::COMPACT_STYLE_MARKER);
                self.push_background(order, z_index, rect, style);
            }
            return Ok(());
        }
        self.fill_cells(order, z_index, scope, rect, color);
        Ok(())
    }

    /// Paint `rect` (already clipped) with `color` composited over what lies behind.
    fn fill_cells(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        rect: PaintRect,
        color: PaintColor,
    ) {
        let rgb = (color.red, color.green, color.blue);
        let behind = self.backdrop.at(rect);
        let Some(shaded) = shade(scope, behind, rgb, color.alpha) else { return };
        if shaded.unfaded {
            note_unfaded(&mut self.warnings, order);
        }
        // A palette color keeps its palette identity while nothing composited it.
        let (red, green, blue) = shaded.visible;
        let style =
            palette_style(color.palette, PaintColor::rgb(red, green, blue), true, self.depth);
        self.push_background(order, z_index, rect, style);
        self.backdrop.paint(rect, shaded.visible);
        adopt(scope, shaded);
    }

    /// Paint a gradient as one background color per cell, sampled at the cell
    /// center. Adjacent cells of one color share a surface.
    fn gradient(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        gradient: &crate::Gradient,
    ) -> Result<(), FramePipelineError> {
        let Some(rect) = intersect(scope.clip, gradient.bounds) else { return Ok(()) };
        if self.raster_orders.contains(&order) {
            if scope.opaque_groups
                && !gradient.stops.is_empty()
                && gradient.stops.iter().all(|stop| stop.color.alpha == u8::MAX)
            {
                self.push_background(
                    order,
                    z_index,
                    rect,
                    TextStyle::new(crate::render::COMPACT_STYLE_MARKER),
                );
            }
            return Ok(());
        }
        let mut run: Option<(PaintRect, Rgb)> = None;
        for row in 0..rect.height {
            let y = rect.y + i32::try_from(row).unwrap_or(0);
            for column in 0..rect.width {
                let x = rect.x + i32::try_from(column).unwrap_or(0);
                let [red, green, blue, alpha] = sample_gradient(gradient, x, y);
                let behind = self.backdrop.at(PaintRect::new(x, y, 1, 1));
                let shaded = shade(scope, behind, (red, green, blue), alpha);
                if shaded.is_some_and(|shaded| shaded.unfaded) {
                    note_unfaded(&mut self.warnings, order);
                }
                let shaded = shaded.map(|shaded| shaded.visible);
                if let Some(color) = shaded {
                    self.backdrop.paint(PaintRect::new(x, y, 1, 1), color);
                }
                run = match (run, shaded) {
                    (Some((cells, color)), Some(next)) if color == next && cells.y == y => {
                        Some((PaintRect::new(cells.x, y, cells.width + 1, 1), color))
                    }
                    (previous, next) => {
                        if let Some((cells, color)) = previous {
                            self.push_background(
                                order,
                                z_index,
                                cells,
                                rgb_background(color, self.depth),
                            );
                        }
                        next.map(|color| (PaintRect::new(x, y, 1, 1), color))
                    }
                };
            }
            if let Some((cells, color)) = run.take() {
                self.push_background(order, z_index, cells, rgb_background(color, self.depth));
            }
        }
        // Content inside a group over the gradient blends over its middle color.
        if scope.in_group() {
            let middle = sample_gradient_at(gradient, 0.5, 0.5);
            if let Some(shaded) = shade(scope, None, (middle[0], middle[1], middle[2]), middle[3]) {
                adopt(scope, shaded);
            }
        }
        Ok(())
    }

    /// Paint a box shadow as background cells composited over what lies behind.
    ///
    /// A cell shadow is an approximation. Its offset and spread arrive in whole
    /// cells (the lowering applies D-05, so a non-zero length is at least one
    /// cell); the blur has no cell form and is dropped. An outer shadow covers the
    /// source box moved by the offset and grown by the spread on every side, minus
    /// the source box itself, which keeps its own paint. An inset shadow covers the
    /// source box minus the same box shrunk by the spread and moved by the offset,
    /// so it hugs the padding-box edge the offset points away from. Corner radii
    /// are ignored: the region is cells. A translucent colour is raised to
    /// [`MIN_SHADOW_ALPHA`], or a 10% shadow would round to the backdrop's own
    /// palette entry at 256 colours and vanish. With no opaque backdrop behind a
    /// cell the colour shows as authored, as for every translucent cell paint.
    fn shadow(&mut self, order: u64, z_index: i32, scope: &Scope, shadow: &crate::Shadow) {
        // The graphics layer draws the shadows it owns, and all of a faded group it owns.
        if shadow.color.alpha == 0 || scope.pixels || self.raster_orders.contains(&order) {
            return;
        }
        let alpha = shadow.color.alpha.max(MIN_SHADOW_ALPHA);
        let rgb = (shadow.color.red, shadow.color.green, shadow.color.blue);
        let source = edges(shadow.bounds);
        let (dx, dy) = (i64::from(shadow.offset.x), i64::from(shadow.offset.y));
        let spread = i64::from(shadow.spread);
        let moved =
            |(left, top, right, bottom): Edges| (left + dx, top + dy, right + dx, bottom + dy);
        let grown = |(left, top, right, bottom): Edges, by: i64| {
            (left - by, top - by, right + by, bottom + by)
        };
        let regions = if shadow.inset {
            surround(source, moved(grown(source, -spread)))
        } else {
            surround(moved(grown(source, spread)), source)
        };
        for region in regions {
            let Some(rect) = paint_rect(region).and_then(|rect| intersect(scope.clip, rect)) else {
                continue;
            };
            self.shade_cells(order, z_index, scope, rect, rgb, alpha);
        }
    }

    /// Composite `rgb` at `alpha` over each cell of `rect` and paint runs of equal cells.
    fn shade_cells(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        rect: PaintRect,
        rgb: Rgb,
        alpha: u8,
    ) {
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            let mut run: Option<(PaintRect, Rgb)> = None;
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                let cell = PaintRect::new(x, y, 1, 1);
                let shaded = shade(scope, self.backdrop.at(cell), rgb, alpha);
                if shaded.is_some_and(|shaded| shaded.unfaded) {
                    note_unfaded(&mut self.warnings, order);
                }
                let visible = shaded.map(|shaded| shaded.visible);
                if let Some(color) = visible {
                    self.backdrop.paint(cell, color);
                }
                run = match (run, visible) {
                    (Some((cells, color)), Some(next)) if color == next => {
                        Some((PaintRect::new(cells.x, y, cells.width + 1, 1), color))
                    }
                    (previous, next) => {
                        if let Some((cells, color)) = previous {
                            self.push_background(
                                order,
                                z_index,
                                cells,
                                rgb_background(color, self.depth),
                            );
                        }
                        next.map(|color| (cell, color))
                    }
                };
            }
            if let Some((cells, color)) = run {
                self.push_background(order, z_index, cells, rgb_background(color, self.depth));
            }
        }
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
            || TextStyle::new(crate::render::COMPACT_STYLE_MARKER),
            |behind| rgb_background(behind, self.depth),
        );
        self.push_background(order, z_index, rect, style);
    }

    fn push_background(&mut self, order: u64, z_index: i32, rect: PaintRect, style: TextStyle) {
        let clip = composite_clip(rect);
        self.surfaces.push(
            PaintSurface::new(self.empty.clone(), layer_of(self.sidecar, order), order)
                .with_z_index(z_index)
                .with_origin(rect.x, rect.y)
                .with_clip(clip)
                .with_background(layout_rect(rect), style)
                .with_background_clip(clip),
        );
    }

    fn text(&mut self, anchor: &NativeTextAnchor, scope: &Scope) -> Result<(), FramePipelineError> {
        let order = anchor.stacking.order;

        let Some(frame) = self.sidecar.text(order) else { return Ok(()) };
        let frame = frame.clone();
        self.push_text(order, anchor.stacking.z_index, scope, anchor.bounds, frame)
    }

    fn push_text(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        bounds: PaintRect,
        frame: TextFrame,
    ) -> Result<(), FramePipelineError> {
        // Text never paints outside the anchor's box, however the frame wrapped.
        let Some(clip) = intersect(scope.clip, bounds) else { return Ok(()) };
        let mut surface = PaintSurface::new(frame, layer_of(self.sidecar, order), order)
            .with_z_index(z_index)
            .with_origin(bounds.x, bounds.y)
            .with_clip(composite_clip(clip));
        if self.raster_orders.contains(&order) {
            self.note_box(order, bounds);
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
            surface = surface.with_fade(crate::compositor::Fade {
                backdrop: scope.base.unwrap_or_default(),
                alpha: scope.alpha,
                depth: self.depth,
                background: !scope.pixels,
            });
        }
        self.surfaces.push(surface);
        Ok(())
    }

    /// Lower a custom paint node to the cell fallback its author declared, or
    /// to a one-line semantic summary when it declared none.
    fn custom(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        custom: &crate::custom_paint::CustomPaintNode,
    ) -> Result<(), FramePipelineError> {
        let bounds = custom.bounds();
        let scope_clip = custom.clip().map_or(Some(scope.clip), |clip| intersect(scope.clip, clip));
        let Some(clip) = scope_clip else { return Ok(()) };
        let scope_here = Scope { clip, ..*scope };
        match custom.registration().fallback() {
            Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color })) => {
                let mut inner = scope_here;
                self.fill(order, z_index, &mut inner, bounds, *color)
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
        self.push_text(order, z_index, scope, bounds, frame)
    }
}

fn rgb_background(color: Rgb, depth: AnsiColorDepth) -> TextStyle {
    crate::render::compact_rgb_style(color.0, color.1, color.2, true, depth)
}

fn rgb_foreground(color: Rgb, depth: AnsiColorDepth) -> TextStyle {
    crate::render::compact_rgb_style(color.0, color.1, color.2, false, depth)
}

fn mul255(left: u8, right: u8) -> u8 {
    u8::try_from((u16::from(left) * u16::from(right) + 127) / 255).unwrap_or(u8::MAX)
}

fn layer_of(sidecar: &CellSidecar, order: u64) -> VisualLayer {
    if sidecar.is_overlay(order) { VisualLayer::Popover } else { VisualLayer::Content }
}

/// A terminal cell is about twice as tall as wide; conic angles are measured in square pixels.
const CELL_ASPECT: f64 = 2.0;

/// The gradient color at the center of cell `(x, y)`.
fn sample_gradient(gradient: &crate::Gradient, x: i32, y: i32) -> [u8; 4] {
    let bounds = gradient.bounds;
    let fraction = |cell: i32, origin: i32, length: u32| {
        (f64::from(cell - origin) + 0.5) / f64::from(length.max(1))
    };
    sample_gradient_at(
        gradient,
        fraction(x, bounds.x, bounds.width),
        fraction(y, bounds.y, bounds.height),
    )
}

/// The gradient color at a point given as fractions of its bounds.
fn sample_gradient_at(gradient: &crate::Gradient, across: f64, down: f64) -> [u8; 4] {
    let bounds = gradient.bounds;
    let px = f64::from(bounds.x) + across * f64::from(bounds.width);
    let py = f64::from(bounds.y) + down * f64::from(bounds.height);
    let t = match gradient.shape {
        crate::GradientShape::Radial => {
            // A centered ellipse reaching the farthest corners, as CSS does.
            let reach = std::f64::consts::SQRT_2 / 2.0;
            let dx = (across - 0.5) / reach;
            let dy = (down - 0.5) / reach;
            dx.hypot(dy)
        }
        crate::GradientShape::Conic { from } => {
            // Clockwise turns from straight up; cells are not square, so the angle is taken
            // in the box's own proportions (a CSS conic gradient measures in pixels).
            let dx = (across - 0.5) * f64::from(bounds.width);
            let dy = (down - 0.5) * f64::from(bounds.height) * CELL_ASPECT;
            let turn = dx.atan2(-dy).to_degrees() - f64::from(from);
            turn.rem_euclid(360.0) / 360.0
        }
        crate::GradientShape::Line => {
            let (sx, sy) = (f64::from(gradient.start.x), f64::from(gradient.start.y));
            let (ex, ey) = (f64::from(gradient.end.x), f64::from(gradient.end.y));
            let (lx, ly) = (ex - sx, ey - sy);
            let length = lx * lx + ly * ly;
            if length == 0.0 { 0.0 } else { ((px - sx) * lx + (py - sy) * ly) / length }
        }
    };
    stop_color(&gradient.stops, t.clamp(0.0, 1.0))
}

/// Interpolate the stops at `t` in `0.0..=1.0`, channel by channel.
fn stop_color(stops: &[GradientStop], t: f64) -> [u8; 4] {
    let position = |stop: &GradientStop| f64::from(stop.position) / 10_000.0;
    let channels =
        |color: PaintColor| [color.red, color.green, color.blue, color.alpha].map(f64::from);
    let Some(first) = stops.first() else { return [0; 4] };
    if t <= position(first) {
        return channels(first.color).map(round_channel);
    }
    for pair in stops.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        if t <= position(after) {
            let span = position(after) - position(before);
            let fraction = if span <= 0.0 { 1.0 } else { (t - position(before)) / span };
            let (low, high) = (channels(before.color), channels(after.color));
            return [0, 1, 2, 3].map(|i| round_channel(low[i] + (high[i] - low[i]) * fraction));
        }
    }
    stops.last().map_or([0; 4], |last| channels(last.color).map(round_channel))
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is clamped to a channel's range first"
)]
fn round_channel(value: f64) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

/// Left, top, right and bottom cell edges; exclusive on the right and bottom.
type Edges = (i64, i64, i64, i64);

fn edges(rect: PaintRect) -> Edges {
    let (x, y) = (i64::from(rect.x), i64::from(rect.y));
    (x, y, x + i64::from(rect.width), y + i64::from(rect.height))
}

fn paint_rect((left, top, right, bottom): Edges) -> Option<PaintRect> {
    Some(PaintRect::new(
        i32::try_from(left).ok()?,
        i32::try_from(top).ok()?,
        u32::try_from(right - left).ok()?,
        u32::try_from(bottom - top).ok()?,
    ))
}

/// The part of `outer` that `hole` leaves uncovered, as disjoint non-empty rectangles.
fn surround(outer: Edges, hole: Edges) -> Vec<Edges> {
    let (left, top, right, bottom) = outer;
    let hole = (hole.0.max(left), hole.1.max(top), hole.2.min(right), hole.3.min(bottom));
    let parts = if hole.0 >= hole.2 || hole.1 >= hole.3 {
        vec![outer]
    } else {
        vec![
            (left, top, right, hole.1),
            (left, hole.3, right, bottom),
            (left, hole.1, hole.0, hole.3),
            (hole.2, hole.1, right, hole.3),
        ]
    };
    parts.into_iter().filter(|(left, top, right, bottom)| left < right && top < bottom).collect()
}

fn composite_clip(clip: PaintRect) -> CompositeClip {
    CompositeClip::new(clip.x, clip.y, clip.width, clip.height)
}

fn layout_rect(rect: PaintRect) -> LayoutRect {
    LayoutRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

fn intersect(left: PaintRect, right: PaintRect) -> Option<PaintRect> {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let right_edge = end(left.x, left.width).min(end(right.x, right.width));
    let bottom_edge = end(left.y, left.height).min(end(right.y, right.height));
    if right_edge <= i64::from(x) || bottom_edge <= i64::from(y) {
        return None;
    }
    Some(PaintRect::new(
        x,
        y,
        u32::try_from(right_edge - i64::from(x)).ok()?,
        u32::try_from(bottom_edge - i64::from(y)).ok()?,
    ))
}

/// Whether `inner` lies entirely inside `outer`.
fn within(inner: PaintRect, outer: PaintRect) -> bool {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    inner.x >= outer.x
        && inner.y >= outer.y
        && end(inner.x, inner.width) <= end(outer.x, outer.width)
        && end(inner.y, inner.height) <= end(outer.y, outer.height)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        AnsiColor, AnsiStyleTable, BorderEdge, ClipChain, PaintClip, Rect, RoundedRect,
        StackingMetadata, default_unicode_profile,
    };

    const BORDER: PaintColor = PaintColor::rgb(10, 20, 30);
    const FILL: PaintColor = PaintColor::rgb(200, 100, 50);

    fn lower(nodes: Vec<PaintNode>) -> CompositeFrame {
        lower_owned(nodes, &BTreeSet::new())
    }

    /// Lower `nodes` with the placements of `orders` drawn by the graphics layer.
    fn lower_owned(nodes: Vec<PaintNode>, orders: &BTreeSet<u64>) -> CompositeFrame {
        let paint = PaintIR::from_nodes(nodes).expect("paint");
        lower_to_composite(
            &paint,
            &CellSidecar::default(),
            &RasterOwnership { orders, text: &BTreeSet::new(), interiors: &BTreeMap::new() },
            Target {
                columns: 10,
                rows: 6,
                profile: default_unicode_profile(),
                depth: AnsiColorDepth::TrueColor,
            },
        )
        .expect("lowered")
    }

    fn stacking() -> StackingMetadata {
        StackingMetadata::new(0, 1, false)
    }

    /// A 6x4 box at (1,1): fill plus its four border edges, `width` cells wide.
    fn bordered_box(width: u32) -> Vec<PaintNode> {
        let bounds = PaintRect::new(1, 1, 6, 4);
        let edge = |edge, rect| {
            PaintNode::Rect(Rect::new(rect, BORDER).with_border_edge(edge))
                .with_stacking(stacking())
        };
        vec![
            PaintNode::rect(bounds, FILL).with_stacking(stacking()),
            edge(BorderEdge::Top, PaintRect::new(1, 1, 6, width)),
            edge(BorderEdge::Bottom, PaintRect::new(1, 5 - width as i32, 6, width)),
            edge(BorderEdge::Left, PaintRect::new(1, 1, width, 4)),
            edge(BorderEdge::Right, PaintRect::new(7 - width as i32, 1, width, 4)),
        ]
    }

    fn rounded(radius: u32, children: Vec<PaintNode>) -> Vec<PaintNode> {
        let chain =
            ClipChain::from_clip(PaintClip::rounded_rect(PaintRect::new(1, 1, 6, 4), radius))
                .expect("chain");
        vec![PaintNode::clip_chain(chain, children).with_stacking(stacking())]
    }

    fn row(frame: &CompositeFrame, row: usize) -> String {
        (0..10).map(|column| frame.screen().text_at(row, column).unwrap_or(" ")).collect()
    }

    #[test]
    fn vector_summary_is_clipped_to_reserved_box_without_geometry_changes() {
        let bounds = PaintRect::new(2, 1, 4, 2);
        let mut path = crate::Path::new(bounds, vec![]);
        path.alt = Some("Chart: 42".to_owned());
        let node = PaintNode::Path(path).with_stacking(stacking());
        assert_eq!(node.bounds(), bounds);
        let frame = lower(vec![node]);
        assert_eq!(row(&frame, 0), "          ");
        assert_eq!(row(&frame, 1), "  Char    ");
        assert_eq!(row(&frame, 3), "          ");
    }

    fn style_of(frame: &CompositeFrame, row: usize, column: usize) -> crate::render::AnsiStyle {
        AnsiStyleTable::new().get(frame.screen().cell(row, column).expect("cell").style())
    }

    #[test]
    fn one_cell_borders_become_square_box_drawing_lines_in_the_border_color() {
        let frame = lower(bordered_box(1));
        assert_eq!(row(&frame, 0), "          ");
        assert_eq!(row(&frame, 1), " ┌────┐   ");
        assert_eq!(row(&frame, 2), " │    │   ");
        assert_eq!(row(&frame, 3), " │    │   ");
        assert_eq!(row(&frame, 4), " └────┘   ");
        assert_eq!(
            style_of(&frame, 1, 1).foreground,
            AnsiColor::TrueColor { red: 10, green: 20, blue: 30 }
        );
        // The fill shows between the lines and under them.
        let fill = AnsiColor::TrueColor { red: 200, green: 100, blue: 50 };
        assert_eq!(style_of(&frame, 2, 3).background, fill);
        assert_eq!(style_of(&frame, 1, 3).background, fill);
        assert_eq!(style_of(&frame, 5, 3).background, AnsiColor::Default);
    }

    #[test]
    fn a_rounded_paint_rounds_the_line_corners() {
        let frame = lower(rounded(1, bordered_box(1)));
        assert_eq!(row(&frame, 1), " ╭────╮   ");
        assert_eq!(row(&frame, 4), " ╰────╯   ");
    }

    #[test]
    fn a_uniform_rounded_ring_is_a_rounded_one_cell_line_border() {
        let ring = PaintNode::RoundedRect(
            RoundedRect::new(PaintRect::new(1, 1, 6, 4), 0, BORDER)
                .with_radii(crate::CornerRadii::uniform(1))
                .with_stroke(1),
        )
        .with_stacking(stacking());
        let frame = lower(vec![ring]);
        assert_eq!(row(&frame, 1), " ╭────╮   ");
        assert_eq!(row(&frame, 2), " │    │   ");
        assert_eq!(row(&frame, 4), " ╰────╯   ");
    }

    #[test]
    fn wide_border_edges_stay_solid_fills_without_glyphs() {
        let frame = lower(bordered_box(2));
        let border = AnsiColor::TrueColor { red: 10, green: 20, blue: 30 };
        for (row, column) in [(1, 1), (1, 6), (2, 1), (2, 2), (3, 6), (4, 3), (4, 5)] {
            assert_eq!(frame.screen().text_at(row, column), None);
            assert_eq!(style_of(&frame, row, column).background, border, "cell {row},{column}");
        }
        // The two-cell edges leave a 2x0 interior; rows 2-3 keep two border columns each side.
        assert_eq!(style_of(&frame, 2, 3).background, border);
    }

    #[test]
    fn a_clip_node_bounds_every_node_beneath_it() {
        let clipped =
            PaintNode::clip(PaintRect::new(0, 0, 4, 3), bordered_box(1)).with_stacking(stacking());
        let frame = lower(vec![clipped]);
        assert_eq!(row(&frame, 1), " ┌──      ");
        assert_eq!(row(&frame, 2), " │        ");
        assert_eq!(row(&frame, 3), "          ");
        assert_eq!(
            style_of(&frame, 2, 3).background,
            AnsiColor::TrueColor { red: 200, green: 100, blue: 50 }
        );
        assert_eq!(style_of(&frame, 2, 4).background, AnsiColor::Default);
    }

    /// A translucent group over a backdrop; `owned` makes it an image of the graphics layer.
    fn faded_box(owned: bool) -> CompositeFrame {
        let at = |order| StackingMetadata::new(0, order, false);
        let bounds = PaintRect::new(1, 1, 6, 4);
        let top = Rect::new(PaintRect::new(1, 1, 6, 1), BORDER).with_border_edge(BorderEdge::Top);
        let group = PaintNode::opacity_group(
            bounds,
            128,
            vec![
                PaintNode::rect(bounds, FILL).with_stacking(at(3)),
                PaintNode::Rect(top).with_stacking(at(3)),
            ],
        )
        .with_stacking(at(2));
        let backdrop = PaintNode::rect(PaintRect::new(0, 0, 10, 6), PaintColor::rgb(16, 16, 16))
            .with_stacking(at(1));
        lower_owned(vec![backdrop, group], &BTreeSet::from_iter(owned.then_some(2)))
    }

    fn true_color((red, green, blue): Rgb) -> AnsiColor {
        AnsiColor::TrueColor { red, green, blue }
    }

    #[test]
    fn a_group_the_graphics_layer_fades_leaves_its_fills_out_of_the_cells() {
        let (behind, alpha) = ((16, 16, 16), 128);
        let frame = faded_box(true);
        // The image holds the fill at the group's opacity; the cell under it is the backdrop.
        assert_eq!(style_of(&frame, 2, 3).background, true_color(behind));
        // Cells draw the line above the image, so its colour is faded here.
        assert_eq!(row(&frame, 1), " ──────   ");
        assert_eq!(style_of(&frame, 1, 3).background, true_color(behind));
        assert_eq!(style_of(&frame, 1, 3).foreground, true_color(mix((10, 20, 30), behind, alpha)));

        // Without graphics the cells fade the fill themselves.
        let cells = faded_box(false);
        assert_eq!(
            style_of(&cells, 2, 3).background,
            true_color(mix((200, 100, 50), behind, alpha))
        );
    }
}
