//! Text drawn as pixels into promoted raster surfaces.
//!
//! Cells stay the default text path. A promoted context draws its text into the surface only when
//! terminal cells cannot reproduce it exactly, and lines break where the cell layout breaks them.
//! Selection and copy read the source text on the paint anchors, never these pixels.

use std::cell::RefCell;
use std::rc::Rc;
use sytui_engine_core::SaturatingFrom;

use sytui_protocol::{NodeId, PropertyValue};
use tiny_skia::Mask;

use crate::RasterCanvas;
use crate::frame_pipeline::{CellSidecar, TextFrameCache, build_cell_sidecar, text_frame_for_node};
use crate::layout_mapping::{
    display_size, glyph_scale, line_glyph, paint_policy, proportional_request,
};
use crate::retained_render::transform::inherited_scale;
use crate::{
    AnsiColor, AnsiStyle, AnsiStyleTable, EngineError, EngineState, FontFamily, FontRequest,
    FontSystem, FramePipelineError, FramePipelineOptions, GlyphAtlas, LayoutPlacement,
    LayoutResult, NativeTextAnchor, PaintClipShape, PaintNode, PaintOrder, PaintOrderEntry,
    PaintRect, PaintStackingScope, PaintTransform, PixelDimensions, RasterPromotionReason,
    ScreenSelection, SelectionColors, ShapeError, ShapedText, TextFrame, pixels_draw, rasterize,
};
mod fonts;
mod selection;

use fonts::fitted_size;
pub(crate) use fonts::{LineStyle, ProportionalText, ShapedLine, TextFonts};

/// Logical pixels of one cell's height; shaped text is fitted to it and
/// scaled by the device's pixels per cell height.
const LOGICAL_CELL_HEIGHT: f32 = 16.0;

/// Cells draw glyph ink at least this fraction of the cell in from its sides
/// (1/8 of the width) and top and bottom (1/5 of the height), rounded up to
/// whole pixels.
const INK_MARGIN_X_DIVISOR: u32 = 8;
const INK_MARGIN_Y_DIVISOR: u32 = 5;

/// Whether a glyph scale leaves text at its cell size (scales are exactly 1.0 or a computed ratio).
fn is_unit_scale(scale: f32) -> bool {
    (scale - 1.0).abs() < f32::EPSILON
}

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

/// The alphabetic baseline of a line at `top` in a box `height` pixels tall: the line box
/// (ascent plus descent) is centred.
fn baseline_y(top: i64, height: i64, shaped: &ShapedText, device_scale: f32) -> f32 {
    let (top, height) = (f32::saturating_from(top), f32::saturating_from(height));
    top + (height - (shaped.ascent() + shaped.descent()) * device_scale) / 2.0
        + shaped.ascent() * device_scale
}

/// The lines pixel text carries that cells would have drawn.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Rules {
    underline: bool,
    strikethrough: bool,
}

/// How one text node is drawn as pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
struct TextPaint {
    color: [u8; 4],
    /// Reverse video: the color filling the text's cells beneath its glyphs.
    fill: Option<[u8; 4]>,
    /// The text uses colors only the terminal resolves exactly: a default
    /// foreground it did not report, or reverse video. Pixels approximate them, so they draw
    /// such text only where cells would be wrong anyway: in a box a transform
    /// moved off its layout cells.
    approximate: bool,
    request: FontRequest,
    /// The text is proportional: shaped on one line per row, at the width the layout reserved.
    proportional: bool,
    rules: Rules,
    /// Display size in whole cell multiples.
    size: u32,
    /// `text-shadow`: logical-pixel offset and color of one hard-edged copy under the glyphs.
    shadow: Option<(i32, i32, [u8; 4])>,
}

/// The terminal's default foreground and background as pixels draw them.
///
/// They stand in for the colors a terminal did not report, so they are
/// the palette's white on black for a dark scheme and black on bright white
/// for a light one. An unstated scheme is dark, as the style environment
/// resolves it.
pub(super) const fn assumed_defaults(dark: Option<bool>) -> ((u8, u8, u8), (u8, u8, u8)) {
    match dark {
        Some(false) => ((0, 0, 0), (255, 255, 255)),
        _ => ((229, 229, 229), (0, 0, 0)),
    }
}

