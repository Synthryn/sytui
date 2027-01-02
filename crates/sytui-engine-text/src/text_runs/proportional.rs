//! Cell geometry of proportional text.
//!
//! A frame laid out one cell per grapheme is the source of truth for source
//! maps, selection and cursor offsets. [`TextFrame::proportional`] re-seats
//! those graphemes on the cells their shaped advances cover, so hit testing,
//! selection, copy and the cursor follow the glyphs a raster surface draws.

use std::ops::Range;
use std::sync::Arc;

use sytui_engine_core::SaturatingFrom;

use super::TextAlign;
use super::model::{CellGrid, CellSpan, TextFrame, TextStyle};
use super::validation::{TextRunError, validate_dimensions};
use super::{MAX_TEXT_CELLS, MAX_TEXT_ROWS};

/// Where the graphemes of one row are drawn, in cells from the left end of its line.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RowShape {
    /// The caret at each byte offset asked for.
    pub carets: Vec<f32>,
    /// The left and right edge of the grapheme at each offset but the last, where some of them
    /// read from right to left; empty for a row that only reads from left to right.
    pub edges: Vec<(f32, f32)>,
}

impl From<Vec<f32>> for RowShape {
    fn from(carets: Vec<f32>) -> Self {
        Self { carets, edges: Vec::new() }
    }
}

/// Shapes one row's text and gives the position in cells of each byte offset; see
/// [`TextFrame::proportional`].
type Positions<'a> = &'a mut dyn FnMut(&str, &[usize]) -> Option<RowShape>;

/// Where a row of text goes in the frame of a text that shares its lines.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RowSeat {
    /// The row of the new frame.
    pub row: usize,
    /// The first cell of the row's text.
    pub column: usize,
    /// How many cells right of that cell shaped text starts (negative: before it).
    pub lead: f32,
}

/// The same for the row at an index of its seats.
type SeatPositions<'a> = &'a mut dyn FnMut(usize, &str, &[usize]) -> Option<RowShape>;

/// What a grid can hold of `columns` by `rows` cells. Text past it is cut off: an oversized text
/// must not fail the frame.
fn within_grid(columns: usize, rows: usize) -> (usize, usize) {
    let columns = columns.min(crate::MAX_LINE_COLUMNS);
    (columns, rows.min((MAX_TEXT_CELLS / columns.max(1)).clamp(1, MAX_TEXT_ROWS)))
}

impl TextFrame {
    /// Re-seat every row's graphemes by their shaped positions.
    ///
    /// `positions(text, offsets)` shapes one row's `text` on a single line and returns, in
    /// cells from the left end of the line, the position of each byte offset in `offsets`
    /// (ascending, the first 0 and the last `text.len()`). `None` keeps the row's cells as they
    /// were. The graphemes of a row with right-to-left text take the cells they are drawn on, so
    /// its spans are not in the order of the text.
    ///
    /// A grapheme owns the cells from where its start rounds to up to where the next one's does;
    /// graphemes that start in the same cell share one span, so every cell of a row belongs to
    /// exactly one span. A row wider than
    /// `columns` is scaled down to fit, as the glyphs are drawn. `row_scale` stretches rows
    /// that are several cells tall.
    ///
    /// `clip` is for a field's value: its rows are never scaled down. Graphemes past `columns`
    /// are dropped, and the cursor's row starts late enough to show the cursor. A frame wider than
    /// a grid can be drops them, too, and one too tall for a grid its last rows.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when `columns` is zero.
    pub fn proportional(
        &self,
        columns: usize,
        row_scale: usize,
        alignment: TextAlign,
        clip: bool,
        positions: Positions<'_>,
    ) -> Result<Self, TextRunError> {
        let row_scale = row_scale.max(1);
        let clip = clip || columns > crate::MAX_LINE_COLUMNS;
        let (columns, most) = within_grid(columns, self.rows.saturating_mul(row_scale));
        let kept = (most / row_scale).max(1);
        let rows = kept.saturating_mul(row_scale);
        validate_dimensions(columns, rows)?;
        let mut by_row: Vec<Vec<&CellSpan>> = vec![Vec::new(); kept];
        for span in self.spans.iter().filter(|span| span.row < kept) {
            by_row[span.row].push(span);
        }
        let mut spans = Vec::with_capacity(self.spans.len());
        let mut cursor = self.cursor.filter(|cursor| cursor.row < kept);
        for (row, row_spans) in by_row.iter_mut().enumerate() {
            row_spans.sort_by_key(|span| span.column);
            if clip {
                let at = cursor.filter(|cursor| cursor.row == row).map(|cursor| cursor.column);
                clip_row(row_spans, columns, at, positions);
            }
            let placed = Row::new(row_spans, columns, None, positions);
            let offset =
                placed.as_ref().map_or(0, |placed| alignment.offset(columns, placed.total));
            if let Some(placed) = placed {
                placed.append(row_spans, row * row_scale, offset, &mut spans);
                if let Some(location) = cursor.filter(|cursor| cursor.row == row) {
                    let column = placed.cursor_column(row_spans, location.column) + offset;
                    cursor = Some(location.translated(row * row_scale, column.min(columns - 1)));
                }
            } else {
                for span in row_spans.iter().filter(|span| span.column < columns) {
                    let mut moved = (*span).clone();
                    moved.row = row * row_scale;
                    moved.width = moved.width.min(columns - moved.column);
                    spans.push(moved);
                }
                if let Some(location) = cursor.filter(|cursor| cursor.row == row) {
                    let column = if row_spans.is_empty() {
                        alignment.offset(columns, 0)
                    } else {
                        location.column
                    };
                    cursor = Some(location.translated(row * row_scale, column.min(columns - 1)));
                }
            }
        }
        let mut grid = CellGrid::new(columns, rows)?;
        for span in &mut spans {
            span.rows = u8::try_from(row_scale).unwrap_or(u8::MAX);
            grid.write_span(span)?;
        }
        Ok(Self { columns, rows, spans: Arc::new(spans), grid: Arc::new(grid), cursor })
    }

