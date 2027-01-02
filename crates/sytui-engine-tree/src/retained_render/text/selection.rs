//! Selected words on the pixel route: their fill, then the same glyphs in the selection color.

use tiny_skia::Mask;

use sytui_protocol::PropertyValue;

use super::{Run, TextRaster, fill_run_cells};
use crate::{
    FramePipelineError, GlyphAtlas, NativeTextAnchor, RasterCanvas, RasterText, SelectionColors,
    ShapedText, TextFrame, ansi_rgb, rasterize,
};

impl TextRaster<'_> {
    /// The range an input has selected in its own value and the colors it is drawn in. A bare
    /// caret selects nothing, so moving it leaves the drawn text as it is.
    pub(super) fn input_selection<'a>(
        &self,
        node: &'a crate::node::RetainedNode,
    ) -> Option<(&'a PropertyValue, &'a PropertyValue, SelectionColors)> {
        let start = node.properties.get("inputSelectionStart")?;
        let end = node.properties.get("inputSelectionEnd")?;
        (start != end).then_some((start, end, self.options.ansi.selection_colors))
    }

    /// Whether letters of `anchor` stand on a fill of the field they are in: its selection or its
    /// block caret.
    pub(in crate::retained_render) fn has_fill(&self, anchor: &NativeTextAnchor) -> bool {
        self.resolve(anchor).is_some_and(|(node, _)| {
            let block = node.resolved_caret_shape == crate::CursorShape::Block;
            self.input_selection(node).is_some() || block && self.is_focused(anchor)
        })
    }

    /// Whether letters of `anchor` may be selected, by the field they are in or on the screen.
    pub(in crate::retained_render) fn may_be_selected(&self, anchor: &NativeTextAnchor) -> bool {
        self.options.selection.is_some()
            || self.resolve(anchor).is_some_and(|(node, _)| self.input_selection(node).is_some())
    }
}

/// Take an area that starts or ends with the cells of a line, `width` from `left`, out to the first
/// or last pixel of its glyphs: a line off the cell grid starts part of a cell beside its cells.
pub(super) fn reach_glyph_ends(
    areas: &mut [(i64, i64, i64, i64)],
    (left, width): (i64, i64),
    (from, across): (i64, i64),
) {
    for (x, _, wide, _) in areas {
        let (mut start, mut end) = (*x, *x + *wide);
        if start == left {
            start = start.min(from);
        }
        if end == left + width {
            end = end.max(from + across);
        }
        (*x, *wide) = (start, end - start);
    }
}

impl TextRaster<'_> {
    /// The device rectangles of `run` that are selected, by the input that holds it or by the
    /// screen selection, for a run at `left`, `top`, `off` its cells on the screen (see
    /// [`super::RunSeat`]), whose frame cells are `cell` pixels. An
    /// input's selection covers the run's own row; the screen selection covers screen rows.
    pub(super) fn selected_areas(
        &self,
        frame: &TextFrame,
        run: &Run,
        (left, top, off): (i64, i64, (i64, i64)),
        (cell_width, cell_height): (i64, i64),
        box_height: i64,
    ) -> Vec<(i64, i64, i64, i64)> {
        let mut areas = Vec::new();
        let start = i64::try_from(run.column).unwrap_or(0);
        let mut spans: Vec<_> = frame
            .spans()
            .iter()
            .filter(|span| span.row() == run.row)
            .filter(|span| (run.column..run.column + run.width).contains(&span.column()))
            .collect();
        spans.sort_by_key(|span| span.column());
        let across = |column: usize, columns: usize| {
            let from = left + (i64::try_from(column).unwrap_or(0) - start) * cell_width;
            (from, i64::try_from(columns).unwrap_or(0) * cell_width)
        };
        for span in spans.iter().filter(|span| span.selected()) {
            let (from, wide) = across(span.column(), span.width());
            push_area(&mut areas, (from, top, wide, box_height));
        }
        let Some(selection) = self.options.selection else { return areas };
        let (width, height) = (i64::from(self.cell.width()), i64::from(self.cell.height()));
        // The selection is made of cells: the run is asked for where they stand for it.
        let cell_top = top - off.1;
        // A tall run has its cells on its first row only: that row selects the whole box.
        let tall = box_height > cell_height;
        let first = cell_top / height;
        let end = if tall { first + 1 } else { (cell_top + cell_height + height - 1) / height };
        for row in first..end {
            let Ok(screen_row) = usize::try_from(row) else { continue };
            for span in spans.iter().filter(|span| span.selectable()) {
                let (from, wide) = across(span.column(), span.width());
                let left = from - off.0;
                let selected = (left / width..(left + wide + width - 1) / width).any(|column| {
                    usize::try_from(column)
                        .is_ok_and(|column| selection.contains(screen_row, column))
                });
                if selected {
                    let area =
                        if tall { (top, box_height) } else { (row * height + off.1, height) };
                    push_area(&mut areas, (from, area.0, wide, area.1));
                }
            }
        }
        areas
    }

    pub(super) fn draw_selected(
        &self,
        canvas: &mut RasterCanvas,
        atlas: &mut GlyphAtlas,
        (shaped, ink_scale, x, y): (&ShapedText, f32, i32, i32),
        areas: &[(i64, i64, i64, i64)],
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        let colors = self.options.ansi.selection_colors;
        let (Some(fill), Some(ink)) = (ansi_rgb(colors.background), ansi_rgb(colors.foreground))
        else {
            return Ok(());
        };
        for &area in areas {
            fill_run_cells(canvas, [fill.0, fill.1, fill.2, 255], area, mask)?;
            let Some(mut image) = rasterize(atlas, shaped, [ink.0, ink.1, ink.2, 255], ink_scale)
            else {
                continue;
            };
            let left = x.saturating_add(image.origin_x);
            let top = y.saturating_add(image.origin_y);
            crop(&mut image, i64::from(left), i64::from(top), area);
            canvas.draw_text(&image, left, top, mask);
        }
        Ok(())
    }
}

/// Add `area`, joined to the last one where it continues the same row.
fn push_area(areas: &mut Vec<(i64, i64, i64, i64)>, area: (i64, i64, i64, i64)) {
    match areas.last_mut() {
        Some(last) if last.1 == area.1 && last.0 + last.2 == area.0 => last.2 += area.2,
        _ => areas.push(area),
    }
}

/// Clear the premultiplied pixels of an image placed at `left`, `top` that fall outside `area`.
fn crop(image: &mut RasterText, left: i64, top: i64, (x, y, width, height): (i64, i64, i64, i64)) {
    let columns = usize::try_from(image.width).unwrap_or(0).max(1);
    for (index, pixel) in image.rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let at_x = left + i64::try_from(index % columns).unwrap_or(0);
        let at_y = top + i64::try_from(index / columns).unwrap_or(0);
        if at_x < x || at_x >= x + width || at_y < y || at_y >= y + height {
            pixel.fill(0);
        }
    }
}
