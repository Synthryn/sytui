//! The shaped lines of a text at their pixels, and how far their ink reaches.

use std::rc::Rc;

use sytui_engine_core::SaturatingFrom;
use sytui_engine_text::ink_bounds;

use super::seat::{Face, RunGrid, RunSeat, align_share, part_starts, run_overhang};
use super::{
    LOGICAL_CELL_HEIGHT, LineStyle, Run, ShapedLine, TextPaint, TextRaster, baseline_y,
    fitted_size, is_unit_scale, mono_font_size, shape_error, shape_line, text_paint,
};
use crate::layout_mapping::{glyph_scale, line_glyph};
use crate::retained_render::RasterCache;
use crate::retained_render::raster_key::{RasterKey, text_key};
use crate::retained_render::transform::inherited_scale;
use crate::{
    FramePipelineError, NativeTextAnchor, PaintNode, PaintOrder, PaintOrderEntry, PaintRect,
    TextFrame,
};

/// A text laid out and shaped, ready to be drawn.
pub(super) struct SeatedText {
    pub(super) paint: TextPaint,
    pub(super) frame: TextFrame,
    /// The pixels a column and a row of the frame stand for.
    pub(super) cell: (i64, i64),
    pub(super) box_height: i64,
    pub(super) ink_scale: f32,
    /// How much a transform stretches the columns.
    pub(super) across: f32,
    pub(super) lines: Vec<SeatedLine>,
}

/// One run of a text in device pixels.
pub(super) struct SeatedLine {
    pub(super) run: Run,
    pub(super) line: Rc<ShapedLine>,
    /// The top left corner of its first cell.
    pub(super) left: i64,
    pub(super) top: i64,
    /// The width of its cells.
    pub(super) width: i64,
    /// Where its first glyph stands on the baseline.
    pub(super) origin: (i32, i32),
    /// How far the run is drawn from the cells that stand for it.
    pub(super) off: (i64, i64),
}

/// What a surface needs to know of a text it draws.
#[derive(Clone, Copy, Debug)]
pub(in crate::retained_render) struct DrawnText {
    /// What its pixels depend on besides where it is.
    pub(in crate::retained_render) key: RasterKey,
    bounds: PaintRect,
    outset: Outset,
}

/// The pixels that ink reaches past the left, top, right and bottom edge of its box.
pub(in crate::retained_render) type Outset = [u32; 4];

