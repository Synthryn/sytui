//! Text drawn as pixels into promoted raster surfaces.
//!
//! Cells stay the default text path. A promoted context draws its text into
//! the surface when terminal cells cannot reproduce it exactly: group opacity,
//! rounded or partial clips, transforms, and authored display typography.
//! Lines break exactly where the cell layout breaks them; each run is shaped
//! by the engine's long-lived [`FontSystem`] and drawn through its
//! [`GlyphAtlas`] at the device scale. Selection and copy keep reading the
//! source text carried by the paint anchors, never these pixels.

use std::fmt;
use sytui_engine_core::SaturatingFrom;

use sytui_protocol::{NodeId, PropertyValue};
use tiny_skia::Mask;

use crate::RasterCanvas;
use crate::frame_pipeline::{CellSidecar, build_cell_sidecar, text_frame_for_node};
use crate::layout_mapping::{
    LayoutMapper, display_size, glyph_scale, proportional_display_request, text_cells,
};
use crate::{
    AnsiColor, AnsiStyleTable, EngineError, EngineState, FontFamily, FontRequest, FontSystem,
    FramePipelineError, FramePipelineOptions, GlyphAtlas, LayoutPlacement, LayoutResult,
    NativeTextAnchor, PaintClipShape, PaintNode, PaintOrder, PaintOrderEntry, PaintRect,
    PaintStackingScope, PaintTransform, PixelDimensions, RasterPromotionReason, ShapeError,
    ShapedText, TextFrame, rasterize,
};

/// Logical pixels of one cell's height; shaped text is fitted to it and
/// scaled by the device's pixels per cell height.
const LOGICAL_CELL_HEIGHT: f32 = 16.0;

/// Cells draw glyph ink at least this fraction of the cell in from its sides
/// (1/8 of the width) and top and bottom (1/5 of the height), rounded up to
/// whole pixels.
const INK_MARGIN_X_DIVISOR: u32 = 8;
const INK_MARGIN_Y_DIVISOR: u32 = 5;

/// The fonts and glyph cache one engine keeps for its whole life.
///
/// Loaded on first use so engines that never promote text pay nothing.
#[derive(Default)]
pub(crate) struct TextFonts {
    system: Option<FontSystem>,
    atlas: GlyphAtlas,
    /// Shaped widest-line advances by request, size and text: layout asks for
    /// every display heading on every solve.
    advances: std::collections::HashMap<String, f32>,
}

/// Entries one engine remembers before starting over.
const ADVANCE_MEMO_ENTRIES: usize = 256;

impl TextFonts {
    fn parts(&mut self) -> (&mut FontSystem, &mut GlyphAtlas) {
        (self.system.get_or_insert_with(FontSystem::new), &mut self.atlas)
    }

    /// Whole layout cells the widest line of display `text` needs on the pixel
    /// route: the advance [`TextRaster::draw`] shapes it at, rounded up to
    /// cells of `cell` device pixels.
    pub(crate) fn display_cells(
        &mut self,
        text: &str,
        request: &FontRequest,
        size: u32,
        cell: PixelDimensions,
    ) -> Result<u32, ShapeError> {
        let key = format!("{request:?}|{size}|{text}");
        let advance = if let Some(advance) = self.advances.get(&key) {
            *advance
        } else {
            let nominal = LOGICAL_CELL_HEIGHT * f32::saturating_from(size);
            let (system, _) = self.parts();
            let mut widest = 0.0_f32;
            for line in text.split('\n') {
                let fitted = fitted_size(system, request, nominal, line)?;
                widest = widest.max(system.shape(line, request, fitted, &[])?.advance());
            }
            if self.advances.len() >= ADVANCE_MEMO_ENTRIES {
                self.advances.clear();
            }
            self.advances.insert(key, widest);
            widest
        };
        let device = advance * f32::saturating_from(cell.height()) / LOGICAL_CELL_HEIGHT;
        // The shaped advance is a float; a hair of slack keeps an exact
        // multiple of a cell from rounding up a whole extra cell.
        Ok(u32::saturating_from(
            (device / f32::saturating_from(cell.width()) - 1e-3).ceil().max(1.0),
        ))
    }
}

