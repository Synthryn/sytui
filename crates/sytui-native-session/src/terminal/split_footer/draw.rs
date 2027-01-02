//! A frame on the footer's rows, and the lines that go out with it.
//!
//! In tmux a pane that got shorter without the app knowing may have no room for a tall footer. Each way
//! down over its rows then moves those without room into the scrollback, drawn or blank. So lines are
//! printed over such a footer and it is drawn again below them, all in one write that goes up once, to
//! the footer's top or the pane's, and down once. The frame made just before a print waits a moment for
//! it and goes out with the lines; one that no print follows asks for the pane's size where tmux answers
//! fast.

use std::borrow::Cow;
use std::sync::{Arc, atomic::AtomicBool};

use sytui_protocol::KeyPhase;
use sytui_terminal::{InputEvent, Key, MouseAction};

use super::bytes::{self, Cell, PaintedRow};
use super::hand_over::{FooterChange, Held};
use super::place::Reflow;
use super::{
    AUTOWRAP, BEGIN_SYNCHRONIZED, CLEAR_SCREEN, END_SYNCHRONIZED, NO_AUTOWRAP, SplitFooter,
};
use crate::terminal::NativeTerminal;

/// How long a frame waits for lines at most. They follow it within a millisecond or two.
const LINES_WAIT_MS: u64 = 8;
/// Bytes of single cells kept for that at most.
const MOST_CHANGES: usize = 4 * 1024;

/// What the footer is drawn with.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Looks {
    #[default]
    Cells,
    /// Cells, in a terminal that has been asked for its name and may still give it.
    Unnamed,
    /// Pictures too, which its frame alone does not draw.
    Pictures,
}

/// How the footer has grown since it shrank last.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Growth {
    #[default]
    Unknown,
    /// By a few rows again and again, as a reply does.
    Steps,
}

/// What lines and frames need to go out in one write.
#[derive(Clone, Debug, Default)]
pub(super) struct Together {
    /// The last complete frame of a footer that lines go out with, which stands as it was drawn unless it
    /// has to be drawn again.
    shown: Option<Arc<[u8]>>,
    /// The single cells drawn on it since, in Kitty.
    changes: Vec<u8>,
    /// How many bytes of `shown` are of that kind.
    changed: usize,
    /// When lines were printed last.
    pub(super) printed_ms: Option<u64>,
    pub(super) looks: Looks,
    pub(super) waiting: Option<Waiting>,
    /// Frames that wait for lines they have taken out of the footer.
    pub(super) held: Option<Held>,
    /// Lines have not kept up with the frames: the last one that took some out. Until its lines are
    /// printed every frame is drawn at once.
    pub(super) behind: Option<u64>,
    /// Something was typed since the last frame.
    typed: bool,
    /// A key or a button was pressed since the footer's height changed last.
    pub(super) pressed: bool,
    pub(super) growth: Growth,
    /// The operation being laid out has left the cursor where it rests.
    parked: bool,
}

impl Together {
    pub(super) fn show(&mut self, frame: Option<Arc<[u8]>>) {
        self.shown = frame;
        self.changes.clear();
        self.changed = 0;
    }

    /// The frame of [`Self::latest`] has been drawn below lines.
    pub(super) fn show_again(&mut self, frame: Arc<[u8]>) {
        self.shown = Some(frame);
    }

    /// Have `frame`, a few cells, drawn again with the complete one before it. After a great many of them it
    /// takes a new one.
    fn change(&mut self, frame: &[u8]) {
        self.changed += frame.len();
        if self.shown.is_none() || self.changed > MOST_CHANGES {
            self.show(None);
            return;
        }
        let cells = frame.strip_prefix(BEGIN_SYNCHRONIZED).unwrap_or(frame);
        self.changes.extend_from_slice(cells.strip_suffix(END_SYNCHRONIZED).unwrap_or(cells));
    }

    /// What draws the footer as it is now.
    pub(super) fn latest(&mut self) -> Option<Arc<[u8]>> {
        if !self.changes.is_empty()
            && let Some(frame) = self.shown.take()
        {
            let body = frame.strip_suffix(END_SYNCHRONIZED);
            let end = if body.is_some() { END_SYNCHRONIZED } else { &[] };
            self.shown = Some([body.unwrap_or(&frame), &self.changes, end].concat().into());
            self.changes.clear();
        }
        self.shown.clone()
    }

    pub(super) const fn note_parked(&mut self) {
        self.parked = true;
    }
}