impl TextRaster<'_> {
    /// Find every text of the frame that surfaces draw, and where its ink ends.
    pub(in crate::retained_render) fn find_drawn(
        &mut self,
        order: &PaintOrder<'_>,
        cache: &mut RasterCache,
    ) -> Result<(), FramePipelineError> {
        self.drawn.clear();
        for entry in order.entries() {
            let PaintNode::NativeTextAnchor(anchor) = entry.node else { continue };
            if !self.will_draw(order, entry) {
                continue;
            }
            let key = text_key(anchor, &self.fingerprint(anchor));
            let outset = if let Some(outset) = cache.outset(key) {
                outset
            } else {
                let outset = self.outset(anchor)?;
                cache.keep_outset(key, outset);
                outset
            };
            self.drawn.insert(entry.source_order, DrawnText { key, bounds: anchor.bounds, outset });
        }
        Ok(())
    }

    /// The text of `entry`, when a surface draws it.
    pub(in crate::retained_render) fn drawn(
        &self,
        entry: &PaintOrderEntry<'_>,
    ) -> Option<DrawnText> {
        self.drawn.get(&entry.source_order).copied()
    }

    /// Whether pixels draw anything of `anchor`'s text. They have no picture for a letter that is in
    /// no font they know, where the terminal has one.
    pub(in crate::retained_render) fn has_ink(
        &mut self,
        anchor: &NativeTextAnchor,
    ) -> Result<bool, FramePipelineError> {
        let Some(text) = self.seated(anchor)? else { return Ok(false) };
        let mut fonts = self.proportional.fonts.borrow_mut();
        let (_, atlas) = fonts.parts();
        let mut lines = text.lines.iter();
        Ok(lines.any(|line| ink_bounds(atlas, &line.line.shaped, text.ink_scale).is_some()))
    }

    /// How far ink leaves the box. A line longer than its box, or one past its last row, is still
    /// cut there: only what a line inside the box draws around itself counts.
    fn outset(&mut self, anchor: &NativeTextAnchor) -> Result<Outset, FramePipelineError> {
        let bounds = anchor.bounds;
        let mut outset = [0; 4];
        let Some(text) = self.seated(anchor)? else { return Ok(outset) };
        let (left, top) = (i64::from(bounds.x), i64::from(bounds.y));
        let (right, bottom) = (left + i64::from(bounds.width), top + i64::from(bounds.height));
        let mut reach = |past: [i64; 4]| {
            for (outset, past) in outset.iter_mut().zip(past) {
                *outset = (*outset).max(u32::try_from(past).unwrap_or(0));
            }
        };
        let shadow = text.paint.shadow_pixels(text.ink_scale).map(|(x, y, _)| (x, y));
        let rules = text.paint.rules.depth(text.ink_scale);
        let mut fonts = self.proportional.fonts.borrow_mut();
        let (_, atlas) = fonts.parts();
        for line in &text.lines {
            if line.top < top || line.top + text.box_height > bottom {
                continue;
            }
            let shaped = &line.line.shaped;
            let (x, y) = (i64::from(line.origin.0), i64::from(line.origin.1));
            let end = x + i64::saturating_from((shaped.advance() * text.ink_scale).floor());
            let whole = x >= left && end <= right;
            if let Some(ink) = ink_bounds(atlas, shaped, text.ink_scale) {
                for (dx, dy) in [Some((0, 0)), shadow].into_iter().flatten() {
                    let (x, y) = (x + i64::from(dx), y + i64::from(dy));
                    let sides = [left - x - i64::from(ink.left), x + i64::from(ink.right) - right];
                    let [before, after] = if whole { sides } else { [0; 2] };
                    let above = top - y - i64::from(ink.top);
                    reach([before, above, after, y + i64::from(ink.bottom) - bottom]);
                }
            }
            if let Some(depth) = rules {
                reach([0, 0, 0, y + depth - bottom]);
            }
        }
        Ok(outset)
    }

    /// Lay `anchor`'s text out and shape its lines; `None` where cells draw it or there is none.
    pub(super) fn seated(
        &mut self,
        anchor: &NativeTextAnchor,
    ) -> Result<Option<SeatedText>, FramePipelineError> {
        self.seat_rows(anchor, |_, runs| runs)
    }

    /// [`Self::seated`] with only the runs that `pick` makes of the text's own.
    pub(super) fn seat_rows(
        &mut self,
        anchor: &NativeTextAnchor,
        pick: impl FnOnce(&TextFrame, Vec<Run>) -> Vec<Run>,
    ) -> Result<Option<SeatedText>, FramePipelineError> {
        if !self.can_draw(anchor) {
            return Ok(None);
        }
        let Some((node, placement)) = self.resolve(anchor) else { return Ok(None) };
        let paint = text_paint(self.state, node);
        let Some(frame) = self.frame_for(node, &placement, &paint)? else { return Ok(None) };
        let size = i64::from(paint.size);
        let proportional = paint.proportional;
        // A proportional frame counts layout cells and rows; any other counts glyph cells,
        // each `size` layout cells wide and tall.
        let unit = if proportional { 1 } else { size };
        let parts = self.parts(&placement);
        let parts = parts.as_deref();
        let layout_cell = (i64::from(self.cell.width()), i64::from(self.cell.height()));
        let cell = (layout_cell.0 * unit, layout_cell.1 * unit);
        let device_scale = f32::saturating_from(self.cell.height()) / LOGICAL_CELL_HEIGHT;
        // A transform scales the text with its box about the box's centre: the anchor's bounds
        // are already the scaled box, so only cells and glyphs grow here.
        // shortcut: glyphs scale by the geometric mean of the axes, so a non-uniform scale
        // stretches the cells but not the glyphs; draw through a transformed pixmap to stretch them.
        let (scale_x, scale_y) = inherited_scale(self.state, node);
        let ink_scale = device_scale * (scale_x * scale_y).sqrt();
        let glyph = glyph_scale(node);
        // The glyph's height as a fraction of the cells layout reserved for it: below one for
        // `text-xs`, `text-sm` and the sizes whose glyph is smaller than their whole rows.
        let ratio = glyph / f32::from(u8::try_from(paint.size).unwrap_or(1));
        // A glyph smaller than its cells keeps the column grid: each grapheme is drawn alone,
        // centered in its own cells, instead of a run squeezed back to its cells' width.
        // Proportional text reserved its shaped width, so its run stays whole.
        let per_cell = !proportional && !is_unit_scale(ratio);
        let grid = RunGrid {
            node,
            anchor,
            placement: &placement,
            frame: &frame,
            parts,
            starts: part_starts(parts),
            overhang: i64::from(run_overhang(self.state, node, parts, self.cell.width())),
            layout_cell,
            cell,
            scale: (scale_x, scale_y),
            face: match (proportional, per_cell) {
                (true, _) => Face::Shaped,
                (false, true) => Face::PerCell,
                (false, false) => Face::Cells,
            },
            share: align_share(self.state, node),
            solved: self.solved(&placement),
        };
        let mono_advance = f32::saturating_from(cell.0) * ratio / device_scale;
        let sizes = (mono_advance, LOGICAL_CELL_HEIGHT * glyph);
        let box_height = grid.down(layout_cell.1 * size);
        let runs = pick(&frame, grid.runs());
        let lines = self.seat_runs(runs, &grid, &paint, sizes, (box_height, ink_scale))?;
        Ok(Some(SeatedText { paint, frame, cell, box_height, ink_scale, across: scale_x, lines }))
    }

    /// Shape each of `runs` and put it on `grid`. A monospace face is drawn at the size whose
    /// advance is `mono_advance`, another one a cell a glyph at `nominal`.
    fn seat_runs(
        &self,
        runs: Vec<Run>,
        grid: &RunGrid<'_>,
        paint: &TextPaint,
        (mono_advance, nominal): (f32, f32),
        (box_height, ink_scale): (i64, f32),
    ) -> Result<Vec<SeatedLine>, FramePipelineError> {
        let style = LineStyle::new(paint.request.clone(), line_glyph(grid.node, self.cell));
        let phrases = style.turned(grid.parts);
        let mut fonts = self.proportional.fonts.borrow_mut();
        let mono_size = mono_font_size(&mut fonts, &paint.request, mono_advance)?;
        let mut lines = Vec::with_capacity(runs.len());
        for run in runs {
            // A monospace face is sized so its advance is the cell width, so
            // columns land on cell boundaries; other faces fit their line
            // height to the cell box.
            let phrase = phrases.as_ref().filter(|_| grid.is_phrase(&run));
            let style = phrase.unwrap_or(&style);
            let mut line = if paint.proportional {
                fonts.line(&run.text, style).map_err(|error| shape_error(&error))?
            } else {
                let (system, _) = fonts.parts();
                let fitted = match mono_size {
                    Some(size) => size,
                    None => fitted_size(system, &paint.request, nominal)
                        .map_err(|error| shape_error(&error))?,
                };
                shape_line(system, &run.text, style.request(), fitted)?
            };
            // The face is proportional, the cells are not: a run never draws
            // wider than the cells that hold (and conceal) its text, so its
            // glyphs stay over their own cells.
            let wide = line.shaped.advance() * ink_scale;
            let RunSeat { left, top, inset, room, off } = grid.seat(&run, wide);
            if wide > room && room > 0.0 {
                let fitted = line.fitted * room / wide;
                let (system, _) = fonts.parts();
                line = shape_line(system, &run.text, style.request(), fitted)?;
            }
            let baseline = baseline_y(top, box_height, &line.shaped, ink_scale);
            lines.push(SeatedLine {
                left,
                top,
                width: grid.across(i64::try_from(run.width).unwrap_or(0) * grid.cell.0),
                origin: (
                    i32::try_from(left + inset).unwrap_or(i32::MAX),
                    i32::saturating_from(baseline.round()),
                ),
                off,
                run,
                line,
            });
        }
        Ok(lines)
    }
}