/// Whether a glyph scale leaves text at its cell size (scales are exactly 1.0 or a computed ratio).
fn is_unit_scale(scale: f32) -> bool {
    (scale - 1.0).abs() < f32::EPSILON
}

/// Glyphs with the tallest ascender and deepest descender of the Latin alphabet.
const INK_PROBE: &str = "Hdgjpqy";
/// Device pixels kept clear of a row's edges for anti-aliasing.
const INK_ROW_MARGIN: f32 = 1.0;

fn shape_text(
    system: &mut FontSystem,
    text: &str,
    request: &FontRequest,
    size: f32,
) -> Result<ShapedText, FramePipelineError> {
    system
        .shape(text, request, size, &[])
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.to_string())))
}

/// A glyph drawn larger than the cell must still keep its tallest ascender and deepest
/// descender inside the row, so `scale` is capped by the face's real ink. Returns the scale and
/// the unscaled ink `(above, below)` the baseline, when `scale` grows the glyph.
fn capped_growth(
    system: &mut FontSystem,
    atlas: &mut GlyphAtlas,
    request: &FontRequest,
    unscaled: f32,
    scale: f32,
    device_scale: f32,
    cell_height: i64,
) -> Result<(f32, Option<(f32, f32)>), FramePipelineError> {
    if scale <= 1.0 {
        return Ok((scale, None));
    }
    let probe = shape_text(system, INK_PROBE, request, unscaled)?;
    let Some((above, below)) = ink_rows(atlas, &probe, device_scale) else {
        return Ok((scale, None));
    };
    let room = f32::saturating_from(cell_height) - INK_ROW_MARGIN;
    Ok((scale.min(room / (above + below)), Some((above, below))))
}

/// The alphabetic baseline of a one-cell-high line at `top`: the ink is centred when it was
/// measured (grown glyphs), else the line box.
fn baseline_y(
    top: i64,
    cell_height: i64,
    shaped: &ShapedText,
    ink_fit: Option<(f32, f32)>,
    scale: f32,
    device_scale: f32,
) -> f32 {
    let (top, height) = (f32::saturating_from(top), f32::saturating_from(cell_height));
    if let Some((above, below)) = ink_fit {
        return top + (height - (above + below) * scale) / 2.0 + above * scale;
    }
    top + (height - (shaped.ascent() + shaped.descent()) * device_scale) / 2.0
        + shaped.ascent() * device_scale
}

/// Device pixels of ink `(above, below)` the baseline of `shaped`, or `None` when it draws none.
fn ink_rows(atlas: &mut GlyphAtlas, shaped: &ShapedText, device_scale: f32) -> Option<(f32, f32)> {
    let image = rasterize(atlas, shaped, [255; 4], device_scale)?;
    let width = usize::try_from(image.width).ok()?;
    let mut rows = image
        .rgba
        .chunks_exact(width * 4)
        .map(|row| row.as_chunks::<4>().0.iter().any(|px| px[3] > 0));
    let first = rows.clone().position(|ink| ink)?;
    let last = rows.rposition(|ink| ink)?;
    let top = f32::saturating_from(image.origin_y.saturating_add(i32::try_from(first).ok()?));
    let bottom =
        f32::saturating_from(image.origin_y.saturating_add(i32::try_from(last).ok()?)) + 1.0;
    Some((-top, bottom))
}

/// The size at which a non-monospace face's line height fills `nominal`.
fn fitted_size(
    system: &mut FontSystem,
    request: &FontRequest,
    nominal: f32,
    text: &str,
) -> Result<f32, ShapeError> {
    let line = system.shape(text, request, nominal, &[])?;
    let line = line.ascent() + line.descent();
    Ok(if line > 0.0 { nominal * nominal / line } else { nominal })
}