/// A complete frame that waits for the lines printed with it.
#[derive(Clone, Debug)]
pub(super) struct Waiting {
    frame: Arc<[u8]>,
    /// When it goes out without them.
    due_ms: u64,
}

impl Waiting {
    pub(super) fn frame(&self) -> &[u8] {
        &self.frame
    }
}

/// What a complete frame draws after its clear.
pub(super) fn after_clear(frame: &[u8]) -> Option<&[u8]> {
    frame.strip_prefix(BEGIN_SYNCHRONIZED).unwrap_or(frame).strip_prefix(CLEAR_SCREEN)
}

impl SplitFooter {
    /// A frame goes out with `change`. With a new height alone it asks as one that has waited does, unless it may
    /// show what was typed. With lines it does not: the next ones would wait for the answers.
    pub(super) fn note_frame_with_change(&mut self, change: &FooterChange<'_>) {
        if !std::mem::take(&mut self.together.typed) && change.lines.is_empty() {
            self.check.note_idle_frame();
        }
    }

    /// The frame drawn on the footer's rows. A complete frame opens by clearing the screen; on the
    /// footer that clear covers its rows only, so the rows above keep what was written there.
    pub(super) fn frame(&mut self, size: (u16, u16), frame: &[u8]) -> Vec<u8> {
        // On the way to a new place the screen moves by a row and back (see `clear_moved`), which nobody is to see.
        let moves = self.steps_back() && self.placed.is_some() && !self.stands(size);
        let out = self.frame_in_place(size, frame);
        if moves { bytes::one_block(&out) } else { out }
    }

    fn frame_in_place(&mut self, size: (u16, u16), frame: &[u8]) -> Vec<u8> {
        if frame.is_empty() && !self.repaint && self.stands(size) {
            // Nothing has changed. Going over the footer all the same would cost a question in tmux.
            return Vec::new();
        }
        let complete = after_clear(frame);
        if let Some(rest) = complete {
            self.background = bytes::canvas(rest).to_vec();
        }
        let mut out = Vec::with_capacity(frame.len() + 64);
        let stood = self.reflow == Reflow::Tmux && self.stands(size);
        self.settle(&mut out, size);
        if complete.is_some() && self.draw_text(&mut out, size, frame) {
            return out;
        }
        let before = self.text_extent();
        let over = (complete.is_some() && stood)
            .then(|| self.rows_on_screen(self.rows_below(self.height(size.1))));
        let height = self.height(size.1);
        let feeds = self.feeds_down(size.1);
        let wraps = complete.is_some() && self.reflow == Reflow::Tmux;
        if wraps {
            if !feeds {
                // With line feeds the frame itself brings back rows the screen has dropped.
                self.bring_back_rows(&mut out, size.1);
            }
            self.climb_asking(&mut out, size, over, feeds);
        } else {
            self.home(&mut out, size.1);
        }
        self.painted.resize_with(usize::from(height), PaintedRow::default);
        let body = match complete {
            Some(rest) => {
                if frame.starts_with(BEGIN_SYNCHRONIZED) {
                    out.extend_from_slice(BEGIN_SYNCHRONIZED);
                }
                if wraps {
                    // Its rows were more than `height` on a pane that has wrapped them.
                    bytes::delete_below(&mut out);
                }
                self.erase_for_frame(&mut out, height);
                rest
            }
            None => frame,
        };
        self.draw(&mut out, size, frame, body, feeds);
        if complete.is_none() {
            self.check.note_changes(self.text_is_as_before(before));
        }
        let kept = self.keeps_frame(size.1);
        if complete.is_none() && self.is_kitty() {
            self.together.change(frame);
        } else {
            self.together.show(complete.filter(|_| kept).map(|_| Arc::from(frame)));
        }
        out
    }

