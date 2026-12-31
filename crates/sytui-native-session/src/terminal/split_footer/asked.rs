//! The size tmux had when it read a write.
//!
//! tmux tells a pane of a resize a quarter of a second late, and it can resize one while it has read
//! only half a write. A pane that gets shorter then drops the rows below the cursor, so the footer is
//! not where the whole write puts it, and the next one would go over printed lines. A terminal
//! answers in the order it reads, so a question at each end of a write tells both: the size it was
//! read at, and whether that changed on the way. Nothing else is drawn before the answers are in.
//!
//! Only a write in doubt asks: one that puts the footer in a new place or gives it another height, and
//! all of them once the app was told a new size, until both answers are that size. Others wait for
//! nothing, or a print every few milliseconds would keep a slow terminal from ever showing a key.
//! Frames of a footer that may not fit a shorter pane carry a probe now and then: a question nothing
//! waits for, whose answer only tells that there is a doubt.
//! One write goes up to the footer's top once and only down from there, so a write that is read at two
//! sizes erases no line itself.
//!
//! A write that puts the footer in a new place also asks for the cursor's row where it has cleared what
//! was there. How many blank rows that leaves above the footer is measured so and not worked out from
//! how the rows of the old one were wrapped: they are deleted later, and one too many is a printed line.

mod probe;

use std::time::Duration;

use sytui_terminal::TerminalPlatform;

use super::bytes::{self, PaintedRow};
use super::place::Since;
use super::{Above, NativeTerminal, NativeTerminalBackend, Reflow, SplitFooter};
use probe::Probe;

type Size = (u16, u16);

/// tmux answers with `CSI 8 ; rows ; columns t`.
const QUESTION: &[u8] = b"\x1b[18t";
/// Answered with `CSI row ; column R`. The column is always the first.
const ROW_QUESTION: &[u8] = b"\x1b[6n";
/// How long a frame is kept back for the answers. One that comes later is left out and drawn once
/// they are in: the host reads no further input while a key waits for its frame.
const FRAME_WAIT_MS: u64 = 20;
/// How long a print or a change of the height waits, and when a tmux that never answered counts as
/// one that does not.
const ANSWER_WAIT_MS: u64 = 2_000;
/// When to look again whether a pane is back at the size the app was told: tmux says nothing then.
const LOOK_AGAIN_MS: u64 = 50;

/// The questions of one write.
#[derive(Clone, Copy, Debug)]
struct Asked {
    at_ms: u64,
    /// The size the app was told by then.
    told: Size,
    first: Option<Size>,
    /// The row the cursor was on at the question for it, from zero.
    row: Option<u16>,
    /// Answers still to come.
    open: usize,
    /// Whether something was drawn between the questions.
    drawn: bool,
    /// The last question is out. It is not where the terminal took only a part of the write.
    whole: bool,
}

/// What the last write did to the footer's rows.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum Drawn {
    /// It wrote on them where they stand.
    #[default]
    Changes,
    /// It put lines above them.
    Print,
    /// It made them anew.
    Rows,
}

/// The blank rows above the footer a write leaves, for its answers to tell.
#[derive(Clone, Copy, Debug)]
struct Blank {
    /// Those that were there before, right above the rows it cleared.
    before: u16,
    /// The rows of a footer that goes from there to the foot, which leaves more. Its write asks for the
    /// row the cleared ones start on.
    height: Option<u16>,
}

/// Whether tmux answers.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum Answers {
    /// Nothing has come yet.
    #[default]
    Unknown,
    /// One has come since the last question.
    Now,
    /// The last one came before the last question.
    Before,
    /// None came in time, so it is not asked.
    Never,
    /// The app is closing and asks nothing more.
    Ended { ignored: bool },
}

/// Whether the footer may be somewhere else than the last answers told.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, PartialOrd, Ord)]
enum Doubt {
    #[default]
    None,
    /// It has moved since.
    Moved,
    /// The app was told another size, and the footer has not been looked for since.
    Resized,
}

