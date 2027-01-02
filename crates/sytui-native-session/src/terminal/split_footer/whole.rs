//! The footer as lines of text, in `WezTerm` and Kitty, which wrap what they show when they get narrower.
//!
//! Drawn on rows of the screen, a footer has as many of them as it was made with where the terminal reads it
//! at its new width, and more where it was there before and has been wrapped. Nobody can tell which it
//! was. As text that goes on below where it reaches the edge, one line for each row, it is the same either
//! way, and going back by cells leads to its start. Lines printed go over it, with the footer again below
//! them in the same write.

use std::sync::Arc;

use super::bytes::{self, Cell, PaintedRow, csi};
use super::climb::MOST_NARROWED;
use super::draw::{Looks, after_clear};
use super::place::Reflow;
use super::{
    Above, BEGIN_SYNCHRONIZED, CLEAR_BELOW, END_SYNCHRONIZED, NativeTerminal, SplitFooter,
};

/// How long after a print Kitty gets whole frames: those go out again with the next lines.
const PRINTS_ON_MS: u64 = 1_000;
const RESET: &[u8] = b"\x1b[0m";
const NO_LINK: &[u8] = b"\x1b]8;;\x1b\\";

/// A frame as text.
struct Text<'a> {
    out: Vec<u8>,
    painted: Vec<PaintedRow>,
    /// The rows this is drawn over, up to the first new one that exceeds what the terminal wraps of the one
    /// it replaces and is not too short to be wrapped. They are all there, at any width.
    over: &'a [PaintedRow],
    /// It is drawn over them as they are: each row is erased where the one before it is complete.
    ///
    /// A Kitty that gets shorter drops blank rows below the cursor before it scrolls any off. If the rest of a
    /// frame were blank while it is read, fewer of the footer's rows would be in the scrollback than are taken
    /// back from there, and printed lines would come along to be erased.
    keeps: bool,
    /// The caret, and the start of its row up to there: written again it leads to that cell.
    caret: Option<Cell>,
    lead: Vec<u8>,
    at: Cell,
    /// Where its row starts in `out`.
    start: usize,
    /// Where the frame goes on.
    to: Cell,
    background: &'a [u8],
    style: Vec<u8>,
    columns: u16,
    reflow: Reflow,
    one_step: bool,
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

    /// Have the caret's row reach to it, and each blank one in Kitty hold a space: the cursor can be on any
    /// of them after a change of height, and is only taken along with a cell (see `hold_cursor_row`).
    fn end_row(&mut self) {
        if let Some(caret) = self.caret.filter(|caret| caret.row == self.at.row) {
            self.fill(caret.column);
        }
        if self.mark == " " {
            self.fill(1);
        }
        if self.one_step && self.at.column > self.columns / MOST_NARROWED {
            // A Kitty that gets just as narrow as what it has read of a row puts the cursor on its last character,
            // for the next to go over, and the way up would be a cell too long. It does not in a row
            // that has all its cells already.
            let mut blanks = b"\x1b[?7l ".to_vec();
            csi(&mut blanks, u32::from(self.at.column - 1), 'b');
            blanks.extend_from_slice(b"\x1b[?7h\r");
            self.out.splice(self.start..self.start, blanks);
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
        // One step down from a row's end: if Kitty got narrower between two, the next row would be that row's own
        // second part, and the footer would have fewer rows than the way up counts.
        let one_step = self.one_step;
        if !plain {
            self.pass(RESET);
            self.pass(background);
        }
        while self.at.row < to.row {
            self.end_row();
            if self.keeps {
                // On a narrower screen it goes on over rows that have not been erased yet. At the edge this
                // erases nothing in Kitty.
                self.out.extend_from_slice(b"\x1b[K");
            }
            let row = usize::from(self.at.row);
            let least = self.columns / MOST_NARROWED;
            let fits = self.over.get(row).is_some_and(|old| {
                self.painted[row].written() <= self.reflow.wrapped_columns(old).max(least)
            });
            if fits {
                // On a screen that has become too short for the footer, a line feed would scroll its first rows
                // into the scrollback with each frame.
                self.out.extend_from_slice(if one_step { bytes::NEXT_ROW } else { b"\r\x1b[B" });
            } else {
                self.over = &[];
                self.out.extend_from_slice(if one_step { bytes::NEXT_LINE } else { b"\r\n" });
            }
            if self.keeps && usize::from(self.at.row) + 2 == self.painted.len() {
                // Rows of the old footer that were wrapped can be below this one, the last.
                self.out.extend_from_slice(CLEAR_BELOW);
            } else if fits || self.keeps || !background.is_empty() {
                self.out.extend_from_slice(b"\x1b[2K");
            }
            self.at = Cell { row: self.at.row + 1, column: 0 };
            self.start = self.out.len();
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
        if self.at.column == 0 {
            // Blanks up to a caret do not hold the row in `WezTerm`.
            self.put(self.mark, 1);
        }
        self.end_row();
        self.out.extend_from_slice(RESET);
        Some(())
    }
}

impl NativeTerminal {
    /// What the footer is drawn with from here on.
    pub(super) fn footer_looks(&self) -> Looks {
        let asked = self.identity_asked && !self.inside_pane;
        if self.has_graphics_state() {
            Looks::Pictures
        } else if asked
            && self.identity.version().is_none()
            && self.identity.device_attributes().is_none()
        {
            Looks::Unnamed
        } else {
            Looks::Cells
        }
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
    pub(super) fn is_text(&self, size: (u16, u16)) -> bool {
        matches!(self.reflow, Reflow::Kitty | Reflow::WezTerm)
            && self.overlay.is_none()
            && self.together.looks != Looks::Pictures
            && self.stands(size)
    }

    /// The complete `frame` as text, or none for one that cannot be. With `over` it takes the place of the
    /// footer on the screen.
    fn as_text(&self, size: (u16, u16), frame: &[u8], over: bool) -> Option<Text<'_>> {
        let body = after_clear(frame)?;
        let body = body.strip_suffix(END_SYNCHRONIZED).unwrap_or(body);
        let height = self.height(size.1);
        let shows = bytes::rests_on_caret(frame) == Some(true);
        let caret = if shows { Some(last_address(body)?) } else { None };
        // One below the footer is shown by the frame that follows.
        let clipped = caret.is_some_and(|caret| caret.row >= height);
        // A print that counted screen rows has left just as many for the footer, wrapped ones or not. And from a
        // cursor Kitty left behind when it moved the footer up, the way there may have ended too low.
        let found = self.reflow != Reflow::Kitty
            || usize::from(self.cursor.row) + 1 == self.painted.len()
            || !self.wraps_from(self.cursor.row, size.0 / MOST_NARROWED);
        let known = over && found && !self.last_row_is_blank() && !self.check.wrote_untold();
        let mut text = Text {
            out: Vec::with_capacity(body.len() * 2),
            painted: vec![PaintedRow::default(); usize::from(height)],
            over: if known { &self.painted } else { &[] },
            keeps: known && height > 1 && self.reflow == Reflow::Kitty,
            caret: caret.filter(|caret| !clipped && caret.column < size.0),
            lead: Vec::new(),
            at: Cell::default(),
            start: 0,
            to: Cell::default(),
            background: &self.background,
            style: Vec::new(),
            columns: size.0,
            reflow: self.reflow,
            one_step: self.is_kitty(),
            mark: if self.reflow == Reflow::WezTerm { "\u{a0}" } else { " " },
        };
        text.lay_out(body)?;
        if shows && text.caret.is_none() {
            text.out.extend_from_slice(b"\x1b[?25l");
        }
        Some(text)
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
        // How a terminal without a name wraps the first rows is known later if they are text.
        let first =
            self.together.looks == Looks::Unnamed && self.shows_nothing() && self.stands(size);
        if !first && !self.is_text(size) {
            return false;
        }
        let Some(Text { painted, caret, out: text, lead, keeps, .. }) =
            self.as_text(size, frame, true)
        else {
            return false;
        };
        let synchronized = frame.starts_with(BEGIN_SYNCHRONIZED);
        if synchronized {
            out.extend_from_slice(BEGIN_SYNCHRONIZED);
        }
        if keeps {
            self.climb_untold(out, size);
            out.extend_from_slice(RESET);
            out.extend_from_slice(&self.background);
            out.extend_from_slice(b"\x1b[2K");
        } else {
            self.clear_footer(out, size, 0);
        }
        self.put_text(out, size, (painted, caret, text, lead));
        if synchronized {
            out.extend_from_slice(END_SYNCHRONIZED);
        }
        self.together.show(Some(Arc::from(frame)));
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
        // `WezTerm` may have moved a cursor in the first column up, to a printed line. Rows inserted for `lines`
        // clear nothing there.
        let may_be_higher =
            self.reflow == Reflow::WezTerm && self.cursor.column == 0 && !self.at_bottom;
        if may_be_higher || !self.is_text(size) {
            return false;
        }
        let text = if self.repaint {
            None
        } else {
            let Some(frame) = self.together.latest() else { return false };
            let Some(text) = self.as_text(size, &frame, false) else { return false };
            Some((text.painted, text.caret, text.out, text.lead))
        };
        self.clear_footer(out, size, self.spare);
        self.print_lines(out, size, lines);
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
            self.hold_blank_rows(out, self.height(size.1));
        }
        true
    }

    /// Make `height` blank rows from the cursor's on and mark the last, for a footer that is to be drawn.
    fn hold_blank_rows(&mut self, out: &mut Vec<u8>, height: u16) {
        bytes::make_rows(out, height, false);
        // Marked from here: on a screen too short for the footer a second way down would scroll it.
        self.painted.iter_mut().for_each(PaintedRow::clear);
        self.painted.resize_with(usize::from(height), PaintedRow::default);
        self.mark_row(out, height - 1);
        self.cursor = Cell { row: height - 1, column: 1 };
        self.inserted = 0;
        self.check.note_text();
    }

    /// Print `lines` in the write that puts the footer of `WezTerm` or Ghostty in place at a new size, with blank
    /// rows for it below them. False where that cannot be; the footer may be in place then.
    pub(super) fn print_settling(
        &mut self,
        out: &mut Vec<u8>,
        size: (u16, u16),
        lines: &[String],
    ) -> bool {
        let holds = self.reflow == Reflow::WezTerm && self.together.looks != Looks::Pictures;
        let goes = (holds || self.reflow == Reflow::Ghostty)
            && self.placed.is_some()
            && self.overlay.is_none()
            && self.may_ask()
            && self.settle_over(out, size, lines);
        if goes {
            if !std::mem::take(&mut self.stale).is_empty() {
                // The lines are below those rows now.
                self.above = self.above.max(Above::LinesFurtherUp);
            }
            if holds {
                self.hold_blank_rows(out, self.height(size.1));
            } else {
                self.check.note_new_rows();
            }
            self.pushed = lines.iter().map(|line| bytes::screen_rows(line, size.0)).sum();
            if !self.at_bottom {
                // A resize before the next frame leaves it open what is right above the footer, as after any print.
                self.inserted = self.pushed;
                // The footer stands below them, that much nearer to the foot.
                let rows = u16::try_from(self.pushed).unwrap_or(u16::MAX);
                self.below = self.below.map(|below| below.saturating_sub(rows));
                self.slack = self.slack.saturating_sub(rows);
                self.at_bottom = self.pushed >= usize::from(size.1 - self.height(size.1));
            }
            out.extend_from_slice(RESET);
        }
        goes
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
