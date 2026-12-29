//! Detects that a frame is the previous one with a block of rows moved up or down, so the
//! terminal can move those rows itself and only what is left over is written.

use std::{
    cmp::Reverse,
    collections::HashMap,
    hash::{DefaultHasher, Hash, Hasher},
    ops::Range,
};

use crate::{CellRole, ScreenBuffer, ScreenCell};

/// A block of cells the terminal moves before the frame's patches are written.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct ScrollShift {
    /// First row of the block.
    pub(crate) top: usize,
    /// One past the last row of the block.
    pub(crate) bottom: usize,
    /// First column of the block.
    pub(crate) left: usize,
    /// One past the last column of the block.
    pub(crate) right: usize,
    /// Rows moved: positive is up, negative is down.
    pub(crate) lines: isize,
}

/// Columns compared together when looking for rows that moved, so a pane beside the scrolled
/// one spoils only its own bands.
const BAND: usize = 16;
/// Cells a shift must save before it is worth its control sequences.
const MINIMUM_SAVED_CELLS: isize = 40;
/// Cells a block narrower than the screen must save beyond one of whole rows: the bytes that set
/// and release its side margins.
const SIDE_MARGIN_CELLS: isize = 24;

/// The shift that leaves the fewest cells to repaint, if one is worth its bytes. Without
/// `side_margins` only whole rows move.
pub(crate) fn detect_shift(
    previous: &ScreenBuffer,
    next: &ScreenBuffer,
    side_margins: bool,
) -> Option<ScrollShift> {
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
    let screens = Screens { old: looks(previous)?, new: looks(next)?, columns };
    let mut candidates: Vec<(isize, Vote)> = screens.distance_votes().into_iter().collect();
    candidates.sort_by_key(|(lines, vote)| (Reverse(vote.ink), lines.unsigned_abs(), *lines));
    candidates
        .iter()
        .take(2)
        .flat_map(|(lines, vote)| {
            let narrow = side_margins
                .then(|| screens.best_block(*lines, vote.columns.clone()))
                .flatten()
                .map(|(saved, shift)| (saved - SIDE_MARGIN_CELLS, shift));
            [screens.best_rows(*lines, 0..columns), narrow]
        })
        .flatten()
        .max_by_key(|&(saved, _)| saved)
        .filter(|&(saved, _)| saved >= MINIMUM_SAVED_CELLS)
        .map(|(_, shift)| shift)
}

/// What one cell shows, as a hash: equal for two cells the terminal draws alike.
#[derive(Clone, Copy, Eq, PartialEq)]
struct Look {
    hash: u64,
    ink: bool,
    /// The second half of a wide glyph, which a side margin must not cut off.
    continued: bool,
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
    Look { hash: hasher.finish(), ink: text.is_some_and(|text| text != " "), continued: role == 2 }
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

/// What speaks for one distance: how many visible cells moved by it, and the columns they are in.
struct Vote {
    ink: usize,
    columns: Range<usize>,
}

/// The looks of the frame the terminal shows and of the one it is to show.
struct Screens {
    old: Vec<Look>,
    new: Vec<Look>,
    columns: usize,
}

impl Screens {
    fn rows(&self) -> usize {
        self.new.len() / self.columns
    }