    /// Put each row of this frame, laid out on its own from the first column, where `seats` has it:
    /// text that shares its lines with other text shows a part of itself on each. A row of
    /// `row_scale` cells takes one seat.
    ///
    /// `positions` shapes a row as for [`Self::proportional`], given the index of its seat. Such a
    /// row may run past the right edge by what rounding its line left over, instead of being scaled
    /// down to fit. Text past the largest grid is cut off.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when a dimension is zero.
    pub fn seated(
        &self,
        (columns, rows): (usize, usize),
        row_scale: usize,
        seats: &[RowSeat],
        mut positions: Option<SeatPositions<'_>>,
    ) -> Result<Self, TextRunError> {
        let (columns, rows) = within_grid(columns, rows);
        validate_dimensions(columns, rows)?;
        let row_scale = row_scale.max(1);
        let mut by_row: Vec<Vec<&CellSpan>> = vec![Vec::new(); self.rows];
        for span in self.spans.iter() {
            by_row[span.row].push(span);
        }
        let mut spans = Vec::with_capacity(self.spans.len());
        let mut cursor = None;
        for (row, row_spans) in by_row.iter_mut().enumerate() {
            let Some(seat) = seats
                .get(row / row_scale)
                .filter(|seat| seat.row + row % row_scale < rows && seat.column < columns)
            else {
                continue;
            };
            let at = seat.row + row % row_scale;
            // Rounding can leave the last letter of a part on the first cell of the one right of it,
            // which is before it in the seats of a right-to-left line.
            let index = row / row_scale;
            let beside = [index.checked_sub(1), Some(index + 1)];
            let beside = beside.into_iter().flatten().filter_map(|index| seats.get(index));
            let right = beside
                .filter(|other| other.row == seat.row && other.column > seat.column)
                .fold(columns, |right, other| right.min(other.column));
            let room = right - seat.column;
            row_spans.sort_by_key(|span| span.column);
            let placed = positions.as_deref_mut().and_then(|positions| {
                let mut of_row =
                    |text: &str, offsets: &[usize]| positions(row / row_scale, text, offsets);
                Row::new(row_spans, room, Some(seat.lead), &mut of_row)
            });
            if let Some(location) = self.cursor.filter(|cursor| cursor.row == row) {
                let column = placed.as_ref().map_or(location.column, |placed| {
                    placed.cursor_column(row_spans, location.column)
                });
                cursor = Some(location.translated(at, (seat.column + column).min(columns - 1)));
            }
            if let Some(placed) = placed {
                placed.append(row_spans, at, seat.column, &mut spans);
                continue;
            }
            for span in row_spans.iter().filter(|span| span.column < room) {
                let mut moved = (*span).clone();
                moved.row = at;
                moved.width = moved.width.min(room - moved.column);
                moved.column += seat.column;
                spans.push(moved);
            }
        }
        // The rows of a right-to-left text are seated from the right.
        spans.sort_by_key(|span| (span.row, span.column));
        let mut grid = CellGrid::new(columns, rows)?;
        for span in &spans {
            grid.write_span(span)?;
        }
        Ok(Self { columns, rows, spans: Arc::new(spans), grid: Arc::new(grid), cursor })
    }