/// What tmux was asked about its size, and what it said.
#[derive(Clone, Debug, Default)]
pub(super) struct SizeCheck {
    asked: Option<Asked>,
    /// Its answer comes before all others.
    probe: Option<Probe>,
    probe_due_ms: u64,
    /// Answers to come that nobody waits for.
    owed: usize,
    answers: Answers,
    /// When the first question went out that has had no answer since.
    unanswered_since_ms: Option<u64>,
    /// The size of the pane where it is another one than the app was told, and that one.
    pane: Option<(Size, Size)>,
    look_again_ms: Option<u64>,
    /// A frame was left out, or the last one is not on the screen as it was drawn.
    owes_frame: bool,
    /// The last write took rows of the footer to be off a screen of the size it was made for.
    hides_rows: bool,
    doubt: Doubt,
    drawn: Drawn,
    blank: Option<Blank>,
    /// Columns written on each of its rows up to the last write, at most.
    widths: Vec<u16>,
}

impl SizeCheck {
    /// Whether the terminal was asked and has never answered. One that was asked nothing here may
    /// well answer other questions.
    const fn was_ignored(&self) -> bool {
        match self.answers {
            Answers::Unknown => self.unanswered_since_ms.is_some(),
            Answers::Never => true,
            Answers::Now | Answers::Before => false,
            Answers::Ended { ignored } => ignored,
        }
    }

    /// Whether the last write's answers are still to come.
    pub(super) const fn waits(&self) -> bool {
        matches!(self.asked, Some(Asked { whole: true, .. }))
    }

    /// Whether questions about the footer's place are out, or a part of them.
    pub(super) const fn is_asked(&self) -> bool {
        self.asked.is_some()
    }

    /// Whether the app is closing.
    pub(super) const fn is_ended(&self) -> bool {
        matches!(self.answers, Answers::Ended { .. })
    }

    /// The footer's rows are made anew.
    pub(super) const fn note_new_rows(&mut self) {
        self.drawn = Drawn::Rows;
    }

    /// Lines are put above the footer's rows.
    pub(super) fn note_print(&mut self) {
        if self.drawn == Drawn::Changes {
            self.drawn = Drawn::Print;
        }
    }

    pub(super) const fn note_resize(&mut self) {
        self.doubt = Doubt::Resized;
    }

    /// The footer is put in a new place.
    pub(super) fn note_move(&mut self) {
        self.doubt = self.doubt.max(Doubt::Moved);
    }

    /// The footer gets another height. One that changes with every print would be asked about all the
    /// time, so a frame that was left out for the last answers comes first.
    pub(super) fn note_new_height(&mut self) {
        if !self.owes_frame {
            self.note_move();
        }
    }

    /// The blank rows the last write left are not right above the footer.
    pub(super) const fn pass_blank_rows(&mut self) {
        self.blank = None;
    }

    pub(super) const fn note_hidden_rows(&mut self) {
        self.hides_rows = true;
    }

    pub(super) const fn owe_frame(&mut self) {
        self.owes_frame = true;
    }

    /// Whether a frame has to be drawn again; it is about to be.
    pub(super) const fn pay_frame(&mut self) {
        self.owes_frame = false;
    }

    /// This for the main screen again, of which `main` was kept.
    pub(super) fn back_on(self, main: Self) -> Self {
        let Self { hides_rows, drawn, blank, widths, .. } = main;
        Self { hides_rows, drawn, blank, widths, ..self }
    }

    /// Forget the open questions: the footer is not where they could tell anything about.
    pub(super) fn drop_questions(&mut self) {
        self.blank = None;
        if let Some(asked) = self.asked.take() {
            self.owed += asked.open;
        }
    }

    /// Put the questions around `bytes`, which go out at `now_ms`.
    fn ask(&mut self, bytes: &[u8], told: Size, now_ms: u64) -> Vec<u8> {
        self.forget_lost_probe(now_ms);
        let mut out = Vec::with_capacity(bytes.len() + 2 * QUESTION.len());
        self.unanswered_since_ms.get_or_insert(now_ms);
        let asked = self.asked.get_or_insert_with(|| {
            out.extend_from_slice(QUESTION);
            Asked {
                at_ms: now_ms,
                told,
                first: None,
                row: None,
                open: 1,
                drawn: false,
                whole: false,
            }
        });
        out.extend_from_slice(bytes);
        out.extend_from_slice(QUESTION);
        asked.at_ms = now_ms;
        asked.open += 1;
        asked.drawn |= !bytes.is_empty();
        asked.whole = true;
        if self.answers == Answers::Now {
            self.answers = Answers::Before;
        }
        self.look_again_ms = None;
        out
    }

