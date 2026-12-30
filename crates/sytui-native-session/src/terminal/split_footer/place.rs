//! Where the footer stands on the screen, and how it is found again after the terminal resized.

use super::bytes::{self, Cell, PaintedRow, csi};
use super::{CLEAR_BELOW, SplitFooter, unscroll};

/// What the terminal does with the footer's rows and the cursor when its size changes.
///
/// Where the footer stands afterwards decides what is erased. Whatever is not known counts as the
/// fewest rows: a row of the old footer may then stay on screen, and no written line is erased.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Reflow {
    /// It may cut rows at the new width as well as wrap them.
    #[default]
    Unknown,
    /// Ghostty wraps a row as far as it was written, blanks included.
    Ghostty,
    /// As `Ghostty`. The rows that wrapping adds push the first ones off the screen, also where
    /// blank ones follow the last.
    Tmux,
    /// As `Ghostty`. A screen that gets shorter leaves the cursor behind, and lines come back out
    /// of the scrollback when asked (`CSI count + T`).
    Kitty,
    /// `WezTerm` drops the blanks at the end of a row before it wraps it, and moves a cursor that
    /// comes to the first column to the row before.
    WezTerm,
    /// xterm.js wraps every row but the one the cursor is on.
    XtermJs,
}

impl Reflow {
    /// What the terminal that gave `version` as its name does.
    pub(super) fn of(version: &str) -> Self {
        const KNOWN: [(&str, Reflow); 5] = [
            ("kitty", Reflow::Kitty),
            ("ghostty", Reflow::Ghostty),
            ("tmux", Reflow::Tmux),
            ("WezTerm", Reflow::WezTerm),
            ("xterm.js(", Reflow::XtermJs),
        ];
        KNOWN
            .into_iter()
            .find_map(|(name, reflow)| version.starts_with(name).then_some(reflow))
            .unwrap_or_default()
    }

    /// Columns of a footer row the terminal is known to wrap.
    fn wrapped_columns(self, row: &PaintedRow) -> u16 {
        match self {
            Self::Unknown => 0,
            Self::WezTerm => row.text(),
            Self::Ghostty | Self::Tmux | Self::Kitty | Self::XtermJs => row.written(),
        }
    }

    /// Screen rows from the start of the footer row `row` to the cursor in its column `column`.
    fn rows_to_cursor(self, row: &PaintedRow, column: u16, columns: u16) -> u16 {
        let column = match self {
            Self::Unknown | Self::XtermJs => return 0,
            Self::WezTerm => column.saturating_sub(1),
            Self::Ghostty | Self::Tmux | Self::Kitty => column,
        };
        // A cursor past the text stays on the text's last row.
        column.min(self.wrapped_columns(row).saturating_sub(1)) / columns.max(1)
    }
}

/// The sizes a terminal had since the footer was placed. One that is back at its size can have moved
/// the footer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Since {
    shortest: u16,
    tallest: u16,
    narrowest: u16,
    widest: u16,
}

impl Since {
    fn only((columns, rows): (u16, u16)) -> Self {
        Self { shortest: rows, tallest: rows, narrowest: columns, widest: columns }
    }

    pub(super) fn add(&mut self, (columns, rows): (u16, u16)) {
        self.shortest = self.shortest.min(rows);
        self.tallest = self.tallest.max(rows);
        self.narrowest = self.narrowest.min(columns);
        self.widest = self.widest.max(columns);
    }

    fn at(mut self, size: (u16, u16)) -> Self {
        self.add(size);
        self
    }

    fn same_width(self) -> bool {
        self.narrowest == self.widest
    }
}

impl SplitFooter {
    /// The footer is on a screen of `size` now.
    pub(super) fn place(&mut self, size: (u16, u16)) {
        self.placed = Some(size);
        self.since = Since::only(size);
    }

    /// Whether the footer is where it was placed, on a screen of `size`.
    pub(super) fn stands(&self, size: (u16, u16)) -> bool {
        self.placed == Some(size) && self.since == Since::only(size)
    }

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

