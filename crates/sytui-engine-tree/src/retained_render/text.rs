//! Text drawn as pixels into promoted raster surfaces.
//!
//! Cells stay the default text path. A promoted context draws its text into the surface only when
//! terminal cells cannot reproduce it exactly, and lines break where the cell layout breaks them.
//! Selection and copy read the source text on the paint anchors, never these pixels.

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use sytui_engine_core::SaturatingFrom;

use sytui_protocol::{NodeId, PropertyValue};
use tiny_skia::Mask;

use crate::RasterCanvas;
use crate::frame_pipeline::{
    CellSidecar, TextFrameCache, TextRoom, build_cell_sidecar, drawn_text, shared_rows,
    text_frame_for_node,
};
use crate::layout_mapping::{display_size, glyph_scale, paint_policy, proportional_request};
use crate::retained_render::off_grid::OffGrid;
use crate::retained_render::transform::inherited_scale;
use crate::{
    AnsiColor, AnsiColorDepth, AnsiStyle, AnsiStyleTable, CellSpan, EngineError, EngineState,
    FontFamily, FontRequest, FontSystem, FramePipelineError, FramePipelineOptions, GlyphAtlas,
    InlineFragment, LayoutPlacement, LayoutResult, NativeTextAnchor, PaintNode, PaintOrder,
    PaintOrderEntry, PaintRect, PixelDimensions, RasterPromotionReason, ScreenSelection,
    SelectionColors, ShapeError, ShapedText, TextFrame, pixels_draw, rasterize,
};
mod caret;
mod cut;
mod fonts;
mod lines;
mod rules;
mod seat;
mod selection;

pub(super) use caret::{BLOCK_ALPHA, Caret};
pub(super) use cut::needs_pixels;
use fonts::fitted_size;
pub(crate) use fonts::{LineStyle, ProportionalText, ShapedLine, TextFonts};
pub(super) use lines::{DrawnText, Outset};
use lines::{SeatedLine, SeatedText};
use rules::{Rules, draw_rules};
use seat::align_share;
pub(super) use seat::run_overhang;
use selection::reach_glyph_ends;

/// Logical pixels of one cell's height; shaped text is fitted to it and
/// scaled by the device's pixels per cell height.
const LOGICAL_CELL_HEIGHT: f32 = 16.0;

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

impl TextPaint {
    /// The shadow with its offset in device pixels.
    fn shadow_pixels(&self, device_scale: f32) -> Option<(i32, i32, [u8; 4])> {
        let offset = |logical: i32| {
            i32::saturating_from((f32::saturating_from(logical) * device_scale).round())
        };
        self.shadow.map(|(x, y, color)| (offset(x), offset(y), color))
    }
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

/// Property that keeps monospace text in the terminal's cells whatever its white space.
const IN_CELLS: &str = "inCells";

/// Whether monospace text goes where its box is when that is between two cells, drawn as pixels.
/// Text that keeps its white space stays in the terminal's cells: code, logs and the screens of
/// child terminals scroll there without an image, in the terminal's own font.
pub(super) fn mono_leaves_cells(state: &EngineState, node: &crate::node::RetainedNode) -> bool {
    use crate::LayoutWhiteSpace::{Pre, PreWrap};
    if !matches!(node.resolved_type.family.as_deref(), Some("mono" | "monospace"))
        || matches!(node.resolved_flow.white_space, Pre | PreWrap)
        || matches!(node.properties.get(IN_CELLS), Some(PropertyValue::Bool(true)))
    {
        return false;
    }
    let style = AnsiStyleTable::new().get(crate::node_compact::compact_style_for_node(node));
    sans_by_default(node, &style, state.foreground_known())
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
    FontRequest {
        family,
        weight,
        italic: style.italic,
        tabular_figures: node.resolved_type.tabular_figures,
        rtl: node.resolved_rtl,
    }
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

pub(crate) struct TextRaster<'a> {
    state: &'a EngineState,
    layout: &'a LayoutResult,
    options: &'a FramePipelineOptions,
    proportional: ProportionalText,
    cell: PixelDimensions,
    sidecar: Option<CellSidecar>,
    /// The texts surfaces draw this frame, by source order; see [`TextRaster::find_drawn`].
    drawn: BTreeMap<usize, DrawnText>,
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
        let proportional = ProportionalText::new(Rc::clone(fonts), cell, state.foreground_known())
            .in_units(state.layout_units());
        let (sidecar, drawn) = (None, BTreeMap::new());
        Self { state, layout, options, proportional, cell, sidecar, drawn, text_frames }
    }

    /// The cell text layout built for this frame, for the cell backend to reuse.
    pub(crate) fn into_sidecar(self) -> Option<CellSidecar> {
        self.sidecar
    }

