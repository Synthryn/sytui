//! Split-footer output: the live UI keeps a block of rows on the main screen, and finished content
//! is appended above it into the terminal's native scrollback.
//!
//! Every write here goes through the graphics envelope path, so it is atomic where the terminal
//! supports synchronized output and ordered with frames on the worker.

mod bytes;
mod place;
#[cfg(test)]
pub(crate) mod tests;

use std::sync::atomic::AtomicBool;

use sytui_terminal::{KittyFrameEnvelope, KittyScrollGuard, TerminalPlatform};

use self::bytes::{Cell, PaintedRow, csi};
use self::place::{Reflow, Since};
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

/// What the footer is drawn with where the terminal shows pictures.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum FooterDrawing {
    #[default]
    Pictures,
    /// For the shell, where the footer's pictures do not stay.
    CellsOnly,
}

/// What is above the footer and its spare rows.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
enum Above {
    /// The last lines the app wrote.
    #[default]
    Lines,
    /// Those lines, after blank rows nobody counted.
    LinesFurtherUp,
    /// It may be something else: another program wrote to the terminal, or a resize may have left
    /// rows there.
    Unknown,
}

/// The footer's state on the worker.
#[derive(Clone, Debug, Default)]
pub(crate) struct SplitFooter {
    settings: SplitFooterSettings,
    /// Terminal columns and rows of the last operation; `None` until the footer is on screen.
    placed: Option<(u16, u16)>,
    /// Whether a write that was cut short left it at an unknown row, for an exit without a further
    /// frame.
    cut: bool,
    /// The sizes the terminal had since.
    since: Since,
    /// Whether the footer's top row is known to be `terminal rows - footer rows`.
    at_bottom: bool,
    /// Blank rows under a footer that was at the foot until the terminal rewrapped it, for the
    /// rows laid out again after the frame at the new width.
    below: Option<u16>,
    /// As `below`, where it is not known: how many there can be. The lines above the footer are that
    /// much closer to the top of the screen, and may have left it.
    slack: u16,
    /// Rows written above since the footer was placed under the cursor; once they cover the area
    /// above it, the footer is at the foot.
    pushed: usize,
    /// The footer cell the terminal cursor rests on.
    cursor: Cell,
    /// Where the last frame has its caret, drawn by the terminal or as a picture.
    caret: Option<Cell>,
    background: Vec<u8>,
    repaint: bool,
    /// What is written on each footer row, which says how many rows the terminal's rewrap makes
    /// of it.
    painted: Vec<PaintedRow>,
    /// The most rows above the footer that a print since the last complete frame went over.
    inserted: usize,
    /// Blank rows between the last written line and the footer: what a shorter footer freed on a
    /// terminal that cannot take lines back out of its scrollback. Written lines and a taller
    /// footer take them first.
    spare: u16,
    reflow: Reflow,
    above: Above,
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

    /// The frame drawn on the footer's rows. A complete frame opens by clearing the screen; on the
    /// footer that clear covers its rows only, so the rows above keep what was written there.
    fn frame(&mut self, size: (u16, u16), frame: &[u8]) -> Vec<u8> {
        let synchronized =
            usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
        let complete = frame[synchronized..].strip_prefix(CLEAR_SCREEN);
        if let Some(rest) = complete {
            self.background = bytes::canvas(rest).to_vec();
        }
        let mut out = Vec::with_capacity(frame.len() + 64);
        self.settle(&mut out, size);
        self.home(&mut out, size.1);
        let height = self.height(size.1);
        self.painted.resize_with(usize::from(height), PaintedRow::default);
        let body = match complete {
            Some(rest) => {
                out.extend_from_slice(&frame[..synchronized]);
                bytes::erase(&mut out, height, &self.background);
                self.painted.iter_mut().for_each(PaintedRow::clear);
                self.inserted = 0;
                rest
            }
            None => frame,
        };
        out.extend_from_slice(NO_AUTOWRAP);
        let drawn = bytes::relative(&mut out, body, &mut self.painted);
        self.cursor = drawn.cursor;
        for row in &mut self.painted {
            row.cut(size.0);
        }
        out.extend_from_slice(AUTOWRAP);
        out.extend_from_slice(b"\x1b[0m");
        let caret = bytes::rests_on_caret(frame);
        if caret == Some(true) && drawn.clipped {
            // Its cell is below the footer; the frame that follows the resize shows it.
            out.extend_from_slice(b"\x1b[?25l");
        }
        self.repaint = false;
        if caret == Some(true) && !drawn.clipped {
            self.caret = Some(self.cursor);
            self.hold_last_row(&mut out, size.1);
        } else {
            // A frame that does not touch the caret, such as an empty one, leaves it where it is.
            self.caret = self.caret.filter(|_| caret.is_none() && complete.is_none());
            bytes::to_top(&mut out, self.cursor.row);
            self.cursor = Cell::default();
            self.park(&mut out);
        }
        out
    }

