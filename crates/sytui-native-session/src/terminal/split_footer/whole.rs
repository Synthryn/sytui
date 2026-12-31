//! The footer as lines of text, in `WezTerm` and Kitty, which wrap what they show when they get narrower.
//!
//! Drawn on rows of the screen, a footer has as many of them as it was made with where the terminal reads it
//! at its new width, and more where it was there before and has been wrapped. Nobody can tell which it
//! was. As text that goes on below where it reaches the edge, one line for each row, it is the same either
//! way, and going back by cells leads to its start. Lines printed go over it, with the footer again below
//! them in the same write.

use std::sync::Arc;

use super::bytes::{self, Cell, PaintedRow, csi};
use super::draw::after_clear;
use super::place::Reflow;
use super::{BEGIN_SYNCHRONIZED, END_SYNCHRONIZED, NativeTerminal, SplitFooter};

/// How long after a print Kitty gets whole frames: those go out again with the next lines.
const PRINTS_ON_MS: u64 = 1_000;
const RESET: &[u8] = b"\x1b[0m";
const NO_LINK: &[u8] = b"\x1b]8;;\x1b\\";

/// A frame as text.
struct Text<'a> {
    out: Vec<u8>,
    painted: Vec<PaintedRow>,
    /// The caret, and the start of its row up to there: written again it leads to that cell.
    caret: Option<Cell>,
    lead: Vec<u8>,
    at: Cell,
    /// Where the frame goes on.
    to: Cell,
    background: &'a [u8],
    style: Vec<u8>,
    columns: u16,
    /// Written on a row that has to hold something.
    mark: &'static str,
}

impl Text<'_> {
    fn on_caret_row(&self) -> bool {
        self.caret.is_some_and(|caret| caret.row == self.at.row)
    }

    fn put(&mut self, text: &str, width: u16) {
        self.out.extend_from_slice(text.as_bytes());
        self.painted[usize::from(self.at.row)].write(self.at.column, text);
        if let Some(caret) = self.caret.filter(|caret| caret.row == self.at.row) {
            let before = caret.column.saturating_sub(self.at.column);
            let before = bytes::length_of_cells(text, usize::from(before));
            self.lead.extend_from_slice(&text.as_bytes()[..before]);
        }
        self.at.column = self.at.column.saturating_add(width);
    }

    fn fill(&mut self, column: u16) {
        let gap = column.saturating_sub(self.at.column);
        if gap > 0 {
            self.put(&" ".repeat(usize::from(gap)), gap);
        }
    }

    /// Have the caret's row reach to it.
    fn end_row(&mut self) {
        if let Some(caret) = self.caret.filter(|caret| caret.row == self.at.row) {
            // One in the first cell of an empty row needs something to be taken along with (see
            // `hold_cursor_row`).
            let blank = self.at.column == 0 && self.mark == " ";
            self.fill(caret.column.max(u16::from(blank)));
        }
    }

    /// Go on to where the frame does, over blank cells and new rows. None where that is further up.
    fn go(&mut self) -> Option<()> {
        let to = self.to;
        if to == self.at {
            return Some(());
        }
        if (to.row, to.column) < (self.at.row, self.at.column) {
            return None;
        }
        let background = self.background;
        let plain = self.style.is_empty() && background.is_empty();
        if !plain {
            self.pass(RESET);
            self.pass(background);
        }
        while self.at.row < to.row {
            self.end_row();
            self.out.extend_from_slice(b"\r\n");
            if !background.is_empty() {
                self.out.extend_from_slice(b"\x1b[2K");
            }
            self.at = Cell { row: self.at.row + 1, column: 0 };
            if self.on_caret_row() {
                self.lead.clear();
                self.lead.extend_from_slice(background);
            }
        }
        self.fill(to.column);
        if !plain {
            let style = std::mem::take(&mut self.style);
            self.pass(RESET);
            self.pass(&style);
            self.style = style;
        }
        Some(())
    }

    /// Pass on what moves nothing.
    fn pass(&mut self, token: &[u8]) {
        self.out.extend_from_slice(token);
        if self.on_caret_row() {
            self.lead.extend_from_slice(token);
        }
    }

    fn style(&mut self, token: &[u8], parameters: &[u8]) {
        let first = parameters.split(|&byte| byte == b';').next().unwrap_or_default();
        if bytes::without_leading_zeros(first).is_empty() {
            self.style.clear();
        }
        self.style.extend_from_slice(token);
        self.pass(token);
    }

    /// Lay `body` out, a frame without its clear. None for one that goes back up, or holds what is not text.
    fn lay_out(&mut self, body: &[u8]) -> Option<()> {
        let height = u16::try_from(self.painted.len()).ok()?;
        let mut rest = body;
        while !rest.is_empty() {
            let (token, after) = rest.split_at(bytes::token_length(rest));
            rest = after;
            if let Some(sequence) = token.strip_prefix(b"\x1b[") {
                match sequence.split_last()? {
                    (b'H', parameters) => {
                        let (row, column) = bytes::address(parameters)?;
                        self.to = Cell { row, column };
                    }
                    (b'm', parameters) => self.style(token, parameters),
                    // The cursor's looks are for the terminal, not for the row.
                    (b'h' | b'l' | b'q', _) => self.out.extend_from_slice(token),
                    _ => return None,
                }
            } else if token.starts_with(b"\x1b]8;") {
                self.pass(token);
            } else if token.first() == Some(&0x1b) {
                return None;
            } else if self.to.row < height {
                self.go()?;
                let text = std::str::from_utf8(token).ok()?;
                let width = u16::try_from(bytes::text_width(text)).ok()?;
                if self.at.column.saturating_add(width) > self.columns {
                    return None;
                }
                self.put(text, width);
                self.to = self.at;
            }
        }
        let foot = height.checked_sub(1)?;
        self.to = Cell { row: foot, column: if self.at.row == foot { self.at.column } else { 0 } };
        self.go()?;
        self.pass(RESET);
        self.pass(self.background);
        self.end_row();
        if self.at.column == 0 {
            self.put(self.mark, 1);
        }
        self.out.extend_from_slice(RESET);
        Some(())
    }
}

