//! Rows of the footer that a smaller screen has moved into the scrollback, where they stay above the finished
//! reply unless the screen gets larger again and they are erased then.
//!
//! tmux wraps them anew at each width, those in the scrollback too, so each is kept with the cells written on
//! it. Of a row the top of the screen has cut in two, the part on the screen is deleted, which makes the other
//! a line of its own.

use super::SplitFooter;
use super::bytes::{self, PaintedRow, csi};
use super::climb::MOST_NARROWED;

/// More rows than anybody gets back by making a screen larger.
const MOST: usize = 1024;

/// Cells written on each of those rows, at least, the one right above the footer last.
#[derive(Clone, Debug, Default)]
pub(super) struct Hidden {
    widths: Vec<u16>,
}

impl Hidden {
    pub(super) fn is_empty(&self) -> bool {
        self.widths.is_empty()
    }

    pub(super) fn clear(&mut self) {
        self.widths.clear();
    }

    /// `count` rows follow that are no wider than any screen.
    pub(super) fn add_short(&mut self, count: u16) {
        self.add(std::iter::repeat_n(0, usize::from(count)));
    }

    fn add(&mut self, widths: impl IntoIterator<Item = u16>) {
        self.widths.extend(widths);
        self.widths.drain(..self.widths.len().saturating_sub(MOST));
    }

    /// Take out those that a screen of `columns` shows in `room` rows above the footer. Of one it shows in part the
    /// rest stays in the scrollback, or the screen had more room than was counted and all of it is erased: it
    /// counts as gone, as a printed line would be taken for it then.
    pub(super) fn take_shown(&mut self, room: u16, columns: u16) -> Shown {
        let (mut left, mut at) = (room, self.widths.len());
        while let Some(&width) = at.checked_sub(1).and_then(|last| self.widths.get(last)) {
            if left == 0 {
                break;
            }
            at -= 1;
            left = left.saturating_sub(screen_rows(width, columns));
        }
        Shown { widths: self.widths.split_off(at), rows: room - left }
    }
}

/// Such rows that are on the screen again.
#[derive(Debug, Default)]
pub(super) struct Shown {
    widths: Vec<u16>,
    /// The screen rows they take.
    pub(super) rows: u16,
}

impl Shown {
    /// Go up from the footer's first row over the `spare` ones to the start of the first of these. In tmux, which
    /// may have another width than `columns` by the time it reads this, each one leads to its own start (see
    /// [`SplitFooter::climb`]).
    pub(super) fn climb(&self, out: &mut Vec<u8>, spare: u16, columns: Option<u16>) {
        let Some(columns) = columns else {
            csi(out, u32::from(self.rows + spare), 'A');
            return;
        };
        csi(out, u32::from(spare), 'A');
        for &width in self.widths.iter().rev() {
            csi(out, 1, 'A');
            bytes::to_line_start(out, usize::from(screen_rows(width, columns / MOST_NARROWED)));
        }
    }
}

fn screen_rows(width: u16, columns: u16) -> u16 {
    width.div_ceil(columns.max(1)).max(1)
}

/// Cells on `rows` full screen rows, at least: a wide character that does not fit leaves the last one blank.
fn cells_of(rows: u16, columns: u16) -> u16 {
    rows.saturating_mul(columns.saturating_sub(1).max(1))
}

/// The footer's rows, by the cells written on them: what a screen that gets smaller moves into the scrollback is
/// among them.
#[derive(Clone, Debug)]
pub(super) struct Rows {
    /// Cells on each down to the cursor's, at least.
    widths: Vec<u16>,
    /// Cells from the start of that one to the last that is known to be there.
    cells: u16,
    /// Rows below it that count as one each.
    below: u16,
}

impl Rows {
    /// Without the last `count`, which a shorter screen has dropped.
    pub(super) fn without_last(mut self, count: u16) -> Self {
        let more = usize::from(count.saturating_sub(self.below));
        self.below = self.below.saturating_sub(count);
        if more > 0 {
            self.widths.truncate(self.widths.len().saturating_sub(more).max(1));
            self.cells = self.widths.last().map_or(0, |width| width.saturating_sub(1));
        }
        self
    }

    /// As many rows, and nothing on them.
    pub(super) fn erased(mut self) -> Self {
        self.widths.fill(0);
        self.cells = 0;
        self
    }

    /// Screen rows they take at `columns`, at least.
    pub(super) fn taken(&self, columns: u16) -> u16 {
        let above = &self.widths[..self.widths.len().saturating_sub(1)];
        let last = self.below.saturating_add(self.cells / columns.max(1)).saturating_add(1);
        above.iter().fold(last, |total, &width| total.saturating_add(screen_rows(width, columns)))
    }

    /// Cells on each of them that a screen of `columns` by `rows` has no room for, at least.
    fn hidden(&self, (columns, rows): (u16, u16)) -> Vec<u16> {
        let mut over = self.taken(columns).saturating_sub(rows);
        let mut hidden = Vec::new();
        for &width in &self.widths {
            if over == 0 {
                break;
            }
            let taken = screen_rows(width, columns);
            hidden.push(if taken > over { cells_of(over, columns) } else { width });
            over = over.saturating_sub(taken);
        }
        hidden
    }
}

impl SplitFooter {
    /// The footer's rows as they are on the screen, those below the cursor's as `below` blank ones. A terminal
    /// that has not told at which size it drew them may have cut them short: each counts as one then.
    pub(super) fn rows_on_screen(&self, below: u16) -> Rows {
        let count = usize::from(self.cursor.row) + 1;
        let painted = self.painted.iter().map(PaintedRow::written);
        let mut widths: Vec<u16> = painted.take(count).collect();
        widths.resize(count, 0);
        let rows = Rows { widths, cells: self.cells_to_cursor(u16::MAX), below };
        if self.check.knows_rows() { rows } else { rows.erased() }
    }

    /// Note those of `rows` that a tmux screen of `size` has no room for; returns whether there are any.
    pub(super) fn hide_rows(&mut self, rows: &Rows, size: (u16, u16)) -> bool {
        let hidden = rows.hidden(size);
        if hidden.is_empty() {
            return false;
        }
        // The spare rows are above the footer, so older rows of it are not next to these.
        if self.spare > 0 {
            self.stale.clear();
        }
        self.stale.add(hidden);
        true
    }
}
