//! Which rows are still the footer's after a write the terminal read at another size.

use super::super::bytes::{self, Mark, PaintedRow};
use super::super::hidden::Hidden;
use super::super::place::Since;
use super::super::{Above, NativeTerminal, Reflow, SplitFooter};
use super::{Cells, Drawn, Size, SizeCheck};

impl SizeCheck {
    /// The cursor was on `row` at the question for it in the write whose answers come in.
    pub(in crate::terminal::split_footer) fn note_row(&mut self, row: u16) {
        if self.owed == 0
            && let Some(asked) = self.asked.as_mut().filter(|asked| asked.first.is_some())
        {
            asked.row = Some(row);
        }
    }

    /// The footer is written as text.
    pub(in crate::terminal::split_footer) const fn note_text(&mut self) {
        self.drawn = Drawn::Text;
    }

    /// Cells of the footer are written, which are as many as before and leave the cursor there with `same`.
    pub(in crate::terminal::split_footer) const fn note_changes(&mut self, same: bool) {
        if same {
            self.drawn = Drawn::Same;
        } else if matches!(self.drawn, Drawn::Text | Drawn::Same) {
            self.drawn = Drawn::Changes;
        }
    }

    /// A write goes out at `now_ms`. Text is known at whatever size the terminal reads it.
    pub(super) const fn note_write(&mut self, now_ms: u64) {
        match self.drawn {
            Drawn::Text => {
                self.untold_ms = None;
                self.rows_in_doubt = false;
            }
            Drawn::Same => {}
            Drawn::Changes | Drawn::Print | Drawn::Rows => self.untold_ms = Some(now_ms),
        }
    }
}

impl SplitFooter {
    /// Whether nothing was drawn on the footer yet.
    pub(in crate::terminal::split_footer) fn shows_nothing(&self) -> bool {
        self.painted.iter().all(|row| row.text() == 0)
    }