/// Where `body` leaves the cursor, if it goes there after all it draws.
fn last_address(body: &[u8]) -> Option<Cell> {
    let mut last = None;
    let mut rest = body;
    while !rest.is_empty() {
        let (token, after) = rest.split_at(bytes::token_length(rest));
        rest = after;
        if token.first() != Some(&0x1b) {
            last = None;
        } else if let Some(parameters) =
            token.strip_prefix(b"\x1b[").and_then(|sequence| sequence.strip_suffix(b"H"))
        {
            last = bytes::address(parameters).map(|(row, column)| Cell { row, column });
        }
    }
    last
}

impl SplitFooter {
    /// Whether the footer goes out as text on a screen of `size`, where it stands. Its pictures would stay
    /// where they are.
    fn is_text(&self, size: (u16, u16)) -> bool {
        matches!(self.reflow, Reflow::Kitty | Reflow::WezTerm)
            && self.overlay.is_none()
            && !self.together.pictures
            && self.stands(size)
    }

    /// The complete `frame` as text, or none for one that cannot be.
    fn as_text(&self, size: (u16, u16), frame: &[u8]) -> Option<Text<'_>> {
        let body = after_clear(frame)?;
        let body = body.strip_suffix(END_SYNCHRONIZED).unwrap_or(body);
        let height = self.height(size.1);
        let shows = bytes::rests_on_caret(frame) == Some(true);
        let caret = if shows { Some(last_address(body)?) } else { None };
        // One below the footer is shown by the frame that follows.
        let clipped = caret.is_some_and(|caret| caret.row >= height);
        let mut text = Text {
            out: Vec::with_capacity(body.len() * 2),
            painted: vec![PaintedRow::default(); usize::from(height)],
            caret: caret.filter(|caret| !clipped && caret.column < size.0),
            lead: Vec::new(),
            at: Cell::default(),
            to: Cell::default(),
            background: &self.background,
            style: Vec::new(),
            columns: size.0,
            mark: if self.reflow == Reflow::WezTerm { "\u{a0}" } else { " " },
        };
        text.lay_out(body)?;
        if shows && text.caret.is_none() {
            text.out.extend_from_slice(b"\x1b[?25l");
        }
        Some(text)
    }

    /// Clear the footer and the spare rows above it, and be at the start of the first of all.
    fn clear_text(&mut self, out: &mut Vec<u8>, size: (u16, u16), spare: u16) {
        let from = (usize::from(self.cursor.row), self.cells_to_cursor(size.0));
        let room = size.1.saturating_sub(self.rows_from_cursor(size.0).max(1));
        self.climb_by_cells(out, from, 0, size.0, room);
        csi(out, u32::from(spare), 'A');
        out.extend_from_slice(RESET);
        out.extend_from_slice(&self.background);
        self.clear_below(out);
        self.cursor = Cell::default();
    }

    /// Write the footer that `text` and its caret were laid out for from the cursor's row on.
    fn put_text(
        &mut self,
        out: &mut Vec<u8>,
        size: (u16, u16),
        (painted, caret, text, lead): (Vec<PaintedRow>, Option<Cell>, Vec<u8>, Vec<u8>),
    ) {
        out.extend_from_slice(&text);
        self.painted = painted;
        self.inserted = 0;
        self.repaint = false;
        self.caret = caret;
        let height = self.height(size.1);
        let last = usize::from(height - 1);
        self.cursor = caret.unwrap_or_else(|| self.rest_cell(height));
        if caret.is_some() || self.reflow == Reflow::WezTerm {
            // No column is right at every width: the way there is over the cells before it.
            let from = (last, self.painted[last].written().saturating_sub(1));
            let to = usize::from(self.cursor.row);
            self.climb_by_cells(out, from, to, size.0, height - 1);
        }
        if caret.is_none() {
            csi(out, u32::from(self.cursor.column) + 1, 'G');
        } else if self.cursor.column > 0 {
            out.extend_from_slice(RESET);
            out.extend_from_slice(&lead);
            if lead.windows(4).any(|bytes| bytes == b"\x1b]8;") {
                out.extend_from_slice(NO_LINK);
            }
            out.extend_from_slice(RESET);
        }
        self.check.note_text();
    }

    /// Draw the complete `frame` as text; false where that cannot be, with nothing written.
    pub(super) fn draw_text(&mut self, out: &mut Vec<u8>, size: (u16, u16), frame: &[u8]) -> bool {
        if !self.is_text(size) {
            return false;
        }
        let Some(Text { painted, caret, out: text, lead, .. }) = self.as_text(size, frame) else {
            return false;
        };
        let synchronized = frame.starts_with(BEGIN_SYNCHRONIZED);
        if synchronized {
            out.extend_from_slice(BEGIN_SYNCHRONIZED);
        }
        self.clear_text(out, size, 0);
        self.put_text(out, size, (painted, caret, text, lead));
        if synchronized {
            out.extend_from_slice(END_SYNCHRONIZED);
        }
        self.together.shown = Some(Arc::from(frame));
        true
    }

    /// Print `lines`, which take `count` rows, over the footer and the spare rows above it, with the footer
    /// as it was last drawn below them, or blank rows where it is to be drawn again. False where that cannot
    /// be, with nothing written.
    pub(super) fn print_over_text(
        &mut self,
        out: &mut Vec<u8>,
        size: (u16, u16),
        (lines, count): (&[String], usize),
    ) -> bool {
        if !self.is_text(size) {
            return false;
        }
        let text = if self.repaint {
            None
        } else {
            let Some(frame) = self.together.shown.clone() else { return false };
            let Some(text) = self.as_text(size, &frame) else { return false };
            Some((text.painted, text.caret, text.out, text.lead))
        };
        self.clear_text(out, size, self.spare);
        bytes::print_lines(out, lines, &self.background, false);
        let left = usize::from(self.spare).saturating_sub(count);
        out.extend(std::iter::repeat_n(b'\n', left));
        self.spare = u16::try_from(left).unwrap_or(u16::MAX);
        if !self.background.is_empty() {
            // The last line can have scrolled this row in.
            out.extend_from_slice(RESET);
            out.extend_from_slice(&self.background);
            out.extend_from_slice(b"\x1b[2K");
        }
        if let Some(text) = text {
            self.put_text(out, size, text);
            self.together.note_parked();
        } else {
            bytes::reserve(out, self.height(size.1), self.keeps_the_foot());
            self.painted.clear();
            self.inserted = 0;
            self.check.note_text();
        }
        true
    }

    /// Whether a frame of single cells has left the footer's rows as wide as they were, and the cursor in
    /// its cell: `before` has both from before it.
    pub(super) fn text_is_as_before(&self, before: (u32, Cell)) -> bool {
        self.reflow == Reflow::Kitty && before == self.text_extent()
    }

    pub(super) fn text_extent(&self) -> (u32, Cell) {
        (self.painted.iter().map(|row| u32::from(row.written())).sum(), self.cursor)
    }
}

impl NativeTerminal {
    /// Whether the footer's rows may stand elsewhere than the app knows: single cells would change a row
    /// that has moved, and leave text there that the app never showed. tmux tells of a change late, and
    /// a pane with no room for the footer moves its rows up with each write. `WezTerm` moves a cursor in
    /// the first column up a row at each new width, and wraps the rows of the footer. In Kitty a footer that
    /// lines go out with has to be known as a whole.
    pub(crate) fn footer_rows_may_have_moved(&self) -> bool {
        let Some(footer) = &self.split_footer else { return false };
        match footer.reflow {
            Reflow::Tmux | Reflow::WezTerm => true,
            Reflow::Kitty => {
                let now = self.runtime_now_ms();
                let printed = footer.together.printed_ms;
                !self.has_graphics_state()
                    && printed.is_some_and(|then| now.saturating_sub(then) < PRINTS_ON_MS)
            }
            _ => false,
        }
    }
}