    /// The terminal took only the first `taken` of `bytes`: a question in the others is not out, and
    /// goes with the end of what is still to be sent. A probe does not.
    pub(super) fn cut(&mut self, bytes: &[u8], taken: usize) {
        let unsent = bytes
            .windows(QUESTION.len())
            .enumerate()
            .filter(|(at, window)| *window == QUESTION && at + QUESTION.len() > taken)
            .count();
        if unsent == 0 {
            return;
        }
        let Some(asked) = &mut self.asked else {
            self.probe = None;
            return;
        };
        asked.open = asked.open.saturating_sub(unsent);
        asked.whole = false;
        if asked.open == 0 && asked.first.is_none() {
            self.asked = None;
        }
    }
}

/// Whether `piece` is a question of this kind.
pub(super) fn is_question(piece: &[u8]) -> bool {
    piece == QUESTION
}

impl SplitFooter {
    /// Whether a write asks the terminal for its size.
    pub(super) fn asks(&self) -> bool {
        self.check.doubt != Doubt::None && self.may_ask()
    }

    fn may_ask(&self) -> bool {
        self.reflow == Reflow::Tmux
            && self.overlay.as_ref().is_none_or(|overlay| {
                let main = &overlay.main.check;
                main.drawn == Drawn::Print || main.blank.is_some()
            })
            && !matches!(self.check.answers, Answers::Never | Answers::Ended { .. })
    }

