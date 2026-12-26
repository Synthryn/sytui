//! Selected words on the pixel route: their fill, then the same glyphs in the selection color.

use tiny_skia::Mask;

use super::{Run, TextRaster, fill_run_cells};
use crate::{
    FramePipelineError, GlyphAtlas, RasterCanvas, RasterText, ShapedText, TextFrame, ansi_rgb,
    rasterize,
};

impl TextRaster<'_> {
    /// The device rectangles of `run` that lie in the selection, one per selected stretch of a
    /// screen row, for a run at `left`, `top` whose frame cells are `cell` pixels.
    pub(super) fn selected_areas(
        &self,
        frame: &TextFrame,
        run: &Run,
        (left, top): (i64, i64),
        (cell_width, cell_height): (i64, i64),
    ) -> Vec<(i64, i64, i64, i64)> {
        let Some(selection) = self.options.selection else { return Vec::new() };
        let (width, height) = (i64::from(self.cell.width()), i64::from(self.cell.height()));
        let mut areas: Vec<(i64, i64, i64, i64)> = Vec::new();
        let start = i64::try_from(run.column).unwrap_or(0);
        let mut spans: Vec<_> = frame
            .spans()
            .iter()
            .filter(|span| span.row() == run.row && span.selectable())
            .filter(|span| (run.column..run.column + run.width).contains(&span.column()))
            .collect();
        spans.sort_by_key(|span| span.column());
        for row in top / height..(top + cell_height + height - 1) / height {
            for span in &spans {
                let from = left + (i64::try_from(span.column()).unwrap_or(0) - start) * cell_width;
                let to = from + i64::try_from(span.width()).unwrap_or(0) * cell_width;
                let Ok(screen_row) = usize::try_from(row) else { continue };
                let selected = (from / width..(to + width - 1) / width).any(|column| {
                    usize::try_from(column)
                        .is_ok_and(|column| selection.contains(screen_row, column))
                });
                if !selected {
                    continue;
                }
                match areas.last_mut() {
                    Some(area) if area.1 == row * height && area.0 + area.2 == from => {
                        area.2 += to - from;
                    }
                    _ => areas.push((from, row * height, to - from, height)),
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