    fn set_rows(&mut self, size: (u16, u16), rows: u16) -> Vec<u8> {
        let previous = std::mem::replace(&mut self.settings.rows, rows);
        let (before, after) = (previous.min(size.1).max(1), self.height(size.1));
        let mut out = Vec::new();
        // A footer not yet on screen is simply placed at its new height. One the terminal moved is
        // looked for by the height it had.
        if self.placed.is_none() || (before == after && (self.stands(size) || previous == rows)) {
            return out;
        }
        self.settings.rows = previous;
        out.extend_from_slice(BEGIN_SYNCHRONIZED);
        self.settle(&mut out, size);
        self.home(&mut out, size.1);
        self.settings.rows = rows;
        self.below = self.below.map(|below| below.saturating_add(before).saturating_sub(after));
        if !self.at_bottom {
            self.slack = self.slack.saturating_add(before).saturating_sub(after);
        }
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
            if self.reflow == Reflow::Kitty {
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
        // Nobody knows how many rows such a line has at another width.
        if self.reflow == Reflow::Unknown && heights.iter().any(|&taken| taken > 1) {
            self.above = Above::Unknown;
        }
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
            self.slack = 0;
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
                self.inserted = self.inserted.max(count).max(usize::from(self.spare));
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
            let rows = u16::try_from(inserted).unwrap_or(u16::MAX);
            self.below = self.below.map(|below| below.saturating_sub(rows));
            self.slack = self.slack.saturating_sub(rows);
            self.pushed = self.pushed.saturating_add(inserted);
            self.at_bottom |= self.pushed >= room;
        }
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Swap the `replaced` rows right above the footer for `lines[kept..]`, leaving history alone.
    /// Rows scrolled out of view cannot be reached, so then everything is cleared and all
    /// of `lines` written again. Where the rows above the footer are not known to be the replaced
    /// ones, or not how many they are now, they stay as they are.
    fn rewrite_above(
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
        csi(&mut out, u32::try_from(above).unwrap_or(u32::MAX), 'A');
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(CLEAR_BELOW);
        bytes::print_lines(&mut out, fresh, &self.background);
        let bottom = !self.settings.anchor_cursor;
        if bottom && foot_gap.is_none() && blank > 0 {
            self.above = Above::LinesFurtherUp;
        }
        // Fewer or shorter rows than before leave blank ones: above a footer that goes back to
        // the foot, under one that stays where the rows end.
        let freed = foot_gap.map(|_| blank);
        let gap = if bottom { freed.unwrap_or(0) } else { 0 };
        self.spare = 0;
        if self.reflow == Reflow::Kitty {
            unscroll(&mut out, gap);
        } else {
            self.spare = gap.min(rows - height);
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

    fn clear_scrollback(&mut self, size: (u16, u16)) -> Vec<u8> {
        let mut out = b"\x1b[?2026h\x1b[0m".to_vec();
        out.extend_from_slice(&self.background);
        out.extend_from_slice(b"\x1b[2J\x1b[3J\x1b[H");
        let bottom = !self.settings.anchor_cursor;
        bytes::reserve(&mut out, self.height(size.1), bottom);
        self.place(size);
        self.pushed = 0;
        self.at_bottom = bottom;
        self.below = None;
        self.slack = 0;
        self.cursor = Cell::default();
        self.painted.clear();
        self.spare = 0;
        self.above = Above::Lines;
        self.repaint = true;
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Clear the screen and the scrollback, and print `lines` there.
    fn replace_scrollback(&mut self, size: (u16, u16), lines: &[String]) -> Vec<u8> {
        let mut out = self.clear_scrollback(size);
        out.extend_from_slice(&self.write_above(size, lines, &KittyScrollGuard::default()));
        out
    }

    /// Leave the terminal below a kept footer, or on the erased rows of a cleared one.
    fn leave(&mut self, size: (u16, u16), clear: bool) -> Vec<u8> {
        let Some(placed) = self.placed else {
            return if std::mem::take(&mut self.cut) {
                self.leave_cut(size, clear)
            } else {
                Vec::new()
            };
        };
        let mut out = b"\x1b[0m".to_vec();
        if !self.stands(size) {
            self.resized(size);
        }
        let taken = self.reflowed(self.height(placed.1), size.0);
        if self.stands(size) {
            self.home(&mut out, size.1);
        } else {
            self.home_after_resize(&mut out, size);
        }
        // Blank rows kept above the footer would stay between the output and what comes next. A
        // screen that got shorter has fewer of them.
        let spare = self.spare.min(size.1.saturating_sub(taken));
        csi(&mut out, u32::from(spare), 'A');
        csi(&mut out, u32::from(spare), 'M');
        if clear {
            out.extend_from_slice(CLEAR_BELOW);
        } else {
            // A row the terminal wrapped goes on below: what is written over that would be part of it.
            csi(&mut out, u32::from(taken - 1), 'B');
            out.extend_from_slice(b"\r\n");
        }
        // Whatever borrows the terminal next draws here, so the footer is placed afresh.
        self.placed = None;
        self.below = None;
        self.spare = 0;
        self.above = Above::Unknown;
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
    /// What a resize does to the footer. In a pane that is the multiplexer's doing, whatever the
    /// terminal around it says. tmux gives its own name; a window opened from one of its shells has
    /// inherited `TMUX` and is not in it.
    fn reflow(&self) -> Reflow {
        if self.inside_pane {
            Reflow::Unknown
        } else {
            self.identity.version().map_or(Reflow::Unknown, Reflow::of)
        }
    }

    /// The footer, told what the terminal can do as far as it has answered by now.
    fn footer_mut(&mut self) -> Option<&mut SplitFooter> {
        let reflow = self.reflow();
        let footer = self.split_footer.as_mut()?;
        footer.reflow = reflow;
        Some(footer)
    }

    /// The terminal changed to the size the session has now.
    pub(super) fn note_split_footer_resize(&mut self) {
        let size = self.terminal_dimensions();
        if let Some(footer) = &mut self.split_footer {
            footer.resized(size);
        }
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
    /// was erased or moved and no frame has drawn it since, or it has pictures, which leave with the
    /// app.
    pub(crate) fn kept_footer_needs_redraw(&self, suspending: bool) -> bool {
        !self.released
            && self.split_footer.as_ref().is_some_and(|footer| {
                (self.split_footer_needs_repaint() || self.has_graphics_state())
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
        self.follow_footer_write(BindingError::is_output_cut, |terminal| {
            let bytes = terminal.split_footer_frame(frame).unwrap_or_default();
            if !terminal.has_graphics_state() {
                return terminal.write_split_bytes(bytes, cancel);
            }
            terminal.graphics.invalidate_cell_cache();
            terminal.replace_footer_graphics(&bytes, cancel)
        })
    }

    /// Write a frame, which may be the footer's; see [`Self::follow_footer_write`].
    pub(crate) fn write_footer_frame<T>(
        &mut self,
        write: impl FnOnce(&mut Self) -> Result<T, super::CommittedFrameError>,
    ) -> Result<T, super::CommittedFrameError> {
        let cut = |error: &super::CommittedFrameError| matches!(error, super::CommittedFrameError::Output(error) if error.is_output_cut());
        self.follow_footer_write(cut, write)
    }

    /// Run `write`, which lays out bytes for the footer and sends them. When the terminal took none
    /// of them, the footer is still where it was; when it took some, nobody knows where it is, and
    /// the next frame places it again.
    fn follow_footer_write<T, E>(
        &mut self,
        cut: impl FnOnce(&E) -> bool,
        write: impl FnOnce(&mut Self) -> Result<T, E>,
    ) -> Result<T, E> {
        let before = self.split_footer.clone();
        let written = write(self);
        if let Err(error) = &written {
            self.split_footer = before;
            if cut(error) {
                let placed =
                    self.split_footer.as_ref().is_some_and(|footer| footer.placed.is_some());
                self.displace_split_footer();
                if let Some(footer) = &mut self.split_footer {
                    footer.cut |= placed;
                }
            }
        }
        written
    }

    /// Whether the footer rows hold something other than the last frame, so a sparse diff would
    /// patch the wrong cells and the next frame must be a complete one.
    pub(crate) fn split_footer_needs_repaint(&self) -> bool {
        let size = self.terminal_dimensions();
        self.split_footer.as_ref().is_some_and(|footer| {
            footer.repaint || (footer.placed.is_some() && !footer.stands(size))
        })
    }

    /// Forget where the footer was: something else used the terminal.
    pub(crate) fn displace_split_footer(&mut self) {
        if let Some(footer) = &mut self.split_footer {
            if footer.placed.is_some() {
                footer.above = Above::Unknown;
            }
            footer.placed = None;
            footer.cut = false;
            footer.repaint = true;
        }
    }

    fn write_split_bytes(&mut self, bytes: Vec<u8>, cancel: &AtomicBool) -> BindingResult<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        // Colours and moves can make many times their length of short rows.
        self.write_whole_envelope(&KittyFrameEnvelope::new(bytes), cancel).map(|_| ())
    }

    /// One operation is one write: the terminal takes it, or refuses it and can be asked again. An
    /// operation cut short cannot be repeated without printing rows twice, so it ends the session.
    fn footer_operation(
        &mut self,
        cancel: &AtomicBool,
        operation: impl FnOnce(&mut SplitFooter, (u16, u16)) -> Vec<u8>,
    ) -> BindingResult<()> {
        let size = self.live_dimensions();
        self.follow_footer_write(BindingError::is_output_cut, |terminal| {
            let footer = terminal.footer_mut().ok_or_else(|| {
                BindingError::invalid_state("native terminal is not a split footer")
            })?;
            let mut bytes = operation(footer, size);
            if !bytes.is_empty() {
                footer.park(&mut bytes);
            }
            terminal.write_split_bytes(bytes, cancel)
        })
        .map_err(|error| {
            if error.is_output_cut() { BindingError::output_fenced(error.message()) } else { error }
        })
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

    /// Clear the screen and the scrollback and print `rows` there, all or nothing.
    pub(crate) fn replace_scrollback(
        &mut self,
        rows: &[String],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        self.retire_footer_graphics(cancel);
        self.footer_operation(cancel, |footer, size| footer.replace_scrollback(size, rows))
    }

    /// Leave the footer as configured, or kept with the cursor below it for a suspension.
    pub(crate) fn write_split_footer_exit(
        &mut self,
        suspending: bool,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let size = self.live_dimensions();
        self.follow_footer_write(BindingError::is_output_cut, |terminal| {
            let Some(footer) = terminal.footer_mut() else {
                return Ok(());
            };
            let clear = !suspending && footer.settings.clear_on_exit;
            let bytes = footer.leave(size, clear);
            terminal.write_split_bytes(bytes, cancel)
        })
    }
}
