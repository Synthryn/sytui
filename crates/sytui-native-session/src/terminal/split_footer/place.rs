//! Where the footer stands on the screen, and how it is found again after the terminal resized.

use super::bytes::{self, Cell, PaintedRow, csi};
use super::{Above, CLEAR_BELOW, SplitFooter, give_back, unscroll};

/// What the terminal does with the footer's rows and the cursor when its size changes.
///
/// Where the footer stands afterwards decides what is erased. Whatever is not known counts as the
/// fewest rows: a row of the old footer may then stay on screen, and no written line is erased.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Reflow {
    /// It may cut rows at the new width as well as wrap them.
    #[default]
    Unknown,
    /// Ghostty, and Rex, which is built on it, wrap a row as far as it was written, blanks included.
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
        const KNOWN: [(&str, Reflow); 6] = [
            ("kitty", Reflow::Kitty),
            ("ghostty", Reflow::Ghostty),
            ("rex", Reflow::Ghostty),
            ("tmux", Reflow::Tmux),
            ("WezTerm", Reflow::WezTerm),
            ("xterm.js(", Reflow::XtermJs),
        ];
        KNOWN
            .into_iter()
            .find_map(|(name, reflow)| version.starts_with(name).then_some(reflow))
            .unwrap_or_default()
    }

    /// Whether the terminal says in between what it reads which size it has and where the cursor is.
    pub(super) const fn tells_its_size(self) -> bool {
        matches!(self, Self::Tmux | Self::Ghostty | Self::WezTerm)
    }

    /// Columns of a footer row the terminal is known to wrap.
    pub(super) fn wrapped_columns(self, row: &PaintedRow) -> u16 {
        match self {
            Self::Unknown => 0,
            Self::WezTerm => row.text(),
            Self::Ghostty | Self::Tmux | Self::Kitty | Self::XtermJs => row.written(),
        }
    }

    /// Cells from the start of the footer row `row` to the cursor in its column `column`.
    fn cells_to_cursor(self, row: &PaintedRow, column: u16) -> u16 {
        let column = match self {
            Self::Unknown | Self::XtermJs => return 0,
            Self::WezTerm => column.saturating_sub(1),
            Self::Ghostty | Self::Tmux | Self::Kitty => column,
        };
        // A cursor past the text stays on the text's last row.
        column.min(self.wrapped_columns(row).saturating_sub(1))
    }
}

/// The sizes a terminal had since the footer was placed. One that is back at its size can have moved
/// the footer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct Since {
    shortest: u16,
    tallest: u16,
    pub(super) narrowest: u16,
    widest: u16,
    /// The last width, and how often it was another one than before.
    width: u16,
    turns: u16,
    /// As those, for the height.
    height: u16,
    height_turns: u16,
}

impl Since {
    pub(super) fn only((columns, rows): (u16, u16)) -> Self {
        Self {
            shortest: rows,
            tallest: rows,
            narrowest: columns,
            widest: columns,
            width: columns,
            turns: 0,
            height: rows,
            height_turns: 0,
        }
    }

    pub(super) fn add(&mut self, (columns, rows): (u16, u16)) {
        self.shortest = self.shortest.min(rows);
        self.tallest = self.tallest.max(rows);
        self.narrowest = self.narrowest.min(columns);
        self.widest = self.widest.max(columns);
        // The first size is no change.
        let turned = self.width != 0 && columns != self.width;
        self.turns = self.turns.saturating_add(u16::from(turned));
        self.width = columns;
        self.height_turns = self.height_turns.saturating_add(u16::from(rows != self.height));
        self.height = rows;
    }

    pub(super) fn at(mut self, size: (u16, u16)) -> Self {
        self.add(size);
        self
    }

    fn same_height(self) -> bool {
        self.shortest == self.tallest
    }

    pub(super) fn same_width(self) -> bool {
        self.narrowest == self.widest
    }
}

impl SplitFooter {
    /// The footer is on a screen of `size` now.
    pub(super) fn place(&mut self, size: (u16, u16)) {
        self.placed = Some(size);
        self.lost = false;
        self.cursor_above = 0;
        self.check.note_new_rows();
        self.check.note_place();
        self.since = Since::only(size);
    }