    /// Screen rows the terminal makes of the footer's first `rows` rows at `columns`, at least.
    pub(super) fn reflowed(&self, rows: u16, columns: u16) -> u16 {
        (0..usize::from(rows)).fold(0, |total, row| {
            let whole = self.reflow == Reflow::XtermJs && row == usize::from(self.cursor.row);
            let width = self
                .painted
                .get(row)
                .filter(|_| !whole)
                .map_or(0, |row| self.reflow.wrapped_columns(row));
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
            // In Kitty and tmux at the end of its text: a shorter screen leaves the cursor behind or
            // drops the rows below it, and those the last row is wrapped to count as well.
            let end =
                self.painted.last().filter(|_| matches!(self.reflow, Reflow::Kitty | Reflow::Tmux));
            let column = end.map_or(1, |row| row.written().saturating_sub(1).max(1));
            let last = Cell { row: self.height(rows) - 1, column };
            // A footer that waits for a complete frame shows no field the caret could be in.
            self.cursor = self.caret.filter(|_| !self.repaint).unwrap_or(last);
            csi(out, u32::from(self.cursor.row), 'B');
            csi(out, u32::from(self.cursor.column) + 1, 'G');
        }
    }

    /// Write a space on the footer's last row where the frame left it blank, as one drawn with
    /// pictures does. Kitty drops blank rows at the foot of a screen that gets shorter, with the
    /// cursor on them too: the footer would stand lower than its height, and what is erased from
    /// its top would take written lines. `WezTerm` drops rows of spaces below the cursor too, so it
    /// gets a no-break space.
    pub(super) fn hold_last_row(&mut self, out: &mut Vec<u8>, rows: u16) {
        let height = self.height(rows);
        self.painted.resize_with(usize::from(height), PaintedRow::default);
        let Some(row) = self.painted.last_mut().filter(|row| row.written() == 0) else { return };
        let mark = if self.reflow == Reflow::WezTerm { "\u{a0}" } else { " " };
        row.write(0, mark);
        let down = u32::from((height - 1).saturating_sub(self.cursor.row));
        csi(out, down, 'B');
        out.push(b'\r');
        out.extend_from_slice(&self.background);
        out.extend_from_slice(mark.as_bytes());
        out.extend_from_slice(b"\x1b[0m");
        csi(out, down, 'A');
        csi(out, u32::from(self.cursor.column) + 1, 'G');
    }

    /// The screen row, from one, of the top of a footer at the foot after Kitty's screen got shorter
    /// at the same width: its last rows stay the last ones. A cursor on a caret further up does not
    /// tell. Kitty keeps it on its screen row while the footer moves up, unless it read a print
    /// after that. On the last row the cursor stays with the footer, also when the screen has
    /// become taller again since, which adds blank rows below.
    fn top_after_shrink(&self, size: (u16, u16)) -> Option<u16> {
        let (_, rows) = self.placed?;
        let height = self.height(rows);
        let since = self.since.at(size);
        let known = self.reflow == Reflow::Kitty && self.at_bottom && self.cursor.row + 1 < height;
        (known && since.same_width() && since.shortest < rows)
            .then(|| (since.shortest + 1).saturating_sub(height).max(1))
    }

    /// Whether the cursor may be any number of rows above the footer after a change of width:
    /// `WezTerm` moves one in the first column a row up each time. Only a caret can rest there (see
    /// `park`).
    fn cursor_may_have_left(&self, size: (u16, u16)) -> bool {
        self.cursor.column == 0
            && matches!(self.reflow, Reflow::Unknown | Reflow::WezTerm)
            && self.placed.is_some()
            && !self.since.at(size).same_width()
    }

    /// Screen rows from the start of the footer row the cursor is on to the cursor.
    fn rows_to_cursor(&self, columns: u16) -> u16 {
        self.painted
            .get(usize::from(self.cursor.row))
            .map_or(0, |row| self.reflow.rows_to_cursor(row, self.cursor.column, columns))
    }

    /// Whether a shorter Kitty screen moved the footer up from under a cursor on a caret, and
    /// nothing else tells where to (see `top_after_shrink`).
    fn cursor_was_left_behind(&self, size: (u16, u16)) -> bool {
        let since = self.since.at(size);
        self.reflow == Reflow::Kitty
            && since.shortest < since.tallest
            && self.top_after_shrink(size).is_none()
            // One that only got taller, or as short again, drops no more than its blank rows.
            && self.placed.is_some_and(|(_, rows)| !since.same_width() || since.shortest < rows)
            && self.rows_from_cursor(since.narrowest) > 1
    }

    /// Screen rows from the cursor's to the footer's last on a screen `columns` wide.
    fn rows_from_cursor(&self, columns: u16) -> u16 {
        let Some((_, rows)) = self.placed else { return 0 };
        let above = self.reflowed(self.cursor.row, columns) + self.rows_to_cursor(columns);
        self.reflowed(self.height(rows), columns).saturating_sub(above)
    }

    /// Whether the rows from the cursor to the footer's end were more than the screen had: a cursor
    /// whose row leaves the screen stops at its top, further down in the footer.
    fn cursor_was_scrolled_off(&self, size: (u16, u16)) -> bool {
        let since = self.since.at(size);
        self.rows_from_cursor(since.narrowest) > since.shortest
    }

    /// Whether rows of the old footer may be left above where it is looked for on a screen that
    /// becomes `size`.
    fn may_leave_rows(&self, size: (u16, u16)) -> bool {
        let columns = size.0;
        let wraps = self.painted.iter().any(|row| row.written() > columns);
        // What a cursor past the text of its row does to that row is not known of these.
        let follows = matches!(self.reflow, Reflow::Ghostty | Reflow::WezTerm);
        self.cursor_may_have_left(size)
            || (wraps && self.reflow == Reflow::Unknown)
            || self.cursor_was_scrolled_off(size)
            || self.cursor_was_left_behind(size)
            || (follows && self.cursor.column / columns.max(1) != self.rows_to_cursor(columns))
    }

    /// Whether a screen that becomes `size` leaves it open how far above the footer the
    /// lines the app wrote are.
    pub(super) fn loses_track(&self, size: (u16, u16)) -> bool {
        let columns = size.0;
        let pushed_off = self.reflow == Reflow::Tmux && self.foot_gap() != Some(0);
        self.may_leave_rows(size)
            || (pushed_off && self.painted.iter().any(|row| row.written() > columns))
    }

    /// Blank rows under a footer that was at the foot, after Kitty's screen got taller at the same
    /// width.
    fn added_below(&self, size: (u16, u16)) -> u16 {
        let since = self.since.at(size);
        self.placed
            .filter(|_| self.reflow == Reflow::Kitty && since.same_width())
            .map_or(0, |_| size.1 - since.shortest)
    }

    /// The footer's rows that are still on a screen of `size` whatever the terminal drops at
    /// its foot: blank ones below the cursor, and any below it on a shorter screen.
    fn remaining(&self, size: (u16, u16)) -> u16 {
        let since = self.since.at(size);
        let shorter = since.shortest < since.tallest;
        let text = self.painted.iter().rposition(|row| !shorter && row.text() > 0).unwrap_or(0);
        u16::try_from(text).unwrap_or(u16::MAX).max(self.cursor.row).saturating_add(1)
    }

    /// Move to the top of a footer the terminal reflowed to `size`, or below it where the top is
    /// not known.
    pub(super) fn home_after_resize(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let columns = size.0;
        if let Some(top) = self.top_after_shrink(size) {
            out.extend_from_slice(format!("\x1b[{top};1H").as_bytes());
        } else if self.cursor_may_have_left(size) {
            bytes::to_foot(out);
            bytes::to_top(out, self.reflowed(self.remaining(size), columns).saturating_sub(1));
        } else {
            let row = self
                .reflowed(self.cursor.row, columns)
                .saturating_add(self.rows_to_cursor(columns));
            bytes::to_top(out, row);
        }
        self.interrupted |= self.loses_track(size);
        if self.may_leave_rows(size) {
            // The blank rows are above those, or have become part of one.
            self.spare = 0;
        }
        self.cursor = Cell::default();
        self.at_bottom = false;
        self.pushed = 0;
    }

    /// Screen rows `lines` take on a screen that became `columns` wide after they were written, or
    /// `None` where that is not known.
    pub(super) fn rewrapped(&self, lines: &[String], columns: u16) -> Option<usize> {
        lines.iter().try_fold(0, |total, line| {
            let taken = match self.reflow {
                Reflow::WezTerm => bytes::text_rows(line, columns),
                _ => bytes::screen_rows(line, columns),
            };
            (taken == 1 || self.reflow != Reflow::Unknown).then_some(total + taken)
        })
    }

    /// Screen rows the footer of `height` rows takes at `columns`, at least.
    fn taken(&self, height: u16, columns: u16) -> u16 {
        if self.reflow != Reflow::Tmux {
            return self.reflowed(height, columns);
        }
        // On a shorter screen, also one it was only in between, tmux drops the rows below the
        // cursor, and lines from the scrollback take their place when it is taller again.
        let above = self.reflowed(self.cursor.row, columns);
        above.saturating_add(self.rows_to_cursor(columns)).saturating_add(1)
    }

    /// Leave no blank rows where a footer at the foot took `taken` rows and now takes `height`.
    /// The footer is erased and the cursor on its first row.
    pub(super) fn reclaim(&mut self, out: &mut Vec<u8>, taken: u16, rows: u16, height: u16) {
        let freed = taken.min(rows).saturating_sub(height);
        // A footer the rewrap made taller than the screen has rows of its own at the end of the
        // scrollback, which must not come back.
        if self.reflow == Reflow::Kitty && taken <= rows {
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
            Some(_) if self.stands(size) => return,
            Some((_, old_rows)) => {
                let was_at_bottom = self.at_bottom;
                let added = self.added_below(size);
                let found = !self.may_leave_rows(size);
                let taken = self.taken(self.height(old_rows), columns);
                self.below = self
                    .foot_gap()
                    .filter(|_| self.settings.rebuilds && old_rows == rows)
                    .map(|below| below.saturating_add(taken).saturating_sub(height));
                self.home_after_resize(out, size);
                out.extend_from_slice(b"\x1b[0m");
                out.extend_from_slice(CLEAR_BELOW);
                let bottom = !self.settings.anchor_cursor && !self.settings.rebuilds;
                self.spare = self.spare.min(rows - height);
                if bottom && was_at_bottom && found {
                    self.reclaim(out, taken.saturating_add(added), rows, height);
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
        self.place(size);
    }
}