impl fmt::Debug for TextFonts {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TextFonts")
            .field("loaded", &self.system.is_some())
            .field("glyphs", &self.atlas.len())
            .finish_non_exhaustive()
    }
}

/// How one text node is drawn as pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
struct TextPaint {
    color: [u8; 4],
    /// Reverse video: the color filling the text's cells beneath its glyphs.
    fill: Option<[u8; 4]>,
    /// The text uses colors only the terminal resolves exactly: its default
    /// foreground, or reverse video. Pixels approximate them, so they draw
    /// such text only where cells would be wrong anyway: in a box a transform
    /// moved off its layout cells.
    approximate: bool,
    request: FontRequest,
    /// Display size in whole cell multiples.
    size: u32,
    /// `text-shadow`: logical-pixel offset and color of one hard-edged copy under the glyphs.
    shadow: Option<(i32, i32, [u8; 4])>,
}

/// The terminal's default foreground and background as pixels draw them.
///
/// The engine is never told those colors, only the color scheme, so they are
/// the palette's white on black for a dark scheme and black on bright white
/// for a light one. An unstated scheme is dark, as the style environment
/// resolves it.
/// shortcut: a themed terminal's own default colors differ from these while a
/// transform moves the text; draw the probed colors (OSC 10/11) once a host reports them.
const fn assumed_defaults(dark: Option<bool>) -> ((u8, u8, u8), (u8, u8, u8)) {
    match dark {
        Some(false) => ((0, 0, 0), (255, 255, 255)),
        _ => ((229, 229, 229), (0, 0, 0)),
    }
}

/// Resolve how a node's text looks as pixels.
fn text_paint(state: &EngineState, node: &crate::node::RetainedNode) -> TextPaint {
    let table = AnsiStyleTable::new();
    let rgb = |color| match color {
        AnsiColor::Default => None,
        AnsiColor::Ansi16(index) | AnsiColor::Ansi256(index) => {
            Some(crate::style_color::ansi256_rgb(index))
        }
        AnsiColor::TrueColor { red, green, blue } => Some((red, green, blue)),
    };
    let style = table.get(crate::node_compact::compact_style_for_node(node));
    let (default_foreground, default_background) = assumed_defaults(state.dark_scheme());
    let (red, green, blue) = rgb(style.foreground).unwrap_or(default_foreground);
    let foreground = [red, green, blue, if style.dim { 153 } else { u8::MAX }];
    let (color, fill) = if style.reverse {
        // A text cell without a background of its own shows the nearest filled
        // box beneath it, which reverse video makes the glyph color.
        let mut background = rgb(style.background);
        let mut current = node;
        // The chain cannot be longer than the tree; the bound only stops a corrupt cycle.
        for _ in 0..state.nodes.len() {
            if background.is_some() {
                break;
            }
            let Some(parent) = current.parent.and_then(|id| state.nodes.get(&id)) else { break };
            background =
                rgb(table.get(crate::node_compact::compact_style_for_node(parent)).background);
            current = parent;
        }
        let (red, green, blue) = background.unwrap_or(default_background);
        ([red, green, blue, u8::MAX], Some(foreground))
    } else {
        (foreground, None)
    };
    let size = display_size(&node.styles);
    let request = font_request(node, style.bold, style.italic);
    TextPaint {
        color,
        fill,
        approximate: style.reverse || style.foreground == AnsiColor::Default,
        request,
        size,
        shadow: text_shadow(node, color),
    }
}

/// The node's glyph shadow. Blur is not applied: the copy is crisp. A shadow color the pixels
/// cannot name (the terminal default) is the glyph color at half strength.
fn text_shadow(node: &crate::node::RetainedNode, glyph: [u8; 4]) -> Option<(i32, i32, [u8; 4])> {
    let Some(PropertyValue::Shadow(Some(value))) = node.styles.get("textShadow") else {
        return None;
    };
    let color = match value.color() {
        sytui_protocol::StylePaintColor::Rgba { red, green, blue, alpha } => {
            [red, green, blue, alpha]
        }
        _ => [glyph[0], glyph[1], glyph[2], 128],
    };
    Some((value.offset_x(), value.offset_y(), color))
}