    /// The terminal has `size` now. A print that found another screen than it was laid out for may
    /// have scrolled the footer's rows away, and what is in their place is not known.
    pub(super) fn resized(&mut self, size: (u16, u16)) {
        self.lose_rest(size);
        self.since.add(size);
        if let Some(overlay) = &mut self.overlay {
            // tmux gives the main screen the new size when it shows it again.
            overlay.main.resized(size);
            return;
        }
        let Some((_, rows)) = self.placed else { return };
        if self.inserted == 0 || self.since.same_height() {
            return;
        }
        let height = self.height(rows);
        // The print took the row under the cursor, which the footer had left, for its own.
        let rests_below = self.cursor.row + 1 >= height;
        // After one change of the height the footer still ends at the foot.
        let changed_once = self.since.same_width() && self.since.height_turns < 2;
        let pushed_off =
            (self.inserted + usize::from(height)).saturating_sub(usize::from(self.since.shortest));
        let kept = match self.reflow {
            Reflow::Tmux => false,
            // With one row pushed off only the one the cursor is on can be blank, and the cursor is right
            // below the others whatever Kitty drops. The lines are above them all.
            Reflow::Kitty if rests_below && changed_once && pushed_off == 1 => {
                let above = self.painted.len().checked_sub(2).and_then(|row| self.painted.get(row));
                above.is_some_and(|row| row.written() > 0)
            }
            Reflow::Kitty => pushed_off == 0 && (rests_below || changed_once),
            _ => pushed_off == 0,
        };
        if !kept {
            self.painted.iter_mut().for_each(PaintedRow::clear);
        }
        // Nor is it known how many of the blank rows the lines took.
        self.spare = 0;
        self.above = self.above.max(Above::LinesFurtherUp);
    }

    /// Whether the footer is where it was placed, on a screen of `size`.
    pub(super) fn stands(&self, size: (u16, u16)) -> bool {
        self.placed == Some(size) && self.since == Since::only(size)
    }

    /// Move to the footer's first cell, and see to it that all its rows are on the screen.
    ///
    /// No row is addressed outright: the terminal can have another height than it has told. tmux
    /// tells a pane of a resize a quarter of a second later, and not before the last of several.
    pub(super) fn home(&mut self, out: &mut Vec<u8>, terminal_rows: u16) {
        let height = self.height(terminal_rows);
        if self.rows_below_may_be_gone() {
            // Line feeds from the cursor's own row bring back the rows a shorter screen dropped and
            // scroll nothing otherwise, also where the footer is taller than the screen (see
            // `hold_foot`). From its top they would scroll a part of that one away with each write.
            out.extend(std::iter::repeat_n(b'\n', usize::from(self.rows_below(height))));
            bytes::to_top(out, height - 1);
        } else {
            bytes::to_top(out, self.cursor.row);
            // The footer's last row is still on the screen (see `hold_last_row`). Where the cursor
            // is further down than its own row, the foot of the screen stops it, and the way up from
            // there leads to the top: in Kitty the rows of a shorter screen move up from under it,
            // and another program may have written a line.
            let below = u32::from(height - 1);
            csi(out, below, 'B');
            csi(out, below, 'A');
        }
        self.cursor = Cell::default();
    }

    /// Move to the footer's last row, with all its rows on the screen (see `home`).
    pub(super) fn foot(&mut self, out: &mut Vec<u8>, height: u16) {
        if self.rows_below_may_be_gone() {
            out.extend(std::iter::repeat_n(b'\n', usize::from(self.rows_below(height))));
        } else {
            bytes::to_top(out, self.cursor.row);
            csi(out, u32::from(height - 1), 'B');
        }
        self.cursor = Cell::default();
    }

    /// Insert `lines` above the footer of `height` rows from its last row on, moving the footer down
    /// without repainting it, and end on its first, in tmux on its last. The lines take `count` rows,
    /// which must fit beside it, and the spare rows right above it first.
    pub(super) fn insert_above(
        &mut self,
        out: &mut Vec<u8>,
        lines: &[String],
        count: usize,
        height: u16,
    ) {
        let count = u16::try_from(count).unwrap_or(u16::MAX);
        let used = count.min(self.spare);
        let needed = u32::from(count - used);
        // Make room under the footer first, so the inserted lines push no footer row off the screen.
        if self.reflow == Reflow::Tmux {
            self.cut_apart(out, height, needed);
        } else {
            out.extend(std::iter::repeat_n(b'\n', needed as usize));
            out.push(b'\r');
            csi(out, u32::from(height - 1).saturating_add(needed), 'A');
        }
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(&self.background);
        csi(out, needed, 'L');
        csi(out, u32::from(self.spare), 'A');
        // A resize may have left rows of an old footer there, and a terminal that wrapped one would
        // wrap the line written over it into what follows.
        if used > 0 {
            self.erase(out, used);
        }
        // In a Ghostty that got shorter since this write began they go over rows of the footer.
        let clears = self.reflow == Reflow::Ghostty;
        bytes::print_lines(out, lines, &self.background, clears);
        // Line feeds go down on any screen: on one too short for the blank rows, moving down would stop
        // at its foot, with fewer of them between the lines and the footer than are counted.
        out.extend(std::iter::repeat_n(b'\n', usize::from(self.spare - used)));
        // On a screen that is shorter than it has told, the lines have taken the footer's rows. On a wider
        // one they take fewer rows than are counted, and the footer starts further down.
        self.make_rows(out, height, self.keeps_the_foot());
    }

