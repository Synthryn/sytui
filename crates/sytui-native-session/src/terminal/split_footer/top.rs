//! The screen row the footer starts at, for what is addressed outright: its pictures and the mouse.
//!
//! Text finds its way by moves from the cursor and needs no row. At the foot of the screen the row follows
//! from the footer's height. A footer that stays under the last line of a taller Kitty or Ghostty is asked
//! for its row where it is placed, and moves on from there with what is printed. Until the answer is in, the
//! footer is drawn with cells and the mouse is not over it.

use std::collections::VecDeque;

use super::asked::{ANSWER_WAIT_MS, ROW_QUESTION};
use super::bytes::{self, csi};
use super::place::Reflow;
use super::{NativeTerminal, SplitFooter};

/// How far the footer has moved down since a row was asked for, and the lowest it can have got.
#[derive(Clone, Copy, Debug)]
struct Moves {
    down: i32,
    /// The blank rows above it that this took. There were no more than the rows above the footer.
    blank: u16,
    lowest: u16,
}

impl Moves {
    /// Where the footer is now that started at `row`.
    fn from(self, row: u16) -> u16 {
        let missing = self.blank.saturating_sub(row);
        let row = i32::from(row) + self.down + i32::from(missing);
        u16::try_from(row.max(0)).unwrap_or(u16::MAX).min(self.lowest)
    }
}

/// A question for the cursor's row.
#[derive(Clone, Copy, Debug)]
struct Question {
    at_ms: u64,
    /// How the footer has moved since, or `None` where the answer is not for where it is now.
    moves: Option<Moves>,
}

/// The row of a footer that is not known to be at the foot.
#[derive(Clone, Debug, Default)]
pub(super) struct TopRow {
    known: Option<u16>,
    /// The footer has moved since the last question, as far as its rows were counted right.
    moved: bool,
    /// The one the pictures on the screen were placed for.
    pictures: Option<u16>,
    /// Those without an answer so far, in order.
    open: VecDeque<Question>,
}

impl TopRow {
    /// The footer is put in a new place.
    pub(super) fn forget(&mut self) {
        self.known = None;
        for question in &mut self.open {
            question.moves = None;
        }
    }

    /// Pictures are placed for a footer that starts at `row`.
    pub(super) const fn note_pictures(&mut self, row: u16) {
        self.pictures = Some(row);
    }

    /// The footer moves down by `rows`, or up, to the row `lowest` at most, and takes `blank` rows above it.
    pub(super) fn shift(&mut self, rows: i32, blank: u16, lowest: u16) {
        self.moved = true;
        self.known = self.known.map(|row| Moves { down: rows, blank, lowest }.from(row));
        for moves in self.open.iter_mut().filter_map(|question| question.moves.as_mut()) {
            let down = moves.down + rows;
            let by = i32::from(moves.lowest) + rows;
            let reached = u16::try_from(by.max(0)).unwrap_or(u16::MAX).min(lowest);
            *moves = Moves { down, blank: moves.blank.saturating_add(blank), lowest: reached };
        }
    }

    /// A question for the blank rows above the footer goes out at `now_ms`.
    pub(super) fn note_other_question(&mut self, now_ms: u64) {
        self.ask(now_ms, None);
    }

    fn ask(&mut self, now_ms: u64, moves: Option<Moves>) {
        // Those that old have no answer, and the next one is for another question.
        self.open.retain(|question| now_ms.saturating_sub(question.at_ms) < ANSWER_WAIT_MS);
        self.moved &= moves.is_none();
        self.open.push_back(Question { at_ms: now_ms, moves });
    }

    /// An answer: the cursor was on `row`. Returns whether it was asked for.
    fn answered(&mut self, row: u16) -> bool {
        let Some(question) = self.open.pop_front() else { return false };
        if let Some(moves) = question.moves {
            self.known = Some(moves.from(row));
        }
        true
    }

    /// Whether an answer can still come.
    fn waits(&self, now_ms: u64) -> bool {
        self.open.iter().any(|question| now_ms.saturating_sub(question.at_ms) < ANSWER_WAIT_MS)
    }

    /// This for the footer of the other screen. Answers come in order, whichever is shown.
    pub(super) fn on_another_screen(mut self) -> Self {
        self.forget();
        self.pictures = None;
        self
    }