/// The face a node's text is drawn in: its authored family and weight, else a
/// heading's sans or a cell's monospace.
pub(crate) fn font_request(
    node: &crate::node::RetainedNode,
    bold: bool,
    italic: bool,
) -> FontRequest {
    let weight = match node.styles.get("fontWeight") {
        Some(PropertyValue::Integer(weight)) => {
            u16::try_from((*weight).clamp(100, 900)).unwrap_or(400)
        }
        _ if bold => 700,
        _ => 400,
    };
    let family = match node.styles.get("fontFamily") {
        Some(PropertyValue::Text(name)) => match name.as_str() {
            "sans" => FontFamily::Sans,
            "mono" | "monospace" => FontFamily::Mono,
            other => FontFamily::Named(other.to_owned()),
        },
        // One-cell text keeps the cell grid's monospace columns; a display
        // size has left the grid and reads as a heading.
        _ if display_size(&node.styles) > 1 => FontFamily::Sans,
        _ => FontFamily::Mono,
    };
    FontRequest { family, weight, italic }
}

/// Whether the node's text uses typography terminal cells cannot draw: a
/// family, a display size, a one-row size other than base, or a weight other than the regular and bold cells
/// already show.
pub(super) fn has_display_typography(node: &crate::node::RetainedNode) -> bool {
    let weight = matches!(
        node.styles.get("fontWeight"),
        Some(PropertyValue::Integer(weight)) if !matches!(*weight, 400 | 700)
    );
    let family = matches!(
        node.styles.get("fontFamily"),
        Some(PropertyValue::Text(name)) if name.as_str() != "sans"
    );
    let shadow = matches!(node.styles.get("textShadow"), Some(PropertyValue::Shadow(Some(_))));
    weight
        || family
        || shadow
        || display_size(&node.styles) > 1
        || !is_unit_scale(glyph_scale(&node.styles))
}

