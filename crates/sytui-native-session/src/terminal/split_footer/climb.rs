//! The way up to the footer's top on a screen whose width is not known.

use super::bytes::csi;
use super::place::Reflow;
use super::{Above, SplitFooter, bytes};

impl SplitFooter {
    /// A write as the terminal is to read it. `WezTerm` applies a synchronized block as one, and lets a
    /// resize in at its end: with the cursor in the first column there, the rest of the write would
    /// leave it a row too high. So all of the write is one block, and it is read at one size.
    pub(super) fn at_once(&self, bytes: Vec<u8>) -> Vec<u8> {
        if self.reflow == Reflow::WezTerm && !bytes.is_empty() {
            bytes::one_block(&bytes)
        } else {
            bytes
        }
    }

    /// Go up to the start of the footer's row `to` from its row `row`, `cells` cells after the start of that.
    ///
    /// The terminal can have another width than `columns` by the time it reads this, and rows counted for
    /// that one would lead into the printed lines. Going back by the cells of each row leads to its start at
    /// any width: Ghostty goes on at the end of the row before where that is wrapped into this one, and
    /// `WezTerm` and Kitty always. From the first cell of the screen `WezTerm` goes on at its foot, so in a footer that
    /// is taller than the screen the way ends there: `room` is how many rows are above the cursor.
    pub(super) fn climb_by_cells(
        &self,
        out: &mut Vec<u8>,
        (row, cells): (usize, u16),
        to: usize,
        columns: u16,
        mut room: u16,
    ) {
        let columns = columns.max(1);
        let kitty = self.reflow == Reflow::Kitty;
        let back = |out: &mut Vec<u8>, cells: u16, room: &mut u16| {
            let cells = cells.min(room.saturating_add(1).saturating_mul(columns) - 1);
            bytes::back_by_cells(out, cells, kitty);
            *room -= cells / columns;
        };
        if !kitty {
            out.extend_from_slice(b"\x1b[?45h");
        }
        back(out, cells, &mut room);
        for above in (to..row).rev() {
            if room == 0 {
                break;
            }
            room -= 1;
            out.extend_from_slice(b"\x1b[A");
            back(out, self.cells_after_first(above), &mut room);
        }
        out.push(b'\r');
        if !kitty {
            out.extend_from_slice(b"\x1b[?45l");
        }
    }

    /// Cells of the footer row `row` after its first that the terminal is known to wrap.
    pub(super) fn cells_after_first(&self, row: usize) -> u16 {
        let width = self.painted.get(row).map_or(0, |row| self.reflow.wrapped_columns(row));
        width.saturating_sub(1)
    }

    /// A write goes out for `size` at `now_ms`, or the app is `told` of it. A terminal that has had another
    /// width for a moment may have read the last write at that. The lines of a print are then among the
    /// rows it had wrapped the footer to, and it has cut those of a frame, so the footer has only as many
    /// for certain as it was made with. Where the terminal is wider again it has joined some of those, and
    /// only the last is certain. A new height alone wraps none, and an app told of the size it knows has
    /// missed another one, unless it had read that size from the terminal before it was told. Rows that
    /// are not certain stay, and no printed line goes.
    ///
    /// Ghostty goes up only over what it has wrapped, and tmux has a print take the rows apart.
    pub(super) fn doubt_rows(&mut self, size: (u16, u16), told: bool, now_ms: u64) {
        let Some((placed, rows)) = self.placed else { return };
        let columns = size.0;
        let back = told
            && self.reflow != Reflow::Unknown
            && self.stands(size)
            && !self.check.was_ahead_at(size);
        let same = self.since.same_width();
        if self.goes_up_exactly()
            || (same && columns == placed && !back)
            || !self.check.wrote_untold(now_ms)
        {
            return;
        }
        self.check.doubt_rows();
        self.painted.iter_mut().for_each(|row| row.cut(1));
        self.spare = 0;
        self.above = self.above.max(Above::LinesFurtherUp);
        if back || (!same && columns > self.since.narrowest) {
            let gone = self.height(rows) - 1;
            self.cursor_above = self.cursor_above.max(gone.saturating_sub(self.cursor.row));
            self.count_as_gone(gone, gone + 1, placed);
            self.repaint = true;
        }
    }

    const fn goes_up_exactly(&self) -> bool {
        matches!(self.reflow, Reflow::Ghostty | Reflow::Tmux)
    }

    /// The way from the foot of the screen back to the caret, for a write that is about to start there.
    /// `WezTerm` has moved a cursor in the first column up if its width has changed by the time it
    /// reads this, and has not told so yet.
    pub(super) fn back_to_caret(&self, now_ms: u64) -> Vec<u8> {
        let mut out = Vec::new();
        let last = self.painted.len().saturating_sub(1);
        if let Some((columns, rows)) = self.placed
            && self.starts_at_the_foot()
            && !self.last_row_is_blank()
        {
            bytes::to_foot(&mut out);
            let caret = usize::from(self.cursor.row).min(last);
            if self.check.wrote_untold(now_ms) {
                // As many rows as that write counted are below the lines it printed, wrapped ones or not.
                csi(&mut out, u32::try_from(last - caret).unwrap_or(u32::MAX), 'A');
                out.push(b'\r');
            } else {
                let from = (last, self.cells_after_first(last));
                self.climb_by_cells(&mut out, from, caret, columns, rows.saturating_sub(1));
            }
        }
        out
    }

    /// Whether the footer is at the foot of the screen, also if that has changed since: `WezTerm` adds and
    /// drops rows at the top.
    pub(super) fn keeps_the_foot(&self) -> bool {
        self.reflow == Reflow::WezTerm && self.at_bottom
    }

    /// Whether a write goes to the foot of the screen first (see `back_to_caret`).
    pub(super) fn starts_at_the_foot(&self) -> bool {
        self.keeps_the_foot() && self.cursor.column == 0
    }

    /// Whether the cursor may be any number of rows above the footer after a change of width:
    /// `WezTerm` moves one in the first column a row up each time. Only a caret can rest there (see
    /// `park`).
    ///
    /// Where the footer's last row may be blank there is no way back from the foot (see `back_to_caret`),
    /// so then a width `WezTerm` has not told of yet counts as well.
    pub(super) fn cursor_may_have_left(&self, size: (u16, u16)) -> bool {
        self.cursor.column == 0
            && matches!(self.reflow, Reflow::Unknown | Reflow::WezTerm)
            && self.placed.is_some()
            && (!self.since.at(size).same_width()
                || (self.starts_at_the_foot() && self.last_row_is_blank()))
    }
}