/// The foreground of the terminal's own text: the one it reported, else the assumed one.
pub(super) fn terminal_foreground(state: &EngineState) -> crate::PaintColor {
    let [red, green, blue] = state.default_colors[0].unwrap_or_else(|| {
        let ((red, green, blue), _) = assumed_defaults(state.dark_scheme());
        [red, green, blue]
    });
    crate::PaintColor::rgb(red, green, blue)
}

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
    let assumed = assumed_defaults(state.dark_scheme());
    let [default_foreground, default_background] = state.default_colors;
    let default_foreground = default_foreground.map_or(assumed.0, <(u8, u8, u8)>::from);
    let default_background = default_background.map_or(assumed.1, <(u8, u8, u8)>::from);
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
    let size = display_size(node);
    let request = font_request(node, &style, state.foreground_known());
    TextPaint {
        color,
        fill,
        approximate: approximates_colors(&style, state.foreground_known()),
        request,
        proportional: proportional_request(node, state.foreground_known()).is_some(),
        rules: Rules { underline: style.underline, strikethrough: style.strikethrough },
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

/// Whether pixels can only approximate the text's colors: reverse video, and the terminal's
/// default foreground until the terminal has reported it, are colors only the terminal resolves
/// exactly.
pub(crate) fn approximates_colors(style: &AnsiStyle, foreground_known: bool) -> bool {
    style.reverse || (style.foreground == AnsiColor::Default && !foreground_known)
}

/// Whether text with no authored family is drawn in the sans face: its colors are exact in
/// pixels, it may leave the cells, it is its own source, and it holds no terminal graphics (box drawing, blocks,
/// geometric shapes, braille and private-use icon glyphs), which only tile and align in
/// the cell grid's monospace, and no character pixels cannot draw (see [`pixels_draw`]; a check mark, a
/// spinner), which the terminal's own font draws.
fn sans_by_default(
    node: &crate::node::RetainedNode,
    style: &AnsiStyle,
    foreground_known: bool,
) -> bool {
    !approximates_colors(style, foreground_known)
        && !matches!(
            node.styles.get("textPolicy"),
            Some(PropertyValue::Text(policy)) if policy.as_str() == "required"
        )
        && !crate::frame_pipeline::has_source_text(node)
        && !crate::layout_mapping::LayoutMapper::node_text(node)
            .is_some_and(|text| text.chars().any(|c| is_terminal_graphic(c) || !pixels_draw(c)))
}

fn is_terminal_graphic(character: char) -> bool {
    matches!(character,
        '\u{2500}'..='\u{25ff}' | '\u{2800}'..='\u{28ff}' | '\u{e000}'..='\u{f8ff}' | '\u{f0000}'..='\u{ffffd}')
}

/// The face a node's text is drawn in: its authored family and weight, else the proportional
/// sans on the pixel route (the default `font-sans`), or a cell's monospace where cells draw
/// the text.
pub(crate) fn font_request(
    node: &crate::node::RetainedNode,
    style: &AnsiStyle,
    foreground_known: bool,
) -> FontRequest {
    let weight = match node.resolved_type.weight {
        Some(weight) => u16::try_from(weight.clamp(100, 900)).unwrap_or(400),
        _ if style.bold => 700,
        _ => 400,
    };
    let family = match &node.resolved_type.family {
        Some(name) => match name.as_str() {
            "sans" => FontFamily::Sans,
            "mono" | "monospace" => FontFamily::Mono,
            other => FontFamily::Named(other.to_owned()),
        },
        // A display size has left the grid and reads as a heading; text whose colors pixels
        // draw exactly is sans like a web page. Text a terminal resolves keeps the cell's
        // monospace columns.
        _ if display_size(node) > 1 || sans_by_default(node, style, foreground_known) => {
            FontFamily::Sans
        }
        _ => FontFamily::Mono,
    };
    FontRequest { family, weight, italic: style.italic }
}

/// Whether the node's text uses typography terminal cells cannot draw: a family other than
/// the bundled sans (drawn as proportional text) and the cells' own monospace, a display size,
/// a one-row size other than base, or a weight other than the regular and bold cells already
/// show.
pub(super) fn has_display_typography(node: &crate::node::RetainedNode) -> bool {
    let weight = node.resolved_type.weight.is_some_and(|weight| !matches!(weight, 400 | 700));
    let family = node
        .resolved_type
        .family
        .as_deref()
        .is_some_and(|name| !matches!(name, "sans" | "mono" | "monospace"));
    let shadow = matches!(node.styles.get("textShadow"), Some(PropertyValue::Shadow(Some(_))));
    weight || family || shadow || display_size(node) > 1 || !is_unit_scale(glyph_scale(node))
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

pub(crate) struct TextRaster<'a> {
    state: &'a EngineState,
    layout: &'a LayoutResult,
    options: &'a FramePipelineOptions,
    proportional: ProportionalText,
    cell: PixelDimensions,
    sidecar: Option<CellSidecar>,
    text_frames: &'a RefCell<TextFrameCache>,
}

impl<'a> TextRaster<'a> {
    pub(crate) fn new(
        state: &'a EngineState,
        layout: &'a LayoutResult,
        options: &'a FramePipelineOptions,
        (fonts, text_frames): (&Rc<RefCell<TextFonts>>, &'a RefCell<TextFrameCache>),
        cell: PixelDimensions,
    ) -> Self {
        let proportional = ProportionalText::new(Rc::clone(fonts), cell, state.foreground_known());
        Self { state, layout, options, proportional, cell, sidecar: None, text_frames }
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
        // Placements come in source order, so a dense numbering finds its placement by position.
        let placement = match self.layout.placements.get(order) {
            Some(value) if value.source_order == order => value,
            _ => self.layout.placements.iter().find(|value| value.source_order == order)?,
        };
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
        // A route that shows no pixel text draws every glyph as terminal cells.
        self.state.pixel_text
            && anchor.policy.allows_raster()
            && anchor.source.is_some()
            && self
                .resolve(anchor)
                .is_some_and(|(node, _)| moved || !text_paint(self.state, node).approximate)
    }

    /// What the pixels of this anchor's text depend on besides its source: its paint, type size,
    /// alignment and flow policy, the cells, the scale, and where in its box a run of a longer line
    /// starts its glyphs.
    pub(super) fn fingerprint(&self, anchor: &NativeTextAnchor) -> String {
        if !self.can_draw(anchor) {
            return String::new();
        }
        self.resolve(anchor).map_or_else(String::new, |(node, placement)| {
            format!(
                "{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}",
                text_paint(self.state, node),
                glyph_scale(node),
                align_share(node),
                paint_policy(node),
                self.cell,
                inherited_scale(self.state, node),
                placement.text_lead,
                self.selection_across(anchor),
                self.input_selection(node),
                input_scroll(node),
            )
        })
    }

    /// The selection and its colors when it reaches the anchor's rows.
    fn selection_across(
        &self,
        anchor: &NativeTextAnchor,
    ) -> Option<(ScreenSelection, SelectionColors)> {
        let selection = self.options.selection?;
        let height = i64::from(self.cell.height());
        let top = i64::from(anchor.bounds.y);
        let bottom = top + i64::from(anchor.bounds.height) - 1;
        let row = |pixel: i64| usize::try_from(pixel / height).unwrap_or(0);
        (selection.start().row() <= row(bottom) && selection.end().row() >= row(top))
            .then_some((selection, self.options.ansi.selection_colors))
    }

    fn frame_for(
        &mut self,
        node: &crate::node::RetainedNode,
        placement: &LayoutPlacement,
        paint: &TextPaint,
    ) -> Result<Option<TextFrame>, FramePipelineError> {
        let order = u64::try_from(placement.source_order).unwrap_or(u64::MAX);
        // Proportional text is laid out once per frame, in layout cells, with the cell text.
        if placement.is_overlay || paint.size == 1 || paint.proportional {
            if self.sidecar.is_none() {
                self.sidecar = Some(build_cell_sidecar(
                    self.state,
                    self.options,
                    self.layout,
                    (Some(&self.proportional), self.text_frames),
                )?);
            }
            return Ok(self.sidecar.as_ref().and_then(|sidecar| sidecar.text(order)).cloned());
        }
        // A display size lays out as if each cell were `size` cells wide and tall.
        let mut scaled = *placement;
        scaled.content_rect.width = (scaled.content_rect.width / paint.size).max(1);
        scaled.content_rect.height = (scaled.content_rect.height / paint.size).max(1);
        text_frame_for_node(node, &scaled, true, self.options.profile, None)
    }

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
        let Some(frame) = self.frame_for(node, placement, &paint)? else { return Ok(()) };
        let size = i64::from(paint.size);
        let proportional = paint.proportional;
        // A proportional frame counts layout cells and rows; any other counts glyph cells,
        // each `size` layout cells wide and tall.
        let unit = if proportional { 1 } else { size };
        let overhang = i64::from(run_overhang(self.state, node, placement, self.cell.width()));
        let cell_width = i64::from(self.cell.width()) * unit;
        let cell_height = i64::from(self.cell.height()) * unit;
        let box_height = i64::from(self.cell.height()) * size;
        let device_scale = f32::saturating_from(self.cell.height()) / LOGICAL_CELL_HEIGHT;
        // A transform scales the text with its box about the box's centre: the anchor's bounds
        // are already the scaled box, so only cells and glyphs grow here.
        // shortcut: glyphs scale by the geometric mean of the axes, so a non-uniform scale
        // stretches the cells but not the glyphs; draw through a transformed pixmap to stretch them.
        let (scale_x, scale_y) = inherited_scale(self.state, node);
        let across_x =
            |value: i64| i64::saturating_from((f32::saturating_from(value) * scale_x).round());
        let across_y =
            |value: i64| i64::saturating_from((f32::saturating_from(value) * scale_y).round());
        let ink_scale = device_scale * (scale_x * scale_y).sqrt();
        let box_height = across_y(box_height);
        let glyph = glyph_scale(node);
        // The glyph's height as a fraction of the cells layout reserved for it: below one for
        // `text-xs`, `text-sm` and the sizes whose glyph is smaller than their whole rows.
        let ratio = glyph / f32::from(u8::try_from(paint.size).unwrap_or(1));
        let nominal = LOGICAL_CELL_HEIGHT * glyph;
        let style = LineStyle::new(paint.request.clone(), line_glyph(node, self.cell));
        let mut fonts = self.proportional.fonts.borrow_mut();
        let mono_size = mono_font_size(
            &mut fonts,
            &paint.request,
            f32::saturating_from(cell_width) * ratio / device_scale,
        )?;
        // A glyph smaller than its cells keeps the column grid: each grapheme is drawn alone,
        // centered in its own cells, instead of a run squeezed back to its cells' width.
        // Proportional text reserved its shaped width, so its run stays whole.
        let per_cell = !proportional && !is_unit_scale(ratio);
        for run in if per_cell { cell_runs(&frame) } else { runs(&frame) } {
            // A monospace face is sized so its advance is the cell width, so
            // columns land on cell boundaries; other faces fit their line
            // height to the cell box.
            let mut line = if proportional {
                fonts.line(&run.text, &style).map_err(|error| shape_error(&error))?
            } else {
                let (system, _) = fonts.parts();
                let fitted = match mono_size {
                    Some(size) => size,
                    None => fitted_size(system, &paint.request, nominal)
                        .map_err(|error| shape_error(&error))?,
                };
                shape_line(system, &run.text, &paint.request, fitted)?
            };
            // The face is proportional, the cells are not: a run never draws
            // wider than the cells that hold (and conceal) its text, so its
            // glyphs stay over their own cells.
            let wide = line.shaped.advance() * ink_scale;
            let column = i64::try_from(run.column).unwrap_or(0);
            let left = i64::from(anchor.bounds.x) + overhang + across_x(column * cell_width);
            let mut room =
                f32::saturating_from(run.width) * f32::saturating_from(cell_width) * scale_x;
            let mut inset =
                across_x(lead_pixels(placement.text_lead.filter(|_| proportional), cell_width));
            if per_cell {
                inset = i64::saturating_from(((room - wide) / 2.0).round());
                room = wide;
            }
            if proportional {
                // Its box is its shaped width, not a cell per character; a run of a longer line
                // is drawn whole where the line puts it, past its box by what rounding left.
                let free = i64::from(anchor.bounds.x) + i64::from(anchor.bounds.width) - left;
                room =
                    if placement.text_lead.is_some() { wide } else { f32::saturating_from(free) };
                inset = aligned_inset(node, anchor, wide, (&frame, &run, placement))
                    .map_or(inset, |px| px - across_x(column * cell_width));
            }
            if wide > room && room > 0.0 {
                let fitted = line.fitted * room / wide;
                let (system, _) = fonts.parts();
                line = shape_line(system, &run.text, &paint.request, fitted)?;
            }
            let top = i64::from(anchor.bounds.y)
                + across_y(i64::try_from(run.row).unwrap_or(0) * cell_height);
            if let Some(fill) = paint.fill {
                let width = across_x(i64::try_from(run.width).unwrap_or(0) * cell_width);
                fill_run_cells(canvas, fill, (left, top, width, box_height), mask)?;
            }
            let (_, atlas) = fonts.parts();
            let shaped = &line.shaped;
            let Some(image) = rasterize(atlas, shaped, paint.color, ink_scale) else {
                continue;
            };
            let baseline = baseline_y(top, box_height, shaped, ink_scale);
            let x = i32::try_from(left + inset).unwrap_or(i32::MAX);
            let y = i32::saturating_from(baseline.round());
            draw_shadow(canvas, atlas, shaped, &paint, ink_scale, (x, y), mask);
            canvas.draw_text(
                &image,
                x.saturating_add(image.origin_x),
                y.saturating_add(image.origin_y),
                mask,
            );
            let areas = self.selected_areas(
                &frame,
                &run,
                (left, top),
                (cell_width, cell_height),
                box_height,
            );
            self.draw_selected(canvas, atlas, (shaped, ink_scale, x, y), &areas, mask)?;
            // Glyph pixels carry no decoration the cells would have drawn.
            let across = i64::saturating_from((shaped.advance() * ink_scale).round());
            let span = (left + inset, i64::from(y), across);
            draw_rules(canvas, &paint, shaped, ink_scale, span, mask)?;
        }
        Ok(())
    }
}

/// The properties that decide which part of a field's value shows. A field with an explicit
/// viewport scrolls only with it; one without follows its caret.
fn input_scroll(node: &crate::node::RetainedNode) -> [Option<&PropertyValue>; 5] {
    let property = |name| node.properties.get(name);
    let left = property("inputViewportLeftColumn");
    let caret = left.is_none().then(|| property("inputCursor")).flatten();
    [
        property("inputViewportTopLine"),
        left,
        property("inputWrap"),
        property("inputWordWrap"),
        caret,
    ]
}

fn draw_shadow(
    canvas: &mut RasterCanvas,
    atlas: &mut GlyphAtlas,
    shaped: &ShapedText,
    paint: &TextPaint,
    device_scale: f32,
    (x, y): (i32, i32),
    mask: Option<&Mask>,
) {
    let offset =
        |logical: i32| i32::saturating_from((f32::saturating_from(logical) * device_scale).round());
    let Some((dx, dy, color)) = paint.shadow else { return };
    if let Some(layer) = rasterize(atlas, shaped, color, device_scale) {
        canvas.draw_text(
            &layer,
            x.saturating_add(offset(dx)).saturating_add(layer.origin_x),
            y.saturating_add(offset(dy)).saturating_add(layer.origin_y),
            mask,
        );
    }
}

fn shape_error(error: &ShapeError) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
}