    /// Stretch the frame to `factor` times the cells in each direction: every grapheme takes
    /// `factor` times its width on the first of `factor` rows, wearing `restyle(style)`.
    ///
    /// # Errors
    ///
    /// Returns [`TextRunError`] when the stretched frame exceeds the cell bounds or the
    /// frame carries a caret, which has no stretched position.
    pub fn scaled(
        &self,
        factor: usize,
        columns: usize,
        restyle: impl Fn(TextStyle) -> TextStyle,
    ) -> Result<Self, TextRunError> {
        let rows = self.rows.saturating_mul(factor);
        validate_dimensions(columns, rows)?;
        let spans: Vec<CellSpan> = self
            .spans
            .iter()
            .map(|span| {
                let style = restyle(span.style);
                CellSpan {
                    row: span.row * factor,
                    column: span.column * factor,
                    width: span.width * factor,
                    rows: u8::try_from(factor).unwrap_or(u8::MAX),
                    glyph: span.glyph.restyled(style),
                    style,
                    ..span.clone()
                }
            })
            .collect();
        let mut grid = CellGrid::new(columns, rows)?;
        for span in &spans {
            grid.write_span(span)?;
        }
        Ok(Self { columns, rows, spans: Arc::new(spans), grid: Arc::new(grid), cursor: None })
    }
}

/// One row's graphemes grouped onto cells.
struct Row {
    /// Cells the row covers.
    total: usize,
    /// First cell of each group and the spans it holds.
    groups: Vec<(usize, Range<usize>)>,
    /// The caret at every span boundary, in cells.
    carets: Vec<f32>,
}

impl Row {
    fn new(
        spans: &[&CellSpan],
        columns: usize,
        lead: Option<f32>,
        positions: Positions<'_>,
    ) -> Option<Self> {
        let RowShape { mut carets, mut edges } = shaped(spans, positions)?;
        let end = carets.iter().copied().fold(0.0_f32, f32::max);
        let columns_f = f32::saturating_from(columns);
        let (shift, scale) = match lead {
            Some(lead) => (lead, 1.0),
            None if end > columns_f => (0.0, columns_f / end),
            None => (0.0, 1.0),
        };
        for position in carets.iter_mut().chain(edges.iter_mut().flat_map(|(lo, hi)| [lo, hi])) {
            *position = *position * scale + shift;
        }
        let end = end * scale + shift;
        // A hair of slack keeps an exact multiple of a cell from rounding up a whole cell.
        let mut total = usize::saturating_from(f64::from(end - 1e-3).ceil().max(1.0)).min(columns);
        let groups = if edges.is_empty() {
            Self::in_text_order(spans, &carets, (total, columns))
        } else {
            Self::in_drawn_order(spans, &edges, (total, columns))
        };
        if let Some((last, _)) = groups.last() {
            total = total.max(last + 1);
        }
        Some(Self { total, groups, carets })
    }

    fn in_text_order(
        spans: &[&CellSpan],
        carets: &[f32],
        (total, columns): (usize, usize),
    ) -> Vec<(usize, Range<usize>)> {
        let mut groups: Vec<(usize, Range<usize>)> = Vec::new();
        for (index, span) in spans.iter().enumerate() {
            let cell = rounded(carets[index]).min(total - 1);
            let Some((start, members)) = groups.last_mut() else {
                groups.push((0, index..index + 1));
                continue;
            };
            if cell <= *start && joins(spans[members.start], span) {
                members.end = index + 1;
                continue;
            }
            let next = cell.max(*start + 1);
            if next >= columns {
                members.end = index + 1;
            } else {
                groups.push((next, index..index + 1));
            }
        }
        groups
    }