    /// Draw `body`, which is `frame` without what clears the rows, from the footer's first cell on.
    /// `painted` has what those rows hold by now.
    fn draw(
        &mut self,
        out: &mut Vec<u8>,
        size: (u16, u16),
        frame: &[u8],
        body: &[u8],
        feeds: bool,
    ) {
        let height = self.height(size.1);
        let complete = after_clear(frame).is_some();
        if complete {
            self.check.note_new_rows();
            self.inserted = 0;
        }
        out.extend_from_slice(NO_AUTOWRAP);
        let mark = self.asks_on_rows(self.height(size.1), feeds);
        let mut drawn = bytes::relative(out, body, &mut self.painted, feeds, mark);
        self.check.note_rows_drawn(std::mem::take(&mut drawn.marked));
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
                // Going down again for the mark of `hold_last_row` would move rows off a pane that is
                // too short once more.
                let mut mark = Vec::new();
                if self.last_row_is_blank() {
                    self.mark_row(&mut mark, height - 1);
                }
                drawn.pass_foot(out, height - 1, &mark);
            }
            self.hold_last_row(out, size.1);
            self.hold_cursor_row(out);
            if complete {
                self.hold_rows_below(out);
            }
            if !feeds {
                self.hold_foot(out, size.1);
            }
        } else {
            // A frame that does not touch the caret, such as an empty one, leaves it where it is.
            self.caret = self.caret.filter(|_| caret.is_none() && !complete);
            if feeds || self.reflow == Reflow::Tmux {
                // Not over the top: see `park_from`, and a tmux pane that gets shorter drops the rows below.
                self.park_from(out, height, feeds);
            } else {
                bytes::to_top(out, self.cursor.row);
                self.cursor = Cell::default();
                self.park(out, false);
            }
        }
    }

    /// Whether lines and the footer go out in one write. A write that is in doubt about the footer's
    /// place keeps to its own way: what its answers tell is for that.
    fn goes_with_lines(&self, size: (u16, u16)) -> bool {
        self.reflow == Reflow::Tmux
            && self.overlay.is_none()
            && self.stands(size)
            && self.is_tall(size.1)
            && !self.asks()
            && !self.check.is_asked()
    }

    /// Whether the last frame is drawn again below each print in Ghostty and Kitty. Lines inserted above a tall
    /// footer would push its rows into the scrollback on a screen that has become too short for it. Kitty leaves
    /// the cursor behind where rows below it are wrapped, and the lines would go on among those.
    fn goes_below_lines(&self, size: (u16, u16)) -> bool {
        self.keeps_frame(size.1) && self.overlay.is_none() && self.stands(size)
    }

    /// Whether the last frame is kept for the lines printed after it.
    fn keeps_frame(&self, rows: u16) -> bool {
        // Here a single line on a screen of a third of the rows is enough to push the footer's first row out.
        let pushed = self.reflow == Reflow::Ghostty && self.height(rows) >= rows / 3;
        pushed || self.is_kitty() || (self.reflow == Reflow::Tmux && self.is_tall(rows))
    }

    /// The frame to draw below lines printed now, if they go out together.
    pub(super) fn frame_below_lines(&mut self, size: (u16, u16)) -> Option<Arc<[u8]>> {
        if !self.goes_with_lines(size) && !self.goes_below_lines(size) {
            return None;
        }
        match self.together.waiting.take() {
            Some(waiting) => {
                self.together.show(None);
                Some(waiting.frame)
            }
            None => self.together.latest().filter(|_| !self.repaint),
        }
    }

    /// Print `lines`, which take `count` rows, over the footer and the spare rows above it, and draw the
    /// complete `frame` below them.
    ///
    /// The way up ends at the pane's top at the latest, and what is cleared from there on is the footer's:
    /// its cursor is never above the row it counts as being on.
    pub(super) fn print_with_frame(
        &mut self,
        out: &mut Vec<u8>,
        size: (u16, u16),
        (lines, count): (&[String], usize),
        frame: Arc<[u8]>,
    ) {
        let body = after_clear(&frame).unwrap_or_default();
        let body = body.strip_suffix(END_SYNCHRONIZED).unwrap_or(body);
        self.background = bytes::canvas(body).to_vec();
        if self.is_kitty() {
            self.clear_rows(out, size.1);
        } else {
            self.clear_footer(out, size, self.spare);
        }
        self.print_lines(out, size, lines);
        let left = usize::from(self.spare).saturating_sub(count);
        out.extend(std::iter::repeat_n(b'\n', left));
        let body = on_page(body, &self.background);
        if !self.background.is_empty() {
            // The last line can have scrolled this row in.
            out.extend_from_slice(b"\x1b[0m");
            out.extend_from_slice(&self.background);
            out.extend_from_slice(b"\x1b[2K");
        }
        self.cursor = Cell::default();
        self.check.pay_frame();
        self.painted.iter_mut().for_each(PaintedRow::clear);
        self.painted.resize_with(usize::from(self.height(size.1)), PaintedRow::default);
        self.draw(out, size, &frame, &body, true);
        self.together.parked = true;
        self.together.show_again(frame);
    }

    /// Whether the last operation has left the cursor where it rests; true once.
    pub(super) const fn take_parked(&mut self) -> bool {
        std::mem::replace(&mut self.together.parked, false)
    }

    /// When a frame that waits goes out without lines.
    pub(super) fn waiting_due_ms(&self) -> Option<u64> {
        self.together.waiting.as_ref().map(|waiting| waiting.due_ms)
    }
}