/// Draw the underline and strike-through the cells would have drawn under pixel glyphs:
/// `baseline` is the glyph baseline row and `left`, `across` the span of the run.
fn draw_rules(
    canvas: &mut RasterCanvas,
    paint: &TextPaint,
    shaped: &ShapedText,
    device_scale: f32,
    (left, baseline, across): (i64, i64, i64),
    mask: Option<&Mask>,
) -> Result<(), FramePipelineError> {
    let thickness = i64::saturating_from(device_scale.round()).max(1);
    for (drawn, below) in [
        (paint.rules.underline, i64::saturating_from((device_scale * 1.5).round()).max(1)),
        (paint.rules.strikethrough, -i64::saturating_from(shaped.ascent() * device_scale * 0.3)),
    ] {
        if drawn {
            fill_run_cells(canvas, paint.color, (left, baseline + below, across, thickness), mask)?;
        }
    }
    Ok(())
}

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

/// The size a monospace request is drawn at so its advance is `advance` logical pixels; `None`
/// for any other family.
fn shape_line(
    system: &mut FontSystem,
    text: &str,
    request: &FontRequest,
    fitted: f32,
) -> Result<Rc<ShapedLine>, FramePipelineError> {
    let shaped = shape_text(system, text, request, fitted)?;
    Ok(Rc::new(ShapedLine { fitted, shaped }))
}