    /// The answers on the way were discarded.
    pub(super) fn drop_questions(&mut self) {
        self.open.clear();
    }
}

impl SplitFooter {
    /// The screen row the footer starts at on a terminal of `size`, from zero, or will start at with the next
    /// write. `None` while it is not known.
    pub(super) fn top(&self, size: (u16, u16)) -> Option<u16> {
        let foot = size.1 - self.height(size.1);
        let at_foot = match self.placed {
            None => !self.settings.anchor_cursor,
            Some(_) if !self.stands(size) => self.goes_to_the_foot(size),
            Some(_) => self.at_bottom,
        };
        if at_foot {
            return Some(foot);
        }
        self.top_row.known.filter(|_| self.stands(size))
    }

    /// How much further down than its pictures were placed for the footer starts once `lines` are printed above
    /// it, which fit beside it. `None` while that is not known.
    pub(super) fn pictures_move_down(&self, size: (u16, u16), lines: &[String]) -> Option<u16> {
        let count: usize = lines.iter().map(|line| bytes::screen_rows(line, size.0)).sum();
        let down = count.saturating_sub(usize::from(self.spare));
        let lowest = size.1 - self.height(size.1);
        let top = usize::from(self.top(size)?).saturating_add(down).min(usize::from(lowest));
        u16::try_from(top).ok()?.checked_sub(self.top_row.pictures?)
    }

    /// Ask for the row of the cursor, which is in the footer's first cell, where pictures and the mouse have
    /// no other way to it.
    pub(super) fn ask_top(&mut self, out: &mut Vec<u8>) {
        if self.may_ask_top() {
            out.extend_from_slice(ROW_QUESTION);
            self.note_top_question(0);
        }
    }

    /// Ask again at the end of a frame: lines were printed since, or no answer has come because the terminal took
    /// only a part of that write.
    pub(super) fn ask_top_again(&mut self, frame: &mut Vec<u8>, size: (u16, u16)) {
        let now_ms = self.check.now_ms();
        if frame.is_empty()
            || !self.stands(size)
            || (self.top_row.known.is_some() && !self.top_row.moved)
            || self.top_row.waits(now_ms)
            || !self.may_ask_top()
        {
            return;
        }
        frame.push(b'\r');
        frame.extend_from_slice(ROW_QUESTION);
        csi(frame, u32::from(self.cursor.column), 'C');
        self.note_top_question(self.cursor.row);
    }

    fn may_ask_top(&self) -> bool {
        !self.at_bottom
            && !self.settings.anchor_cursor
            // In a single column every answer looks like one about the row.
            && self.placed.is_some_and(|(columns, _)| columns > 1)
            && matches!(self.reflow, Reflow::Kitty | Reflow::Ghostty)
            && !self.check.asks_nothing()
    }

    /// The question goes out with the cursor on the footer's `row`.
    fn note_top_question(&mut self, row: u16) {
        let Some((_, rows)) = self.placed else { return };
        let moves = Moves { down: -i32::from(row), blank: 0, lowest: rows - self.height(rows) };
        self.top_row.ask(self.check.now_ms(), Some(moves));
    }
}

impl NativeTerminal {
    /// The screen row what is being drawn starts at, from zero, or `None` while the footer's is not known.
    /// Everything that is addressed outright goes by this.
    pub(crate) fn top_row(&self) -> Option<u16> {
        let Some(footer) = &self.split_footer else { return Some(0) };
        footer.top(self.terminal_dimensions())
    }

    /// A frame has placed pictures, from that row on.
    pub(in crate::terminal) fn note_placed_pictures(&mut self) {
        if let Some(row) = self.top_row()
            && let Some(footer) = &mut self.split_footer
        {
            footer.top_row.note_pictures(row);
        }
    }

    /// The cursor was on `row`. An answer for the blank rows of a write comes between those about its size,
    /// so one that comes while older ones are still owed is as old as they are.
    pub(super) fn take_footer_row(&mut self, row: u16) -> bool {
        let Some(footer) = self.footer_mut() else { return false };
        let before = footer.top_row.known;
        let asked = footer.top_row.answered(row);
        let corrected = before.is_some() && before != footer.top_row.known;
        let sized = footer.reflow.tells_its_size();
        if sized {
            footer.check.note_row(row);
        }
        if corrected {
            // The pictures are on the rows counted before.
            self.ask_for_repaint();
        }
        asked || sized
    }
}