    /// Make the footer's `height` rows from the cursor's on, at the foot of the screen with `bottom`. In
    /// tmux it ends on the last one: going up and down once more would move rows a shorter pane has no
    /// room for into the scrollback again.
    pub(super) fn make_rows(&mut self, out: &mut Vec<u8>, height: u16, bottom: bool) {
        if self.reflow != Reflow::Tmux {
            bytes::reserve(out, height, bottom);
            return;
        }
        bytes::make_rows(out, height, bottom);
        self.cursor = Cell { row: height - 1, column: 0 };
    }

    /// Make room for `needed` rows under the footer from its last one, make each of the `height` screen
    /// rows up from there a line of its own with only blank rows below, and end on the first of them.
    ///
    /// In a pane that got narrower and has not told so, rows of the footer are wrapped, and the lines
    /// printed go among them: `height` screen rows below them hold fewer of its rows then. The next
    /// write climbs `height` rows (see [`Self::climb`]) and would take a printed line for one of them.
    /// tmux ends the wrap into a row where one is inserted or deleted. Where none is wrapped this
    /// changes nothing on the screen.
    ///
    /// Line feeds go down: on a pane that gets shorter meanwhile another move would end early, and the
    /// way up go too far.
    fn cut_apart(&self, out: &mut Vec<u8>, height: u16, needed: u32) {
        let borrowed = needed == 0 && self.spare > 0;
        out.push(b'\r');
        if borrowed {
            // The row inserted for each cut would push the footer's last one off: a spare one goes there.
            csi(out, u32::from(height), 'A');
            out.extend_from_slice(b"\x1b[M");
            out.extend(std::iter::repeat_n(b'\n', usize::from(height - 1)));
        }
        let below = if borrowed { 1 } else { needed };
        if below > 0 {
            // A row left there that goes on in one that is gone takes the next with it when the width
            // changes.
            out.push(b'\n');
            bytes::delete_below(out);
            out.extend(std::iter::repeat_n(b'\n', below as usize - 1));
            csi(out, below, 'A');
        }
        for _ in 1..height {
            out.extend_from_slice(b"\x1b[L\x1b[M\x1b[A");
        }
        if borrowed {
            out.extend_from_slice(b"\x1b[L\n");
        }
    }

    /// Erase `rows` rows from the cursor's on, which is at the start of the first and stays there.
    pub(super) fn erase(&self, out: &mut Vec<u8>, rows: u16) {
        if self.reflow == Reflow::Tmux {
            // On a pane that gets shorter meanwhile, the way down ends early and the way back up goes
            // too far (see `asked`).
            bytes::erase_in_place(out, rows, &self.background);
        } else {
            bytes::erase(out, rows, &self.background);
        }
    }

    /// Erase the footer's `height` rows for a frame that draws them all, the cursor as in `erase`.
    pub(super) fn erase_for_frame(&mut self, out: &mut Vec<u8>, height: u16) {
        self.painted.iter_mut().for_each(PaintedRow::clear);
        let Some(last) = self.painted.last_mut().filter(|_| self.reflow == Reflow::Ghostty) else {
            self.erase(out, height);
            return;
        };
        // The last row is never blank, so a Ghostty that gets shorter has not dropped it and moving down
        // leads there. Line feeds would push rows of a footer it has no room for into the scrollback once
        // more, as blank ones between the printed lines (see `hold_last_row`).
        last.write(0, " ");
        bytes::erase_but_for_a_mark(out, height, &self.background);
    }

    /// Whether a shorter screen drops the rows below the cursor before it scrolls.
    fn drops_rows_below_the_cursor(&self) -> bool {
        matches!(self.reflow, Reflow::Unknown | Reflow::Tmux)
    }

    /// Whether the footer's rows below the cursor may be off the screen: also where a shorter one drops
    /// only blank rows there, and the last row may be one.
    fn rows_below_may_be_gone(&self) -> bool {
        self.drops_rows_below_the_cursor() || (self.follows() && self.last_row_is_blank())
    }