    /// The last write was read by a pane that had the size `first` at its start and `last` at its end.
    pub(super) fn was_read_at(&mut self, first: Size, last: Size, row: Option<u16>) {
        let Some((width, rows)) = self.placed else { return };
        let blank = self.check.blank.take();
        let as_made = first == last && self.placed == Some(first);
        // The app can hear of the next size before it takes in this answer. Another width leaves blank rows
        // as many as they are.
        if as_made && self.since.same_height() {
            if let Some(blank) = blank {
                self.count_blank_rows(blank, row, rows);
            }
            if self.check.drawn == Drawn::Rows {
                self.check.cells = Cells::AsDrawn;
            }
            if self.stands(first) {
                return;
            }
        } else if self.spare > 0 || blank.is_some() || columns_differ(first, last, width) {
            // Blank rows are counted on a screen of the size the write was made for, and a wrapped row that
            // is left right above the footer takes some of them when it is joined.
            self.spare = 0;
            self.above = self.above.max(Above::LinesFurtherUp);
        }
        self.check.cells = Cells::Unsure;
        if self.was_drawn_at(first, last) {
            return;
        }
        let columns = first.0.min(last.0);
        // It showed them, and they are erased.
        if self.check.hides_rows && (first.1.max(last.1) > rows || first.0.max(last.0) > width) {
            self.stale.clear();
        }
        if self.check.drawn == Drawn::Text && first == last {
            self.since.add(first);
            self.repaint = true;
            self.check.owe_frame();
            return;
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
        // On a wider one the lines of a print took fewer rows than were counted, so the cursor is that much
        // too high, and `WezTerm` would go on from the blank rows there into the lines.
        let too_high = self.reflow == Reflow::WezTerm
            && self.check.drawn == Drawn::Print
            && first.0.max(last.0) > width;
        // One that is lower than the footer itself has drawn its last rows over each other in any case.
        let too_low = self.reflow != Reflow::Tmux && first.1.min(last.1) < self.height(rows);
        let unknown = (first.1.min(last.1) < rows && self.stays_at_the_foot())
            || too_low
            || (above_some && wrapped > 0)
            || too_high;
        let known = if unknown { 1 } else { columns };
        self.painted.iter_mut().for_each(|row| row.cut(known));
        // A print on a shorter one pushes the footer's last row off its foot. On a taller one with too few
        // lines in its scrollback the foot is below the footer, and a write that started there went past.
        let pushed_off = self.check.drawn == Drawn::Print && first.1.min(last.1) < rows;
        let went_past = self.starts_at_the_foot() && first.1.max(last.1) > rows;
        if (pushed_off || went_past)
            && self.reflow != Reflow::Tmux
            && let Some(row) = self.painted.last_mut()
        {
            row.clear();
        }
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
        // In tmux rows above those counted as the footer's are its own too, unless lines are between them.
        let keeps = self.reflow == Reflow::Tmux && self.check.drawn == Drawn::Rows;
        let stale = if keeps { self.stale.clone() } else { Hidden::default() };
        self.count_as_gone(gone, height, columns);
        if keeps {
            self.stale = stale;
        }
        self.since.add(first);
        self.since.add(last);
        self.repaint = true;
        self.check.owe_frame();
    }

    /// Take only the last of the footer's `height` rows for its own, without the first `gone`. The others
    /// stay where they are, on a screen of `columns`.
    pub(in crate::terminal::split_footer) fn count_as_gone(
        &mut self,
        gone: u16,
        height: u16,
        columns: u16,
    ) {
        if gone == 0 {
            return;
        }
        let left = height - gone;
        self.top_row.forget();
        self.painted.drain(..usize::from(gone).min(self.painted.len()));
        self.check.widths.drain(..usize::from(gone).min(self.check.widths.len()));
        self.cursor.row = self.cursor.row.saturating_sub(gone);
        self.placed = Some((columns, left));
        self.since = Since::only((columns, left));
        self.stale.clear();
        self.above = self.above.max(Above::LinesFurtherUp);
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

    /// Go up to the footer's first cell from the row the cursor counts as being on, in a tmux pane that may
    /// have got as narrow as `columns`.
    pub(in crate::terminal::split_footer) fn climb_wraps(&self, out: &mut Vec<u8>, columns: u16) {
        self.climb_wraps_asking(out, columns, Mark::NONE);
    }

    /// As [`Self::climb_wraps`], with `mark` on the rows that have it before the way leads on from there. Returns
    /// these rows.
    pub(super) fn climb_wraps_asking(
        &self,
        out: &mut Vec<u8>,
        columns: u16,
        mark: Mark,
    ) -> Vec<u16> {
        let mut asked_on = Vec::new();
        let widths = &self.check.widths;
        let widest = widths.iter().copied().max().unwrap_or(0);
        let mut up = 0;
        out.push(b'\r');
        for row in (0..=self.cursor.row).rev() {
            let at = usize::from(row);
            let known = if widths.len() == self.painted.len() { widths.get(at) } else { None };
            let painted = self.painted.get(at).map_or(0, PaintedRow::written);
            let width = painted.max(known.copied().unwrap_or(widest));
            if width > columns {
                bytes::csi(out, std::mem::take(&mut up), 'A');
                bytes::to_line_start(out, usize::from(width.div_ceil(columns.max(1))));
            }
            if mark.is_on(row) {
                bytes::csi(out, std::mem::take(&mut up), 'A');
                out.extend_from_slice(mark.text);
                asked_on.push(row);
            }
            up += u32::from(row > 0);
        }
        bytes::csi(out, up, 'A');
        asked_on
    }
}

fn columns_differ(first: Size, last: Size, columns: u16) -> bool {
    first.0 != columns || last.0 != columns
}

impl NativeTerminal {
    /// Take the cursor off the printed lines at once: a pane that gets shorter again would drop those
    /// below it.
    pub(super) fn leave_printed_lines(&mut self) {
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
