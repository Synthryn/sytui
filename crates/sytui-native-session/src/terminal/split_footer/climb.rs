//! The way up to the footer's top on a screen whose width is not known.

use sytui_terminal::TerminalIdentity;

use super::bytes::{Cell, csi};
use super::place::Reflow;
use super::{Above, SplitFooter, bytes};

/// How much narrower than told a tmux pane may be for a write to find the top of a footer it has wrapped.
pub(super) const MOST_NARROWED: u16 = 4;
/// With it a backspace in the first column goes on in the row before, where that is wrapped into this one.
pub(super) const REVERSE_WRAP: &[u8] = b"\x1b[?45h";
pub(super) const NO_REVERSE_WRAP: &[u8] = b"\x1b[?45l";

/// Where a backspace leads from the first column in Kitty.
///
/// Only where it leads to the row before is an old footer row kept apart from printed lines at any width. An older
/// Kitty gets none of what that takes, and one that does not say for certain which it is, nothing at all.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Backspace {
    #[default]
    Unknown,
    Nowhere,
    ToRowBefore,
}

impl Backspace {
    pub(super) fn of(reflow: Reflow, identity: &TerminalIdentity) -> Self {
        match identity.sure_kitty_version().filter(|_| reflow == Reflow::Kitty) {
            None => Self::Unknown,
            Some(version) if version < (0, 43) => Self::Nowhere,
            Some(_) => Self::ToRowBefore,
        }
    }
}

impl SplitFooter {
    pub(super) const fn steps_back(&self) -> bool {
        matches!(self.backspace, Backspace::ToRowBefore)
    }

    /// Whether this is Kitty for certain. It reads no line above rows it can wrap then: each print is followed by
    /// the footer.
    pub(super) const fn is_kitty(&self) -> bool {
        !matches!(self.backspace, Backspace::Unknown)
    }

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

    /// Whether there is a way up to the footer's first cell that is right at any width.
    pub(super) const fn climbs(&self) -> bool {
        matches!(self.reflow, Reflow::Tmux | Reflow::Ghostty | Reflow::WezTerm | Reflow::Kitty)
    }

    /// Go up to the footer's first cell, on a screen of `size` or one of another width that has not told so.
    ///
    /// tmux goes back over the start of a row only into one that is wrapped there, so the way may be made
    /// for more rows than there are: as many as at the width `narrowest`. Kitty and `WezTerm` go back into
    /// any row, so there the cells are counted.
    pub(super) fn climb(&self, out: &mut Vec<u8>, size: (u16, u16), narrowest: u16) {
        if self.reflow == Reflow::Tmux {
            self.climb_wraps(out, narrowest);
            return;
        }
        let (columns, rows) = size;
        let from = (usize::from(self.cursor.row), self.cells_to_cursor(columns));
        let room = rows.saturating_sub(self.rows_from_cursor(columns).max(1));
        self.climb_by_cells(out, from, 0, columns, room);
    }

    /// Go up to the first cell of a footer that stands at `size`, also where it has been wrapped since and the
    /// app has not been told. A way up by as many screen rows as the footer has ends among them, and those
    /// above would be cut off from it for good once the others are drawn anew.
    ///
    /// A print that was not made for text has left just as many screen rows for the footer below its lines,
    /// wrapped ones or not, so in Kitty and `WezTerm` those are counted after it.
    ///
    /// Kitty scrolls the footer up from under a cursor with rows below it that are wrapped now, so the way starts
    /// at the foot of the screen then. On one that has become taller that leaves a blank row above the footer,
    /// and lines laid out again would miss those above it: in rebuild mode, and past rows too short to be
    /// wrapped, it goes down to the footer's last row and back, where the foot of a shorter screen stops it.
    pub(super) fn climb_untold(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let last = self.painted.len().saturating_sub(1);
        let below = u16::try_from(last).unwrap_or(u16::MAX).saturating_sub(self.cursor.row);
        let rows_below = self.reflow == Reflow::Kitty && below > 0 && !self.last_row_is_blank();
        if self.reflow != Reflow::Tmux && self.check.wrote_untold() {
            self.home(out, size.1);
        } else if rows_below
            && self.at_bottom
            && !self.settings.rebuilds
            && self.wraps_from(self.cursor.row, size.0 / 2)
        {
            if self.is_kitty() {
                bytes::to_last_cell(out);
            } else {
                bytes::to_foot(out);
            }
            let from = (last, self.cells_after_first(last));
            self.climb_by_cells(out, from, 0, size.0, size.1.saturating_sub(1));
        } else {
            self.touch_last_row(out, size.0 / MOST_NARROWED);
            self.climb(out, size, size.0 / MOST_NARROWED);
        }
        self.cursor = Cell::default();
    }

