//! How many blank rows a write that puts the footer in a new place leaves above it.

use super::super::{Above, Reflow, SplitFooter};
use super::ROW_QUESTION;

/// The blank rows above the footer a write leaves, for its answers to tell.
#[derive(Clone, Copy, Debug)]
pub(super) struct Blank {
    /// Those that were there before, right above the rows it cleared.
    before: u16,
    /// The rows of a footer that goes from there to the foot, which leaves more. Its write asks for the
    /// row the cleared ones start on.
    height: Option<u16>,
    /// The write has put lines between them and the footer.
    passed: bool,
}

impl SplitFooter {
    /// The blank rows the last write left are not right above the footer. In tmux they are not counted then.
    pub(in crate::terminal::split_footer) fn pass_blank_rows(&mut self) {
        if self.reflow == Reflow::Tmux {
            self.check.blank = None;
        } else if let Some(blank) = &mut self.check.blank {
            blank.passed = true;
        }
    }

    /// The write has cleared the screen from the cursor's row down, for a footer of `height` rows that
    /// goes to the foot. Without an answer nobody knows how many blank rows that leaves above it, and
    /// they stay.
    pub(in crate::terminal::split_footer) fn ask_blank_rows(
        &mut self,
        out: &mut Vec<u8>,
        height: u16,
    ) {
        let before = std::mem::take(&mut self.spare);
        if self.may_ask() && self.check.asked.is_none() {
            self.check.blank = Some(Blank { before, height: Some(height), passed: false });
            out.extend_from_slice(ROW_QUESTION);
            self.top_row.note_other_question(self.check.now_ms);
        } else {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
    }

    /// Do not count on the blank rows above the footer before the write's answers are in.
    pub(in crate::terminal::split_footer) fn doubt_blank_rows(&mut self) {
        let before = std::mem::take(&mut self.spare);
        self.check.blank = Some(Blank { before, height: None, passed: false });
    }

    /// The write was read at the size it was made for, a screen of `rows` rows, and `row` is the first
    /// one it cleared.
    pub(super) fn count_blank_rows(&mut self, blank: Blank, row: Option<u16>, rows: u16) {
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
            if left < above {
                self.stale.clear();
            }
            self.stale.add_short(hidden);
        }
    }

    /// There are `count` blank rows above the lines the last write put above the footer.
    fn note_passed_rows(&mut self, count: u16) {
        if count > 0 {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
    }

    /// No answer comes any more.
    pub(super) fn forget_blank_rows(&mut self) {
        if self.check.blank.take().is_some() {
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        if let Some(overlay) = &mut self.overlay {
            overlay.main.forget_blank_rows();
        }
    }
}