    /// The groups of a row with right-to-left text, from left to right. Graphemes share a cell only
    /// with their neighbours in the text, so a group is one piece of it.
    fn in_drawn_order(
        spans: &[&CellSpan],
        edges: &[(f32, f32)],
        (total, columns): (usize, usize),
    ) -> Vec<(usize, Range<usize>)> {
        let mut order: Vec<usize> = (0..spans.len()).collect();
        order.sort_by(|a, b| edges[*a].0.total_cmp(&edges[*b].0));
        let mut groups: Vec<(usize, Range<usize>)> = Vec::new();
        for index in order {
            let cell = rounded(edges[index].0).min(total - 1);
            let Some((start, members)) = groups.last_mut() else {
                groups.push((0, index..index + 1));
                continue;
            };
            if cell <= *start && joins(spans[members.start], spans[index]) {
                if members.end == index {
                    members.end += 1;
                    continue;
                }
                if index + 1 == members.start {
                    members.start = index;
                    continue;
                }
            }
            let next = cell.max(*start + 1);
            groups.push((next, index..index + 1));
        }
        if groups.len() > columns {
            return vec![(0, 0..spans.len())];
        }
        // Where the directions meet a group can take a cell more than it covers: the last ones
        // move back into the row.
        for (from_end, (start, _)) in groups.iter_mut().rev().enumerate() {
            *start = (*start).min(columns - 1 - from_end);
        }
        groups
    }

    fn append(&self, spans: &[&CellSpan], row: usize, offset: usize, out: &mut Vec<CellSpan>) {
        for (index, (start, members)) in self.groups.iter().enumerate() {
            let end = self.groups.get(index + 1).map_or(self.total, |next| next.0);
            let held = &spans[members.clone()];
            let mut merged = held[0].clone();
            merged.row = row;
            merged.column = start + offset;
            merged.width = end - start;
            if let Some(last) = held.last() {
                merged.source_end = last.source_end;
                merged.source_utf16_end = last.source_utf16_end;
            }
            if held.len() > 1 {
                merged.text = held.iter().map(|span| &*span.text).collect::<String>().into();
                merged.selected = held.iter().any(|span| span.selected);
                merged.cursor = held.iter().any(|span| span.cursor);
            }
            out.push(merged);
        }
    }

    /// The cell a cursor placed on the unit column `column` of `spans` belongs on.
    fn cursor_column(&self, spans: &[&CellSpan], column: usize) -> usize {
        let boundary = spans.iter().position(|span| span.column >= column).unwrap_or(spans.len());
        rounded(self.carets[boundary])
    }
}

/// Where the spans of a row are drawn, from its shaped text.
fn shaped(spans: &[&CellSpan], positions: Positions<'_>) -> Option<RowShape> {
    if spans.is_empty() {
        return None;
    }
    let mut text = String::new();
    let mut offsets = Vec::with_capacity(spans.len() + 1);
    offsets.push(0);
    for span in spans {
        text.push_str(&span.text);
        offsets.push(text.len());
    }
    let shape = positions(&text, &offsets)?;
    let whole = shape.carets.len() == spans.len() + 1
        && (shape.edges.is_empty() || shape.edges.len() == spans.len());
    whole.then_some(shape)
}

/// Keep the graphemes of a row that fit `columns` at their shaped size, scrolled from the
/// start only as far as the unit column `cursor` needs.
fn clip_row(
    spans: &mut Vec<&CellSpan>,
    columns: usize,
    cursor: Option<usize>,
    positions: Positions<'_>,
) {
    let Some(RowShape { carets: at, .. }) =
        shaped(spans, positions).filter(|shape| shape.edges.is_empty())
    else {
        return;
    };
    // A hair of slack, as in seating, keeps an exact fit.
    let room = f32::saturating_from(columns) + 1e-3;
    let first = cursor.map_or(0, |column| {
        let boundary = spans.iter().position(|span| span.column >= column).unwrap_or(spans.len());
        // The cursor takes a cell of its own after the text before it.
        at.iter().position(|start| at[boundary] - start <= room - 1.0).unwrap_or(boundary)
    });
    let end = at.iter().rposition(|position| position - at[first] <= room).unwrap_or(first);
    spans.truncate(end);
    spans.drain(..first.min(end));
}

/// The cell a position in cells rounds to.
fn rounded(position: f32) -> usize {
    usize::saturating_from(f64::from(position + 0.5).floor())
}

fn joins(first: &CellSpan, next: &CellSpan) -> bool {
    first.style == next.style
        && first.selectable == next.selectable
        && first.source_tracked == next.source_tracked
        && first.source_owner == next.source_owner
}