    /// Whether the footer takes more than a third of a screen of `rows` rows: one that gets shorter may
    /// have no room for all of it.
    pub(super) fn is_tall(&self, rows: u16) -> bool {
        self.height(rows) > rows / 3
    }

    /// Whether a frame goes down with line feeds. They bring back the rows a pane that got shorter
    /// meanwhile has dropped, so the cursor is on the row it counts as being on. Where the footer has
    /// no room they move a part of it into the scrollback with each frame, so one that asks for the
    /// size it is read at goes without, and tmux is probed between the others (see `probe`).
    pub(super) fn feeds_down(&self, rows: u16) -> bool {
        self.reflow == Reflow::Tmux && !(self.is_tall(rows) && self.asks())
    }

    /// Rows of a footer of `height` rows below the one the cursor rests on.
    fn rows_below(&self, height: u16) -> u16 {
        (height - 1).saturating_sub(self.cursor.row)
    }

    /// Have the footer's rows below the cursor on the screen, which can have dropped them (see `home`).
    pub(super) fn bring_back_rows(&self, out: &mut Vec<u8>, terminal_rows: u16) {
        if self.drops_rows_below_the_cursor() {
            let below = self.rows_below(self.height(terminal_rows));
            out.extend(std::iter::repeat_n(b'\n', usize::from(below)));
            csi(out, u32::from(below), 'A');
        }
    }

    /// Leave the cursor as far above the footer's last row as its cell is. On a screen shorter than
    /// the footer, which has not told so yet, the moves from the top stop at the foot.
    pub(super) fn hold_foot(&self, out: &mut Vec<u8>, terminal_rows: u16) {
        // One that is known to have become shorter has dropped rows there, and the way up would go past
        // the cell. The next write looks for the footer first.
        if self.drops_rows_below_the_cursor() && self.since.same_height() {
            let below = u32::from(self.rows_below(self.height(terminal_rows)));
            csi(out, below, 'B');
            csi(out, below, 'A');
        }
    }