    /// Go down to the footer's last row and back to the cursor's. Kitty moves the footer up when it gets
    /// shorter and leaves the cursor, and the foot of that screen stops the way down by as many rows. Rows
    /// that may be wrapped on a screen of `narrowest` columns are further apart than that counts.
    pub(super) fn touch_last_row(&self, out: &mut Vec<u8>, narrowest: u16) {
        let last = u16::try_from(self.painted.len().saturating_sub(1)).unwrap_or(u16::MAX);
        let below = last.saturating_sub(self.cursor.row);
        if self.reflow == Reflow::Kitty
            && below > 0
            && !self.last_row_is_blank()
            && !self.wraps_from(self.cursor.row, narrowest)
        {
            csi(out, u32::from(below), 'B');
            csi(out, u32::from(below), 'A');
        }
    }

    /// Whether a footer row from `row` on is wrapped on a screen of `columns`.
    pub(super) fn wraps_from(&self, row: u16, columns: u16) -> bool {
        let mut rows = self.painted.iter().skip(usize::from(row));
        rows.any(|row| self.reflow.wrapped_columns(row) > columns)
    }

    /// Clear that footer and the `spare` rows above it, and be at the start of the first of all.
    pub(super) fn clear_footer(&mut self, out: &mut Vec<u8>, size: (u16, u16), spare: u16) {
        self.climb_untold(out, size);
        csi(out, u32::from(spare), 'A');
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(&self.background);
        self.clear_below(out);
    }

    /// Clear the footer and the spare rows as [`Self::clear_footer`], over as many rows as it was drawn with: one
    /// that is not text has just those in a Kitty that has read it at another width than the app knows.
    pub(super) fn clear_rows(&mut self, out: &mut Vec<u8>, terminal_rows: u16) {
        self.home(out, terminal_rows);
        csi(out, u32::from(self.spare), 'A');
        out.extend_from_slice(b"\x1b[0m");
        self.clear_below(out);
    }

    /// Clear a footer the terminal has moved, from its first row on, which the cursor is at the start of.
    ///
    /// Where Kitty has had another width, that row can go on from a wrapped one of an older footer, and the
    /// wrap ends. The other can be in the scrollback, and is on the screen for as long as this takes.
    pub(super) fn clear_moved(&self, out: &mut Vec<u8>, terminal_rows: u16) {
        out.extend_from_slice(b"\x1b[0m");
        self.clear_below(out);
        if !self.steps_back() || self.since.same_width() {
            return;
        }
        if terminal_rows > 1 && self.height(terminal_rows) == 1 {
            // The footer's row can be at the foot, where a line feed would scroll, or at the top with none above.
            if self.at_bottom {
                out.extend_from_slice(bytes::END_WRAP_BELOW);
            }
            return;
        }
        bytes::show_row_above(out);
        out.extend_from_slice(bytes::END_WRAP_BELOW);
        out.extend_from_slice(b"\x1b[S\x1b[A");
    }

    /// Print `lines` from the cursor's row on, which is blank, and so are those below it.
    ///
    /// In a Kitty that got narrower while it read the footer, a row of an old one can be wrapped into that
    /// one, which ends before they are printed. On a screen that is shorter or narrower than told the lines can
    /// start at its top, with the other row in the scrollback.
    pub(super) fn print_lines(&self, out: &mut Vec<u8>, size: (u16, u16), lines: &[String]) {
        if !self.is_kitty() {
            bytes::print_lines(out, lines, &self.background, false);
            return;
        }
        if !self.steps_back() {
            bytes::print_lines_in_kitty(out, lines, &self.background);
            return;
        }
        let is_below = self.at_bottom && self.spare < size.1 - self.height(size.1);
        if !lines.is_empty() && is_below {
            if self.pushed > 0 {
                bytes::show_row_above(out);
            } else {
                // There may be none: at the top this puts a blank row between, and changes nothing further down.
                out.extend_from_slice(b"\x1bM\n");
            }
        }
        if !lines.is_empty() {
            out.extend_from_slice(bytes::END_WRAP);
        }
        bytes::print_lines_in_kitty(out, lines, &self.background);
    }