/// `body` with the page's `background` set wherever it goes to another row: one that scrolls in takes the
/// background of that moment.
fn on_page<'a>(body: &'a [u8], background: &[u8]) -> Cow<'a, [u8]> {
    if background.is_empty() {
        return Cow::Borrowed(body);
    }
    let mut out = Vec::with_capacity(body.len() * 2);
    let mut style: Vec<u8> = Vec::new();
    let mut rest = body;
    while !rest.is_empty() {
        let (token, after) = rest.split_at(bytes::token_length(rest));
        rest = after;
        let sequence = token.strip_prefix(b"\x1b[");
        if sequence.is_some_and(|sequence| sequence.ends_with(b"H")) {
            out.extend_from_slice(b"\x1b[0m");
            out.extend_from_slice(background);
            out.extend_from_slice(token);
            out.extend_from_slice(b"\x1b[0m");
            out.extend_from_slice(&style);
            continue;
        }
        if let Some(parameters) = sequence.and_then(|sequence| sequence.strip_suffix(b"m")) {
            let first = parameters.split(|&byte| byte == b';').next().unwrap_or_default();
            if bytes::without_leading_zeros(first).is_empty() {
                style.clear();
            }
            style.extend_from_slice(token);
        }
        out.extend_from_slice(token);
    }
    Cow::Owned(out)
}

impl NativeTerminal {
    /// The footer's cells to write for `frame`, as [`Self::frame_cells`] says; none yet where the frame
    /// waits for the lines printed with it.
    pub(crate) fn frame_cells_or_wait(&mut self, frame: &[u8]) -> Option<Vec<u8>> {
        if self.frame_waits_for_lines(frame) { Some(Vec::new()) } else { self.frame_cells(frame) }
    }

    fn frame_waits_for_lines(&mut self, frame: &[u8]) -> bool {
        let size = self.terminal_dimensions();
        let moved = self.live_dimensions() != size;
        let now = self.runtime_now_ms();
        let Some(footer) = self.footer_mut() else { return false };
        if frame.is_empty() {
            // Nothing has changed since the one that waits.
            return footer.together.waiting.is_some();
        }
        let typed = std::mem::take(&mut footer.together.typed);
        if typed
            || moved
            || footer.check.is_ended()
            || after_clear(frame).is_none()
            || !footer.goes_with_lines(size)
        {
            return false;
        }
        // One that takes the place of another waits no longer than that one would have.
        let due_ms = footer.waiting_due_ms().unwrap_or(now.saturating_add(LINES_WAIT_MS));
        if now >= due_ms {
            footer.check.note_idle_frame();
            return false;
        }
        footer.together.waiting = Some(Waiting { frame: Arc::from(frame), due_ms });
        true
    }

    /// Draw a frame that has waited long enough.
    pub(super) fn draw_waiting_frame(&mut self) {
        let Some(waiting) =
            self.split_footer.as_mut().and_then(|footer| footer.together.waiting.take())
        else {
            return;
        };
        let cancel = AtomicBool::new(false);
        let drawn = self.follow_footer_write(|terminal| {
            if let Some(footer) = &mut terminal.split_footer {
                footer.check.note_idle_frame();
            }
            let bytes = terminal.split_footer_frame(&waiting.frame).unwrap_or_default();
            terminal.write_split_bytes(bytes, &cancel)
        });
        if let Err(error) = &drawn {
            tracing::debug!(event = "sytui.terminal.footer-not-drawn", reason = error.message());
        }
        if let Some(footer) = &mut self.split_footer
            && (drawn.is_err() || footer.repaint)
        {
            footer.repaint = true;
            self.ask_for_repaint();
        }
    }

    /// The next frame may show what was typed, so it does not wait, and a footer that grows may be a menu.
    /// After Enter it is rather a reply that begins.
    pub(crate) fn note_typing(&mut self, event: &InputEvent) {
        let Some(footer) = &mut self.split_footer else { return };
        let together = &mut footer.together;
        match event {
            InputEvent::Mouse(mouse) => together.pressed |= mouse.action == MouseAction::Press,
            InputEvent::Key(key) => {
                together.typed = true;
                if key.phase != KeyPhase::Release {
                    together.pressed = key.key != Key::Enter;
                }
            }
            InputEvent::Text(_) | InputEvent::Paste(_) => {
                (together.typed, together.pressed) = (true, true);
            }
            _ => {}
        }
    }
}