impl DrawnText {
    /// `surface` with room for the ink that leaves the text's box: accents, a shadow or a line
    /// under it. A surface that ends inside the box was cut there, and stays as it is.
    pub(in crate::retained_render) fn grow(self, surface: PaintRect) -> PaintRect {
        let [left, top, right, bottom] = self.outset;
        let end = |start: i32, size: u32| i64::from(start) + i64::from(size);
        let before = |outset: u32, text: i32, surface: i32| {
            if text < surface { 0 } else { outset.saturating_sub(text.abs_diff(surface)) }
        };
        let after = |outset: u32, text: i64, surface: i64| {
            let inside = u32::try_from(surface - text).ok();
            inside.map_or(0, |inside| outset.saturating_sub(inside))
        };
        let left = before(left, self.bounds.x, surface.x);
        let top = before(top, self.bounds.y, surface.y);
        let right =
            after(right, end(self.bounds.x, self.bounds.width), end(surface.x, surface.width));
        let bottom =
            after(bottom, end(self.bounds.y, self.bounds.height), end(surface.y, surface.height));
        PaintRect::new(
            surface.x.saturating_sub_unsigned(left),
            surface.y.saturating_sub_unsigned(top),
            surface.width.saturating_add(left).saturating_add(right),
            surface.height.saturating_add(top).saturating_add(bottom),
        )
    }
}