    /// Erase from the cursor's row, which it is at the start of, to the foot of the screen.
    pub(super) fn clear_below(&self, out: &mut Vec<u8>) {
        if self.reflow == Reflow::Tmux {
            // tmux moves a screen that is erased from its first cell on into the scrollback.
            bytes::delete_below(out);
        } else {
            out.extend_from_slice(CLEAR_BELOW);
        }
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
    ///
    /// `feeds` goes down as `feeds_down` says; a write that asks nothing has to.
    pub(super) fn park(&mut self, out: &mut Vec<u8>, feeds: bool) {
        let Some((_, rows)) = self.placed else { return };
        if self.reflow == Reflow::Tmux && self.since.same_height() {
            self.park_from(out, self.height(rows), feeds);
            return;
        }
        self.hold_last_row(out, rows);
        if self.cursor == Cell::default() {
            self.cursor = self.rest_cell(self.height(rows));
            csi(out, u32::from(self.cursor.row), 'B');
            csi(out, u32::from(self.cursor.column) + 1, 'G');
        }
        self.hold_cursor_row(out);
        self.hold_foot(out, rows);
    }

    /// The cell the cursor rests on in a footer of `height` rows.
    fn rest_cell(&self, height: u16) -> Cell {
        // In tmux at the end of its text: a shorter screen drops the rows below the cursor, those the
        // last row is wrapped to as well. In Kitty too: what a narrower screen wraps to below the cursor
        // scrolls the footer up from under it.
        let ends = matches!(self.reflow, Reflow::Tmux | Reflow::Kitty);
        let end = self.painted.last().filter(|_| ends);
        let column = end.map_or(1, |row| row.written().saturating_sub(1).max(1));
        // A footer that waits for a complete frame shows no field the caret could be in.
        self.caret.filter(|_| !self.repaint).unwrap_or(Cell { row: height - 1, column })
    }

    /// `park` in tmux, from the row the write has come to. Over the top it would go down twice, and a
    /// pane that got shorter would lose the rows it has no room for to the scrollback twice.
    pub(super) fn park_from(&mut self, out: &mut Vec<u8>, height: u16, feeds: bool) {
        let down = self.rows_below(height);
        if feeds {
            out.extend(std::iter::repeat_n(b'\n', usize::from(down)));
        } else {
            csi(out, u32::from(down), 'B');
        }
        if self.painted.last().is_none_or(|row| row.written() == 0) {
            self.painted.resize_with(usize::from(height), PaintedRow::default);
            self.mark_row(out, height - 1);
        }
        self.cursor = self.rest_cell(height);
        csi(out, u32::from(height - 1 - self.cursor.row), 'A');
        csi(out, u32::from(self.cursor.column) + 1, 'G');
    }

    /// Write a space on the footer's row the cursor rests on where the frame left it blank. Kitty takes the
    /// cursor along with a cell of its row, and leaves one on a blank row where it was on the screen while
    /// a new width moves the rows.
    pub(super) fn hold_cursor_row(&mut self, out: &mut Vec<u8>) {
        let row = self.painted.get(usize::from(self.cursor.row));
        if self.reflow == Reflow::Kitty && row.is_none_or(|row| row.written() == 0) {
            self.mark_row(out, self.cursor.row);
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
        if self.painted.last().is_none_or(|row| row.written() > 0) {
            return;
        }
        let down = u32::from((height - 1).saturating_sub(self.cursor.row));
        if self.rows_below_may_be_gone() {
            // Moving down would stop at the foot of a screen that has dropped them.
            out.extend(std::iter::repeat_n(b'\n', down as usize));
        } else {
            csi(out, down, 'B');
        }
        self.mark_row(out, height - 1);
        csi(out, down, 'A');
        csi(out, u32::from(self.cursor.column) + 1, 'G');
    }

    /// Write that space on the footer's row `row`, which the terminal's cursor is on.
    pub(super) fn mark_row(&mut self, out: &mut Vec<u8>, row: u16) {
        let Some(row) = self.painted.get_mut(usize::from(row)) else { return };
        let mark = if self.reflow == Reflow::WezTerm { "\u{a0}" } else { " " };
        row.write(0, mark);
        out.push(b'\r');
        out.extend_from_slice(&self.background);
        out.extend_from_slice(mark.as_bytes());
        out.extend_from_slice(b"\x1b[0m");
    }

    /// The screen row, from one, of the top of a footer at the foot after Kitty's screen got shorter
    /// at the same width: the last rows of the shortest screen, also when it has become taller again
    /// since, which adds blank rows below. The cursor does not tell. Kitty keeps it on its screen row
    /// while the footer moves up, unless it read a print after that.
    fn top_after_shrink(&self, size: (u16, u16)) -> Option<u16> {
        let (_, rows) = self.placed?;
        let since = self.since.at(size);
        let known = self.reflow == Reflow::Kitty
            && self.at_bottom
            && since.same_width()
            && !self.last_row_was_dropped(size);
        (known && since.shortest < rows)
            .then(|| (since.shortest + 1).saturating_sub(self.height(rows)).max(1))
    }

    /// Whether the footer still ends at the foot of a Kitty screen that becomes `size`: one that got
    /// narrower or shorter and has not been wider or taller than now since then is full. The way up from
    /// there leads into the footer, never above it, on a screen that has another size by the time it
    /// reads this: joined rows and new ones leave blank ones at the foot.
    fn ends_at_the_foot(&self, size: (u16, u16)) -> bool {
        let since = self.since.at(size);
        self.reflow == Reflow::Kitty
            && size == (since.narrowest, since.shortest)
            && !self.last_row_is_blank()
            && self.placed.is_some_and(|(columns, rows)| {
                // A footer that fills the screen by itself ends there wherever it was.
                (columns, rows) == (since.widest, since.tallest)
                    && (self.at_bottom || self.reflowed(self.height(rows), size.0) >= size.1)
            })
    }

    /// Whether the footer's last row may be blank, as after a print that scrolled it away (see
    /// `resized`). `hold_last_row` leaves no blank one there otherwise.
    pub(super) fn last_row_is_blank(&self) -> bool {
        self.painted.last().is_none_or(|row| row.written() == 0)
    }

    /// Whether a shorter Kitty screen may have dropped such rows from under the cursor.
    fn last_row_was_dropped(&self, size: (u16, u16)) -> bool {
        self.reflow == Reflow::Kitty
            && !self.since.at(size).same_height()
            && self.last_row_is_blank()
    }

    /// Screen rows from the start of the footer row the cursor is on to the cursor, at least.
    fn rows_to_cursor(&self, columns: u16) -> u16 {
        self.cells_to_cursor(columns) / columns.max(1)
    }

    /// Cells from the start of that row to the cursor, at least.
    fn cells_to_cursor(&self, columns: u16) -> u16 {
        let turns = self.since.turns.saturating_add(u16::from(self.since.width != columns));
        self.painted
            .get(usize::from(self.cursor.row))
            // Each further width takes a cursor past the text of its row somewhere else, in `WezTerm` also
            // one the terminal has and has not told of yet.
            .filter(|row| {
                turns < if self.reflow == Reflow::WezTerm { 1 } else { 2 }
                    || !self.follows()
                    || self.cursor.column < self.reflow.wrapped_columns(row)
            })
            .map_or(0, |row| self.reflow.cells_to_cursor(row, self.cursor.column))
    }

    /// Whether what a cursor past the text of its row does to that row is not known.
    pub(super) fn follows(&self) -> bool {
        matches!(self.reflow, Reflow::Ghostty | Reflow::WezTerm)
    }

    /// Whether a shorter or narrower Kitty screen moved the footer up from under a cursor with rows of the footer
    /// below it, those its own row is wrapped to as well, and nothing else tells where to (see `top_after_shrink`).
    fn cursor_was_left_behind(&self, size: (u16, u16)) -> bool {
        let since = self.since.at(size);
        self.reflow == Reflow::Kitty
            && (since.shortest < since.tallest || !since.same_width())
            && !self.ends_at_the_foot(size)
            && self.top_after_shrink(size).is_none()
            // One that only got taller, or as short again, drops no more than its blank rows.
            && self.placed.is_some_and(|(columns, rows)| {
                since.narrowest < columns || since.shortest < rows
            })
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
        !self.ends_at_the_foot(size) && self.rows_from_cursor(since.narrowest) > since.shortest
    }

    /// Whether rows of the old footer may be left above where it is looked for on a screen that
    /// becomes `size`.
    fn may_leave_rows(&self, size: (u16, u16)) -> bool {
        let columns = size.0;
        let wraps = self.painted.iter().any(|row| row.written() > columns);
        let narrowest = self.since.at(size).narrowest.max(1);
        self.cursor_may_have_left(size)
            || self.last_row_was_dropped(size)
            || (wraps && self.reflow == Reflow::Unknown)
            || self.cursor_was_scrolled_off(size)
            || self.cursor_was_left_behind(size)
            || (self.follows() && self.cursor.column / narrowest != self.rows_to_cursor(columns))
    }

    /// Whether a screen that becomes `size` leaves it open how far above the footer the
    /// lines the app wrote are.
    pub(super) fn loses_track(&self, size: (u16, u16)) -> bool {
        let columns = size.0;
        let pushed_off = self.reflow == Reflow::Tmux && self.foot_gap() != Some(0);
        self.may_leave_rows(size)
            || (pushed_off && self.painted.iter().any(|row| row.written() > columns))
    }

    /// Ghostty adds rows below when it gets taller again, so the lines above a footer at the foot of a
    /// screen of `old_rows` that a shorter one scrolled off are out of reach.
    pub(super) fn doubt_reach(&mut self, old_rows: u16) {
        if self.reflow == Reflow::Ghostty && self.since.shortest < old_rows {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
    }

    /// Kitty puts a line that reached over the top of a narrower screen into the scrollback as a whole when
    /// it joins its rows again. The rows such a screen had left for lines are noted.
    pub(super) fn note_joined_lines(&mut self, old_rows: u16, columns: u16) {
        let since = self.since;
        if self.reflow == Reflow::Kitty && self.settings.rebuilds && since.narrowest < columns {
            let footer = self.reflowed(self.height(old_rows), since.narrowest) + self.spare;
            let room = since.shortest.saturating_sub(footer);
            self.joined = Some(self.joined.map_or((since.narrowest, room), |(width, rows)| {
                (width.min(since.narrowest), rows.min(room))
            }));
        }
    }

    /// The footer's rows that are still on a screen of `size` whatever the terminal drops at
    /// its foot: blank ones below the cursor, and any below it on a shorter screen.
    fn remaining(&self, size: (u16, u16)) -> u16 {
        let since = self.since.at(size);
        let shorter = since.shortest < since.tallest;
        let text = self.painted.iter().rposition(|row| !shorter && row.text() > 0).unwrap_or(0);
        u16::try_from(text).unwrap_or(u16::MAX).max(self.cursor.row).saturating_add(1)
    }

    /// Go down to the footer's cell the cursor counts as being on, also where the screen has dropped it
    /// since.
    pub(super) fn come_down(&mut self, out: &mut Vec<u8>) {
        let rows = usize::from(std::mem::take(&mut self.cursor_above));
        out.extend(std::iter::repeat_n(b'\n', rows));
    }

    /// Move to the top of a footer the terminal reflowed to `size`, or below it where the top is
    /// not known.
    pub(super) fn home_after_resize(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let (columns, rows) = size;
        self.come_down(out);
        // A cursor that rests on the footer's last row is still there, and the way up from it is right on
        // a screen that has become taller again and has not told so too.
        let rests_below = self
            .placed
            .map(|(_, old_rows)| self.height(old_rows))
            .is_some_and(|height| self.cursor.row + 1 == height && height <= self.since.shortest);
        let same_width = self.since.at(size).same_width();
        if self.ends_at_the_foot(size) && !(rests_below && same_width) {
            bytes::to_foot(out);
            let taken = self.placed.map_or(0, |(_, old)| self.reflowed(self.height(old), columns));
            bytes::to_top(out, taken.min(rows).saturating_sub(1));
        } else if let Some(top) = self.top_after_shrink(size).filter(|_| !rests_below) {
            out.extend_from_slice(format!("\x1b[{top};1H").as_bytes());
        } else if self.cursor_may_have_left(size) {
            bytes::to_foot(out);
            if self.last_row_is_blank() {
                out.extend_from_slice(b"\r\n");
            } else if self.follows() {
                let last = usize::from(self.remaining(size)) - 1;
                let cells = self.cells_after_first(last);
                self.climb_by_cells(out, (last, cells), 0, columns, rows.saturating_sub(1));
            } else {
                bytes::to_top(out, self.reflowed(self.remaining(size), columns).saturating_sub(1));
            }
        } else if self.last_row_was_dropped(size) {
            // With none of the footer left, the last line can stand at the foot, and the cursor on it.
            out.extend_from_slice(b"\r\n");
        } else if self.reflow == Reflow::Tmux {
            self.climb(out, self.since.at(size).narrowest);
        } else if self.follows() || self.reflow == Reflow::Kitty {
            let from = (usize::from(self.cursor.row), self.cells_to_cursor(columns));
            let room = rows.saturating_sub(self.rows_from_cursor(columns).max(1));
            self.climb_by_cells(out, from, 0, columns, room);
        } else {
            let row = self
                .reflowed(self.cursor.row, columns)
                .saturating_add(self.rows_to_cursor(columns));
            bytes::to_top(out, row);
        }
        if self.loses_track(size) {
            self.above = Above::Unknown;
        }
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

    /// Rows of the footer above its spare rows that a screen of `rows` shows again after a shorter one
    /// did not. What this screen does not show of a footer drawn for `old_rows` is noted.
    fn shown_again(&mut self, out: &mut Vec<u8>, old_rows: u16, rows: u16) -> u16 {
        let height = self.height(old_rows);
        if self.reflow == Reflow::Kitty {
            // It keeps them in its scrollback, from where they come back to be erased.
            if self.top_after_shrink((self.since.width, rows)).is_some() {
                unscroll(out, height.saturating_sub(self.since.shortest.min(rows)));
            }
            return 0;
        }
        let drops = self.drops_rows_below_the_cursor();
        if drops && height > rows && self.since.same_width() {
            // A frame drawn before the terminal told its height has scrolled the rows below the
            // cursor back onto the screen, and without one they are gone. This makes it the same.
            out.extend(std::iter::repeat_n(b'\n', usize::from(self.rows_below(height))));
            self.cursor.row = height - 1;
        }
        // The cursor is on the screen, or the footer's last row where the terminal keeps what is below
        // the cursor, so the rows that do not fit above that are not.
        let last = if drops { self.cursor.row } else { height - 1 };
        let hidden = (last + 1).saturating_sub(rows);
        if hidden > 0 && !drops && self.last_row_is_blank() {
            // A print a shorter screen read has pushed the footer's last row off its foot, and blank
            // rows there go before the first ones do: which are hidden is not known.
            self.stale = 0;
            return 0;
        }
        if hidden > 0 {
            // The spare rows are above the footer, so older rows of it are not next to these.
            let older = if self.spare == 0 { self.stale } else { 0 };
            self.stale = older.saturating_add(hidden);
            self.check.note_hidden_rows();
            return 0;
        }
        let above = rows.saturating_sub(height).saturating_sub(self.spare);
        let shown = self.stale.min(above);
        self.stale -= shown;
        shown
    }

    /// Leave no blank rows where a footer at the foot took `taken` rows and now takes `height`.
    /// The footer is erased and the cursor on its first row.
    pub(super) fn reclaim(&mut self, out: &mut Vec<u8>, taken: u16, rows: u16, height: u16) {
        let freed = taken.min(rows).saturating_sub(height);
        // A footer the rewrap made taller than the screen has rows of its own at the end of the
        // scrollback, which must not come back.
        if self.reflow == Reflow::Kitty && taken <= rows {
            give_back(out, freed, height);
        } else {
            self.spare = self.spare.saturating_add(freed).min(rows - height);
        }
    }

    /// Whether a footer that is found again goes to the foot of the screen, with what it leaves free
    /// above it.
    pub(super) fn stays_at_the_foot(&self) -> bool {
        // One whose lines are written again waits for them where it is, but in `WezTerm` only the foot
        // leads back to a text cursor in the first column.
        !self.settings.anchor_cursor && (!self.settings.rebuilds || self.reflow == Reflow::WezTerm)
    }

    /// Whether the footer stays right under the last line on a screen that has `rows` rows now, with the
    /// blank ones below it. Kitty adds rows at the foot when it gets taller, and does not take lines back
    /// for them: a footer that went there would leave them blank above it. The next lines take them.
    const fn stays_under_the_lines(&self, rows: u16) -> bool {
        matches!(self.reflow, Reflow::Kitty) && (self.since.shortest < rows || !self.at_bottom)
    }

    /// Put the footer on screen, or take up its new position after the terminal changed size.
    pub(super) fn settle(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let (columns, rows) = size;
        let height = self.height(rows);
        if self.overlay.is_some() && !self.stands(size) {
            self.resized(size);
            self.paint_overlay(out, size);
            return;
        }
        match self.placed {
            Some(_) if self.stands(size) => return,
            Some((_, old_rows)) => {
                self.check.note_move();
                self.resized(size);
                self.note_joined_lines(old_rows, columns);
                let was_at_bottom = self.at_bottom;
                self.come_down(out);
                let found = !self.may_leave_rows(size);
                let stale = self.shown_again(out, old_rows, rows);
                let taken = self.taken(self.height(old_rows), columns).saturating_add(stale);
                let most = taken.max(self.reflowed(self.height(old_rows), columns));
                self.below = self
                    .foot_gap()
                    .filter(|_| self.settings.rebuilds && old_rows == rows && taken == most)
                    .map(|below| below.saturating_add(taken).saturating_sub(height));
                // Kitty keeps the rows it added after it was shorter in between.
                let before =
                    if self.reflow == Reflow::Kitty { self.since.shortest } else { old_rows };
                self.slack = self
                    .slack
                    .saturating_add(rows.saturating_sub(before))
                    .saturating_add(most)
                    .saturating_sub(height);
                let under = self.stays_under_the_lines(rows);
                self.home_after_resize(out, size);
                let bottom = self.stays_at_the_foot() && !under;
                // Kitty can have been shorter and tall again without a word, with blank rows below the
                // footer now. At the foot it stands there without being moved.
                let moves = bottom && !(self.reflow == Reflow::Kitty && self.since.same_width());
                if stale > 0 {
                    csi(out, u32::from(stale + self.spare), 'A');
                    if !bottom {
                        // The footer goes on from there.
                        self.slack = self.slack.saturating_add(std::mem::take(&mut self.spare));
                    }
                }
                out.extend_from_slice(b"\x1b[0m");
                self.clear_below(out);
                self.spare = self.spare.min(rows - height);
                if self.reflow.tells_its_size() {
                    if bottom {
                        if stale > 0 {
                            // They are among the rows just cleared.
                            self.spare = 0;
                        }
                        self.ask_blank_rows(out, height);
                    } else {
                        self.doubt_blank_rows();
                        if was_at_bottom {
                            self.doubt_reach(old_rows);
                        }
                    }
                } else if bottom && was_at_bottom && found {
                    self.reclaim(out, taken, rows, height);
                }
                bytes::reserve(out, height, moves);
                self.at_bottom = bottom;
                if bottom {
                    self.slack = 0;
                }
                // Of the blank rows above, only some may still be on the screen.
                let certain = (rows - height).saturating_sub(self.slack);
                if self.spare > certain {
                    self.spare = certain;
                    self.above = self.above.max(Above::LinesFurtherUp);
                }
                self.repaint = true;
            }
            None => {
                let bottom = !self.settings.anchor_cursor;
                if self.lost {
                    self.leave_lost_overlay(out);
                } else if self.reflow == Reflow::WezTerm && !bottom {
                    // Each new width since the footer left has moved a cursor in the first column one row up,
                    // onto what is written there.
                    let up = self.since.at(size).turns.min(rows - 1);
                    if up > 0 {
                        out.extend(std::iter::repeat_n(b'\n', usize::from(up)));
                        out.push(b'\r');
                    }
                }
                out.extend_from_slice(b"\x1b[0m");
                self.check.note_move();
                bytes::start(out, height, columns, bottom);
                self.at_bottom = bottom;
                self.cursor = Cell::default();
                self.pushed = 0;
                self.spare = 0;
                self.stale = 0;
                self.below = None;
                self.slack = 0;
                self.repaint = true;
            }
        }
        self.painted.clear();
        self.place(size);
    }
}