    /// The write has cleared the screen from the cursor's row down, for a footer of `height` rows that
    /// goes to the foot. Without an answer nobody knows how many blank rows that leaves above it, and
    /// they stay.
    pub(super) fn ask_blank_rows(&mut self, out: &mut Vec<u8>, height: u16) {
        let before = std::mem::take(&mut self.spare);
        if self.asks() && self.check.asked.is_none() {
            self.check.blank = Some(Blank { before, height: Some(height) });
            out.extend_from_slice(ROW_QUESTION);
        } else {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
    }

    /// Do not count on the blank rows above the footer before the write's answers are in.
    pub(super) fn doubt_blank_rows(&mut self) {
        let before = std::mem::take(&mut self.spare);
        self.check.blank = Some(Blank { before, height: None });
    }

    /// The write was read at the size it was made for, a screen of `rows` rows, and `row` is the first
    /// one it cleared.
    fn count_blank_rows(&mut self, blank: Blank, row: Option<u16>, rows: u16) {
        let room = rows - self.height(rows);
        let Some(height) = blank.height else {
            self.spare = self.spare.saturating_add(blank.before).min(room);
            return;
        };
        let Some(row) = row else {
            self.above = self.above.max(Above::LinesFurtherUp);
            return;
        };
        let above = rows - height;
        let left = blank.before.saturating_add(above.saturating_sub(row)).min(above);
        let spare = self.spare.saturating_add(left);
        self.spare = spare.min(room);
        // The footer has grown since and scrolled the others off. They come back with its hidden rows.
        let hidden = spare - self.spare;
        if hidden > 0 {
            let older = if left == above { self.stale } else { 0 };
            self.stale = older.saturating_add(hidden);
        }
    }

    /// No answer comes any more.
    fn forget_blank_rows(&mut self) {
        if self.check.blank.take().is_some() {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        if let Some(overlay) = &mut self.overlay {
            overlay.main.forget_blank_rows();
        }
    }

    /// The answers about the last write do not come.
    fn give_up_on_answers(&mut self) {
        if matches!(self.check.answers, Answers::Unknown | Answers::Never) {
            self.forget_blank_rows();
        }
        self.check.drop_questions();
        match self.check.answers {
            Answers::Unknown | Answers::Never => self.check.answers = Answers::Never,
            Answers::Ended { .. } => {}
            // Printed lines may be anywhere on the screen.
            Answers::Before => self.lose(),
            Answers::Now => {
                // Those that came were for these questions.
                self.check.owed = 0;
                self.lose();
            }
        }
    }

    /// `bytes` with the questions around them where `asks` or where they end a write that asked.
    pub(super) fn checked(
        &mut self,
        bytes: Vec<u8>,
        asks: bool,
        told: Size,
        now_ms: u64,
    ) -> Vec<u8> {
        if bytes.is_empty() {
            return bytes;
        }
        if !(asks || self.check.asked.is_some()) {
            self.forget_what_was_drawn();
            return bytes;
        }
        self.check.ask(&bytes, told, now_ms)
    }

    /// The answers to come are not about the last write.
    fn forget_what_was_drawn(&mut self) {
        self.check.hides_rows = false;
        self.check.drawn = Drawn::Changes;
        if let Some(overlay) = &mut self.overlay {
            overlay.main.forget_what_was_drawn();
        }
    }

    /// The questions around the last write were answered with `first` and `last`, and the one for the
    /// cursor's row with `row`; it was one that has `drawn` something, or there was none between them.
    fn answered(&mut self, first: Size, last: Size, row: Option<u16>, drawn: bool) {
        if let Some(overlay) = &mut self.overlay {
            overlay.main.answered(first, last, row, drawn);
            if first != last || self.placed != Some(first) {
                self.repaint = true;
                self.check.owe_frame();
            }
            return;
        }
        if drawn {
            self.was_read_at(first, last, row);
        } else {
            self.since.add(first);
            self.since.add(last);
        }
        self.check.hides_rows = false;
        self.check.drawn = Drawn::Changes;
    }

    /// The last write was read by a pane that had the size `first` at its start and `last` at its end.
    fn was_read_at(&mut self, first: Size, last: Size, row: Option<u16>) {
        let Some((width, rows)) = self.placed else { return };
        let blank = self.check.blank.take();
        if self.stands(first) && first == last {
            if let Some(blank) = blank {
                self.count_blank_rows(blank, row, rows);
            }
            return;
        }
        // Blank rows are counted on a screen of the size the write was made for, and a wrapped row that
        // is left right above the footer takes some of them when it is joined.
        if self.spare > 0 || blank.is_some() || columns_differ(first, last, width) {
            self.spare = 0;
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        let columns = first.0.min(last.0);
        // It showed them, and they are erased.
        if self.check.hides_rows && first.1.max(last.1) > rows {
            self.stale = 0;
        }
        // A print counts the footer's screen rows from the last one up, and wrapped ones are more.
        let above_some = self.check.drawn == Drawn::Print && columns < width;
        self.note_widths(first == last);
        let wrapped = if last.0 < first.0 || above_some { self.rows_wrapped(columns) } else { 0 };
        // tmux cuts what is drawn past its edge. Of a row drawn before the pane got narrower it makes
        // more than one, but nobody knows which ones were.
        // On one shorter than the write was made for the way down ends early, and the last rows are drawn
        // over each other: it is not known which are there. None counts as wrapped then where that would
        // make for blank rows above the footer. Nor is it known what a print among wrapped rows left.
        let unknown =
            (first.1.min(last.1) < rows && self.stays_at_the_foot()) || (above_some && wrapped > 0);
        let known = if unknown { 1 } else { columns };
        self.painted.iter_mut().for_each(|row| row.cut(known));
        // A shorter pane dropped rows from under the cursor, wherever that was. In a narrower one the
        // rows below the cursor became more, and the way down ended that much above the last. Shorter and
        // narrower than the footer was made for, it shows only the last rows. What is left for certain
        // counts as the footer; rows of it above that stay, and no printed line goes.
        let height = self.height(rows);
        let shown = if last.1 < first.1 || columns < width { height.min(first.1) } else { height };
        let missed = first.1.saturating_sub(last.1).saturating_add(wrapped);
        let left = shown - missed.min(shown - 1);
        let gone = height - left;
        // The last printed line can have gone over a row that was wrapped, and the rows that one goes on
        // in are part of the line then: a wider pane joins them. All of them may be more than the footer.
        let below = if above_some { gone.max(wrapped) } else { gone };
        // A caret is counted from the footer's last row, so it can be above what is left.
        self.cursor_above = self.cursor_above.max(below.saturating_sub(self.cursor.row));
        if gone > 0 {
            self.painted.drain(..usize::from(gone).min(self.painted.len()));
            self.check.widths.drain(..usize::from(gone).min(self.check.widths.len()));
            self.cursor.row = self.cursor.row.saturating_sub(gone);
            self.placed = Some((columns, left));
            self.since = Since::only((columns, left));
            self.stale = 0;
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        self.since.add(first);
        self.since.add(last);
        self.repaint = true;
        self.check.owe_frame();
    }

    /// Rows a pane `columns` wide can have added to the footer's own.
    fn rows_wrapped(&self, columns: u16) -> u16 {
        self.check.widths.iter().map(|written| written.div_ceil(columns.max(1)).max(1) - 1).sum()
    }

    /// Keep how wide the footer's rows are, those from before the last write as well unless it made
    /// them all anew.
    fn note_widths(&mut self, whole: bool) {
        let widths = &mut self.check.widths;
        if whole && self.check.drawn == Drawn::Rows {
            widths.clear();
        }
        let widest = widths.iter().copied().max().unwrap_or(0);
        if widths.len() != self.painted.len() {
            widths.clear();
            widths.resize(self.painted.len(), widest);
        }
        for (width, row) in widths.iter_mut().zip(&self.painted) {
            *width = row.written().max(*width);
        }
    }

    /// Go up to the footer's first cell from the row the cursor counts as being on.
    ///
    /// How many screen rows that is depends on the width the pane has when it reads this.
    pub(super) fn climb(&self, out: &mut Vec<u8>, columns: u16) {
        let widths = &self.check.widths;
        let widest = widths.iter().copied().max().unwrap_or(0);
        for row in (0..=usize::from(self.cursor.row)).rev() {
            let known = if widths.len() == self.painted.len() { widths.get(row) } else { None };
            let painted = self.painted.get(row).map_or(0, PaintedRow::written);
            let width = painted.max(known.copied().unwrap_or(widest));
            bytes::to_line_start(out, usize::from(width.div_ceil(columns.max(1))));
            if row > 0 {
                out.extend_from_slice(b"\x1b[A");
            }
        }
    }
}

impl NativeTerminal {
    /// The size the app was told: the one its terminal device has.
    pub(super) fn told_dimensions(&self) -> Size {
        let size = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.platform().size(),
            NativeTerminalBackend::Injected { platform, .. } => platform.size(),
        };
        size.ok()
            .filter(|size| size.is_valid())
            .map_or_else(|| self.terminal_dimensions(), |size| (size.columns, size.rows))
    }

    /// The terminal's size now, which can be ahead of the size the app has laid out for, and in tmux
    /// ahead of the size it was told.
    pub(super) fn live_dimensions(&self) -> Size {
        let told = self.told_dimensions();
        let pane = self.split_footer.as_ref().and_then(|footer| footer.check.pane);
        pane.filter(|(_, then)| *then == told).map_or(told, |(pane, _)| pane)
    }

    /// Whether a frame is held back for tmux's answers about the last write.
    pub(crate) fn footer_holds_frame(&self) -> bool {
        self.footer_asked_ms()
            .is_some_and(|asked| self.runtime_now_ms().saturating_sub(asked) < FRAME_WAIT_MS)
    }

    /// Whether prints and changes of the footer's height wait for those answers.
    pub(crate) fn footer_holds_operation(&self) -> bool {
        self.footer_asked_ms().is_some()
    }

    fn footer_asked_ms(&self) -> Option<u64> {
        let check = &self.split_footer.as_ref()?.check;
        check.asked.filter(|asked| asked.whole).map(|asked| asked.at_ms)
    }

    /// When to look after the questions next.
    pub(in crate::terminal) fn footer_check_due_ms(&self) -> Option<u64> {
        if self.footer_is_to_be_found() {
            return Some(self.runtime_now_ms());
        }
        let footer = self.split_footer.as_ref()?;
        let wait = self.footer_asked_ms().map(|asked| asked.saturating_add(ANSWER_WAIT_MS));
        let check = wait.or(footer.check.look_again_ms);
        check.into_iter().chain(footer.waiting_due_ms()).min()
    }

    /// Whether tmux's pane has another size and the footer has to be put in its place there. That is a
    /// write of its own: what the footer grows into has to be known as blank first.
    fn footer_is_to_be_found(&self) -> bool {
        let size = self.live_dimensions();
        self.terminal_dimensions() == size
            && self.split_footer.as_ref().is_some_and(|footer| {
                footer.check.doubt == Doubt::Resized
                    && footer.stays_at_the_foot()
                    && !footer.check.waits()
                    && footer.placed.is_some()
                    && !footer.stands(size)
                    && footer.asks()
            })
    }

    fn find_footer(&mut self) {
        let cancel = std::sync::Arc::clone(&self.cancel);
        // Tried once: a terminal that refuses it is not to be asked again and again.
        if let Some(footer) = &mut self.split_footer {
            footer.check.doubt = Doubt::Moved;
        }
        self.retire_footer_graphics(&cancel);
        let found = self.footer_operation(&cancel, |footer, size| {
            let mut out = super::BEGIN_SYNCHRONIZED.to_vec();
            footer.settle(&mut out, size);
            out.extend_from_slice(super::END_SYNCHRONIZED);
            out
        });
        if let Err(error) = found {
            // The next write looks for it.
            tracing::debug!(event = "sytui.terminal.footer-not-found", reason = error.message());
        }
    }

    /// Whether [`Self::check_due_footer_size`] has something to do.
    pub(crate) fn footer_check_is_due(&self) -> bool {
        self.footer_check_due_ms().is_some_and(|due| self.runtime_now_ms() >= due)
    }

    /// Give up on answers that do not come, and ask again where the pane had another size than told.
    pub(crate) fn check_due_footer_size(&mut self) {
        if !self.footer_check_is_due() {
            return;
        }
        if self.footer_is_to_be_found() {
            self.find_footer();
            return;
        }
        let now = self.runtime_now_ms();
        let waiting = self.split_footer.as_ref().and_then(SplitFooter::waiting_due_ms);
        if waiting.is_some_and(|due| now >= due) {
            self.draw_waiting_frame();
            return;
        }
        let told = self.told_dimensions();
        let Some(footer) = &mut self.split_footer else { return };
        if footer.check.waits() {
            footer.give_up_on_answers();
            self.ask_for_repaint();
            return;
        }
        footer.check.look_again_ms = None;
        if footer.check.pane.is_none_or(|(_, then)| then != told) {
            return;
        }
        let cancel = std::sync::Arc::clone(&self.cancel);
        let asked = self.follow_footer_write(|terminal| {
            let Some(footer) = &mut terminal.split_footer else { return Ok(()) };
            let bytes = footer.check.ask(b"", told, now);
            terminal.write_split_bytes(bytes, &cancel)
        });
        if let (Err(error), Some(footer)) = (asked, &mut self.split_footer) {
            tracing::debug!(event = "sytui.terminal.size-not-asked", reason = error.message());
            footer.check.look_again_ms = Some(now.saturating_add(ANSWER_WAIT_MS));
        }
    }

    /// The app is closing: its last prints wait for no answer and ask nothing.
    pub(crate) fn end_footer_answers(&mut self) {
        let Some(footer) = &mut self.split_footer else { return };
        if matches!(footer.check.answers, Answers::Ended { .. }) {
            return;
        }
        let ignored = footer.check.was_ignored();
        let waited = footer.check.waits();
        if waited {
            footer.give_up_on_answers();
        } else {
            footer.forget_blank_rows();
            footer.check.drop_questions();
        }
        footer.check.answers = Answers::Ended { ignored };
        if waited {
            self.ask_for_repaint();
        }
    }

    /// How much of `most` the terminal still gets for its last answers, `None` for one that never
    /// answered about the footer. One question may have been without an answer for a while already.
    pub(in crate::terminal) fn footer_answer_wait(&self, most: Duration) -> Option<Duration> {
        let check = &self.split_footer.as_ref()?.check;
        let waited = check
            .unanswered_since_ms
            .map_or(0, |since| self.runtime_now_ms().saturating_sub(since));
        (!check.was_ignored()).then(|| most.saturating_sub(Duration::from_millis(waited)))
    }

    /// Let `ms` go by, and what is due then happen.
    #[cfg(test)]
    pub(crate) fn pass_time_for_test(&mut self, ms: u64) {
        self.runtime_kitty_clock.set_for_test(self.runtime_now_ms() + ms);
        self.check_due_footer_size();
    }

    /// Suspending discarded the answers on the way.
    pub(in crate::terminal) fn forget_footer_questions(&mut self) {
        if let Some(footer) = &mut self.split_footer {
            footer.check.asked = None;
            footer.check.probe = None;
            footer.check.owed = 0;
            footer.check.unanswered_since_ms = None;
            footer.forget_blank_rows();
        }
    }

    /// Take in an answer about the size or the cursor's row; returns whether it was one.
    pub(in crate::terminal) fn take_footer_size(
        &mut self,
        record: &sytui_terminal::TerminalInputEvent,
    ) -> bool {
        if let Some(row) = answered_row(record) {
            return self.take_footer_row(row);
        }
        let Some(size) = answered_size(record) else { return false };
        let now = self.runtime_now_ms();
        let told_now = self.told_dimensions();
        let Some(footer) = self.footer_mut() else { return false };
        footer.check.unanswered_since_ms = None;
        if let Some(probe) = footer.check.probe.take() {
            footer.probed(probe, size, told_now, now);
            return true;
        }
        let check = &mut footer.check;
        if !matches!(check.answers, Answers::Ended { .. }) {
            check.answers = Answers::Now;
        }
        if check.owed > 0 {
            check.owed -= 1;
            return true;
        }
        let Some(asked) = &mut check.asked else { return false };
        let first = *asked.first.get_or_insert(size);
        asked.open = asked.open.saturating_sub(1);
        if asked.open > 0 || !asked.whole {
            return true;
        }
        let Asked { told, drawn, row, .. } = *asked;
        check.asked = None;
        // The device has changed since: what it says is newer.
        check.pane = (size != told && told == told_now).then_some((size, told));
        check.look_again_ms = check.pane.map(|_| now.saturating_add(LOOK_AGAIN_MS));
        footer.answered(first, size, row, drawn);
        if first == size && size == told_now && footer.stands(size) {
            footer.check.doubt = Doubt::None;
        } else {
            footer.check.note_move();
        }
        let above_footer = footer.cursor_above > 0;
        if footer.check.owes_frame && footer.check.pane.is_none() {
            self.ask_for_repaint();
        }
        if above_footer {
            self.leave_printed_lines();
        }
        true
    }

    /// The cursor was on `row`. The answer comes between those about the size, so one that comes while
    /// older ones are still owed is as old as they are.
    fn take_footer_row(&mut self, row: u16) -> bool {
        let Some(footer) = self.footer_mut() else { return false };
        if footer.reflow != Reflow::Tmux {
            return false;
        }
        let check = &mut footer.check;
        if check.owed == 0
            && let Some(asked) = &mut check.asked
            && asked.first.is_some()
        {
            asked.row = Some(row);
        }
        true
    }

    /// Take the cursor off the printed lines at once: a pane that gets shorter again would drop those
    /// below it.
    fn leave_printed_lines(&mut self) {
        let cancel = std::sync::Arc::clone(&self.cancel);
        let left = self.follow_footer_write(|terminal| {
            let mut out = Vec::new();
            if let Some(footer) = &mut terminal.split_footer {
                footer.come_down(&mut out);
            }
            terminal.write_split_bytes(out, &cancel)
        });
        if let Err(error) = left {
            tracing::debug!(event = "sytui.terminal.footer-not-left", reason = error.message());
        }
    }
}

fn columns_differ(first: Size, last: Size, columns: u16) -> bool {
    first.0 != columns || last.0 != columns
}

fn answered_size(record: &sytui_terminal::TerminalInputEvent) -> Option<Size> {
    use sytui_terminal::{InputEvent, InputReplyKind};
    let InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } = &record.event else {
        return None;
    };
    let (rows, columns) = payload.strip_prefix("8;").filter(|_| command == "t")?.split_once(';')?;
    let side = |text: &str| text.parse::<u16>().ok().filter(|&side| side > 0);
    Some((side(columns)?, side(rows)?))
}

/// The row of a cursor in the first column, from zero.
fn answered_row(record: &sytui_terminal::TerminalInputEvent) -> Option<u16> {
    use sytui_terminal::{InputEvent, InputReplyKind};
    let InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } = &record.event else {
        return None;
    };
    let (row, column) =
        sytui_terminal::parse_cursor_position_report(payload).filter(|_| command == "R")?;
    if column == 1 { row.checked_sub(1) } else { None }
}
