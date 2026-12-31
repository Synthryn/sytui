//! The footer put on screen, and found and placed again after the terminal resized.

use super::bytes::{self, Cell, csi};
use super::place::Reflow;
use super::{Above, SplitFooter, give_back, unscroll};

impl SplitFooter {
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

    /// Rows of a footer made for a screen of `old_rows` that a Kitty of `size` has no room for, at the end of
    /// its scrollback. The way up to the footer ends at the top of the screen then, and they come back above
    /// that to be erased with the others.
    fn rows_to_take_back(&self, old_rows: u16, size: (u16, u16)) -> u16 {
        if self.since.at(size).same_width() && self.ends_at_the_foot(size) {
            self.height(old_rows).saturating_sub(size.1)
        } else {
            0
        }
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
                let hidden = self.rows_to_take_back(old_rows, size);
                self.home_after_resize(out, size);
                unscroll(out, hidden);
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