    /// Go up to the start of the footer's row `to` from its row `row`, `cells` cells after the start of that.
    ///
    /// The terminal can have another width than `columns` by the time it reads this, and rows counted for
    /// that one would lead into the printed lines. Going back by the cells of each row leads to its start at
    /// any width: Ghostty goes on at the end of the row before where that is wrapped into this one, and
    /// `WezTerm` and Kitty from 0.43 on always. An older Kitty stays in the row, and rows of the footer can be
    /// left behind. From the first cell of the screen `WezTerm` goes on at its foot, so in a footer that is
    /// taller than the screen the way ends there: `room` is how many rows are above the cursor.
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
        let within =
            |cells: u16, room: u16| cells.min(room.saturating_add(1).saturating_mul(columns) - 1);
        if !kitty {
            out.extend_from_slice(REVERSE_WRAP);
        }
        let cells = within(cells, room);
        bytes::back_by_cells(out, cells, kitty);
        room -= cells / columns;
        for above in (to..row).rev() {
            if room == 0 {
                break;
            }
            room -= 1;
            let cells = within(self.cells_after_first(above), room);
            bytes::up_by_cells(out, cells, kitty, self.steps_back());
            room -= cells / columns;
        }
        out.push(b'\r');
        if !kitty {
            out.extend_from_slice(NO_REVERSE_WRAP);
        }
    }

    /// Go on up over `lines`, the last of which ends above the cursor's row, to the start of the first.
    pub(super) fn climb_over_lines(&self, out: &mut Vec<u8>, lines: &[String]) {
        let kitty = self.reflow == Reflow::Kitty;
        if !kitty {
            out.extend_from_slice(REVERSE_WRAP);
        }
        for line in lines.iter().rev() {
            let cells = bytes::line_cells(line, kitty).saturating_sub(1);
            let cells = u16::try_from(cells).unwrap_or(u16::MAX);
            bytes::up_by_cells(out, cells, kitty, self.steps_back());
        }
        out.push(b'\r');
        if !kitty {
            out.extend_from_slice(NO_REVERSE_WRAP);
        }
    }

    /// Cells of the footer row `row` after its first that the terminal is known to wrap.
    pub(super) fn cells_after_first(&self, row: usize) -> u16 {
        let width = self.painted.get(row).map_or(0, |row| self.reflow.wrapped_columns(row));
        width.saturating_sub(1)
    }

    /// A write goes out for `size`, or the app is `told` of it. A terminal that has had another
    /// width for a moment may have read the last write at that. The lines of a print are then among the
    /// rows it had wrapped the footer to, and it has cut those of a frame, so the footer has only as many
    /// for certain as it was made with. Where the terminal is wider again it has joined some of those, and
    /// only the last is certain. A new height alone wraps none, and an app told of the size it knows has
    /// missed another one, unless it had read that size from the terminal before it was told. Rows that
    /// are not certain stay, and no printed line goes.
    ///
    /// Ghostty goes up only over what it has wrapped, and tmux has a print take the rows apart. A terminal
    /// that is not known to wrap has each of its rows counted once anyway.
    pub(super) fn doubt_rows(&mut self, size: (u16, u16), told: bool) {
        let Some((placed, rows)) = self.placed else { return };
        let columns = size.0;
        let back = told && self.stands(size) && !self.check.was_ahead_at(size);
        let same = self.since.same_width();
        if matches!(self.reflow, Reflow::Ghostty | Reflow::Tmux | Reflow::Unknown)
            || (same && columns == placed && !back)
            || !self.check.wrote_untold()
        {
            return;
        }
        self.check.doubt_rows();
        self.count_rows_once();
        if back || (!same && columns > self.since.narrowest) {
            let gone = self.height(rows) - 1;
            self.cursor_above = self.cursor_above.max(gone.saturating_sub(self.cursor.row));
            self.count_as_gone(gone, gone + 1, placed);
            self.repaint = true;
        }
    }

    /// The terminal has not had the size the footer is drawn for next, and wrapped no row for that.
    pub(super) fn count_rows_once(&mut self) {
        self.painted.iter_mut().for_each(|row| row.cut(1));
        self.spare = 0;
        self.above = self.above.max(Above::LinesFurtherUp);
    }

    /// The way from the foot of the screen back to the caret, for a write that is about to start there.
    /// `WezTerm` has moved a cursor in the first column up if its width has changed by the time it
    /// reads this, and has not told so yet.
    pub(super) fn back_to_caret(&self) -> Vec<u8> {
        let mut out = Vec::new();
        let last = self.painted.len().saturating_sub(1);
        if let Some((columns, rows)) = self.placed
            && self.starts_at_the_foot()
            && !self.last_row_is_blank()
        {
            bytes::to_foot(&mut out);
            let caret = usize::from(self.cursor.row).min(last);
            if self.check.wrote_untold() {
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
