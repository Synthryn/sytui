//! Split-footer output: the live UI keeps a block of rows on the main screen, and finished content
//! is appended above it into the terminal's native scrollback.
//!
//! Every write here goes through the graphics envelope path, so it is atomic where the terminal
//! supports synchronized output and ordered with frames on the worker.

mod bytes;
#[cfg(test)]
pub(crate) mod tests;

use std::sync::atomic::AtomicBool;

use sytui_terminal::{KittyFrameEnvelope, KittyScrollGuard, TerminalPlatform};

use self::bytes::{Cell, csi};
use super::{NativeTerminal, NativeTerminalBackend};
use crate::{BindingError, BindingResult};

const BEGIN_SYNCHRONIZED: &[u8] = b"\x1b[?2026h";
const END_SYNCHRONIZED: &[u8] = b"\x1b[?2026l";
const CLEAR_SCREEN: &[u8] = b"\x1b[2J";
/// A terminal that narrowed before the frame reached it cuts a row at its edge; wrapped, the row
/// would push the footer's rows over the written ones.
const NO_AUTOWRAP: &[u8] = b"\x1b[?7l";
const AUTOWRAP: &[u8] = b"\x1b[?7h";
/// Erase from the cursor to the end of the screen.
const CLEAR_BELOW: &[u8] = b"\x1b[J";

/// How a split footer is placed and what it leaves behind.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SplitFooterSettings {
    /// Requested footer height in rows.
    pub rows: u16,
    /// Start under the cursor instead of at the foot of the screen.
    pub anchor_cursor: bool,
    /// Erase the footer on exit instead of leaving it on screen.
    pub clear_on_exit: bool,
    /// The application rewrites its rows after a resize, so the footer stays against them.
    pub rebuilds: bool,
}

/// What happens to rows a footer at the foot of the screen gives up.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum FreedRows {
    /// They stay blank above the footer until something takes them.
    #[default]
    Kept,
    /// The terminal pulls lines back out of its scrollback over them (`CSI count + T`).
    Unscrolled,
}

/// What the footer is drawn with where the terminal shows pictures.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum FooterDrawing {
    #[default]
    Pictures,
    /// For the shell, where the footer's pictures do not stay.
    CellsOnly,
}

/// The footer's state on the worker.
#[derive(Clone, Debug, Default)]
pub(crate) struct SplitFooter {
    settings: SplitFooterSettings,
    /// Terminal columns and rows of the last operation; `None` until the footer is on screen.
    placed: Option<(u16, u16)>,
    /// Whether the footer's top row is known to be `terminal rows - footer rows`.
    at_bottom: bool,
    /// Blank rows under a footer that was at the foot until the terminal rewrapped it, for the
    /// rows laid out again after the frame at the new width.
    below: Option<u16>,
    /// Rows written above since the footer was placed under the cursor; once they cover the area
    /// above it, the footer is at the foot.
    pushed: usize,
    /// The footer cell the terminal cursor rests on.
    cursor: Cell,
    background: Vec<u8>,
    repaint: bool,
    /// Columns written on each footer row, which say how many rows the terminal's rewrap makes
    /// of it.
    painted: Vec<u16>,
    /// Blank rows between the last written line and the footer: what a shorter footer freed on a
    /// terminal that cannot take lines back out of its scrollback. Written lines and a taller
    /// footer take them first.
    spare: u16,
    freed_rows: FreedRows,
    /// Something else wrote to the terminal, so the rows above the footer may not be ours.
    interrupted: bool,
    drawing: FooterDrawing,
}

impl SplitFooter {
    fn new(settings: SplitFooterSettings) -> Self {
        Self { settings, ..Self::default() }
    }

    /// Rows the footer occupies on a terminal of `terminal_rows`.
    fn height(&self, terminal_rows: u16) -> u16 {
        self.settings.rows.min(terminal_rows).max(1)
    }