fn mono_font_size(
    fonts: &mut TextFonts,
    request: &FontRequest,
    advance: f32,
) -> Result<Option<f32>, FramePipelineError> {
    (request.family == FontFamily::Mono)
        .then(|| fonts.parts().0.size_for_advance(request, advance))
        .transpose()
        .map_err(|error| shape_error(&error))
}

/// Pixels a line of `wide` sits in from the start of its anchor's box when the node centres or
/// end-aligns it. The box holds whole cells, so layout seats an aligned line to the cell; the
/// line's own width is not whole cells, and the slack is what alignment splits. Only the sole run
/// of a row that no other line shares is aligned: any other run is drawn where layout seated it.
fn aligned_inset(
    node: &crate::node::RetainedNode,
    anchor: &NativeTextAnchor,
    wide: f32,
    (frame, run, placement): (&TextFrame, &Run, &LayoutPlacement),
) -> Option<i64> {
    // `runs` joins the touching spans of a row, so the row holds one run when its spans touch.
    let mut row: Vec<_> = frame.spans().iter().filter(|span| span.row() == run.row).collect();
    row.sort_by_key(|span| span.column());
    let lone = row.windows(2).all(|pair| pair[0].column() + pair[0].width() == pair[1].column());
    let slack = f32::saturating_from(anchor.bounds.width) - wide;
    (lone && placement.text_lead.is_none() && slack > 0.0).then_some(())?;
    Some(i64::saturating_from((slack * align_share(node)?).round()))
}

