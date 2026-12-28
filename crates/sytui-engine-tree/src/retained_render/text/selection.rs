//! Selected words on the pixel route: their fill, then the same glyphs in the selection color.

use tiny_skia::Mask;

use sytui_protocol::PropertyValue;

use super::{Run, TextRaster, fill_run_cells};
use crate::{
    FramePipelineError, GlyphAtlas, RasterCanvas, RasterText, SelectionColors, ShapedText,
    TextFrame, ansi_rgb, rasterize,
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

    /// The device rectangles of `run` that are selected, by the input that holds it or by the
    /// screen selection, for a run at `left`, `top` whose frame cells are `cell` pixels. An
    /// input's selection covers the run's own row; the screen selection covers screen rows.
    pub(super) fn selected_areas(
        &self,
        frame: &TextFrame,
        run: &Run,
        (left, top): (i64, i64),
        (cell_width, cell_height, box_height): (i64, i64, i64),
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
        // Text taller than a cell row is selected through its first row, where the screen holds it,
        // and marked over its whole box.
        let tall = box_height > height;
        let marked = if tall { box_height } else { height };
        let rows = if tall {
            top / height..top / height + 1
        } else {
            top / height..(top + cell_height + height - 1) / height
        };
        for row in rows {
            let Ok(screen_row) = usize::try_from(row) else { continue };
            for span in spans.iter().filter(|span| span.selectable()) {
                let (from, wide) = across(span.column(), span.width());
                let selected = (from / width..(from + wide + width - 1) / width).any(|column| {
                    usize::try_from(column)
                        .is_ok_and(|column| selection.contains(screen_row, column))
                });
                if selected {
                    push_area(&mut areas, (from, row * height, wide, marked));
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
