//! Split-footer output: the live UI keeps a block of rows on the main screen, and finished content
//! is appended above it into the terminal's native scrollback.
//!
//! Every write here goes through the graphics envelope path, so it is atomic where the terminal
//! supports synchronized output and ordered with frames on the worker.

mod bytes;
#[cfg(test)]
mod tests;

use std::sync::atomic::AtomicBool;

use sytui_terminal::KittyFrameEnvelope;

use self::bytes::{Cell, csi};
use super::{NativeTerminal, NativeTerminalBackend};
use crate::{BindingError, BindingResult};

const BEGIN_SYNCHRONIZED: &[u8] = b"\x1b[?2026h";
const END_SYNCHRONIZED: &[u8] = b"\x1b[?2026l";
const CLEAR_SCREEN: &[u8] = b"\x1b[2J";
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

/// The footer's state on the worker.
#[derive(Clone, Debug, Default)]
pub(crate) struct SplitFooter {
    settings: SplitFooterSettings,
    /// Terminal columns and rows of the last operation; `None` until the footer is on screen.
    placed: Option<(u16, u16)>,
    /// Whether the footer's top row is known to be `terminal rows - footer rows`.
    at_bottom: bool,
    /// Rows written above since the footer was placed under the cursor; once they cover the area
    /// above it, the footer is at the foot.
    pushed: usize,
    /// The footer cell the terminal cursor rests on.
    cursor: Cell,
    background: Vec<u8>,
    repaint: bool,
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

    /// Move to the top of a footer the terminal reflowed to `columns`.
    fn home_after_resize(&mut self, out: &mut Vec<u8>, old: u16, columns: u16) {
        let columns = columns.max(1);
        let wraps = old.div_ceil(columns).max(1);
        let row =
            self.cursor.row.saturating_mul(wraps).saturating_add(self.cursor.column / columns);
        bytes::to_top(out, row);
        self.cursor = Cell::default();
        self.at_bottom = false;
        self.pushed = 0;
    }

    /// Put the footer on screen, or take up its new position after the terminal changed size.
    fn settle(&mut self, out: &mut Vec<u8>, size: (u16, u16)) {
        let (columns, rows) = size;
        let height = self.height(rows);
        match self.placed {
            Some(placed) if placed == size => return,
            Some((old_columns, _)) => {
                self.home_after_resize(out, old_columns, columns);
                out.extend_from_slice(b"\x1b[0m");
                out.extend_from_slice(CLEAR_BELOW);
                let bottom = !self.settings.anchor_cursor && !self.settings.rebuilds;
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
                self.repaint = true;
            }
        }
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
        self.cursor = match complete {
            Some(rest) => {
                out.extend_from_slice(&frame[..synchronized]);
                bytes::erase(&mut out, self.height(size.1), &self.background);
                bytes::relative(&mut out, rest)
            }
            None => bytes::relative(&mut out, frame),
        };
        out.extend_from_slice(b"\x1b[0m");
        if !bytes::shows_caret(frame) {
            bytes::to_top(&mut out, self.cursor.row);
            self.cursor = Cell::default();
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
        out.extend_from_slice(b"\x1b[0m");
        bytes::erase(&mut out, before, &self.background);
        if after > before {
            csi(&mut out, u32::from(before - 1), 'B');
            out.extend(std::iter::repeat_n(b'\n', usize::from(after - before)));
            csi(&mut out, u32::from(after - 1), 'A');
        } else if self.at_bottom {
            // Lines inserted at the top push the erased rows off the foot of the screen, so the
            // content above stays against the footer.
            csi(&mut out, u32::from(size.1), 'A');
            csi(&mut out, u32::from(before - after), 'L');
            bytes::reserve(&mut out, 1, false);
            csi(&mut out, u32::from(size.1), 'B');
            csi(&mut out, u32::from(after - 1), 'A');
        }
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        self.repaint = true;
        out
    }

    fn write_above(&mut self, size: (u16, u16), lines: &[String]) -> Vec<u8> {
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
            out.extend_from_slice(b"\x1b[0m");
            out.extend_from_slice(CLEAR_BELOW);
            bytes::print_lines(&mut out, lines, &self.background);
            bytes::reserve(&mut out, height, !self.settings.anchor_cursor);
            self.repaint = true;
        } else {
            let mut start = 0;
            while start < lines.len() {
                let (mut end, mut count) = (start, 0);
                while end < lines.len() && count + heights[end] <= room {
                    count += heights[end];
                    end += 1;
                }
                self.home(&mut out, size.1);
                bytes::insert_above(&mut out, &lines[start..end], count, height, &self.background);
                start = end;
            }
            self.pushed = self.pushed.saturating_add(heights.iter().sum::<usize>());
            self.at_bottom |= self.pushed >= room;
        }
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Swap the `replaced` rows right above the footer for `lines[kept..]`, leaving history alone.
    /// Rows the terminal no longer shows cannot be reached, so then everything is cleared and all
    /// of `lines` written again.
    fn rewrite_above(
        &mut self,
        size: (u16, u16),
        replaced: &[String],
        lines: &[String],
        kept: usize,
    ) -> Vec<u8> {
        let (columns, rows) = size;
        let room = usize::from(rows - self.height(rows));
        let fresh = &lines[kept.min(lines.len())..];
        let count = |lines: &[String]| -> usize {
            lines.iter().map(|line| bytes::screen_rows(line, columns)).sum()
        };
        let erase = count(replaced);
        if erase > room || count(fresh) > room {
            let mut out = self.clear_scrollback(size);
            out.extend_from_slice(&self.write_above(size, lines));
            return out;
        }
        let mut out = BEGIN_SYNCHRONIZED.to_vec();
        match self.placed {
            Some(placed) if placed != size => {
                self.home_after_resize(&mut out, placed.0, columns);
            }
            Some(_) => self.home(&mut out, rows),
            None => self.settle(&mut out, size),
        }
        self.placed = Some(size);
        csi(&mut out, u32::try_from(erase).unwrap_or(u32::MAX), 'A');
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(CLEAR_BELOW);
        bytes::print_lines(&mut out, fresh, &self.background);
        let bottom = !self.settings.anchor_cursor;
        bytes::reserve(&mut out, self.height(rows), bottom);
        self.at_bottom = bottom;
        self.cursor = Cell::default();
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
        self.cursor = Cell::default();
        self.repaint = true;
        out.extend_from_slice(b"\x1b[0m");
        out.extend_from_slice(END_SYNCHRONIZED);
        out
    }

    /// Leave the terminal below a kept footer, or on the erased rows of a cleared one.
    fn leave(&mut self, size: (u16, u16), clear: bool) -> Vec<u8> {
        let Some((columns, _)) = self.placed else {
            return Vec::new();
        };
        let mut out = b"\x1b[0m".to_vec();
        if self.placed == Some(size) {
            self.home(&mut out, size.1);
        } else {
            self.home_after_resize(&mut out, columns, size.0);
        }
        if clear {
            out.extend_from_slice(CLEAR_BELOW);
        } else {
            csi(&mut out, u32::from(self.height(size.1) - 1), 'B');
            out.extend_from_slice(b"\r\n");
        }
        // Whatever borrows the terminal next draws here, so the footer is placed afresh.
        self.placed = None;
        out
    }
}

impl NativeTerminal {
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
        self.split_footer.as_ref().is_none_or(|footer| !footer.settings.anchor_cursor)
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
    /// screen under them, so none reaches scrollback or lingers at a stale row.
    fn retire_footer_graphics(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        if !self.has_graphics_state() {
            return Ok(());
        }
        let maximum_output = self.maximum_output()?;
        self.write_graphics_cleanup_frame(&[], maximum_output, maximum_output.max(1), cancel)
            .map(|_| ())
            .map_err(|error| match error {
                super::CommittedFrameError::Output(error)
                | super::CommittedFrameError::Preparation(error) => error,
            })
    }