/// The share of its slack a line sits in from the box's start: half for `text-center`, all of
/// it for `text-end`; `None` for start-aligned text, which keeps the cell grid.
fn align_share(node: &crate::node::RetainedNode) -> Option<f32> {
    match node.resolved_type.align.as_deref() {
        Some("center") => Some(0.5),
        Some("end") => Some(1.0),
        _ => None,
    }
}

/// Device pixels the anchor of a run of a longer line reaches past each side of its box: where its
/// line rounded the box's edges the ink runs up to a cell outside them. Zero for any other text.
pub(super) fn run_overhang(
    state: &EngineState,
    node: &crate::node::RetainedNode,
    placement: &LayoutPlacement,
    cell_width: u32,
) -> i32 {
    if placement.text_lead.is_none()
        || proportional_request(node, state.foreground_known()).is_none()
    {
        return 0;
    }
    let (scale_x, _) = inherited_scale(state, node);
    i32::saturating_from((f32::saturating_from(cell_width) * scale_x).round())
}

/// Device pixels from its box's left edge that a run of a longer line starts, given its lead in
/// 64ths of a cell; zero for any other run.
fn lead_pixels(lead: Option<i32>, cell_width: i64) -> i64 {
    lead.map_or(0, |lead| {
        i64::saturating_from(
            (f32::saturating_from(lead) / 64.0 * f32::saturating_from(cell_width)).round(),
        )
    })
}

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
