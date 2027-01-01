//! Which rows of the footer there are after a tmux pane has read a frame at another size than that was made
//! for, or at two.
//!
//! A pane that gets shorter drops the rows below its cursor first and moves those at its top into the
//! scrollback for the rest. So how many of the footer's rows it still has depends on the row the cursor was
//! on, which is anywhere in the footer while a frame is read. Taken for fewer than there are, the others would
//! stay above the footer as an old copy of it. A frame of a tall footer asks for the size on some of its rows,
//! on its way up and on its way down, and the first other answer tells where the cursor was.

use super::super::bytes::{Cell, Mark, PaintedRow};
use super::super::climb::MOST_NARROWED;
use super::super::hidden::Rows;
use super::super::place::{Reflow, Since};
use super::super::{Above, SplitFooter};
use super::{Cells, QUESTION, Size, SizeCheck};

/// Rows a frame asks on each way, at most: the host gets every answer as an event, which takes it longer than
/// the row itself. As many rows as are between two of them can stay as an old copy.
const MOST_ASKED: u16 = 8;

/// What a frame went over, the rows it asked for the size on, and the answers.
#[derive(Clone, Debug, Default)]
pub(super) struct FrameSizes {
    over: Option<Rows>,
    /// From the cursor's row up to the first one, before what is there is erased.
    up: Vec<u16>,
    down: Vec<u16>,
    sizes: Vec<Size>,
}

/// Where the cursor was when the pane got its other size.
#[derive(Clone, Copy, Debug)]
enum Torn {
    /// On its way up over the old rows, on this one.
    Up(u16),
    /// On the first row, with all of them erased or about to be.
    Top,
    /// On this row, with the rows from there on still blank where the frame is not at its end.
    Down { row: u16, ends: bool },
}

impl FrameSizes {
    /// How many answers come between the two at the ends of the write. Those of one that goes on after another
    /// was cut short tell nothing.
    pub(super) fn open(&mut self, goes_on: bool) -> usize {
        let open = self.up.len() + self.down.len();
        if goes_on {
            *self = Self::default();
        }
        open
    }

    /// An answer after the first one.
    pub(super) fn answered(&mut self, size: Size) {
        if self.sizes.len() <= self.up.len() + self.down.len() {
            self.sizes.push(size);
        }
    }

    /// Where the pane went from the size `first` to `last`. On the way between two rows it is the upper one:
    /// fewer of the footer's rows are left then. `None` where the answers do not tell, as with a third size or
    /// a write that was cut short.
    fn torn(&self, first: Size, last: Size) -> Option<Torn> {
        if self.up.is_empty() || self.sizes.len() != self.up.len() + self.down.len() + 1 {
            return None;
        }
        let at = self.sizes.iter().position(|&size| size != first)?;
        if self.sizes[at..].iter().any(|&size| size != last) {
            return None;
        }
        if let Some(&row) = self.up.get(at) {
            return Some(Torn::Up(row));
        }
        let Some(at) = (at - self.up.len()).checked_sub(1) else { return Some(Torn::Top) };
        let row = *self.down.get(at)?;
        let next = self.down.get(at + 1).copied();
        let ends = next.is_none_or(|next| next < row);
        Some(Torn::Down { row: next.map_or(row, |next| next.min(row)), ends })
    }
}

impl SizeCheck {
    /// The frame goes down over the footer and asks for the size on these `rows`.
    pub(in crate::terminal::split_footer) fn note_rows_drawn(&mut self, rows: Vec<u16>) {
        self.frame_sizes.down = rows;
        self.frame_sizes.sizes.clear();
    }

    /// Whether the footer's rows are as wide on the screen as they were drawn.
    pub(in crate::terminal::split_footer) fn knows_rows(&self) -> bool {
        self.cells == Cells::AsDrawn
    }
}

impl SplitFooter {
    /// What a frame asks with on its rows, where that tells more than the questions at its ends: the way down of
    /// one that `feeds` brings back what the pane has dropped.
    pub(in crate::terminal::split_footer) fn asks_on_rows(&self, height: u16, feeds: bool) -> Mark {
        let tells =
            self.reflow == Reflow::Tmux && !feeds && self.at_bottom && self.overlay.is_none();
        if tells {
            Mark { text: QUESTION, every: height.div_ceil(MOST_ASKED).max(1) }
        } else {
            Mark::NONE
        }
    }

    /// The way up of a frame to the footer's first cell, `over` these rows of it.
    pub(in crate::terminal::split_footer) fn climb_asking(
        &mut self,
        out: &mut Vec<u8>,
        size: Size,
        over: Option<Rows>,
        feeds: bool,
    ) {
        let mark = match over {
            Some(_) => self.asks_on_rows(self.height(size.1), feeds),
            None => Mark::NONE,
        };
        let up = self.climb_wraps_asking(out, size.0 / MOST_NARROWED, mark);
        self.check.frame_sizes = FrameSizes { over, up, ..FrameSizes::default() };
        self.cursor = Cell::default();
    }

