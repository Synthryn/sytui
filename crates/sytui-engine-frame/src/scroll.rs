//! Detects that a frame is the previous one with a block of rows moved up or down, so the
//! terminal can move those rows itself and only what is left over is written.

use std::{
    cmp::Reverse,
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
};

use crate::{CellRole, ScreenBuffer, ScreenCell};

/// A block of whole rows the terminal moves before the frame's patches are written.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct ScrollShift {
    /// First row of the block.
    pub(crate) top: usize,
    /// One past the last row of the block.
    pub(crate) bottom: usize,
    /// Rows moved: positive is up, negative is down.
    pub(crate) lines: isize,
}

/// Columns compared together when looking for rows that moved, so a pane beside the scrolled
/// one spoils only its own bands.
const BAND: usize = 16;
/// Cells a shift must save before it is worth its control sequences.
const MINIMUM_SAVED_CELLS: isize = 40;

/// The shift that leaves the fewest cells to repaint, if one is worth its bytes.
pub(crate) fn detect_shift(previous: &ScreenBuffer, next: &ScreenBuffer) -> Option<ScrollShift> {
    let (columns, rows) = (next.columns(), next.rows());
    if previous.columns() != columns || previous.rows() != rows {
        return None;
    }
    // Typing, a blinking spinner or a status line change one row: nothing moved.
    let changed = previous
        .cells()
        .chunks(columns)
        .zip(next.cells().chunks(columns))
        .filter(|(old, new)| old != new)
        .count();
    if changed < 2 {
        return None;
    }
    let old = looks(previous)?;
    let new = looks(next)?;
    let mut candidates: Vec<(isize, usize)> =
        distance_votes(&old, &new, columns).into_iter().collect();
    candidates.sort_by_key(|&(lines, ink)| (Reverse(ink), lines.unsigned_abs(), lines));
    candidates
        .iter()
        .take(2)
        .filter_map(|&(lines, _)| best_rows(&old, &new, columns, lines))
        .max_by_key(|&(saved, _)| saved)
        .filter(|&(saved, _)| saved >= MINIMUM_SAVED_CELLS)
        .map(|(_, shift)| shift)
}

/// What one cell shows, as a hash: equal for two cells the terminal draws alike.
#[derive(Clone, Copy, Eq, PartialEq)]
struct Look {
    hash: u64,
    ink: bool,
}

/// Every cell's look, or `None` for a screen with text two rows tall, which a margin or a moved
/// row would cut.
fn looks(screen: &ScreenBuffer) -> Option<Vec<Look>> {
    screen
        .cells()
        .iter()
        .map(|&cell| (crate::text_scale(cell.style()) < 2).then(|| look(screen, cell)))
        .collect()
}

fn look(screen: &ScreenBuffer, cell: ScreenCell) -> Look {
    hashed(screen.cell_text(cell), cell)
}

fn hashed(text: Option<&str>, cell: ScreenCell) -> Look {
    let mut hasher = DefaultHasher::new();
    let role = match cell.role() {
        CellRole::Empty => 0_u8,
        CellRole::Head => 1,
        CellRole::Continuation { .. } => 2,
    };
    (text, cell.style().id(), cell.style().link(), role, cell.selected()).hash(&mut hasher);
    Look { hash: hasher.finish(), ink: text.is_some_and(|text| text != " ") }
}

/// The look of a cell nothing was written to.
fn blank_look() -> Look {
    hashed(None, ScreenCell::empty())
}

fn band_hash(cells: &[Look]) -> u64 {
    let mut hasher = DefaultHasher::new();
    for cell in cells {
        cell.hash.hash(&mut hasher);
    }
    hasher.finish()
}

/// How far the changed bands moved, weighted by their visible cells.
fn distance_votes(old: &[Look], new: &[Look], columns: usize) -> HashMap<isize, usize> {
    let mut before: HashMap<(usize, u64), (usize, usize)> = HashMap::new();
    for (row, cells) in old.chunks(columns).enumerate() {
        for (band, cells) in cells.chunks(BAND).enumerate() {
            before.entry((band, band_hash(cells))).or_insert((row, 0)).1 += 1;
        }
    }
    let mut votes = HashMap::new();
    for (row, (new, old)) in new.chunks(columns).zip(old.chunks(columns)).enumerate() {
        for (band, (new, old)) in new.chunks(BAND).zip(old.chunks(BAND)).enumerate() {
            let ink = new.iter().filter(|cell| cell.ink).count();
            let hash = band_hash(new);
            if ink == 0 || hash == band_hash(old) {
                continue;
            }
            // A band seen on several rows (a border, a rule) says nothing about the distance.
            if let Some(&(from, 1)) = before.get(&(band, hash))
                && from != row
            {
                *votes.entry(from.cast_signed() - row.cast_signed()).or_insert(0) += ink;
            }
        }
    }
    votes
}

fn differing(old: &[Look], new: &[Look]) -> isize {
    old.iter().zip(new).filter(|(old, new)| old != new).count().cast_signed()
}

/// The block that moving `lines` rows saves the most cells in, and how many it saves.
fn best_rows(
    old: &[Look],
    new: &[Look],
    columns: usize,
    lines: isize,
) -> Option<(isize, ScrollShift)> {
    let rows = new.len() / columns;
    let distance = lines.unsigned_abs();
    let range = |row: usize| row * columns..(row + 1) * columns;
    let blank = vec![blank_look(); columns];
    // Prefix sums of the cells saved when a row receives the shifted row, and when it is blanked.
    let (mut moved, mut blanked) = (vec![0_isize; rows + 1], vec![0_isize; rows + 1]);
    for row in 0..rows {
        let wanted = &new[range(row)];
        let today = differing(&old[range(row)], wanted);
        let source = row.checked_add_signed(lines).filter(|source| *source < rows);
        let after = source.map_or(0, |source| differing(&old[range(source)], wanted));
        moved[row + 1] = moved[row] + today - after;
        blanked[row + 1] = blanked[row] + today - differing(&blank, wanted);
    }
    // Up: rows `top..bottom - distance` take the row below and the rest of the block is left
    // blank. Down is the mirror image.
    let mut lowest: Option<(isize, usize)> = None;
    let mut best: Option<(isize, ScrollShift)> = None;
    for bottom in distance + 1..=rows {
        let top = bottom - distance - 1;
        let base = if lines > 0 {
            moved[top]
        } else {
            moved[top + distance] - blanked[top + distance] + blanked[top]
        };
        if lowest.is_none_or(|(lowest, _)| base < lowest) {
            lowest = Some((base, top));
        }
        let end = if lines > 0 {
            moved[bottom - distance] + blanked[bottom] - blanked[bottom - distance]
        } else {
            moved[bottom]
        };
        if let Some((base, top)) = lowest
            && best.is_none_or(|(saved, _)| end - base > saved)
        {
            best = Some((end - base, ScrollShift { top, bottom, lines }));
        }
    }
    best
}
