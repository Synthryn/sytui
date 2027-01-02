//! The footer put on screen, and found and placed again after the terminal resized.

use super::bytes::{self, Cell, csi};
use super::hidden::Shown;
use super::place::Reflow;
use super::{Above, SplitFooter, give_back, unscroll};

impl SplitFooter {
    /// Move to the top of a footer the terminal reflowed to `size`, or below it where the top is
    /// not known. `exact` where the way up from the foot leads to its first row, wherever the cursor is.
    pub(super) fn home_after_resize(&mut self, out: &mut Vec<u8>, size: (u16, u16), exact: bool) {
        let (columns, rows) = size;
        self.come_down(out);
        // A cursor on the footer's last row is still there, and one above rows that are not wrapped finds its
        // row (see `touch_last_row`). The way up from it is right on a screen that has become taller again and
        // has not told so too. Kitty has a blank row at its foot where a line that reached over the top of the
        // screen has gone into the scrollback as a whole.
        let since = self.since.at(size);
        let height = self.placed.map_or(0, |(_, old_rows)| self.height(old_rows));
        let fits = height > 0 && height <= self.since.shortest;
        let rests_below = fits && self.cursor.row + 1 == height;
        let finds_its_row = (rests_below && since.same_width())
            || (fits && !self.wraps_from(self.cursor.row, since.narrowest));
        if self.ends_at_the_foot(size) && !finds_its_row {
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
        } else if self.climbs() {
            self.touch_last_row(out, since.narrowest);
            self.climb(out, size, self.since.at(size).narrowest);
        } else {
            let row = self
                .reflowed(self.cursor.row, columns)
                .saturating_add(self.rows_to_cursor(columns));
            bytes::to_top(out, row);
        }
        self.doubt_lines(size, exact);
        if self.may_leave_rows(size) && !exact {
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
    fn shown_again(
        &mut self,
        out: &mut Vec<u8>,
        old_rows: u16,
        (columns, rows): (u16, u16),
    ) -> Shown {
        let height = self.height(old_rows);
        if self.reflow == Reflow::Kitty {
            // It keeps them in its scrollback, from where they come back to be erased. A footer that filled
            // the screen ends at its foot, also where it was not put there.
            let size = (self.since.width, rows);
            if self.top_after_shrink(size).is_some()
                || (self.since.same_width() && self.ends_at_the_foot(size))
            {
                unscroll(out, height.saturating_sub(self.since.shortest.min(rows)));
            }
            return Shown::default();
        }
        let drops = self.drops_rows_below_the_cursor();
        if drops && height > rows && self.since.same_width() {
            // A frame drawn before the terminal told its height has scrolled the rows below the
            // cursor back onto the screen, and without one they are gone. This makes it the same.
            out.extend(std::iter::repeat_n(b'\n', usize::from(self.rows_below(height))));
            self.cursor.row = height - 1;
        }
        if self.reflow == Reflow::Tmux {
            if self.hide_rows(&self.rows_on_screen(0), (columns, rows)) {
                self.check.note_hidden_rows();
                return Shown::default();
            }
            let taken = self.taken(height, columns);
            let taken =
                taken.saturating_add(self.spare).saturating_add(self.foot_gap().unwrap_or(0));
            let above = rows.saturating_sub(taken);
            return self.stale.take_shown(above, columns);
        }
        // The cursor is on the screen, or the footer's last row where the terminal keeps what is below
        // the cursor, so the rows that do not fit above that are not.
        let last = if drops { self.cursor.row } else { height - 1 };
        let hidden = (last + 1).saturating_sub(rows);
        if hidden > 0 && !drops && self.last_row_is_blank() {
            // A print a shorter screen read has pushed the footer's last row off its foot, and blank
            // rows there go before the first ones do: which are hidden is not known.
            self.stale.clear();
            return Shown::default();
        }
        if hidden > 0 {
            // The spare rows are above the footer, so older rows of it are not next to these.
            if self.spare > 0 {
                self.stale.clear();
            }
            self.stale.add_short(hidden);
            self.check.note_hidden_rows();
            return Shown::default();
        }
        let above = rows.saturating_sub(height).saturating_sub(self.spare);
        self.stale.take_shown(above, columns)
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
    /// for them: a footer that went there would leave them blank above it. The next lines take them. Ghostty
    /// adds those for which it has no lines to take back, and a shorter screen would scroll them off.
    const fn stays_under_the_lines(&self, rows: u16) -> bool {
        matches!(self.reflow, Reflow::Kitty | Reflow::Ghostty)
            && (self.since.shortest < rows || !self.at_bottom)
    }

    /// Whether Kitty has joined rows on a screen of `columns`, and has blank ones for them at its foot. How many
    /// is not known.
    fn has_joined_rows(&self, columns: u16) -> bool {
        self.reflow == Reflow::Kitty && self.since.narrowest < columns
    }

    /// Whether the next write puts the footer at the foot of a screen of `size` that it does not stand on.
    pub(super) fn goes_to_the_foot(&self, (columns, rows): (u16, u16)) -> bool {
        self.stays_at_the_foot()
            && !self.stays_under_the_lines(rows)
            && !self.has_joined_rows(columns)
    }

    /// Whether no screen since the footer was placed was too short for all its rows, wrapped ones too.
    fn was_shown_whole(&self, old_rows: u16) -> bool {
        self.reflowed(self.height(old_rows), self.since.narrowest) <= self.since.shortest
    }

    /// Whether the way up from the foot leads to the footer's first row, wherever `WezTerm` has moved a cursor in
    /// the first column.
    pub(super) fn is_exact_from_the_foot(&self, old_rows: u16) -> bool {
        self.starts_at_the_foot() && !self.last_row_is_blank() && self.was_shown_whole(old_rows)
    }

    /// Note what a resize leaves open about the rows above the footer, whose first row is found for certain
    /// where the way there is `exact`. With another height lines have left the screen or come back, and it is
    /// not known how many. A wider `WezTerm` joins wrapped lines, and where it has too few to fill the screen the
    /// footer leaves the foot, with blank rows below it.
    pub(super) fn doubt_lines(&mut self, size: (u16, u16), exact: bool) {
        if !self.loses_track(size) {
            return;
        }
        let since = self.since.at(size);
        let was_wider = self.placed.is_some_and(|(columns, _)| since.was_wider_than(columns));
        if !exact || !since.same_height() {
            self.above = Above::Unknown;
        } else if was_wider || since.narrowest < size.0 {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
    }

    /// Put the footer on screen, or take up its new position after the terminal changed size.
    pub(super) fn settle(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        self.settle_over(out, size, &[]);
    }

    /// As [`Self::settle`], with `lines` printed where the old footer started if that is known in a terminal
    /// that tells its rows, and it goes to the foot of the screen or the terminal is Ghostty; whether they
    /// were. Rows the old footer was wrapped to are then between them and the new one, where later prints
    /// go, and not above them for good.
    pub(super) fn settle_over(
        &mut self,
        out: &mut Vec<u8>,
        size: (u16, u16),
        lines: &[String],
    ) -> bool {
        let mut printed = false;
        let (columns, rows) = size;
        let height = self.height(rows);
        if self.overlay.is_some() && !self.stands(size) {
            self.resized(size);
            if self.reflow == Reflow::Tmux {
                self.paint_overlay(out, size);
            } else {
                // The main screen had each size, and the footer there is found again after each.
                self.settle_under_overlay(out, size);
            }
            return false;
        }
        match self.placed {
            Some(_) if self.stands(size) => return false,
            Some((_, old_rows)) => {
                self.check.note_move();
                self.resized(size);
                self.note_joined_lines(old_rows, size);
                let was_at_bottom = self.at_bottom;
                self.come_down(out);
                let found = !self.may_leave_rows(size);
                // With a part of it in the scrollback the next row would go on from a wrapped one there.
                let fits = self.was_shown_whole(old_rows);
                let exact = self.is_exact_from_the_foot(old_rows);
                let whole = ((found && fits) || exact) && self.stale.is_empty();
                let stale = self.shown_again(out, old_rows, size);
                let taken = self.taken(self.height(old_rows), columns).saturating_add(stale.rows);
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
                let at_foot = self.stays_at_the_foot() && !self.stays_under_the_lines(rows);
                let joined = self.has_joined_rows(columns);
                let bottom = self.goes_to_the_foot(size);
                // Nor how many a wider `WezTerm` has, which joins the lines above the footer too.
                if joined || (self.reflow == Reflow::WezTerm && self.since.narrowest < columns) {
                    self.below = None;
                }
                self.home_after_resize(out, size, exact);
                if stale.rows > 0 {
                    stale.climb(out, self.spare, (self.reflow == Reflow::Tmux).then_some(columns));
                    if !bottom {
                        // The footer goes on from there.
                        self.slack = self.slack.saturating_add(std::mem::take(&mut self.spare));
                    }
                }
                self.clear_moved(out, rows);
                if self.spare > rows - height {
                    // The others have left the screen, and are between the lines and the footer when it gets
                    // taller again.
                    self.spare = rows - height;
                    self.above = self.above.max(Above::LinesFurtherUp);
                }
                if self.reflow.tells_its_size() {
                    if bottom {
                        if stale.rows > 0 {
                            // They are among the rows just cleared.
                            self.spare = 0;
                        }
                        printed = whole && self.print_from_the_start(out, lines, bottom);
                        if !fits && self.reflow == Reflow::WezTerm {
                            // The first cleared row goes on from one in the scrollback, and so will a line there.
                            self.above = self.above.max(Above::LinesFurtherUp);
                        }
                        self.ask_blank_rows(out, height);
                    } else {
                        self.doubt_blank_rows();
                        if was_at_bottom {
                            self.doubt_reach(old_rows);
                        }
                        printed = whole && self.print_from_the_start(out, lines, bottom);
                    }
                } else if at_foot && was_at_bottom && found {
                    self.reclaim(out, taken, rows, height);
                }
                // Kitty can have been shorter and tall again without a word, with blank rows below the
                // footer now. At the foot it stands there without being moved.
                let moves = bottom && !(self.reflow == Reflow::Kitty && self.since.same_width());
                bytes::reserve(out, height, moves);
                self.at_bottom = bottom;
                if at_foot {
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
            None => self.put_first(out, size),
        }
        self.painted.clear();
        self.place(size);
        self.ask_top(out);
        printed
    }

    /// Print `lines` where the old footer started, which is the cursor's row, ahead of the rows for the new
    /// one; whether they were.
    fn print_from_the_start(&mut self, out: &mut Vec<u8>, lines: &[String], bottom: bool) -> bool {
        if lines.is_empty() || !(bottom || self.reflow == Reflow::Ghostty) {
            return false;
        }
        if bottom {
            csi(out, u32::from(std::mem::take(&mut self.spare)), 'A');
            self.clear_below(out);
        }
        bytes::print_lines(out, lines, &self.background, false);
        if !bottom {
            // On a screen that is as short again and has not told, rows made for the footer first would
            // have gone into the scrollback, blank, to make room for the lines.
            self.pass_blank_rows();
        }
        true
    }

    /// Put the footer on a screen it is not on.
    fn put_first(&mut self, out: &mut Vec<u8>, (columns, rows): (u16, u16)) {
        let size = (columns, rows);
        let height = self.height(rows);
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
        self.stale.clear();
        self.below = None;
        self.slack = 0;
        self.repaint = true;
    }
}
