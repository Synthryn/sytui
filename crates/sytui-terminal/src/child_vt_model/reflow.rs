// Positions come from what a child wrote: no unchecked operators here.
#![deny(clippy::arithmetic_side_effects)]

//! Rows wrapped again at a new width.
//!
//! A row whose last cell [wraps](ChildVtCell::wraps) and the next one are one line of text. The
//! lines are put together again and cut at the new width, so none of their text is lost.

use std::collections::VecDeque;

use super::{ChildVtCell, ChildVtCellRole};

/// A row, and cells to the right of its first. More cells than the row has lie past its end.
pub(super) type Place = (usize, usize);

/// Wraps `rows` at `columns`, and finds where each of `places` is afterwards.
pub(super) fn reflow<'a, const N: usize>(
    rows: impl Iterator<Item = &'a [ChildVtCell]>,
    columns: usize,
    places: [Place; N],
) -> (VecDeque<Vec<ChildVtCell>>, [Place; N]) {
    let mut wrapped = VecDeque::new();
    let mut found = [(0, 0); N];
    let mut line: Vec<ChildVtCell> = Vec::new();
    // Where in the current line each place is.
    let mut offsets = [None; N];
    let mut rows = rows.enumerate().peekable();
    while let Some((index, row)) = rows.next() {
        drop_filler(&mut line, row);
        for (offset, (place_row, right)) in offsets.iter_mut().zip(places) {
            if place_row == index {
                *offset = Some(line.len().saturating_add(right));
            }
        }
        line.extend_from_slice(row);
        if rows.peek().is_some() && row.last().is_some_and(ChildVtCell::wraps) {
            continue;
        }
        let first = wrapped.len();
        let starts = wrap_line(&line, columns, &mut wrapped);
        for (place, offset) in found.iter_mut().zip(&mut offsets) {
            let Some(offset) = offset.take() else { continue };
            let row = starts.partition_point(|start| *start <= offset).saturating_sub(1);
            *place = (first.saturating_add(row), offset.saturating_sub(starts[row]));
        }
        line.clear();
    }
    (wrapped, found)
}

/// A wide grapheme that did not fit at the end of a row left cells empty there. They are no part of
/// the text.
fn drop_filler(line: &mut Vec<ChildVtCell>, next: &[ChildVtCell]) {
    let Some(ChildVtCellRole::Head { width }) = next.first().map(ChildVtCell::role) else { return };
    for _ in 1..width {
        if line.last().is_some_and(ChildVtCell::is_empty) {
            line.pop();
        }
    }
}

/// Adds the rows of one line, and returns the cell of the line each of them starts at.
fn wrap_line(
    line: &[ChildVtCell],
    columns: usize,
    rows: &mut VecDeque<Vec<ChildVtCell>>,
) -> Vec<usize> {
    let text =
        line.iter().rposition(|cell| !cell.is_empty()).map_or(0, |last| last.saturating_add(1));
    let mut starts = vec![0];
    let mut row: Vec<ChildVtCell> = Vec::with_capacity(columns);
    for (offset, cell) in line.iter().enumerate() {
        let width = match cell.role() {
            ChildVtCellRole::Empty => 1,
            // As when it is written: a grapheme wider than the screen is left out.
            ChildVtCellRole::Head { width } if width > columns => continue,
            ChildVtCellRole::Head { width } => width,
            // Added with its head.
            ChildVtCellRole::Continuation { .. } => continue,
        };
        if row.len().saturating_add(width) > columns {
            // Blanks past the text colour the rest of its last row, and no row of their own.
            if offset >= text {
                break;
            }
            let mut full = std::mem::replace(&mut row, Vec::with_capacity(columns));
            full.resize(columns, ChildVtCell::empty());
            if let Some(last) = full.last_mut() {
                last.set_wraps(true);
            }
            rows.push_back(full);
            starts.push(offset);
        }
        let column = row.len();
        let mut cell = cell.clone();
        cell.set_wraps(false);
        let continuation = ChildVtCell::continuation(cell.style(), column);
        row.push(cell);
        row.resize(column.saturating_add(width), continuation);
    }
    row.resize(columns, ChildVtCell::empty());
    rows.push_back(row);
    starts
}