    /// Whether the cells round every color to a palette, which pixels do not.
    pub(super) fn cells_have_few_colors(&self) -> bool {
        matches!(
            self.options.ansi.capabilities.color_depth,
            AnsiColorDepth::Ansi16 | AnsiColorDepth::Ansi256
        )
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
    /// alignment and flow policy, the cells, the scale, and where its lines put
    /// its parts.
    pub(super) fn fingerprint(&self, anchor: &NativeTextAnchor) -> String {
        if !self.can_draw(anchor) {
            return String::new();
        }
        self.resolve(anchor).map_or_else(String::new, |(node, placement)| {
            format!(
                "{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}{:?}",
                text_paint(self.state, node),
                glyph_scale(node),
                align_share(self.state, node),
                paint_policy(node),
                self.cell,
                inherited_scale(self.state, node),
                self.parts(placement),
                self.solved(placement)
                    .map(|solved| { solved.offsets(placement.content_rect, self.cell) }),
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

    /// The parts of a text on the lines it shares.
    fn parts(&self, placement: &LayoutPlacement) -> Option<&'a [InlineFragment]> {
        self.layout.placements.fragments(placement.id).map(|parts| &**parts)
    }

    /// The placement as it was solved, where that is off the cell grid.
    fn solved(&self, placement: &LayoutPlacement) -> Option<OffGrid<'a>> {
        OffGrid::of(self.layout, placement.source_order)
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
        // A display size lays out as if each cell were `size` cells wide and tall. Text on shared
        // lines keeps one row a part, which `draw` puts in its place.
        if let Some(parts) = self.parts(placement) {
            return drawn_text(node, Some(parts))
                .filter(|_| !parts.is_empty())
                .map(|text| shared_rows(node, text, parts, self.options.profile))
                .transpose();
        }
        let room = TextRoom::of(placement, self.solved(placement)).in_glyphs(paint.size);
        text_frame_for_node(node, (placement, room, None), true, self.options.profile, None)
    }

    pub(super) fn draw(
        &mut self,
        canvas: &mut RasterCanvas,
        anchor: &NativeTextAnchor,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        let Some(text) = self.seated(anchor)? else { return Ok(()) };
        let SeatedText { paint, frame, cell, box_height, ink_scale, lines, .. } = text;
        let mut fonts = self.proportional.fonts.borrow_mut();
        let (_, atlas) = fonts.parts();
        for SeatedLine { run, line, left, top, width, origin: (x, y), off } in &lines {
            if let Some(fill) = paint.fill {
                fill_run_cells(canvas, fill, (*left, *top, *width, box_height), mask)?;
            }
            let shaped = &line.shaped;
            let Some(image) = rasterize(atlas, shaped, paint.color, ink_scale) else {
                continue;
            };
            draw_shadow(canvas, atlas, shaped, &paint, ink_scale, (*x, *y), mask);
            canvas.draw_text(
                &image,
                x.saturating_add(image.origin_x),
                y.saturating_add(image.origin_y),
                mask,
            );
            let mut areas = self.selected_areas(&frame, run, (*left, *top, *off), cell, box_height);
            let across = i64::saturating_from((shaped.advance() * ink_scale).round());
            reach_glyph_ends(&mut areas, (*left, *width), (i64::from(*x), across));
            self.draw_selected(canvas, atlas, (shaped, ink_scale, *x, *y), &areas, mask)?;
            // Glyph pixels carry no decoration the cells would have drawn.
            let span = (i64::from(*x), i64::from(*y), across);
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
    let Some((offset_x, offset_y, color)) = paint.shadow_pixels(device_scale) else { return };
    if let Some(layer) = rasterize(atlas, shaped, color, device_scale) {
        canvas.draw_text(
            &layer,
            x.saturating_add(offset_x).saturating_add(layer.origin_x),
            y.saturating_add(offset_y).saturating_add(layer.origin_y),
            mask,
        );
    }
}

fn shape_error(error: &ShapeError) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
}

struct Run {
    row: usize,
    column: usize,
    /// Terminal cells the run covers.
    width: usize,
    text: String,
}

/// The frame's graphemes, one run each, in row and column order.
fn cell_runs(frame: &TextFrame, source: Option<&str>) -> Vec<Run> {
    let mut spans: Vec<_> = frame.spans().iter().collect();
    spans.sort_by_key(|span| (span.row(), span.column()));
    spans
        .into_iter()
        .map(|span| Run {
            row: span.row(),
            column: span.column(),
            width: span.width(),
            text: unmirrored(span, source).into_owned(),
        })
        .collect()
}

/// The frame's graphemes joined into contiguous runs per row, with a new run at each row and column
/// that `starts` one: the words of a right-to-left line are shaped apart. A run holds its text in
/// the order it is read in, wherever its cells are.
fn runs(
    frame: &TextFrame,
    source: Option<&str>,
    starts: impl Fn((usize, usize)) -> bool,
) -> Vec<Run> {
    let mut spans: Vec<_> = frame.spans().iter().collect();
    spans.sort_by_key(|span| (span.row(), span.column()));
    spans
        .chunk_by_mut(|before, span| {
            before.row() == span.row()
                && before.column() + before.width() == span.column()
                && !starts((span.row(), span.column()))
        })
        .map(|members| {
            let (row, column) = (members[0].row(), members[0].column());
            let width = members.iter().map(|span| span.width()).sum();
            members.sort_by_key(|span| span.source_range().0);
            let text = members.iter().map(|span| unmirrored(span, source)).collect();
            Run { row, column, width, text }
        })
        .collect()
}

/// The text of `span`, with the mark `source` has where the cells show its mirror image.
fn unmirrored<'a>(span: &'a CellSpan, source: Option<&str>) -> Cow<'a, str> {
    let mark = source.and_then(|source| {
        let mark = crate::mirrored_mark(span.text().chars().next()?)?;
        let at = source.encode_utf16().nth(span.source_utf16_range().0)?;
        (u32::from(at) == u32::from(mark)).then_some(mark)
    });
    mark.map_or(Cow::Borrowed(span.text()), |mark| Cow::Owned(mark.to_string()))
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