    /// The cells of `screen` in `columns` of one row.
    fn part<'a>(&self, screen: &'a [Look], row: usize, columns: &Range<usize>) -> &'a [Look] {
        &screen[row * self.columns + columns.start..row * self.columns + columns.end]
    }

    /// How far the changed bands moved, weighted by their visible cells.
    fn distance_votes(&self) -> HashMap<isize, Vote> {
        let mut before: HashMap<(usize, u64), (usize, usize)> = HashMap::new();
        for (row, cells) in self.old.chunks(self.columns).enumerate() {
            for (band, cells) in cells.chunks(BAND).enumerate() {
                before.entry((band, band_hash(cells))).or_insert((row, 0)).1 += 1;
            }
        }
        let mut votes = HashMap::new();
        let rows = self.new.chunks(self.columns).zip(self.old.chunks(self.columns));
        for (row, (new, old)) in rows.enumerate() {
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
                    let (start, end) = (band * BAND, band * BAND + new.len());
                    let vote = votes
                        .entry(from.cast_signed() - row.cast_signed())
                        .or_insert(Vote { ink: 0, columns: start..end });
                    vote.ink += ink;
                    vote.columns = vote.columns.start.min(start)..vote.columns.end.max(end);
                }
            }
        }
        votes
    }

    /// The rows that moving `lines` rows saves the most cells in, looking only at `columns`, and
    /// how many it saves.
    fn best_rows(&self, lines: isize, columns: Range<usize>) -> Option<(isize, ScrollShift)> {
        let rows = self.rows();
        let distance = lines.unsigned_abs();
        let blank = vec![blank_look(); columns.len()];
        // Prefix sums of the cells saved when a row receives the shifted row, and when it is
        // blanked.
        let (mut moved, mut blanked) = (vec![0_isize; rows + 1], vec![0_isize; rows + 1]);
        for row in 0..rows {
            let wanted = self.part(&self.new, row, &columns);
            let today = differing(self.part(&self.old, row, &columns), wanted);
            let source = row.checked_add_signed(lines).filter(|source| *source < rows);
            let after = source
                .map_or(0, |source| differing(self.part(&self.old, source, &columns), wanted));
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
                let shift =
                    ScrollShift { top, bottom, left: columns.start, right: columns.end, lines };
                best = Some((end - base, shift));
            }
        }
        best
    }

    /// The block narrower than the screen that moving `lines` rows saves the most cells in: the
    /// best rows for the columns that voted, the best columns for those rows, and the rows again.
    fn best_block(&self, lines: isize, voted: Range<usize>) -> Option<(isize, ScrollShift)> {
        let (_, rows) = self.best_rows(lines, voted)?;
        let columns = self.best_columns(rows);
        // A margin takes at least two columns.
        if columns.len() < 2 || columns.len() == self.columns {
            return None;
        }
        self.best_rows(lines, columns).filter(|(_, shift)| !self.cuts_a_glyph(*shift))
    }

    /// The run of columns that saves the most cells when the rows of `shift` move.
    fn best_columns(&self, shift: ScrollShift) -> Range<usize> {
        let mut saved = vec![0_isize; self.columns];
        let whole = 0..self.columns;
        let blank = vec![blank_look(); self.columns];
        for row in shift.top..shift.bottom {
            let after = row
                .checked_add_signed(shift.lines)
                .filter(|source| (shift.top..shift.bottom).contains(source))
                .map_or(blank.as_slice(), |source| self.part(&self.old, source, &whole));
            let wanted = self.part(&self.new, row, &whole);
            let today = self.part(&self.old, row, &whole);
            for (saved, ((today, after), wanted)) in
                saved.iter_mut().zip(today.iter().zip(after).zip(wanted))
            {
                *saved += isize::from(today != wanted) - isize::from(after != wanted);
            }
        }
        let (mut start, mut sum, mut best, mut range) = (0, 0, 0, 0..0);
        for (column, saved) in saved.into_iter().enumerate() {
            if sum <= 0 {
                (start, sum) = (column, 0);
            }
            sum += saved;
            if sum > best {
                (best, range) = (sum, start..column + 1);
            }
        }
        range
    }

    /// Whether a side of the block runs through a wide glyph the terminal shows.
    fn cuts_a_glyph(&self, shift: ScrollShift) -> bool {
        (shift.top..shift.bottom).any(|row| {
            let row = self.part(&self.old, row, &(0..self.columns));
            [shift.left, shift.right]
                .into_iter()
                .any(|column| row.get(column).is_some_and(|look| look.continued))
        })
    }
}

fn differing(old: &[Look], new: &[Look]) -> isize {
    old.iter().zip(new).filter(|(old, new)| old != new).count().cast_signed()
}
