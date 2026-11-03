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

use sytui_protocol::{NodeId, PropertyValue};
use tiny_skia::Mask;

use crate::frame_pipeline::{CellSidecar, build_cell_sidecar, text_frame_for_node};
use crate::raster::RasterCanvas;
use crate::{
    AnsiColor, AnsiStyleTable, EngineError, EngineState, FontFamily, FontRequest, FontSystem,
    FramePipelineError, FramePipelineOptions, GlyphAtlas, LayoutPlacement, LayoutResult,
    NativeTextAnchor, PixelDimensions, TextFrame, rasterize,
};

/// Logical pixels of one cell's height; shaped text is fitted to it and
/// scaled by the device's pixels per cell height.
const LOGICAL_CELL_HEIGHT: f32 = 16.0;

/// The fonts and glyph cache one engine keeps for its whole life.
///
/// Loaded on first use so engines that never promote text pay nothing.
#[derive(Default)]
pub(crate) struct TextFonts {
    system: Option<FontSystem>,
    atlas: GlyphAtlas,
}

impl TextFonts {
    fn parts(&mut self) -> (&mut FontSystem, &mut GlyphAtlas) {
        (self.system.get_or_insert_with(FontSystem::new), &mut self.atlas)
    }
}

impl Clone for TextFonts {
    /// A cloned engine loads its own fonts; caches are never shared.
    fn clone(&self) -> Self {
        Self::default()
    }
}

impl fmt::Debug for TextFonts {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("TextFonts")
            .field("loaded", &self.system.is_some())
            .field("glyphs", &self.atlas.len())
            .finish()
    }
}

/// How one text node is drawn as pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
struct TextPaint {
    color: [u8; 4],
    request: FontRequest,
    /// Display size in whole cell multiples.
    size: u32,
}

/// Resolve how a node's text looks, or `None` when pixels could not match
/// what the author asked for: a terminal-default foreground has no color to
/// draw, and reverse video swaps colors the surface does not know.
fn text_paint(node: &crate::node::RetainedNode) -> Option<TextPaint> {
    let style = AnsiStyleTable::new().get(crate::render::compact_style_for_node(node));
    if style.reverse {
        return None;
    }
    let (red, green, blue) = match style.foreground {
        AnsiColor::Default => return None,
        AnsiColor::Ansi16(index) | AnsiColor::Ansi256(index) => {
            crate::paint::style_color::ansi256_rgb(index)
        }
        AnsiColor::TrueColor { red, green, blue } => (red, green, blue),
    };
    let alpha = if style.dim { 153 } else { u8::MAX };
    let weight = match node.styles.get("fontWeight") {
        Some(PropertyValue::Integer(weight)) => {
            u16::try_from((*weight).clamp(100, 900)).unwrap_or(400)
        }
        _ if style.bold => 700,
        _ => 400,
    };
    let family = match node.styles.get("fontFamily") {
        Some(PropertyValue::Text(name)) => match name.as_str() {
            "sans" => FontFamily::Sans,
            "mono" | "monospace" => FontFamily::Mono,
            other => FontFamily::Named(other.to_owned()),
        },
        _ => FontFamily::Sans,
    };
    Some(TextPaint {
        color: [red, green, blue, alpha],
        request: FontRequest { family, weight, italic: style.italic },
        size: display_size(node),
    })
}

fn display_size(node: &crate::node::RetainedNode) -> u32 {
    match node.styles.get("fontSize") {
        Some(PropertyValue::Integer(size)) => u32::try_from((*size).clamp(1, 9)).unwrap_or(1),
        _ => 1,
    }
}

/// Whether the node's text uses typography terminal cells cannot draw: a
/// family, a display size, or a weight other than the regular and bold cells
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
    weight || family || display_size(node) > 1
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

    /// Whether this anchor's text can be drawn into a surface.
    pub(super) fn can_draw(&self, anchor: &NativeTextAnchor) -> bool {
        anchor.policy.allows_raster()
            && anchor.source.is_some()
            && self.resolve(anchor).is_some_and(|(node, _)| text_paint(node).is_some())
    }

    /// What the pixels of this anchor's text depend on besides its source.
    pub(super) fn fingerprint(&self, anchor: &NativeTextAnchor) -> String {
        self.resolve(anchor)
            .map(|(node, _)| text_paint(node))
            .map_or_else(String::new, |paint| format!("{paint:?}{:?}", self.cell))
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
        let Some(paint) = text_paint(node) else { return Ok(()) };
        let Some(frame) = self.frame_for(node, placement, paint.size)? else { return Ok(()) };
        let size = i64::from(paint.size);
        let cell_width = i64::from(self.cell.width()) * size;
        let cell_height = i64::from(self.cell.height()) * size;
        let device_scale = self.cell.height() as f32 / LOGICAL_CELL_HEIGHT;
        let nominal = LOGICAL_CELL_HEIGHT * f32::from(u8::try_from(paint.size).unwrap_or(1));
        let (system, atlas) = self.fonts.parts();
        for run in runs(&frame) {
            let shape = |system: &mut FontSystem, size: f32| {
                system.shape(&run.text, &paint.request, size, &[]).map_err(|error| {
                    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
                })
            };
            // Fit the face's line height to the cell box, then reshape at that size.
            let probe = shape(system, nominal)?;
            let line = probe.ascent() + probe.descent();
            let shaped = if line > 0.0 { shape(system, nominal * nominal / line)? } else { probe };
            let Some(image) = rasterize(atlas, &shaped, paint.color, device_scale) else {
                continue;
            };
            let column = i64::try_from(run.column).unwrap_or(0);
            let row = i64::try_from(run.row).unwrap_or(0);
            let left = i64::from(anchor.bounds.x) + column * cell_width;
            let top = i64::from(anchor.bounds.y) + row * cell_height;
            let baseline = top as f32
                + (cell_height as f32 - (shaped.ascent() + shaped.descent()) * device_scale) / 2.0
                + shaped.ascent() * device_scale;
            canvas.draw_text(
                &image,
                i32::try_from(left).unwrap_or(i32::MAX).saturating_add(image.origin_x),
                (baseline.round() as i32).saturating_add(image.origin_y),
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
    text: String,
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
            }
            _ => runs.push(Run {
                row: span.row(),
                column: span.column(),
                text: span.text().to_owned(),
            }),
        }
        next_column = span.column() + span.width();
    }
    runs
}
