//! The room a box gives its text, and shaped lines seated in one that is off the cell grid.

use sytui_engine_core::SaturatingFrom;

use super::{FramePipelineError, ProportionalShape};
use crate::retained_render::OffGrid;
use crate::{LayoutPlacement, LayoutUnits, RowSeat, TextAlign, TextFrame};

/// The content box of a text, in the cells that stand for it and in the units it was solved in.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct TextRoom {
    /// The cells of the box.
    pub(super) width: usize,
    pub(super) height: usize,
    /// The whole columns in it, for text of a cell a character.
    pub(super) columns: usize,
    /// Its width in layout units, where shaped lines break.
    pub(super) flow: u32,
    /// Layout units from the left of its cells to the box.
    pub(super) start: i32,
}

impl TextRoom {
    pub(crate) fn of(placement: &LayoutPlacement, solved: Option<OffGrid<'_>>) -> Self {
        let cells = |cells: u32| usize::try_from(cells).unwrap_or(usize::MAX);
        let content = placement.content_rect;
        let (width, height) = (cells(content.width), cells(content.height));
        let Some(OffGrid { units, solved, .. }) = solved else {
            return Self { width, height, columns: width, flow: content.width, start: 0 };
        };
        let flow = solved.content_rect.width;
        let left = i64::from(content.x) * i64::from(units.columns);
        Self {
            width,
            height,
            columns: cells(units.whole_columns(flow)).max(1),
            flow,
            start: i32::try_from(i64::from(solved.content_rect.x) - left).unwrap_or(0),
        }
    }

    /// The room for text whose glyphs take `size` cells across and down.
    pub(crate) fn in_glyphs(self, size: u32) -> Self {
        let size = usize::try_from(size).unwrap_or(usize::MAX);
        let glyphs = |cells: usize| (cells / size).max(1);
        Self {
            width: glyphs(self.width),
            height: glyphs(self.height),
            columns: glyphs(self.columns),
            ..self
        }
    }
}

impl ProportionalShape<'_> {
    /// Seat the lines of `unit`, one grapheme a cell, on the cells their glyphs cover: each starts
    /// where its alignment puts it in the exact box, not where the box's cells begin.
    pub(super) fn seat_off_grid(
        &self,
        unit: &TextFrame,
        (room, units): (TextRoom, LayoutUnits),
        rows_per_line: usize,
        alignment: TextAlign,
    ) -> Result<TextFrame, FramePipelineError> {
        let cells = |value: f32| value / f32::saturating_from(units.columns);
        let (start, free) =
            (cells(f32::saturating_from(room.start)), cells(f32::saturating_from(room.flow)));
        let share = match alignment {
            TextAlign::Start => 0.0,
            TextAlign::Center => 0.5,
            TextAlign::End | TextAlign::EndBeforeCaret => 1.0,
        };
        let mut lines = vec![String::new(); unit.rows()];
        let mut spans: Vec<_> = unit.spans().iter().collect();
        spans.sort_by_key(|span| span.column());
        for span in spans {
            lines[span.row()].push_str(span.text());
        }
        // A line wider than its box is drawn smaller; a rounded edge is not worth that.
        let slack = cells(f32::saturating_from(LayoutUnits::PER_PIXEL));
        let mut scales = Vec::with_capacity(lines.len());
        let mut seats = Vec::with_capacity(lines.len());
        for (row, line) in lines.iter().enumerate() {
            let wide = self.proportional.advance_cells(line, &self.style);
            scales.push(if wide > free + slack { free / wide } else { 1.0 });
            let left = (start + (free - wide).max(0.0) * share).max(0.0);
            let column = left.round();
            seats.push(RowSeat {
                row,
                column: usize::saturating_from(f64::from(column)),
                lead: left - column,
            });
        }
        let columns =
            usize::saturating_from(f64::from((start + free).ceil())).max(room.width).max(1);
        let frame = unit.seated(
            (columns, unit.rows()),
            1,
            &seats,
            Some(&mut |row, text, offsets| {
                let mut at = self.proportional.boundary_cells(text, offsets, &self.style)?;
                let ends = at.edges.iter_mut().flat_map(|(left, right)| [left, right]);
                for at in at.carets.iter_mut().chain(ends) {
                    *at *= scales[row];
                }
                Some(at)
            }),
        )?;
        if rows_per_line == 1 {
            return Ok(frame);
        }
        // The lines have their cells; only their rows grow.
        Ok(frame.proportional(columns, rows_per_line, TextAlign::Start, false, &mut |_, _| None)?)
    }
}
