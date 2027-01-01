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
//! waits for, whose answer only tells that there is a doubt. Where tmux answers fast, those that nobody
//! waits for ask themselves: the way down of a write that asks moves no row into the scrollback.
//! One write goes up to the footer's top once and only down from there, so a write that is read at two
//! sizes erases no line itself.
//!
//! A write that puts the footer in a new place also asks for the cursor's row where it has cleared what
//! was there. How many blank rows that leaves above the footer is measured so and not worked out from
//! how the rows of the old one were wrapped: they are deleted later, and one too many is a printed line.

mod answer;
mod first;
mod probe;
mod rows;

use std::time::Duration;

use sytui_terminal::TerminalPlatform;

use super::{Above, NativeTerminal, NativeTerminalBackend, Reflow, SplitFooter};
use answer::{answered_corner, answered_row, answered_size};
use probe::Probe;

type Size = (u16, u16);

/// tmux answers with `CSI 8 ; rows ; columns t`.
const QUESTION: &[u8] = b"\x1b[18t";
/// Answered with `CSI row ; column R`. The column is always the first.
const ROW_QUESTION: &[u8] = b"\x1b[6n";
/// Ghostty answers that one with the size it has a moment later. The cursor's place in the last corner is
/// from when it reads this: `CSI rows ; columns R`.
const CORNER_QUESTION: &[u8] = b"\x1b7\x1b[9999;9999H\x1b[6n\x1b8";
const RESTORE_CURSOR: &[u8] = b"\x1b8";
/// How long a frame is kept back for the answers. One that comes later is left out and drawn once
/// they are in: the host reads no further input while a key waits for its frame.
const FRAME_WAIT_MS: u64 = 20;
/// How long a print or a change of the height waits, and when a tmux that never answered counts as
/// one that does not.
const ANSWER_WAIT_MS: u64 = 2_000;
/// When to look again whether a pane is back at the size the app was told: tmux says nothing then.
const LOOK_AGAIN_MS: u64 = 50;

/// How long after a write the app can be told of a size the terminal had by then, also over a network.
pub(super) const NOTICE_MS: u64 = 100;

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
    /// It made them anew, as text that a terminal of any width shows in full.
    Text,
    /// It wrote on them and left them as wide as they were, with the cursor in its cell.
    Same,
}

