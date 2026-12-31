//! Split-footer output: the live UI keeps a block of rows on the main screen, and finished content
//! is appended above it into the terminal's native scrollback.
//!
//! Every write here goes through the graphics envelope path, so it is atomic where the terminal
//! supports synchronized output and ordered with frames on the worker.

mod asked;
mod bytes;
mod climb;
mod cut;
mod overlay;
mod place;
mod rewrite;
#[cfg(test)]
pub(crate) mod tests;

use std::collections::VecDeque;
use std::sync::{Arc, atomic::AtomicBool};

use sytui_terminal::{KittyFrameEnvelope, KittyScrollGuard};

use self::asked::SizeCheck;
use self::bytes::{Cell, PaintedRow, csi};
use self::overlay::{Overlay, Overlays};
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
    /// What the terminal has not taken of a write that was cut short, and its size then.
    rest: Option<((u16, u16), Vec<u8>)>,
    /// Whether that cannot go out any more, which leaves the footer at an unknown row.
    lost: bool,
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
    /// Rows the cursor is above that cell, on a printed line maybe.
    cursor_above: u16,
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
    /// Rows of the footer, at least, that a shorter screen moved into the scrollback, right above the
    /// spare rows. A taller one shows them again. Kitty gives them back at once.
    stale: u16,
    /// The width of the narrowest Kitty screen since the lines were last written again, and the rows it
    /// had for them (see `note_joined_lines`).
    joined: Option<(u16, u16)>,
    reflow: Reflow,
    above: Above,
    drawing: FooterDrawing,
    overlays: Overlays,
    /// The rows the footer had before the screen became too short for them, while it fills that.
    cut: u16,
    /// Set while the alternate screen is shown.
    overlay: Option<Overlay>,
    /// The last printed lines, where they may be shown there. Shared, because every write keeps a
    /// copy of the footer to go back to.
    recent: Arc<VecDeque<String>>,
    check: SizeCheck,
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
        if frame.is_empty() && !self.repaint && self.stands(size) {
            // Nothing has changed. Going over the footer all the same would cost a question in tmux.
            return Vec::new();
        }
        let synchronized =
            usize::from(frame.starts_with(BEGIN_SYNCHRONIZED)) * BEGIN_SYNCHRONIZED.len();
        let complete = frame[synchronized..].strip_prefix(CLEAR_SCREEN);
        if let Some(rest) = complete {
            self.background = bytes::canvas(rest).to_vec();
        }
        let mut out = Vec::with_capacity(frame.len() + 64);
        self.settle(&mut out, size);
        let height = self.height(size.1);
        let feeds = self.feeds_down(size.1);
        if complete.is_some() && feeds {
            // The frame itself brings back rows the screen has dropped.
            bytes::to_top(&mut out, self.cursor.row);
            self.cursor = Cell::default();
        } else {
            self.home(&mut out, size.1);
        }
        self.painted.resize_with(usize::from(height), PaintedRow::default);
        let body = match complete {
            Some(rest) => {
                out.extend_from_slice(&frame[..synchronized]);
                self.erase_for_frame(&mut out, height);
                self.check.note_new_rows();
                self.inserted = 0;
                rest
            }
            None => frame,
        };
        out.extend_from_slice(NO_AUTOWRAP);
        let drawn = bytes::relative(&mut out, body, &mut self.painted, feeds);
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
            if feeds {
                drawn.pass_foot(&mut out, height - 1);
            }
            self.hold_last_row(&mut out, size.1);
            self.hold_cursor_row(&mut out);
            if !feeds {
                self.hold_foot(&mut out, size.1);
            }
        } else {
            // A frame that does not touch the caret, such as an empty one, leaves it where it is.
            self.caret = self.caret.filter(|_| caret.is_none() && complete.is_none());
            if feeds {
                self.park_from(&mut out, height, true);
            } else {
                bytes::to_top(&mut out, self.cursor.row);
                self.cursor = Cell::default();
                self.park(&mut out, false);
            }
        }
        out
    }

    fn set_rows(&mut self, size: (u16, u16), rows: u16) -> Vec<u8> {
        let mut out = Vec::new();
        if self.overlays_at(size, rows) {
            self.show_overlay(&mut out, size, rows);
            return out;
        }
        self.hide_overlay(&mut out);
        out.extend_from_slice(&self.set_rows_on_main(size, rows));
        out
    }

    fn set_rows_on_main(&mut self, size: (u16, u16), rows: u16) -> Vec<u8> {
        let previous = std::mem::replace(&mut self.settings.rows, rows);
        self.cut = if rows >= size.1 { self.cut.max(previous) } else { 0 };
        let (before, after) = (previous.min(size.1).max(1), self.height(size.1));
        let mut out = Vec::new();
        // A footer not yet on screen is simply placed at its new height. One the terminal moved is
        // looked for by the height it had.
        if self.placed.is_none() || (before == after && (self.stands(size) || previous == rows)) {
            return out;
        }
        self.settings.rows = previous;
        if self.reflow == Reflow::Tmux {
            self.check.note_new_height();
        }
        out.extend_from_slice(BEGIN_SYNCHRONIZED);
        self.settle(&mut out, size);
        self.home(&mut out, size.1);
        self.settings.rows = rows;
        self.below = self.below.map(|below| below.saturating_add(before).saturating_sub(after));
        if !self.at_bottom {
            self.slack = self.slack.saturating_add(before).saturating_sub(after);
        }
        out.extend_from_slice(b"\x1b[0m");
        self.erase(&mut out, before);
        self.check.note_new_rows();
        self.painted.clear();
        if self.reflow == Reflow::Tmux {
            // Marked from the foot, the last row costs no line feeds: on a pane that is shorter than it
            // has told they would push blank rows into the scrollback, under the footer's own.
            let foot = if after > before || self.at_bottom { before } else { after };
            csi(&mut out, u32::from(foot - 1), 'B');
            if after > before {
                let grown = after - before;
                let taken = grown.min(self.spare);
                self.spare -= taken;
                out.extend(std::iter::repeat_n(b'\n', usize::from(grown - taken)));
                self.pushed = self.pushed.min(usize::from(size.1 - after));
            } else if self.at_bottom {
                self.spare = self.spare.saturating_add(before - after).min(size.1 - after);
            }
            self.painted.resize_with(usize::from(after), PaintedRow::default);
            self.mark_row(&mut out, after - 1);
            csi(&mut out, u32::from(after - 1), 'A');
        } else if after > before {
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
                give_back(&mut out, freed, after);
            } else {
                self.spare = self.spare.saturating_add(freed).min(size.1 - after);
                csi(&mut out, u32::from(freed), 'B');
            }
        }
        out.push(b'\r');
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        self.repaint = true;
        out
    }

    /// Print `lines` above the footer, on the main screen.
    fn write_above(
        &mut self,
        size: (u16, u16),
        lines: &[String],
        images: &KittyScrollGuard,
    ) -> Vec<u8> {
        self.keep_lines(lines);
        self.on_main_screen(size, |footer| footer.print_above(size, lines, images))
    }

    /// Print `lines` above the footer. The screen scrolls for those the spare rows do not take,
    /// and `images` keeps the footer's pictures in place then.
    fn print_above(
        &mut self,
        size: (u16, u16),
        lines: &[String],
        images: &KittyScrollGuard,
    ) -> Vec<u8> {
        let mut out = BEGIN_SYNCHRONIZED.to_vec();
        self.settle(&mut out, size);
        // The lines go between those rows and the footer.
        self.pass_blank_rows();
        if std::mem::take(&mut self.stale) > 0 {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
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
            self.clear_below(&mut out);
            bytes::print_lines(&mut out, lines, &self.background, false);
            let bottom = self.at_bottom || !self.settings.anchor_cursor;
            self.make_rows(&mut out, height, bottom);
            self.check.note_new_rows();
            self.at_bottom = bottom;
            self.below = None;
            self.slack = 0;
            let written = u16::try_from(heights.iter().sum::<usize>()).unwrap_or(u16::MAX);
            self.spare = self.spare.saturating_sub(written);
            self.painted.clear();
            self.repaint = true;
        } else {
            self.check.note_print();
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
                self.foot(&mut out, height);
                self.insert_above(&mut out, &lines[start..end], count, height);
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

    /// Leave the terminal below a kept footer, or on the erased rows of a cleared one.
    fn leave(&mut self, size: (u16, u16), clear: bool) -> Vec<u8> {
        let mut out = Vec::new();
        let shown_rows = self.hide_overlay(&mut out);
        let settings = self.settings;
        // The app goes on with the height it asked for, should it come back.
        let after = SplitFooterSettings { rows: shown_rows.unwrap_or(settings.rows), ..settings };
        let Some(placed) = self.placed else {
            self.settings = after;
            if std::mem::take(&mut self.lost) {
                self.leave_lost_overlay(&mut out);
                out.extend_from_slice(&cut::leave_lost());
            }
            return out;
        };
        out.extend_from_slice(b"\x1b[0m");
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
            self.clear_below(&mut out);
        } else {
            // A row the terminal wrapped goes on below: what is written over that would be part of it.
            csi(&mut out, u32::from(taken - 1), 'B');
            out.extend_from_slice(b"\r\n");
            if !self.stands(size) && self.follows() {
                // It can have more rows than are known for certain.
                self.clear_below(&mut out);
            }
        }
        self.check.drop_questions();
        // Whatever borrows the terminal next draws here, so the footer is placed afresh.
        self.settings = after;
        self.placed = None;
        self.since = Since::only(size);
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

/// Have `rows` lines from the scrollback take rows at the top of a footer of `rows` and `height` more that
/// is erased, and go down to the first of those left. The cursor is on the first of all. One wrapped to
/// more rows than the screen has of it by now would push lines off the foot: those go up first.
fn give_back(out: &mut Vec<u8>, rows: u16, height: u16) {
    if rows > 0 {
        bytes::reserve(out, rows + height, false);
        unscroll(out, rows);
        csi(out, u32::from(rows), 'B');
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
        // tmux would keep the footer's pictures on the main screen.
        let overlays = reflow == Reflow::Tmux
            && self.identity.has_alternate_screen()
            && !self.renders_kitty_graphics();
        let footer = self.split_footer.as_mut()?;
        footer.reflow = reflow;
        footer.overlays.follow(overlays);
        Some(footer)
    }

    /// The terminal changed to the size the session has now.
    pub(super) fn note_split_footer_resize(&mut self) {
        let size = self.terminal_dimensions();
        let now = self.runtime_now_ms();
        if let Some(footer) = &mut self.split_footer {
            footer.doubt_rows(size, true, now);
            footer.resized(size);
            footer.check.note_resize();
        }
    }

    pub(crate) fn enable_split_footer(&mut self, settings: SplitFooterSettings) {
        self.split_footer = Some(SplitFooter::new(settings));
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
        let (told, now) = (self.told_dimensions(), self.runtime_now_ms());
        self.footer_mut().map(|footer| {
            if live == size && !footer.check.waits() {
                let rest = footer.take_rest(size);
                footer.check.pay_frame();
                let asked = footer.asks();
                // The rest of a write that was cut short puts the cursor in its place itself.
                let mut start =
                    if rest.is_empty() { footer.back_to_caret(now) } else { Vec::new() };
                let bytes = footer.frame(size, frame);
                if bytes.is_empty() {
                    start.clear();
                }
                let bytes = cut::joined(rest, cut::joined(start, bytes));
                let asks = asked || footer.asks();
                let mut bytes = footer.checked(bytes, asks, told, now);
                footer.probe(&mut bytes, size.1, told, now);
                return footer.at_once(bytes);
            }
            footer.check.owe_frame();
            // Laid out for a size the terminal no longer has: it would be drawn over rows the
            // terminal has since moved. The frame after the resize draws the footer.
            footer.repaint = true;
            Vec::new()
        })
    }

    /// As `split_footer_frame`, for a footer that is to stay on the terminal.
    fn last_footer_frame(&mut self, frame: &[u8]) -> Vec<u8> {
        let size = self.live_dimensions();
        let Some(footer) = self.footer_mut() else { return Vec::new() };
        // Nobody is there any more to take the answers in.
        footer.check.drop_questions();
        let lead = footer.take_rest(size);
        let lead = cut::joined(lead, footer.end_overlay(size));
        cut::joined(lead, self.split_footer_frame(frame).unwrap_or_default())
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
                (self.split_footer_needs_repaint()
                    || self.has_graphics_state()
                    || footer.overlay.is_some())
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
        self.end_footer_rest(|terminal| {
            terminal.follow_footer_write(|terminal| {
                let bytes = terminal.last_footer_frame(frame);
                if !terminal.has_graphics_state() {
                    return terminal.write_split_bytes(bytes, cancel);
                }
                terminal.graphics.invalidate_cell_cache();
                terminal.replace_footer_graphics(&bytes, cancel)
            })
        })
    }

    /// Write a frame, which may be the footer's; see `follow_footer_write`.
    pub(crate) fn write_footer_frame<T>(
        &mut self,
        write: impl FnOnce(&mut Self) -> Result<T, super::CommittedFrameError>,
    ) -> Result<T, super::CommittedFrameError> {
        self.follow_footer_write(write)
    }

    /// Whether the footer rows hold something other than the last frame, so a sparse diff would
    /// patch the wrong cells and the next frame must be a complete one.
    pub(crate) fn split_footer_needs_repaint(&self) -> bool {
        let size = self.terminal_dimensions();
        self.split_footer.as_ref().is_some_and(|footer| {
            footer.repaint || (footer.placed.is_some() && !footer.stands(size))
        })
    }

    /// Whether the footer's rows may stand elsewhere than the app knows: single cells would change a row
    /// that has moved, and leave text there that the app never showed. tmux tells of a change late, and
    /// a pane with no room for the footer moves its rows up with each write. `WezTerm` moves a cursor in
    /// the first column up a row at each new width, and wraps the rows of the footer.
    pub(crate) fn footer_rows_may_have_moved(&self) -> bool {
        self.split_footer
            .as_ref()
            .is_some_and(|footer| matches!(footer.reflow, Reflow::Tmux | Reflow::WezTerm))
    }

    fn write_split_bytes(&mut self, bytes: Vec<u8>, cancel: &AtomicBool) -> BindingResult<()> {
        if bytes.is_empty() {
            return Ok(());
        }
        let bytes = match &self.split_footer {
            Some(footer) => footer.at_once(bytes),
            None => bytes,
        };
        // Before the write: a terminal that does not take it to the end may show the other screen.
        self.note_changes();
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
        let (told, now) = (self.told_dimensions(), self.runtime_now_ms());
        let known = self.terminal_dimensions();
        self.follow_footer_write(|terminal| {
            let footer = terminal.footer_mut().ok_or_else(|| {
                BindingError::invalid_state("native terminal is not a split footer")
            })?;
            // It can be ahead of the session, which has yet to hear of the size.
            footer.doubt_rows(size, false, now);
            footer.check.note_size(size, known);
            let rest = footer.take_rest(size);
            let asked = footer.asks();
            let start = if rest.is_empty() { footer.back_to_caret(now) } else { Vec::new() };
            let mut bytes = operation(footer, size);
            let asks = asked || footer.asks();
            if !bytes.is_empty() {
                footer.park(&mut bytes, !asks);
                bytes = cut::joined(start, bytes);
            }
            let bytes = footer.checked(cut::joined(rest, bytes), asks, told, now);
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
            footer.on_main_screen(size, |footer| footer.rewrite_above(size, replaced, rows, kept))
        })
    }

    pub(crate) fn clear_scrollback(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        self.retire_footer_graphics(cancel);
        self.footer_operation(cancel, |footer, size| {
            footer.on_main_screen(size, |footer| footer.clear_scrollback(size))
        })
    }

    /// Clear the screen and the scrollback and print `rows` there, all or nothing.
    pub(crate) fn replace_scrollback(
        &mut self,
        rows: &[String],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        self.retire_footer_graphics(cancel);
        self.footer_operation(cancel, |footer, size| {
            footer.on_main_screen(size, |footer| footer.replace_scrollback(size, rows))
        })
    }

    /// Leave the footer as configured, or kept with the cursor below it for a suspension.
    pub(crate) fn write_split_footer_exit(
        &mut self,
        suspending: bool,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let size = self.live_dimensions();
        self.follow_footer_write(|terminal| {
            let Some(footer) = terminal.footer_mut() else {
                return Ok(());
            };
            let clear = !suspending && footer.settings.clear_on_exit;
            let rest = footer.take_rest(size);
            let bytes = cut::joined(rest, footer.leave(size, clear));
            terminal.write_split_bytes(bytes, cancel)
        })
    }
}