    /// The frame drawn on the footer, or `None` outside split-footer mode.
    pub(crate) fn split_footer_frame(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        let size = self.terminal_dimensions();
        self.split_footer.as_mut().map(|footer| footer.frame(size, frame))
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
        let size = self.terminal_dimensions();
        let footer = self
            .split_footer
            .as_mut()
            .ok_or_else(|| BindingError::invalid_state("native terminal is not a split footer"))?;
        let bytes = operation(footer, size);
        self.write_split_bytes(bytes, cancel)
    }

    /// Change the footer height, clamped to the terminal; the next frame is a complete one.
    pub(crate) fn set_footer_rows(&mut self, rows: u16, cancel: &AtomicBool) -> BindingResult<()> {
        if self.footer_region().is_some_and(|(height, _)| height != rows) {
            self.retire_footer_graphics(cancel)?;
        }
        self.footer_operation(cancel, |footer, size| footer.set_rows(size, rows))
    }

    pub(crate) fn write_above(
        &mut self,
        rows: &[String],
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        // With no area above the footer the rows scroll the whole screen, footer images included.
        if self.footer_region().is_some_and(|(_, offset)| offset == 0) {
            self.retire_footer_graphics(cancel)?;
        }
        self.footer_operation(cancel, |footer, size| footer.write_above(size, rows))
    }

    /// Lay the rows above the footer out again after the width changed.
    pub(crate) fn rewrite_above(
        &mut self,
        replaced: &[String],
        rows: &[String],
        kept: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        self.retire_footer_graphics(cancel)?;
        self.footer_operation(cancel, |footer, size| {
            footer.rewrite_above(size, replaced, rows, kept)
        })
    }

    pub(crate) fn clear_scrollback(&mut self, cancel: &AtomicBool) -> BindingResult<()> {
        self.retire_footer_graphics(cancel)?;
        self.footer_operation(cancel, SplitFooter::clear_scrollback)
    }

    /// Leave the footer as configured, or kept with the cursor below it for a suspension.
    pub(crate) fn write_split_footer_exit(
        &mut self,
        suspending: bool,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let size = self.terminal_dimensions();
        let Some(footer) = self.split_footer.as_mut() else {
            return Ok(());
        };
        let clear = !suspending && footer.settings.clear_on_exit;
        let bytes = footer.leave(size, clear);
        self.write_split_bytes(bytes, cancel)
    }
}
