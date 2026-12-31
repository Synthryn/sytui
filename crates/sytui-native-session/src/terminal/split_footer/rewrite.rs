//! Rows above the footer that are written again: laid out for another width, or all of them afresh.

use sytui_terminal::KittyScrollGuard;

use super::bytes::{self, Cell, csi};
use super::place::Reflow;
use super::{Above, Arc, BEGIN_SYNCHRONIZED, END_SYNCHRONIZED, SplitFooter, give_back};

impl SplitFooter {
    /// Swap the `replaced` rows right above the footer for `lines[kept..]`, leaving history alone.
    /// Rows scrolled out of view cannot be reached, so then everything is cleared and all
    /// of `lines` written again. Where the rows above the footer are not known to be the replaced
    /// ones, or not how many they are now, they stay as they are.
    pub(super) fn rewrite_above(
        &mut self,
        size: (u16, u16),
        replaced: &[String],
        lines: &[String],
        kept: usize,
    ) -> Vec<u8> {
        let (columns, rows) = size;
        let moved = self.placed.filter(|_| !self.stands(size));
        if moved.is_some() {
            self.resized(size);
        }
        if moved.is_some() && self.loses_track(size) {
            self.above = Above::Unknown;
        }
        if let Some((_, old_rows)) = moved.filter(|_| self.at_bottom) {
            self.doubt_reach(old_rows);
        }
        if let Some((_, old_rows)) = moved {
            self.note_joined_lines(old_rows, columns);
        }
        if let Some((width, room)) = self.joined.take()
            && self.rewrapped(replaced, width).is_none_or(|rows| rows > usize::from(room))
        {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        if self.stale > 0 {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        match self.above {
            Above::Lines => {}
            Above::LinesFurtherUp => return self.replace_scrollback(size, lines),
            Above::Unknown => return Vec::new(),
        }
        let height = self.height(rows);
        let room = usize::from(rows - height);
        let fresh = &lines[kept.min(lines.len())..];
        let count = |lines: &[String]| -> usize {
            lines.iter().map(|line| bytes::screen_rows(line, columns)).sum()
        };
        let Some(erase) = self.rewrapped(replaced, columns) else {
            self.above = Above::Unknown;
            return Vec::new();
        };
        let foot_gap = self.foot_gap();
        // Screen rows from the footer's top that are its own or blank before it is drawn again.
        let taken = moved
            .map_or(height, |(_, old_rows)| self.reflowed(self.height(old_rows), columns))
            .saturating_add(foot_gap.unwrap_or(self.slack));
        let above = erase + usize::from(self.spare);
        let blank = above + usize::from(taken.saturating_sub(height));
        let blank = u16::try_from(blank.saturating_sub(count(fresh))).unwrap_or(u16::MAX);
        if above + usize::from(taken) > usize::from(rows) || count(fresh) > room {
            return self.replace_scrollback(size, lines);
        }
        let mut out = BEGIN_SYNCHRONIZED.to_vec();
        match self.placed {
            Some(_) if moved.is_some() => self.home_after_resize(&mut out, size),
            Some(_) => self.home(&mut out, rows),
            None => self.settle(&mut out, size),
        }
        self.place(size);
        self.check.note_move();
        self.swap_kept_lines(replaced.len(), fresh);
        self.pass_blank_rows();
        if self.reflow == Reflow::Tmux {
            csi(&mut out, u32::from(self.spare), 'A');
            for line in replaced.iter().rev() {
                out.extend_from_slice(b"\x1b[A");
                bytes::to_line_start(&mut out, bytes::screen_rows(line, columns));
            }
        } else {
            csi(&mut out, u32::try_from(above).unwrap_or(u32::MAX), 'A');
        }
        out.extend_from_slice(b"\x1b[0m");
        self.clear_below(&mut out);
        bytes::print_lines(&mut out, fresh, &self.background, false);
        let bottom = !self.settings.anchor_cursor;
        // Fewer or shorter rows than before leave blank ones: above a footer that goes back to
        // the foot, under one that stays where the rows end.
        let freed = foot_gap.map(|_| blank);
        self.spare = 0;
        if bottom && self.reflow.tells_its_size() && (moved.is_some() || self.may_ask()) {
            self.ask_blank_rows(&mut out, height);
        } else if bottom {
            if foot_gap.is_none() && blank > 0 {
                self.above = Above::LinesFurtherUp;
            }
            let gap = freed.unwrap_or(0);
            if self.reflow == Reflow::Kitty {
                give_back(&mut out, gap, height);
            } else {
                self.spare = gap.min(rows - height);
            }
        }
        bytes::reserve(&mut out, height, bottom);
        self.at_bottom = bottom || freed == Some(0);
        self.below = freed.filter(|_| !bottom);
        self.slack = if bottom { 0 } else { blank };
        self.cursor = Cell::default();
        self.painted.clear();
        self.repaint = true;
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    pub(super) fn clear_scrollback(&mut self, size: (u16, u16)) -> Vec<u8> {
        let mut out = b"\x1b[?2026h\x1b[0m".to_vec();
        out.extend_from_slice(&self.background);
        out.extend_from_slice(b"\x1b[2J\x1b[3J\x1b[H");
        self.recent = Arc::default();
        let bottom = !self.settings.anchor_cursor;
        bytes::reserve(&mut out, self.height(size.1), bottom);
        self.place(size);
        self.check.note_move();
        self.pushed = 0;
        self.at_bottom = bottom;
        self.below = None;
        self.slack = 0;
        self.cursor = Cell::default();
        self.painted.clear();
        self.spare = 0;
        self.stale = 0;
        self.above = Above::Lines;
        self.repaint = true;
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Clear the screen and the scrollback, and print `lines` there.
    pub(super) fn replace_scrollback(&mut self, size: (u16, u16), lines: &[String]) -> Vec<u8> {
        let mut out = self.clear_scrollback(size);
        self.keep_lines(lines);
        out.extend_from_slice(&self.print_above(size, lines, &KittyScrollGuard::default()));
        out
    }
}