    /// The pane had the size `first` when it began to read the last write and `last` at the end. Where that is
    /// a frame and it is known which of the footer's rows there are now, they are noted, and those in the
    /// scrollback; returns whether it is.
    pub(super) fn was_drawn_at(&mut self, first: Size, last: Size) -> bool {
        let sizes = std::mem::take(&mut self.check.frame_sizes);
        let Some((over, placed)) = sizes.over.as_ref().zip(self.placed) else { return false };
        if !self.at_bottom {
            return false;
        }
        if first == last {
            self.was_drawn_over(over, first, self.height(placed.1));
            return true;
        }
        let Some(torn) = sizes.torn(first, last).filter(|_| placed == first) else { return false };
        let height = self.height(first.1);
        let missing = first.1.saturating_sub(last.1);
        let dropped = |row: u16| missing.min(height - 1 - row);
        match torn {
            Torn::Up(row) => {
                self.was_drawn_over(&over.clone().without_last(dropped(row)), last, height);
            }
            Torn::Top => {
                self.was_drawn_over(&over.clone().erased().without_last(dropped(0)), last, height);
            }
            // The rows below the cursor are wrapped too then, so it is not known where it went from there.
            Torn::Down { ends: true, .. } if last.0 < first.0 && self.cursor.row + 1 < height => {
                return false;
            }
            Torn::Down { row, .. } => self.was_cut_at(row, dropped(row), (first, last), height),
        }
        true
    }

    /// A pane of `size` has read a frame of `height` rows from the erasing on, `over` these rows of the footer.
    /// It has them from the first one on that was on the screen; those it has no room for were drawn over the
    /// last.
    fn was_drawn_over(&mut self, over: &Rows, size: Size, height: u16) {
        self.hide_rows(over, size);
        let room = over.taken(size.0).min(size.1);
        let left = height.min(room);
        if left < room {
            // It starts where wrapped rows did and is shorter than they were.
            self.at_bottom = false;
            self.below = Some(room - left);
        }
        self.painted.iter_mut().for_each(|row| row.cut(size.0));
        if left < height {
            self.painted.truncate(usize::from(left));
            if let Some(row) = self.painted.last_mut() {
                row.cut(1);
            }
            let up = height - 1 - self.cursor.row;
            self.cursor.row = (left - 1).saturating_sub(up);
            self.cursor_above = up.min(size.1 - 1).saturating_sub(left - 1);
            self.stand_as((size.0, left));
        }
        self.check.widths = self.painted.iter().map(PaintedRow::written).collect();
        if left < height
            && let Some(width) = self.check.widths.last_mut()
        {
            // More than one of the frame's rows were drawn on it.
            *width = size.0;
        }
        self.was_read(size);
    }

    /// The pane went from the size `first` to `last` with the cursor on the footer's `row` and all rows below
    /// that blank, and `dropped` the last of these. The rest of the frame went on from there.
    fn was_cut_at(&mut self, row: u16, dropped: u16, (first, last): (Size, Size), height: u16) {
        let (left, below) = (height - dropped, height - 1 - row - dropped);
        // The frame ends with the way from the foot up to the cursor's row, over rows drawn since.
        let up = (height - 1 - self.cursor.row).min(last.1 - 1);
        if up <= below || last.0 >= first.0 {
            self.cursor.row = (left - 1).saturating_sub(up);
            self.cursor_above = up.saturating_sub(left - 1);
        } else {
            // Among wrapped rows nobody knows which one it is on.
            self.cursor.row = left - 1;
            self.cursor_above = up;
        }
        let widest = self.painted.iter().map(PaintedRow::written).max().unwrap_or(0);
        let kept = usize::from(row) + 1;
        self.painted.drain(kept..kept + usize::from(dropped));
        for (index, painted) in self.painted.iter_mut().enumerate().skip(usize::from(row)) {
            // Those the pane has no room for were drawn over the last one.
            painted.cut(if dropped > 0 && index >= kept { 1 } else { last.0 });
        }
        self.check.widths = vec![widest; self.painted.len()];
        self.stand_as((first.0, left));
        self.was_read(last);
    }

    /// The pane has the size `last` now and the footer's rows as they are noted.
    fn was_read(&mut self, last: Size) {
        self.since.add(last);
        self.check.cells = Cells::AsDrawn;
        self.repaint = true;
        self.check.owe_frame();
    }

    /// The footer is as if it had been drawn on a screen of `size`.
    fn stand_as(&mut self, size: Size) {
        self.top_row.forget();
        self.placed = Some(size);
        self.since = Since::only(size);
        self.above = self.above.max(Above::LinesFurtherUp);
    }
}