/// Whether terminal cells could not show this text exactly, so a surface that
/// can draw it should: group opacity or a transform above it, a clip that cuts
/// into its box (a rounded corner, or any clip it does not fit inside), or
/// authored display typography. Text fully inside its clips stays on cells.
///
/// A rounded corner cuts text only where glyph ink can reach it: cells leave
/// a margin around their ink, so a one-row label that fills a rounded box
/// still shows exactly on cells when the arcs stay clear of its glyphs.
pub(super) fn needs_pixels(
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
            Some(PaintStackingScope::Clip(rect)) => !fits(anchor.bounds, rect, [0; 4], margin),
            Some(PaintStackingScope::ClipChain(chain)) => {
                chain.clips().iter().any(|clip| match clip.shape() {
                    PaintClipShape::Rect(rect) => !fits(anchor.bounds, rect, [0; 4], margin),
                    PaintClipShape::RoundedRect { bounds, radii } => !fits(
                        anchor.bounds,
                        bounds,
                        [radii.top_left, radii.top_right, radii.bottom_right, radii.bottom_left],
                        margin,
                    ),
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

/// Whether `inner` lies inside `outer` with its corners rounded by `radii`
/// (top-left, top-right, bottom-right, bottom-left). Each radius is limited to
/// half the box, as the raster draws it, and a rounded corner only has to clear
/// the part of `inner` that is `margin` (columns, rows of pixels) in from the
/// box edges: the glyph ink.
fn fits(inner: PaintRect, outer: PaintRect, radii: [u32; 4], margin: (u32, u32)) -> bool {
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
    let max_radius = i64::from(outer.width.min(outer.height) / 2);
    // Each rounded corner leaves out the part of the box beyond its arc.
    let corners = [
        ((ink_left, ink_top), (outer_left, outer_top), (1, 1), radii[0]),
        ((ink_right, ink_top), (outer_right, outer_top), (-1, 1), radii[1]),
        ((ink_right, ink_bottom), (outer_right, outer_bottom), (-1, -1), radii[2]),
        ((ink_left, ink_bottom), (outer_left, outer_bottom), (1, -1), radii[3]),
    ];
    corners.into_iter().all(|(point, corner, (sign_x, sign_y), radius)| {
        let radius = i64::from(radius).min(max_radius);
        let center = (corner.0 + sign_x * radius, corner.1 + sign_y * radius);
        let (dx, dy) = (center.0 - point.0, center.1 - point.1);
        // Outside the arc's square the box edge itself bounds the point.
        dx * sign_x <= 0 || dy * sign_y <= 0 || dx * dx + dy * dy <= radius * radius
    })
}

/// Everything needed to draw promoted text for one graphics frame.
pub(crate) struct TextRaster<'a> {
    state: &'a EngineState,
    layout: &'a LayoutResult,
    options: &'a FramePipelineOptions,
    fonts: &'a mut TextFonts,
    cell: PixelDimensions,
    sidecar: Option<CellSidecar>,
}

impl<'a> TextRaster<'a> {
    pub(crate) fn new(
        state: &'a EngineState,
        layout: &'a LayoutResult,
        options: &'a FramePipelineOptions,
        fonts: &'a mut TextFonts,
        cell: PixelDimensions,
    ) -> Self {
        Self { state, layout, options, fonts, cell, sidecar: None }
    }

    /// The cell text layout built for this frame, for the cell backend to reuse.
    pub(crate) fn into_sidecar(self) -> Option<CellSidecar> {
        self.sidecar
    }

    fn resolve(
        &self,
        anchor: &NativeTextAnchor,
    ) -> Option<(&'a crate::node::RetainedNode, &'a LayoutPlacement)> {
        let node = self.state.nodes.get(&NodeId::new(anchor.resource.get()).ok()?)?;
        let order = usize::try_from(anchor.stacking.order).ok()?;
        let placement = self.layout.placements.iter().find(|value| value.source_order == order)?;
        Some((node, placement))
    }

    /// Whether this entry's text is drawn into a surface: it needs pixels,
    /// may be rasterized, and pixels can show its colors, or its box moved
    /// (see [`TextPaint::approximate`]).
    pub(super) fn will_draw(&self, order: &PaintOrder<'_>, entry: &PaintOrderEntry<'_>) -> bool {
        matches!(entry.node, PaintNode::NativeTextAnchor(anchor) if self.can_draw(anchor))
            && needs_pixels(order, entry, self.cell)
    }

    /// Whether this anchor's text can be drawn into a surface.
    pub(super) fn can_draw(&self, anchor: &NativeTextAnchor) -> bool {
        let moved = anchor
            .promotion
            .as_ref()
            .is_some_and(|reasons| reasons.contains(RasterPromotionReason::Transform));
        anchor.policy.allows_raster()
            && anchor.source.is_some()
            && self
                .resolve(anchor)
                .is_some_and(|(node, _)| moved || !text_paint(self.state, node).approximate)
    }

    /// What the pixels of this anchor's text depend on besides its source.
    pub(super) fn fingerprint(&self, anchor: &NativeTextAnchor) -> String {
        if !self.can_draw(anchor) {
            return String::new();
        }
        self.resolve(anchor).map_or_else(String::new, |(node, _)| {
            format!("{:?}{:?}", text_paint(self.state, node), self.cell)
        })
    }

    fn frame_for(
        &mut self,
        node: &crate::node::RetainedNode,
        placement: &LayoutPlacement,
        size: u32,
    ) -> Result<Option<TextFrame>, FramePipelineError> {
        let order = u64::try_from(placement.source_order).unwrap_or(u64::MAX);
        if placement.is_overlay || size == 1 {
            if self.sidecar.is_none() {
                self.sidecar = Some(build_cell_sidecar(self.state, self.options, self.layout)?);
            }
            return Ok(self.sidecar.as_ref().and_then(|sidecar| sidecar.text(order)).cloned());
        }
        // A display size lays out as if each cell were `size` cells wide.
        let mut scaled = *placement;
        scaled.content_rect.width = (scaled.content_rect.width / size).max(1);
        // Proportional text reserved its shaped width, not `size` cells per
        // character: wrap at the characters that width holds.
        if let (Some(request), Some(text)) =
            (proportional_display_request(node), LayoutMapper::node_text(node))
        {
            let reserved = self.fonts.display_cells(text, &request, size, self.cell);
            if let (Ok(reserved), Ok((chars, _))) = (reserved, text_cells(text)) {
                let columns = u64::from(placement.content_rect.width) * chars as u64
                    / u64::from(reserved.max(1));
                scaled.content_rect.width = u32::try_from(columns).unwrap_or(u32::MAX).max(1);
            }
        }
        text_frame_for_node(node, &scaled, true, self.options.profile)
    }

    /// Draw one anchor's text into `canvas`, restricted by `mask`.
    pub(super) fn draw(
        &mut self,
        canvas: &mut RasterCanvas,
        anchor: &NativeTextAnchor,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        if !self.can_draw(anchor) {
            return Ok(());
        }
        let Some((node, placement)) = self.resolve(anchor) else { return Ok(()) };
        let paint = text_paint(self.state, node);
        let Some(frame) = self.frame_for(node, placement, paint.size)? else { return Ok(()) };
        let size = i64::from(paint.size);
        let cell_width = i64::from(self.cell.width()) * size;
        let cell_height = i64::from(self.cell.height()) * size;
        let device_scale = f32::saturating_from(self.cell.height()) / LOGICAL_CELL_HEIGHT;
        let nominal = LOGICAL_CELL_HEIGHT * f32::from(u8::try_from(paint.size).unwrap_or(1));
        let (system, atlas) = self.fonts.parts();
        let mono_size = (paint.request.family == FontFamily::Mono)
            .then(|| {
                system.size_for_advance(
                    &paint.request,
                    f32::saturating_from(cell_width) / device_scale,
                )
            })
            .transpose()
            .map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
            })?;
        let proportional = proportional_display_request(node).is_some();
        // One-row sizes keep the column grid: each grapheme is drawn alone, centered in its
        // own cells at the scaled size, instead of a run squeezed back to its cells' width.
        let scale = if paint.size == 1 { glyph_scale(&node.styles) } else { 1.0 };
        for run in if is_unit_scale(scale) { runs(&frame) } else { cell_runs(&frame) } {
            // A monospace face is sized so its advance is the cell width, so
            // columns land on cell boundaries; other faces fit their line
            // height to the cell box.
            let unscaled = if let Some(size) = mono_size {
                size
            } else {
                fitted_size(system, &paint.request, nominal, &run.text).map_err(|error| {
                    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
                })?
            };
            let (scale, ink_fit) = capped_growth(
                system,
                atlas,
                &paint.request,
                unscaled,
                scale,
                device_scale,
                cell_height,
            )?;
            let mut fitted = unscaled * scale;
            let mut shaped = shape_text(system, &run.text, &paint.request, fitted)?;
            // The face is proportional, the cells are not: a run never draws
            // wider than the cells that hold (and conceal) its text, so its
            // glyphs stay over their own cells.
            let wide = shaped.advance() * device_scale;
            let column = i64::try_from(run.column).unwrap_or(0);
            let left = i64::from(anchor.bounds.x) + column * cell_width;
            let mut room = (f32::saturating_from(run.width)) * (f32::saturating_from(cell_width));
            let mut inset = 0;
            if !is_unit_scale(scale) {
                inset = i64::saturating_from(((room - wide) / 2.0).round());
                room = wide;
            }
            if proportional {
                // Its box is its shaped width, not a cell per character.
                room = f32::saturating_from(
                    i64::from(anchor.bounds.x) + i64::from(anchor.bounds.width) - left,
                );
            }
            if wide > room && room > 0.0 {
                fitted *= room / wide;
                shaped = shape_text(system, &run.text, &paint.request, fitted)?;
            }
            let top =
                i64::from(anchor.bounds.y) + i64::try_from(run.row).unwrap_or(0) * cell_height;
            if let Some(fill) = paint.fill {
                let width = i64::try_from(run.width).unwrap_or(0) * cell_width;
                fill_run_cells(canvas, fill, (left, top, width, cell_height), mask)?;
            }
            let Some(image) = rasterize(atlas, &shaped, paint.color, device_scale) else {
                continue;
            };
            let baseline = baseline_y(top, cell_height, &shaped, ink_fit, scale, device_scale);
            let x = i32::try_from(left + inset).unwrap_or(i32::MAX);
            let y = i32::saturating_from(baseline.round());
            let offset = |logical: i32| {
                i32::saturating_from((f32::saturating_from(logical) * device_scale).round())
            };
            let shadow = paint.shadow.and_then(|(dx, dy, color)| {
                rasterize(atlas, &shaped, color, device_scale).map(|layer| (dx, dy, layer))
            });
            if let Some((dx, dy, layer)) = shadow {
                canvas.draw_text(
                    &layer,
                    x.saturating_add(offset(dx)).saturating_add(layer.origin_x),
                    y.saturating_add(offset(dy)).saturating_add(layer.origin_y),
                    mask,
                );
            }
            canvas.draw_text(
                &image,
                x.saturating_add(image.origin_x),
                y.saturating_add(image.origin_y),
                mask,
            );
        }
        Ok(())
    }
}

/// One styled stretch of a text line.
struct Run {
    row: usize,
    column: usize,
    /// Terminal cells the run covers.
    width: usize,
    text: String,
}

/// The frame's graphemes, one run each, in row and column order.
fn cell_runs(frame: &TextFrame) -> Vec<Run> {
    let mut spans: Vec<_> = frame.spans().iter().collect();
    spans.sort_by_key(|span| (span.row(), span.column()));
    spans
        .into_iter()
        .map(|span| Run {
            row: span.row(),
            column: span.column(),
            width: span.width(),
            text: span.text().to_owned(),
        })
        .collect()
}

/// The frame's graphemes joined into contiguous runs per row.
fn runs(frame: &TextFrame) -> Vec<Run> {
    let mut spans: Vec<_> = frame.spans().iter().collect();
    spans.sort_by_key(|span| (span.row(), span.column()));
    let mut runs: Vec<Run> = Vec::new();
    let mut next_column = 0;
    for span in spans {
        match runs.last_mut() {
            Some(run) if run.row == span.row() && next_column == span.column() => {
                run.text.push_str(span.text());
                run.width += span.width();
            }
            _ => runs.push(Run {
                row: span.row(),
                column: span.column(),
                width: span.width(),
                text: span.text().to_owned(),
            }),
        }
        next_column = span.column() + span.width();
    }
    runs
}

/// Fill the cells behind one text run (`left`, `top`, `width`, `height` in device pixels).
fn fill_run_cells(
    canvas: &mut RasterCanvas,
    [red, green, blue, alpha]: [u8; 4],
    (left, top, width, height): (i64, i64, i64, i64),
    mask: Option<&Mask>,
) -> Result<(), FramePipelineError> {
    let cells = PaintRect::new(
        i32::try_from(left).unwrap_or(i32::MAX),
        i32::try_from(top).unwrap_or(i32::MAX),
        u32::try_from(width).unwrap_or(u32::MAX),
        u32::try_from(height).unwrap_or(u32::MAX),
    );
    canvas.draw(&PaintNode::rect(cells, crate::PaintColor::rgba(red, green, blue, alpha)), mask)
}