    /// Move to the footer's first cell. At the foot of the screen the row is addressed outright, so
    /// output that moved the cursor cannot shift the footer.
    fn home(&mut self, out: &mut Vec<u8>, terminal_rows: u16) {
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
    fn foot_gap(&self) -> Option<u16> {
        if self.at_bottom { Some(0) } else { self.below }
    }

    /// Screen rows the terminal makes of the footer's first `rows` rows at `columns`.
    fn reflowed(&self, rows: u16, columns: u16) -> u16 {
        (0..usize::from(rows)).fold(0, |total, row| {
            let width = self.painted.get(row).copied().unwrap_or(0);
            total.saturating_add(width.div_ceil(columns.max(1)).max(1))
        })
    }

    /// Rest the cursor, when no caret is shown, on the footer's last row and out of the first
    /// column. On the last row it keeps its row where a shorter screen moves the rows above up
    /// under a cursor that stays put, as Kitty's does. `WezTerm` moves a cursor in the first column
    /// one row up when the width changes, and what is erased from it would take the line above.
    fn park(&mut self, out: &mut Vec<u8>) {
        let Some((_, rows)) = self.placed else { return };
        if self.cursor == Cell::default() {
            let last = self.height(rows) - 1;
            csi(out, u32::from(last), 'B');
            out.extend_from_slice(b"\x1b[2G");
            self.cursor = Cell { row: last, column: 1 };
        }
    }

    /// Rows a caret above the footer's last row is left below its own by Kitty, which keeps the
    /// cursor on its screen row, as far as a shorter screen has it, while the footer moves up.
    /// Blank rows under the caret are dropped before anything moves.
    fn left_behind(&self, size: (u16, u16)) -> u16 {
        let Some((columns, old_rows)) = self.placed else { return 0 };
        if self.freed_rows != FreedRows::Unscrolled
            || !self.at_bottom
            || columns != size.0
            || size.1 >= old_rows
        {
            return 0;
        }
        let shorter = old_rows - size.1;
        let height = self.height(old_rows);
        let blank = (self.cursor.row + 1..height)
            .rev()
            .take_while(|&row| self.painted.get(usize::from(row)).is_none_or(|&width| width == 0))
            .fold(0_u16, |count, _| count + 1);
        (height - 1).saturating_sub(self.cursor.row).min(shorter).saturating_sub(blank.min(shorter))
    }

    /// Move to the top of a footer the terminal reflowed to `size`.
    fn home_after_resize(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let columns = size.0;
        let row = self
            .reflowed(self.cursor.row, columns)
            .saturating_add(self.cursor.column / columns.max(1))
            .saturating_add(self.left_behind(size));
        bytes::to_top(out, row);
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
    fn reclaim(&mut self, out: &mut Vec<u8>, taken: u16, rows: u16, height: u16) {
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
    fn settle(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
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

    /// The frame drawn on the footer's rows. A complete frame opens by clearing the screen; on the
    /// footer that clear covers its rows only, so the rows above keep what was written there.
    fn frame(&mut self, size: (u16, u16), frame: &[u8]) -> Vec<u8> {
        let synchronized =
            usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
        let complete = frame[synchronized..].strip_prefix(CLEAR_SCREEN);
        if let Some(rest) = complete {
            self.background = bytes::leading_background(rest);
        }
        let mut out = Vec::with_capacity(frame.len() + 64);
        self.settle(&mut out, size);
        self.home(&mut out, size.1);
        let height = self.height(size.1);
        self.painted.resize(usize::from(height), 0);
        let body = match complete {
            Some(rest) => {
                out.extend_from_slice(&frame[..synchronized]);
                bytes::erase(&mut out, height, &self.background);
                self.painted.fill(0);
                rest
            }
            None => frame,
        };
        out.extend_from_slice(NO_AUTOWRAP);
        let drawn = bytes::relative(&mut out, body, &mut self.painted);
        self.cursor = drawn.cursor;
        for width in &mut self.painted {
            *width = (*width).min(size.0);
        }
        out.extend_from_slice(AUTOWRAP);
        out.extend_from_slice(b"\x1b[0m");
        let caret = bytes::shows_caret(frame);
        if caret && drawn.clipped {
            // Its cell is below the footer; the frame that follows the resize shows it.
            out.extend_from_slice(b"\x1b[?25l");
        }
        if !caret || drawn.clipped {
            bytes::to_top(&mut out, self.cursor.row);
            self.cursor = Cell::default();
            self.park(&mut out);
        }
        self.repaint = false;
        out
    }

    fn set_rows(&mut self, size: (u16, u16), rows: u16) -> Vec<u8> {
        let before = self.height(size.1);
        self.settings.rows = rows;
        let after = self.height(size.1);
        let mut out = Vec::new();
        // A footer not yet on screen is simply placed at its new height.
        if self.placed.is_none() || before == after {
            return out;
        }
        self.settings.rows = before;
        out.extend_from_slice(BEGIN_SYNCHRONIZED);
        self.settle(&mut out, size);
        self.home(&mut out, size.1);
        self.settings.rows = rows;
        self.below = self.below.map(|below| below.saturating_add(before).saturating_sub(after));
        out.extend_from_slice(b"\x1b[0m");
        bytes::erase(&mut out, before, &self.background);
        self.painted.clear();
        if after > before {
            let grown = after - before;
            let taken = grown.min(self.spare);
            self.spare -= taken;
            csi(&mut out, u32::from(before - 1), 'B');
            out.extend(std::iter::repeat_n(b'\n', usize::from(grown - taken)));
            csi(&mut out, u32::from(after - 1), 'A');
            // The rows scrolled for the taller footer are no longer above it.
            self.pushed = self.pushed.min(usize::from(size.1 - after));
        } else if self.at_bottom {
            // The footer's top moves down. Lines come back from the scrollback to stay against
            // it, or else the freed rows are kept for what is written next.
            let freed = before - after;
            if self.freed_rows == FreedRows::Unscrolled {
                unscroll(&mut out, freed);
            } else {
                self.spare = self.spare.saturating_add(freed).min(size.1 - after);
            }
            csi(&mut out, u32::from(freed), 'B');
        }
        out.push(b'\r');
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        self.repaint = true;
        out
    }

    /// Print `lines` above the footer. The screen scrolls for those the spare rows do not take,
    /// and `images` keeps the footer's pictures in place then.
    fn write_above(
        &mut self,
        size: (u16, u16),
        lines: &[String],
        images: &KittyScrollGuard,
    ) -> Vec<u8> {
        let mut out = BEGIN_SYNCHRONIZED.to_vec();
        self.settle(&mut out, size);
        let height = self.height(size.1);
        let room = usize::from(size.1 - height);
        // A long line wraps: rows are counted as the screen takes them.
        let heights: Vec<usize> =
            lines.iter().map(|line| bytes::screen_rows(line, size.0)).collect();
        if room == 0 || heights.iter().any(|&taken| taken > room) {
            // The footer fills the screen, or one line is taller than the area above: print over
            // the footer and place it again below.
            self.home(&mut out, size.1);
            csi(&mut out, u32::from(self.spare), 'A');
            out.extend_from_slice(b"\x1b[0m");
            out.extend_from_slice(CLEAR_BELOW);
            bytes::print_lines(&mut out, lines, &self.background);
            let bottom = self.at_bottom || !self.settings.anchor_cursor;
            bytes::reserve(&mut out, height, bottom);
            self.at_bottom = bottom;
            self.below = None;
            let written = u16::try_from(heights.iter().sum::<usize>()).unwrap_or(u16::MAX);
            self.spare = self.spare.saturating_sub(written);
            self.painted.clear();
            self.repaint = true;
        } else {
            let inserted = heights.iter().sum::<usize>();
            let scrolls = inserted > usize::from(self.spare);
            if scrolls {
                out.extend_from_slice(&images.before);
            }
            let mut start = 0;
            while start < lines.len() {
                let (mut end, mut count) = (start, 0);
                while end < lines.len() && count + heights[end] <= room {
                    count += heights[end];
                    end += 1;
                }
                self.home(&mut out, size.1);
                bytes::insert_above(
                    &mut out,
                    &lines[start..end],
                    count,
                    height,
                    self.spare,
                    &self.background,
                );
                self.spare = self.spare.saturating_sub(u16::try_from(count).unwrap_or(u16::MAX));
                start = end;
            }
            if scrolls {
                out.extend_from_slice(&images.after);
            }
            self.below = self
                .below
                .map(|below| below.saturating_sub(u16::try_from(inserted).unwrap_or(u16::MAX)));
            self.pushed = self.pushed.saturating_add(inserted);
            self.at_bottom |= self.pushed >= room;
        }
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Swap the `replaced` rows right above the footer for `lines[kept..]`, leaving history alone.
    /// Rows scrolled out of view cannot be reached, so then everything is cleared and all
    /// of `lines` written again. After something else wrote to the terminal the rows above the
    /// footer are not known to be the replaced ones, so they stay as they are.
    fn rewrite_above(
        &mut self,
        size: (u16, u16),
        replaced: &[String],
        lines: &[String],
        kept: usize,
    ) -> Vec<u8> {
        if self.interrupted {
            return Vec::new();
        }
        let (columns, rows) = size;
        let height = self.height(rows);
        let room = usize::from(rows - height);
        let fresh = &lines[kept.min(lines.len())..];
        let count = |lines: &[String]| -> usize {
            lines.iter().map(|line| bytes::screen_rows(line, columns)).sum()
        };
        let erase = count(replaced);
        let moved = self.placed.filter(|&placed| placed != size);
        let foot_gap = self.foot_gap();
        // Screen rows from the footer's top that are its own or blank before it is drawn again.
        let taken = moved
            .map_or(height, |(_, old_rows)| self.reflowed(self.height(old_rows), columns))
            .saturating_add(foot_gap.unwrap_or(0));
        let above = erase + usize::from(self.spare);
        if above + usize::from(taken) > usize::from(rows) || count(fresh) > room {
            let mut out = self.clear_scrollback(size);
            out.extend_from_slice(&self.write_above(size, lines, &KittyScrollGuard::default()));
            return out;
        }
        let mut out = BEGIN_SYNCHRONIZED.to_vec();
        match self.placed {
            Some(_) if moved.is_some() => self.home_after_resize(&mut out, size),
            Some(_) => self.home(&mut out, rows),
            None => self.settle(&mut out, size),
        }
        self.placed = Some(size);
        csi(&mut out, u32::try_from(above).unwrap_or(u32::MAX), 'A');
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(CLEAR_BELOW);
        bytes::print_lines(&mut out, fresh, &self.background);
        let bottom = !self.settings.anchor_cursor;
        // Fewer or shorter rows than before leave blank ones: above a footer that goes back to
        // the foot, under one that stays where the rows end.
        let freed = foot_gap.map(|_| {
            let freed = above + usize::from(taken.saturating_sub(height));
            u16::try_from(freed.saturating_sub(count(fresh))).unwrap_or(u16::MAX)
        });
        let gap = if bottom { freed.unwrap_or(0) } else { 0 };
        self.spare = 0;
        if self.freed_rows == FreedRows::Unscrolled {
            unscroll(&mut out, gap);
        } else {
            self.spare = gap.min(rows - height);
        }
        bytes::reserve(&mut out, height, bottom);
        self.at_bottom = bottom || freed == Some(0);
        self.below = freed.filter(|_| !bottom);
        self.cursor = Cell::default();
        self.painted.clear();
        self.repaint = true;
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    fn clear_scrollback(&mut self, size: (u16, u16)) -> Vec<u8> {
        let mut out = b"\x1b[?2026h\x1b[0m".to_vec();
        out.extend_from_slice(&self.background);
        out.extend_from_slice(b"\x1b[2J\x1b[3J\x1b[H");
        let bottom = !self.settings.anchor_cursor;
        bytes::reserve(&mut out, self.height(size.1), bottom);
        self.placed = Some(size);
        self.pushed = 0;
        self.at_bottom = bottom;
        self.below = None;
        self.cursor = Cell::default();
        self.painted.clear();
        self.spare = 0;
        self.interrupted = false;
        self.repaint = true;
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Leave the terminal below a kept footer, or on the erased rows of a cleared one.
    fn leave(&mut self, size: (u16, u16), clear: bool) -> Vec<u8> {
        let Some(placed) = self.placed else {
            return Vec::new();
        };
        let mut out = b"\x1b[0m".to_vec();
        if placed == size {
            self.home(&mut out, size.1);
        } else {
            self.home_after_resize(&mut out, size);
        }
        // Blank rows kept above the footer would stay between the output and what comes next.
        if self.spare > 0 {
            csi(&mut out, u32::from(self.spare), 'A');
            csi(&mut out, u32::from(self.spare), 'M');
        }
        if clear {
            out.extend_from_slice(CLEAR_BELOW);
        } else {
            csi(&mut out, u32::from(self.height(size.1) - 1), 'B');
            out.extend_from_slice(b"\r\n");
        }
        // Whatever borrows the terminal next draws here, so the footer is placed afresh.
        self.placed = None;
        self.below = None;
        self.spare = 0;
        self.interrupted = true;
        out
    }
}

/// Scroll the screen down by `rows`, filling the top with lines taken back from the scrollback.
fn unscroll(out: &mut Vec<u8>, rows: u16) {
    if rows > 0 {
        out.extend_from_slice(format!("\x1b[{rows}+T").as_bytes());
    }
}

impl NativeTerminal {
    /// Kitty takes lines back out of its scrollback; a multiplexer in between keeps its own.
    fn freed_rows(&self) -> FreedRows {
        let kitty = self.identity.version().is_some_and(|version| version.starts_with("kitty"));
        if kitty && !self.behind_tmux && !self.inside_pane {
            FreedRows::Unscrolled
        } else {
            FreedRows::Kept
        }
    }

    /// The footer, told what the terminal can do as far as it has answered by now.
    fn footer_mut(&mut self) -> Option<&mut SplitFooter> {
        let freed_rows = self.freed_rows();
        let footer = self.split_footer.as_mut()?;
        footer.freed_rows = freed_rows;
        Some(footer)
    }

    pub(crate) fn enable_split_footer(&mut self, settings: SplitFooterSettings) {
        self.split_footer = Some(SplitFooter::new(settings));
    }

    /// The terminal's size now, which can be ahead of the size the app has laid out for.
    fn live_dimensions(&self) -> (u16, u16) {
        let size = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.platform().size(),
            NativeTerminalBackend::Injected { platform, .. } => platform.size(),
        };
        size.ok()
            .filter(|size| size.is_valid())
            .map_or_else(|| self.terminal_dimensions(), |size| (size.columns, size.rows))
    }

    fn terminal_dimensions(&self) -> (u16, u16) {
        let size = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.size(),
            NativeTerminalBackend::Injected { session, .. } => session.size(),
        };
        (size.columns, size.rows)
    }

    /// Rows and zero-based first row of the footer region, or `None` outside split-footer mode.
    pub(crate) fn footer_region(&self) -> Option<(u16, u16)> {
        let footer = self.split_footer.as_ref()?;
        let (_, rows) = self.terminal_dimensions();
        let height = footer.height(rows);
        Some((height, rows - height))
    }

    /// Whether pictures can be placed: they are addressed absolutely, which a footer that starts
    /// under the cursor does not allow, so it is drawn with cells.
    pub(crate) fn places_pictures(&self) -> bool {
        self.split_footer.as_ref().is_none_or(|footer| {
            !footer.settings.anchor_cursor && footer.drawing == FooterDrawing::Pictures
        })
    }

    /// What the frames composed from now on draw the footer with.
    pub(crate) fn draw_footer_with(&mut self, drawing: FooterDrawing) {
        if let Some(footer) = &mut self.split_footer {
            footer.drawing = drawing;
        }
    }

    /// The screen rows above what is being drawn, for pointer reports: zero outside split-footer
    /// mode, `None` while a footer placed under the cursor has not reached a known row.
    pub(crate) fn pointer_row_offset(&self) -> Option<u16> {
        let Some(footer) = &self.split_footer else {
            return Some(0);
        };
        let (_, rows) = self.terminal_dimensions();
        // shortcut: an unknown row drops pointer reports; a cursor position query would locate it.
        footer.at_bottom.then(|| rows - footer.height(rows))
    }

    /// Retire the footer's Kitty placements before an operation that scrolls or clears the
    /// screen under them, so none reaches scrollback or lingers at a stale row. Whatever becomes
    /// of the pictures, the operation goes on: the app hands over what it prints only once.
    pub(super) fn retire_footer_graphics(&mut self, cancel: &AtomicBool) {
        if !self.has_graphics_state() {
            return;
        }
        if let Err(error) = self.replace_footer_graphics(&[], cancel) {
            tracing::debug!(event = "sytui.terminal.images-kept", reason = error.message());
        }
        if let Some(footer) = &mut self.split_footer {
            footer.repaint = true;
        }
    }

    /// Retire the footer's Kitty placements before a frame that puts the footer in a new place,
    /// which scrolls the screen: the terminal moves a placement along, and one whose row is the
    /// same as before would not be sent again.
    pub(crate) fn retire_moved_footer_graphics(&mut self, cancel: &AtomicBool) {
        if self.split_footer_needs_repaint() {
            self.retire_footer_graphics(cancel);
        }
    }

    /// Take every placement off the screen and write `cells` in the same update.
    fn replace_footer_graphics(&mut self, cells: &[u8], cancel: &AtomicBool) -> BindingResult<()> {
        let maximum_output = self.maximum_output()?;
        self.write_graphics_cleanup_frame(cells, maximum_output, maximum_output.max(1), cancel)
            .map(|_| ())
            .map_err(|error| match error {
                super::CommittedFrameError::Output(error)
                | super::CommittedFrameError::Preparation(error) => error,
            })
    }

    /// The frame drawn on the footer, or `None` outside split-footer mode.
    pub(crate) fn split_footer_frame(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        let size = self.terminal_dimensions();
        let live = self.live_dimensions();
        self.footer_mut().map(|footer| {
            if live == size {
                return footer.frame(size, frame);
            }
            // Laid out for a size the terminal no longer has: it would be drawn over rows the
            // terminal has since moved. The frame after the resize draws the footer.
            footer.repaint = true;
            Vec::new()
        })
    }

    /// The cell bytes to write when they differ from `frame`: confined to the footer, or with a
    /// clear that spares the static proof's image. ED 2 frees every image on screen, while
    /// erasing from the home cell down blanks the same cells and keeps them.
    pub(crate) fn frame_cells(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        if self.split_footer.is_some() {
            return self.split_footer_frame(frame);
        }
        if !self.static_probe_image_resident() {
            return None;
        }
        let synchronized =
            usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
        let rest = frame[synchronized..].strip_prefix(CLEAR_SCREEN)?;
        Some([&frame[..synchronized], b"\x1b[H", CLEAR_BELOW, rest].concat())
    }

    /// Whether a footer that is to stay on screen has to be drawn again to be readable there: it
    /// was erased and no frame has drawn it since, or it has pictures, which leave with the app.
    pub(crate) fn kept_footer_needs_redraw(&self, suspending: bool) -> bool {
        !self.released
            && self.split_footer.as_ref().is_some_and(|footer| {
                (footer.repaint || self.has_graphics_state())
                    && footer.placed.is_some()
                    && (suspending || !footer.settings.clear_on_exit)
            })
    }

    /// Draw `frame`, which holds no pictures, on the footer's rows now, ahead of leaving the
    /// terminal.
    pub(crate) fn redraw_split_footer(
        &mut self,
        frame: &[u8],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let bytes = self.split_footer_frame(frame).unwrap_or_default();
        if !self.has_graphics_state() {
            return self.write_split_bytes(bytes, cancel);
        }
        self.graphics.invalidate_cell_cache();
        self.replace_footer_graphics(&bytes, cancel)
    }

    /// Whether the footer rows hold something other than the last frame, so a sparse diff would
    /// patch the wrong cells and the next frame must be a complete one.
    pub(crate) fn split_footer_needs_repaint(&self) -> bool {
        let size = self.terminal_dimensions();
        self.split_footer.as_ref().is_some_and(|footer| {
            footer.repaint || footer.placed.is_some_and(|placed| placed != size)
        })
    }

    /// Forget where the footer was: something else used the terminal.
    pub(crate) fn displace_split_footer(&mut self) {
        if let Some(footer) = &mut self.split_footer {
            footer.interrupted |= footer.placed.is_some();
            footer.placed = None;
            footer.repaint = true;
        }
    }

    fn write_split_bytes(&mut self, bytes: Vec<u8>, cancel: &AtomicBool) -> BindingResult<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        let envelope = KittyFrameEnvelope::new(bytes);
        let maximum_writes = envelope.len().max(1);
        self.write_envelope(&envelope, None, maximum_writes, cancel).map(|_| ())
    }

    fn footer_operation(
        &mut self,
        cancel: &AtomicBool,
        operation: impl FnOnce(&mut SplitFooter, (u16, u16)) -> Vec<u8>,
    ) -> BindingResult<()> {
        let size = self.live_dimensions();
        let footer = self
            .footer_mut()
            .ok_or_else(|| BindingError::invalid_state("native terminal is not a split footer"))?;
        let mut bytes = operation(footer, size);
        if !bytes.is_empty() {
            footer.park(&mut bytes);
        }
        self.write_split_bytes(bytes, cancel)
    }

    /// Change the footer height, clamped to the terminal; the next frame is a complete one.
    pub(crate) fn set_footer_rows(&mut self, rows: u16, cancel: &AtomicBool) -> BindingResult<()> {
        if self.footer_region().is_some_and(|(height, _)| height != rows) {
            self.retire_footer_graphics(cancel);
        }
        self.footer_operation(cancel, |footer, size| footer.set_rows(size, rows))
    }

    pub(crate) fn write_above(
        &mut self,
        rows: &[String],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let size = self.live_dimensions();
        let room = self.footer_region().map_or(0, |(_, offset)| usize::from(offset));
        // Rows that leave no room beside the footer are printed over it. A footer that takes a new
        // place, and a terminal of another size than the images were placed for, show them on
        // other rows.
        let moves = self.split_footer_needs_repaint()
            || size != self.terminal_dimensions()
            || room == 0
            || rows.iter().any(|row| bytes::screen_rows(row, size.0) > room);
        let guard = if moves { None } else { self.footer_scroll_guard() };
        if guard.is_none() {
            self.retire_footer_graphics(cancel);
        }
        let guard = guard.unwrap_or_default();
        self.footer_operation(cancel, |footer, size| footer.write_above(size, rows, &guard))
    }

    /// What keeps the footer's pictures in place, or `None` when they cannot be placed again: they
    /// were drawn before a resize or a change of font size, or the proof has not come back since.
    fn footer_scroll_guard(&self) -> Option<KittyScrollGuard> {
        if !self.has_graphics_state() {
            return Some(KittyScrollGuard::default());
        }
        let evidence = self.trusted_graphics_evidence()?;
        self.graphics.scroll_guard(&evidence.geometry, &evidence.graphics).ok()
    }

    /// Lay the rows above the footer out again after the width changed.
    pub(crate) fn rewrite_above(
        &mut self,
        replaced: &[String],
        rows: &[String],
        kept: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        self.retire_footer_graphics(cancel);
        self.footer_operation(cancel, |footer, size| {
            footer.rewrite_above(size, replaced, rows, kept)
        })
    }

    pub(crate) fn clear_scrollback(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        self.retire_footer_graphics(cancel);
        self.footer_operation(cancel, SplitFooter::clear_scrollback)
    }

    /// Leave the footer as configured, or kept with the cursor below it for a suspension.
    pub(crate) fn write_split_footer_exit(
        &mut self,
        suspending: bool,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let size = self.live_dimensions();
        let Some(footer) = self.footer_mut() else {
            return Ok(());
        };
        let clear = !suspending && footer.settings.clear_on_exit;
        let bytes = footer.leave(size, clear);
        self.write_split_bytes(bytes, cancel)
    }
}