/// The blank rows above the footer a write leaves, for its answers to tell.
#[derive(Clone, Copy, Debug)]
struct Blank {
    /// Those that were there before, right above the rows it cleared.
    before: u16,
    /// The rows of a footer that goes from there to the foot, which leaves more. Its write asks for the
    /// row the cleared ones start on.
    height: Option<u16>,
    /// The write has put lines between them and the footer.
    passed: bool,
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
    /// How long the last answers took.
    took_ms: Option<u64>,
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
    /// When the last write went out that the terminal did not tell its size at.
    untold_ms: Option<u64>,
    /// The size the last print was made for where the app had yet to hear of it.
    ahead: Option<Size>,
    /// Not all rows below the lines are the footer's for certain, until it is put in a new place.
    rows_in_doubt: bool,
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
        if self.drawn != Drawn::Rows {
            self.drawn = Drawn::Print;
        }
    }

    /// It is `now_ms`, and the app has been told of every size from before the last moment.
    pub(super) fn pass_time(&mut self, now_ms: u64) {
        self.untold_ms = self.untold_ms.filter(|wrote| now_ms.saturating_sub(*wrote) < NOTICE_MS);
    }

    /// Whether the terminal may have read the last write at a size the app has not been told of.
    pub(super) const fn wrote_untold(&self) -> bool {
        self.rows_in_doubt || self.untold_ms.is_some()
    }

    /// A print or another height is written for a terminal of `size`, and the app has laid out for `known`.
    pub(super) fn note_size(&mut self, size: Size, known: Size) {
        self.ahead = (size != known).then_some(size);
    }

    /// Whether the last print was made for `size` before the app heard of that.
    pub(super) fn was_ahead_at(&self, size: Size) -> bool {
        self.ahead == Some(size)
    }

    pub(super) const fn note_resize(&mut self) {
        self.doubt = Doubt::Resized;
        self.ahead = None;
    }

    /// Fewer of the rows on the screen are the footer's for certain than it was made with.
    pub(super) const fn doubt_rows(&mut self) {
        self.rows_in_doubt = true;
    }

    /// The footer is put in a new place, and all its rows are known.
    pub(super) const fn note_place(&mut self) {
        self.rows_in_doubt = false;
    }

    /// The footer may have moved.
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

    /// A frame that nobody waits for goes out: it asks where the answers come fast.
    pub(super) fn note_idle_frame(&mut self) {
        if self.took_ms.is_some_and(|took| took < FRAME_WAIT_MS) {
            self.note_move();
        }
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
    fn ask(&mut self, question: &'static [u8], bytes: &[u8], told: Size, now_ms: u64) -> Vec<u8> {
        self.forget_lost_probe(now_ms);
        let mut out = Vec::with_capacity(bytes.len() + 2 * question.len());
        self.unanswered_since_ms.get_or_insert(now_ms);
        // The last write was cut short in a question: the cursor is still in the corner.
        let bytes = bytes.strip_prefix(RESTORE_CURSOR).map_or(bytes, |rest| {
            out.extend_from_slice(RESTORE_CURSOR);
            rest
        });
        let asked = self.asked.get_or_insert_with(|| {
            out.extend_from_slice(question);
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
        out.extend_from_slice(question);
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
        // The corner is answered before the cursor goes back.
        let asked_by = CORNER_QUESTION.len() - RESTORE_CURSOR.len();
        let unsent: usize = [QUESTION, &CORNER_QUESTION[..asked_by]]
            .into_iter()
            .map(|question| {
                bytes
                    .windows(question.len())
                    .enumerate()
                    .filter(|(at, window)| *window == question && at + question.len() > taken)
                    .count()
            })
            .sum();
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

impl Reflow {
    /// What a terminal is asked for its size with.
    const fn size_question(self) -> &'static [u8] {
        match self {
            Self::Ghostty => CORNER_QUESTION,
            _ => QUESTION,
        }
    }
}

/// Whether `piece` is a question of this kind.
pub(super) fn is_question(piece: &[u8]) -> bool {
    piece == QUESTION
}

impl SplitFooter {
    /// Whether a write asks the terminal for its size. In Ghostty one that only changes the footer's rows
    /// where they stand does not: it stays within them, and the way up later goes over a row only where that
    /// is wrapped (see `climb_by_cells`), also if a narrower screen has cut the rows.
    pub(super) fn asks(&self) -> bool {
        self.check.doubt != Doubt::None
            && self.may_ask()
            && (self.reflow != Reflow::Ghostty || self.check.drawn != Drawn::Changes)
    }

    /// Whether a write that puts the footer in a new place or prints asks.
    pub(super) fn may_ask(&self) -> bool {
        self.reflow.tells_its_size()
            && self.overlay.as_ref().is_none_or(|overlay| {
                let main = &overlay.main.check;
                main.drawn == Drawn::Print || main.blank.is_some()
            })
            && !matches!(self.check.answers, Answers::Never | Answers::Ended { .. })
    }

    /// The blank rows the last write left are not right above the footer. In tmux they are not counted then.
    pub(super) fn pass_blank_rows(&mut self) {
        if self.reflow == Reflow::Tmux {
            self.check.blank = None;
        } else if let Some(blank) = &mut self.check.blank {
            blank.passed = true;
        }
    }

    /// The write has cleared the screen from the cursor's row down, for a footer of `height` rows that
    /// goes to the foot. Without an answer nobody knows how many blank rows that leaves above it, and
    /// they stay.
    pub(super) fn ask_blank_rows(&mut self, out: &mut Vec<u8>, height: u16) {
        let before = std::mem::take(&mut self.spare);
        if self.may_ask() && self.check.asked.is_none() {
            self.check.blank = Some(Blank { before, height: Some(height), passed: false });
            out.extend_from_slice(ROW_QUESTION);
        } else {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
    }

    /// Do not count on the blank rows above the footer before the write's answers are in.
    pub(super) fn doubt_blank_rows(&mut self) {
        let before = std::mem::take(&mut self.spare);
        self.check.blank = Some(Blank { before, height: None, passed: false });
    }

    /// The write was read at the size it was made for, a screen of `rows` rows, and `row` is the first
    /// one it cleared.
    fn count_blank_rows(&mut self, blank: Blank, row: Option<u16>, rows: u16) {
        let room = rows - self.height(rows);
        let Some(height) = blank.height else {
            if blank.passed {
                self.note_passed_rows(blank.before);
                return;
            }
            self.spare = self.spare.saturating_add(blank.before).min(room);
            return;
        };
        let Some(row) = row else {
            self.above = self.above.max(Above::LinesFurtherUp);
            return;
        };
        let above = rows - height;
        let all = blank.before.saturating_add(above.saturating_sub(row));
        let left = all.min(above);
        // Some have left the screen, and come back below the lines when it gets taller.
        self.note_passed_rows(if blank.passed { all } else { all - left });
        if blank.passed {
            return;
        }
        let spare = self.spare.saturating_add(left);
        self.spare = spare.min(room);
        // The footer has grown since and scrolled the others off. They come back with its hidden rows.
        let hidden = spare - self.spare;
        if hidden > 0 {
            let older = if left == above { self.stale } else { 0 };
            self.stale = older.saturating_add(hidden);
        }
    }

    /// There are `count` blank rows above the lines the last write put above the footer.
    fn note_passed_rows(&mut self, count: u16) {
        if count > 0 {
            self.above = self.above.max(Above::LinesFurtherUp);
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
        // A question by itself has moved nothing. tmux is asked by one when its pane has another size.
        let moved = self.reflow == Reflow::Tmux || self.check.asked.is_none_or(|asked| asked.drawn);
        if matches!(self.check.answers, Answers::Unknown | Answers::Never) {
            self.forget_blank_rows();
        }
        self.check.drop_questions();
        match self.check.answers {
            Answers::Unknown | Answers::Never => self.check.answers = Answers::Never,
            // Printed lines may be anywhere on the screen.
            Answers::Before if moved => self.lose(),
            Answers::Before | Answers::Ended { .. } => {}
            Answers::Now => {
                // Those that came were for these questions.
                self.check.owed = 0;
                if moved {
                    self.lose();
                }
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
        self.check.note_write(now_ms);
        if !(asks || self.check.asked.is_some()) {
            self.forget_what_was_drawn();
            return bytes;
        }
        self.check.ask(self.reflow.size_question(), &bytes, told, now_ms)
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
            self.check.untold_ms = None;
            self.was_read_at(first, last, row);
        } else {
            self.since.add(first);
            self.since.add(last);
        }
        self.check.hides_rows = false;
        self.check.drawn = Drawn::Changes;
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
    /// write of its own: what the footer grows into has to be known as blank first. In Ghostty it is one
    /// before anything was drawn on the footer: later it would be gone from the screen for a moment.
    fn footer_is_to_be_found(&self) -> bool {
        let size = self.live_dimensions();
        self.terminal_dimensions() == size
            && self.split_footer.as_ref().is_some_and(|footer| {
                let first = || footer.shows_nothing() && !self.has_graphics_state();
                (footer.reflow == Reflow::Tmux || (footer.reflow == Reflow::Ghostty && first()))
                    && footer.check.doubt == Doubt::Resized
                    && footer.stays_at_the_foot()
                    && !footer.check.waits()
                    && footer.placed.is_some()
                    && !footer.stands(size)
                    && footer.may_ask()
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
        if let (Err(error), Some(footer)) = (self.ask_footer_size(), &mut self.split_footer) {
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
        let reflow = self.split_footer.as_ref().map(|footer| footer.reflow);
        let size = match reflow {
            Some(Reflow::Ghostty) => answered_corner(record),
            _ => answered_size(record),
        };
        let Some(size) = size else { return false };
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
        let Asked { told, drawn, row, at_ms, .. } = *asked;
        check.asked = None;
        check.took_ms = Some(now.saturating_sub(at_ms));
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
        if !footer.reflow.tells_its_size() {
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
