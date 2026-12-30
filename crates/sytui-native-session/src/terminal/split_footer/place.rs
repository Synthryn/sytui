//! Where the footer stands on the screen, and how it is found again after the terminal resized.

use super::bytes::{self, Cell, csi};
use super::{CLEAR_BELOW, FreedRows, SplitFooter, unscroll};

impl SplitFooter {
    /// Move to the footer's first cell. At the foot of the screen the row is addressed outright, so
    /// output that moved the cursor cannot shift the footer.
    pub(super) fn home(&mut self, out: &mut Vec<u8>, terminal_rows: u16) {
        if self.at_bottom {
            let top = terminal_rows - self.height(terminal_rows) + 1;
            out.extend_from_slice(format!("\x1b[{top};1H").as_bytes());
        } else {
            bytes::to_top(out, self.cursor.row);
        }
        self.cursor = Cell::default();
    }

    /// Blank rows between the footer and the foot of the screen, when it is known to have been
    /// there.
    pub(super) fn foot_gap(&self) -> Option<u16> {
        if self.at_bottom { Some(0) } else { self.below }
    }

    /// Screen rows the terminal makes of the footer's first `rows` rows at `columns`.
    pub(super) fn reflowed(&self, rows: u16, columns: u16) -> u16 {
        (0..usize::from(rows)).fold(0, |total, row| {
            let width = self.painted.get(row).copied().unwrap_or(0);
            total.saturating_add(width.div_ceil(columns.max(1)).max(1))
        })
    }

    /// Put the cursor back on the caret the last frame shows. Without one it rests on the footer's
    /// last row, out of the first column: there it keeps its row where a shorter screen moves the
    /// rows above up under a cursor that stays put, as Kitty's does, and `WezTerm` moves a cursor in
    /// the first column one row up when the width changes, and what is erased from it would take
    /// the line above.
    pub(super) fn park(&mut self, out: &mut Vec<u8>) {
        let Some((_, rows)) = self.placed else { return };
        self.hold_last_row(out, rows);
        if self.cursor == Cell::default() {
            let last = Cell { row: self.height(rows) - 1, column: 1 };
            // A footer that waits for a complete frame shows no field the caret could be in.
            self.cursor = self.caret.filter(|_| !self.repaint).unwrap_or(last);
            csi(out, u32::from(self.cursor.row), 'B');
            csi(out, u32::from(self.cursor.column) + 1, 'G');
        }
    }

    /// Write a space on the footer's last row where the frame left it blank, as one drawn with
    /// pictures does. Kitty drops blank rows at the foot of a screen that gets shorter, with the
    /// cursor on them too: the footer would stand lower than its height, and what is erased from
    /// its top would take written lines.
    pub(super) fn hold_last_row(&mut self, out: &mut Vec<u8>, rows: u16) {
        let height = self.height(rows);
        self.painted.resize(usize::from(height), 0);
        let Some(width @ 0) = self.painted.last_mut() else { return };
        *width = 1;
        let down = u32::from((height - 1).saturating_sub(self.cursor.row));
        csi(out, down, 'B');
        out.push(b'\r');
        out.extend_from_slice(&self.background);
        out.extend_from_slice(b" \x1b[0m");
        csi(out, down, 'A');
        csi(out, u32::from(self.cursor.column) + 1, 'G');
    }

    /// The screen row, from one, of the top of a footer at the foot after Kitty's screen got shorter
    /// at the same width: its last rows stay the last ones. The cursor does not tell. Kitty keeps it
    /// on its screen row while the footer moves up, unless it read a print after that.
    fn top_after_shrink(&self, size: (u16, u16)) -> Option<u16> {
        let (columns, rows) = self.placed?;
        let known = self.freed_rows == FreedRows::Unscrolled && self.at_bottom;
        (known && columns == size.0 && size.1 < rows)
            .then(|| (size.1 + 1).saturating_sub(self.height(rows)).max(1))
    }

    /// Move to the top of a footer the terminal reflowed to `size`.
    pub(super) fn home_after_resize(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let columns = size.0;
        if let Some(top) = self.top_after_shrink(size) {
            out.extend_from_slice(format!("\x1b[{top};1H").as_bytes());
        } else {
            let row = self
                .reflowed(self.cursor.row, columns)
                .saturating_add(self.cursor.column / columns.max(1));
            bytes::to_top(out, row);
        }
        // Only a caret can rest in the first column (see `park`). Unless the terminal is known to
        // keep it on its row, the clear starts a row lower: a footer row may be left behind,
        // never a written line erased.
        if self.cursor.column == 0
            && self.freed_rows != FreedRows::Unscrolled
            && self.placed.is_some_and(|(old_columns, _)| old_columns != columns)
        {
            csi(out, 1, 'B');
        }
        self.cursor = Cell::default();
        self.at_bottom = false;
        self.pushed = 0;
    }

    /// Leave no blank rows where a footer at the foot took `taken` rows and now takes `height`.
    /// The footer is erased and the cursor on its first row.
    pub(super) fn reclaim(&mut self, out: &mut Vec<u8>, taken: u16, rows: u16, height: u16) {
        let freed = taken.min(rows).saturating_sub(height);
        // A footer the rewrap made taller than the screen has rows of its own at the end of the
        // scrollback, which must not come back.
        if self.freed_rows == FreedRows::Unscrolled && taken <= rows {
            unscroll(out, freed);
        } else {
            self.spare = self.spare.saturating_add(freed).min(rows - height);
        }
    }

    /// Put the footer on screen, or take up its new position after the terminal changed size.
    pub(super) fn settle(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let (columns, rows) = size;
        let height = self.height(rows);
        match self.placed {
            Some(placed) if placed == size => return,
            Some((_, old_rows)) => {
                let was_at_bottom = self.at_bottom;
                let taken = self.reflowed(self.height(old_rows), columns);
                self.below = self
                    .foot_gap()
                    .filter(|_| self.settings.rebuilds && old_rows == rows)
                    .map(|below| below.saturating_add(taken).saturating_sub(height));
                self.home_after_resize(out, size);
                out.extend_from_slice(b"\x1b[0m");
                out.extend_from_slice(CLEAR_BELOW);
                let bottom = !self.settings.anchor_cursor && !self.settings.rebuilds;
                self.spare = self.spare.min(rows - height);
                if bottom && was_at_bottom {
                    self.reclaim(out, taken, rows, height);
                }
                bytes::reserve(out, height, bottom);
                self.at_bottom = bottom;
                self.repaint = true;
            }
            None => {
                let bottom = !self.settings.anchor_cursor;
                out.extend_from_slice(b"\x1b[0m");
                bytes::start(out, height, columns, bottom);
                self.at_bottom = bottom;
                self.cursor = Cell::default();
                self.pushed = 0;
                self.spare = 0;
                self.below = None;
                self.repaint = true;
            }
        }
        self.painted.clear();
        self.placed = Some(size);
    }
}
