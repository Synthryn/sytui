// Cursor, erase and scroll arithmetic runs on child-controlled counts: no unchecked operators here.
#![deny(clippy::arithmetic_side_effects)]

//! State transitions of the child VT model for each typed operation.

use std::{borrow::Borrow, sync::Arc};

use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::{
    ChildVtControl, ChildVtCursor, ChildVtErase, ChildVtFeed, ChildVtMode, ChildVtOperation,
    ChildVtStyle,
};

use super::{
    ChildVtCell, ChildVtCellRole, ChildVtModel, ChildVtModelError, ChildVtScreen,
    ChildVtScreenKind, ChildVtStyleId, MAX_CHILD_VT_OPERATIONS,
    cells::blank,
    model::{AUTOWRAP_MODE, ORIGIN_MODE, SavedCursor},
    parsing::merge_style,
    styles::StyleIndex,
    tabs::TabStops,
    validation::{as_usize, one_based},
};

impl ChildVtScreen {
    pub(super) fn index(&self, row: usize, column: usize) -> Option<usize> {
        (row < self.rows && column < self.columns).then_some(cell_index(row, self.columns, column))
    }

    fn clear(&mut self, style: ChildVtStyleId, clear_scrollback: bool) {
        blank(&mut self.cells, style);
        self.cursor_row = 0;
        self.cursor_column = 0;
        self.saved_cursor = None;
        self.style = style;
        self.wrap_pending = false;
        self.scroll_top = 0;
        self.scroll_bottom = self.rows.saturating_sub(1);
        if clear_scrollback {
            Arc::make_mut(&mut self.scrollback).clear();
        }
    }
}

/// The most text one cell keeps; further marks are dropped. The longest emoji sequences are
/// about 40 bytes and stacked Indic or Tibetan clusters less, while a child can repeat one mark
/// without end. A full row of such cells still fits one text of the host (64 KiB).
const MAX_CELL_TEXT_BYTES: usize = 64;

/// Cheap operations applied before the caller is asked whether to go on: asking costs about as
/// much as the cheapest of them.
const UNASKED_OPERATIONS: usize = 32;

impl ChildVtModel {
    /// Apply one typed child operation without forwarding it anywhere.
    ///
    /// # Errors
    ///
    /// Returns an admission error before mutating the model when the operation
    /// exceeds a public or configured bound.
    pub fn apply<T>(&mut self, operation: T) -> Result<(), ChildVtModelError>
    where
        T: Borrow<ChildVtOperation>,
    {
        self.apply_operations(std::slice::from_ref(operation.borrow()))
    }

    /// Apply a feed of typed operations in input order.
    ///
    /// # Errors
    ///
    /// Returns the first admission error; no operation is committed when an
    /// error occurs.
    pub fn apply_feed<T>(&mut self, feed: T) -> Result<(), ChildVtModelError>
    where
        T: Borrow<ChildVtFeed>,
    {
        self.apply_operations(&feed.borrow().operations)
    }

    /// Apply typed operations in input order.
    ///
    /// # Errors
    ///
    /// Returns the first admission error; no operation is committed when an
    /// error occurs.
    pub fn apply_operations(
        &mut self,
        operations: &[ChildVtOperation],
    ) -> Result<(), ChildVtModelError> {
        self.apply_while(operations, || true).map(|_| ())
    }

    /// Applies `operations` in input order until `go_on` answers no, and returns how many are done.
    ///
    /// `go_on` is asked after each operation that can touch many rows, and after every [`UNASKED_OPERATIONS`]
    /// others. All of them are admitted before the first.
    pub(crate) fn apply_while(
        &mut self,
        operations: &[ChildVtOperation],
        mut go_on: impl FnMut() -> bool,
    ) -> Result<usize, ChildVtModelError> {
        if operations.len() > MAX_CHILD_VT_OPERATIONS {
            return Err(ChildVtModelError::OperationLimitExceeded {
                actual: operations.len(),
                maximum: MAX_CHILD_VT_OPERATIONS,
            });
        }
        if operations.is_empty() {
            return Ok(0);
        }
        let bytes = match self.preflight(operations) {
            Ok(bytes) => bytes,
            Err(error) => self.admit_recounted(operations, error)?,
        };
        let mut applied: usize = 0;
        let mut unasked: usize = 0;
        for operation in operations {
            unasked = if self.is_costly(operation) {
                UNASKED_OPERATIONS
            } else {
                unasked.saturating_add(1)
            };
            self.apply_unchecked(operation);
            applied = applied.saturating_add(1);
            if unasked >= UNASKED_OPERATIONS {
                if !go_on() {
                    break;
                }
                unasked = 0;
            }
        }
        // The rest is counted again when it is applied; the total is an upper bound anyway.
        self.retained_bytes = bytes;
        if operations[..applied].contains(&ChildVtOperation::AlignmentTest) {
            self.shed_after_alignment();
        }
        Ok(applied)
    }

    /// Whether `operation` can touch more than a few rows as the screen is now. A line feed in a
    /// region that is not the whole screen moves the rows of the region, or those around it; in
    /// insert mode each character moves a row.
    fn is_costly(&self, operation: &ChildVtOperation) -> bool {
        let screen = self.active_screen();
        let region =
            screen.scroll_top != 0 || screen.scroll_bottom != screen.rows.saturating_sub(1);
        match operation {
            ChildVtOperation::Text(_) => region || self.mode(false, 4),
            ChildVtOperation::Control(
                ChildVtControl::LineFeed | ChildVtControl::VerticalTab | ChildVtControl::FormFeed,
            )
            | ChildVtOperation::Cursor(ChildVtCursor::Index) => region,
            ChildVtOperation::Cursor(ChildVtCursor::ReverseIndex)
            | ChildVtOperation::Erase(ChildVtErase::Display(_))
            | ChildVtOperation::Edit(_)
            | ChildVtOperation::AlternateScreen { .. }
            | ChildVtOperation::Reset
            | ChildVtOperation::AlignmentTest => true,
            _ => false,
        }
    }

    /// Reset both screens, styles, modes, cursors, and scrollback.
    pub fn reset(&mut self) {
        self.primary.clear(ChildVtStyleId(0), true);
        self.alternate.clear(ChildVtStyleId(0), true);
        self.active = ChildVtScreenKind::Primary;
        self.cursor_visible = true;
        self.modes.clear();
        self.tabs = TabStops::new(self.primary.columns);
        let styles = Arc::make_mut(&mut self.styles);
        styles.truncate(1);
        styles[0] = ChildVtStyle::default();
        self.style_index = StyleIndex::of(styles);
        self.recount();
    }
}

impl ChildVtModel {
    /// Scrollback rows one screen may keep: the row limit, or its share of the cell limit when wide.
    pub(super) fn scrollback_rows(&self, columns: usize, rows: usize) -> usize {
        let spare =
            self.limits.max_cells.saturating_sub(columns.saturating_mul(rows).saturating_mul(2))
                / 2;
        self.limits.max_scrollback.min(spare.checked_div(columns).unwrap_or(spare))
    }

    fn apply_unchecked(&mut self, operation: &ChildVtOperation) {
        match operation {
            ChildVtOperation::Text(text) => self.write_text(text),
            ChildVtOperation::Control(control) => self.apply_control(*control),
            ChildVtOperation::Cursor(cursor) => self.apply_cursor(*cursor),
            ChildVtOperation::Tab(tab) => {
                let column = self.active_screen().cursor_column;
                let column = self.tabs.apply(*tab, column);
                let screen = self.active_mut();
                screen.cursor_column = column;
                screen.wrap_pending = false;
            }
            ChildVtOperation::Erase(erase) => self.apply_erase(*erase),
            ChildVtOperation::Style(style) => self.apply_style_unchecked(style),
            ChildVtOperation::Mode(mode) => self.apply_mode_unchecked(*mode),
            ChildVtOperation::AlternateScreen { enabled } => self.set_alternate_screen(*enabled),
            ChildVtOperation::Report(_) => {}
            ChildVtOperation::Edit(edit) => self.apply_edit(*edit),
            ChildVtOperation::ScrollRegion { top, bottom } => self.set_scroll_region(*top, *bottom),
            ChildVtOperation::Reset => self.reset(),
            ChildVtOperation::SoftReset => self.soft_reset(),
            ChildVtOperation::AlignmentTest => self.alignment_test(),
        }
    }

    fn soft_reset(&mut self) {
        self.modes.retain(|mode| {
            !matches!(
                (mode.private, mode.mode),
                (false, 4) | (true, 1 | ORIGIN_MODE | AUTOWRAP_MODE | 25)
            )
        });
        self.cursor_visible = true;
        let screen = self.active_mut();
        screen.style = ChildVtStyleId(0);
        screen.saved_cursor = None;
        screen.wrap_pending = false;
        screen.scroll_top = 0;
        screen.scroll_bottom = screen.rows.saturating_sub(1);
    }

    fn alignment_test(&mut self) {
        let cell = ChildVtCell::head("E", ChildVtStyleId(0), 1);
        let screen = self.active_mut();
        screen.cells.fill(cell);
        screen.scroll_top = 0;
        screen.scroll_bottom = screen.rows.saturating_sub(1);
        self.home_cursor();
    }

    pub(super) fn active_mut(&mut self) -> &mut ChildVtScreen {
        match self.active {
            ChildVtScreenKind::Primary => &mut self.primary,
            ChildVtScreenKind::Alternate => &mut self.alternate,
        }
    }

    fn write_text(&mut self, text: &str) {
        for part in text.split_inclusive(char::is_control) {
            let control = part.chars().next_back().filter(|character| character.is_control());
            let printable = part.len().saturating_sub(control.map_or(0, char::len_utf8));
            self.write_graphemes(&part[..printable]);
            match control {
                Some('\n') => self.apply_control(ChildVtControl::LineFeed),
                Some('\r') => self.apply_control(ChildVtControl::CarriageReturn),
                Some('\t') => self.apply_control(ChildVtControl::HorizontalTab),
                Some('\u{8}') => self.apply_control(ChildVtControl::Backspace),
                _ => {}
            }
        }
    }

    fn write_graphemes(&mut self, text: &str) {
        if text.is_ascii() {
            self.write_ascii(text);
        } else {
            for grapheme in text.graphemes(true) {
                self.write_grapheme(grapheme, grapheme.width());
            }
        }
    }

    /// Writes ASCII without controls, where every byte is a grapheme one cell wide: what fits
    /// before the last column of a row is written in one go.
    fn write_ascii(&mut self, mut text: &str) {
        while !text.is_empty() {
            // The general way wraps, inserts and sets the waiting wrap.
            self.write_grapheme(&text[..1], 1);
            text = &text[1..];
            let screen = self.active_screen();
            let (row, column) = screen.cursor_position();
            let room = self.columns().saturating_sub(column.saturating_add(1));
            let run = room.min(text.len());
            if run == 0 || screen.wrap_pending || self.mode(false, 4) {
                continue;
            }
            let style = screen.style;
            let end = column.saturating_add(run);
            self.clear_span_range(row, column, end, style);
            let columns = self.columns();
            let screen = self.active_mut();
            let cells =
                &mut screen.cells[cell_index(row, columns, column)..cell_index(row, columns, end)];
            for (index, cell) in cells.iter_mut().enumerate() {
                *cell = ChildVtCell::head(&text[index..index.saturating_add(1)], style, 1);
            }
            screen.cursor_column = end;
            text = &text[run..];
        }
    }

    fn write_grapheme(&mut self, grapheme: &str, width: usize) {
        if width == 0 {
            self.append_combining(grapheme);
            return;
        }
        if width > self.columns() {
            return;
        }
        if self.active_screen().wrap_pending {
            self.line_feed(true);
        }
        let autowrap = self.autowrap();
        if self.active_screen().cursor_column.saturating_add(width) > self.columns() {
            if autowrap {
                self.line_feed(true);
            } else {
                self.active_mut().cursor_column = self.columns().saturating_sub(width);
            }
        }
        let row = self.active_screen().cursor_row;
        let column = self.active_screen().cursor_column;
        let style = self.active_screen().style;
        if self.mode(false, 4) {
            self.insert_cells(row, column, width, style);
        }
        self.clear_span_range(row, column, column.saturating_add(width), style);
        let screen = self.active_mut();
        let head = cell_index(row, screen.columns, column);
        let cells = &mut screen.cells;
        let text = &grapheme[..grapheme.floor_char_boundary(MAX_CELL_TEXT_BYTES)];
        cells[head] = ChildVtCell::head(text, style, width);
        for offset in 1..width {
            cells[head.saturating_add(offset)] = ChildVtCell::continuation(style, column);
        }
        if column.saturating_add(width) >= screen.columns {
            screen.cursor_column = screen.columns.saturating_sub(1);
            screen.wrap_pending = autowrap;
        } else {
            screen.cursor_column = screen.cursor_column.saturating_add(width);
            screen.wrap_pending = false;
        }
    }

    pub(super) fn insert_cells(
        &mut self,
        row: usize,
        column: usize,
        width: usize,
        style: ChildVtStyleId,
    ) {
        let columns = self.columns();
        if width >= columns.saturating_sub(column) {
            self.clear_span_range(row, column, columns, style);
            return;
        }
        self.set_row_wraps(row, false);
        let screen = self.active_mut();
        let previous = screen.cells[row_range(row, columns)].to_vec();
        let mut next = vec![ChildVtCell::blank(style); columns];
        next[..column].clone_from_slice(&previous[..column]);
        for (source, cell) in
            previous.iter().enumerate().take(columns.saturating_sub(width)).skip(column)
        {
            let destination = source.saturating_add(width);
            next[destination] = shifted_cell(cell, width);
        }
        normalize_row(&mut next);
        screen.cells[row_range(row, columns)].clone_from_slice(&next);
    }

    fn append_combining(&mut self, grapheme: &str) {
        let screen = self.active_screen();
        let row = screen.cursor_row;
        let column = if screen.wrap_pending {
            screen.cursor_column
        } else if screen.cursor_column > 0 {
            screen.cursor_column.saturating_sub(1)
        } else {
            return;
        };
        let Some(head_column) = self.span_start(row, column) else { return };
        let index = cell_index(row, self.columns(), head_column);
        let screen = self.active_mut();
        screen.cells[index].push_marks(grapheme, MAX_CELL_TEXT_BYTES);
    }

    fn apply_control(&mut self, control: ChildVtControl) {
        match control {
            ChildVtControl::Bell => {}
            ChildVtControl::Backspace => {
                let screen = self.active_mut();
                screen.cursor_column = screen.cursor_column.saturating_sub(1);
                screen.wrap_pending = false;
            }
            // A tab at the last column leaves the waiting wrap, as in Kitty and Alacritty.
            ChildVtControl::HorizontalTab if self.active_screen().wrap_pending => {}
            ChildVtControl::HorizontalTab => {
                let column = self.tabs.forward(self.active_screen().cursor_column, 1);
                let screen = self.active_mut();
                screen.cursor_column = column;
                screen.wrap_pending = false;
            }
            ChildVtControl::LineFeed | ChildVtControl::VerticalTab | ChildVtControl::FormFeed => {
                self.line_feed(false);
                if self.mode(false, 20) {
                    self.active_mut().cursor_column = 0;
                }
            }
            ChildVtControl::CarriageReturn => {
                let screen = self.active_mut();
                screen.cursor_column = 0;
                screen.wrap_pending = false;
            }
        }
    }

    /// Moves the cursor down a row; `wrapped` when text goes on there past the last column.
    pub(super) fn line_feed(&mut self, wrapped: bool) {
        let screen = self.active_screen();
        let row = screen.cursor_position().0;
        let rows = screen.rows();
        let at_region_end = row == screen.scroll_bottom;
        if wrapped && (at_region_end || row.saturating_add(1) < rows) {
            self.set_row_wraps(row, true);
        }
        if at_region_end {
            self.scroll_up();
            if wrapped {
                self.active_mut().cursor_column = 0;
            }
        } else if row.saturating_add(1) < rows {
            let screen = self.active_mut();
            screen.cursor_row = screen.cursor_row.saturating_add(1);
            if wrapped {
                screen.cursor_column = 0;
            }
            screen.wrap_pending = false;
        } else if wrapped {
            // Below the scroll region on the last row the cursor cannot move down, but an
            // automatic wrap still returns to the first column.
            let screen = self.active_mut();
            screen.cursor_column = 0;
            screen.wrap_pending = false;
        }
    }

    /// Keeps the `amount` rows about to leave the top of the primary screen. As in xterm and
    /// Kitty, a region that starts at the first row feeds history; the alternate screen has none.
    pub(super) fn keep_history(&mut self, amount: usize) {
        let screen = self.active_screen();
        if self.active != ChildVtScreenKind::Primary || screen.scroll_top != 0 {
            return;
        }
        let amount = amount.min(screen.scroll_bottom.saturating_add(1));
        let max_scrollback = self.scrollback_rows(self.columns(), self.rows());
        if max_scrollback == 0 {
            return;
        }
        let screen = &mut self.primary;
        screen.scrolled_off =
            screen.scrolled_off.saturating_add(u64::try_from(amount).unwrap_or(u64::MAX));
        let scrollback = Arc::make_mut(&mut screen.scrollback);
        // The rows are about to be scrolled away, so their cells are taken, not copied: the row
        // history gives up is swapped in and blanked by the scroll.
        for row in screen.cells.chunks_mut(screen.columns).take(amount) {
            let mut kept = None;
            while scrollback.len() >= max_scrollback {
                kept = scrollback.pop_front();
            }
            let mut kept = kept.unwrap_or_default();
            kept.resize(row.len(), ChildVtCell::empty());
            kept.swap_with_slice(row);
            scrollback.push_back(kept);
        }
    }

    /// Scrolls the region up one row.
    fn scroll_up(&mut self) {
        self.keep_history(1);
        self.shift_region_rows(true, 1);
        let screen = self.active_mut();
        screen.cursor_row = screen.scroll_bottom;
        screen.wrap_pending = false;
    }

    fn apply_cursor(&mut self, cursor: ChildVtCursor) {
        match cursor {
            ChildVtCursor::Up(amount) => self.move_vertical(amount, true),
            ChildVtCursor::Down(amount) => self.move_vertical(amount, false),
            ChildVtCursor::Left(amount) => {
                let screen = self.active_mut();
                screen.cursor_column = screen.cursor_column.saturating_sub(as_usize(amount));
                screen.wrap_pending = false;
            }
            ChildVtCursor::Right(amount) => {
                let screen = self.active_mut();
                screen.cursor_column = screen
                    .cursor_column
                    .saturating_add(as_usize(amount))
                    .min(screen.columns.saturating_sub(1));
                screen.wrap_pending = false;
            }
            ChildVtCursor::NextLine(amount) => {
                self.move_vertical(amount, false);
                let screen = self.active_mut();
                screen.cursor_column = 0;
                screen.wrap_pending = false;
            }
            ChildVtCursor::PreviousLine(amount) => {
                self.move_vertical(amount, true);
                let screen = self.active_mut();
                screen.cursor_column = 0;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Column(column) => {
                let value = one_based(column, self.columns());
                let screen = self.active_mut();
                screen.cursor_column = value;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Row(row) => {
                let value = self.addressed_row(row);
                let screen = self.active_mut();
                screen.cursor_row = value;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Position { row, column } => {
                let row = self.addressed_row(row);
                let column = one_based(column, self.columns());
                let screen = self.active_mut();
                screen.cursor_row = row;
                screen.cursor_column = column;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Save => {
                let origin = self.mode(true, ORIGIN_MODE);
                let screen = self.active_mut();
                screen.saved_cursor = Some(SavedCursor {
                    row: screen.cursor_row,
                    column: screen.cursor_column,
                    style: screen.style,
                    origin,
                });
                screen.wrap_pending = false;
            }
            ChildVtCursor::Restore => {
                // With nothing saved, a restore homes the cursor and resets style and origin.
                let saved = self.active_screen().saved_cursor.clone().unwrap_or(SavedCursor {
                    row: 0,
                    column: 0,
                    style: ChildVtStyleId(0),
                    origin: false,
                });
                if let Some(mode) =
                    self.modes.iter_mut().find(|mode| mode.private && mode.mode == ORIGIN_MODE)
                {
                    mode.enabled = saved.origin;
                }
                let screen = self.active_mut();
                screen.cursor_row = saved.row.min(screen.rows.saturating_sub(1));
                screen.cursor_column = saved.column.min(screen.columns.saturating_sub(1));
                screen.style = saved.style;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Index => self.line_feed(false),
            ChildVtCursor::ReverseIndex => {
                if self.active_screen().cursor_row == self.active_screen().scroll_top {
                    self.shift_region_rows(false, 1);
                } else {
                    let screen = self.active_mut();
                    screen.cursor_row = screen.cursor_row.saturating_sub(1);
                }
                self.active_mut().wrap_pending = false;
            }
        }
    }

    fn move_vertical(&mut self, amount: u32, up: bool) {
        let amount = as_usize(amount);
        let screen = self.active_mut();
        if up {
            // A cursor inside the scroll region stops at its edge.
            let first = if screen.cursor_row >= screen.scroll_top { screen.scroll_top } else { 0 };
            screen.cursor_row = screen.cursor_row.saturating_sub(amount).max(first);
        } else {
            let last = if screen.cursor_row <= screen.scroll_bottom {
                screen.scroll_bottom
            } else {
                screen.rows.saturating_sub(1)
            };
            screen.cursor_row = screen.cursor_row.saturating_add(amount).min(last);
        }
        screen.wrap_pending = false;
    }

    fn apply_erase(&mut self, erase: ChildVtErase) {
        let style = self.active_screen().style;
        let row = self.active_screen().cursor_row;
        let column = self.active_screen().cursor_column;
        match erase {
            ChildVtErase::Display(0) => {
                self.clear_span_range(row, column, self.columns(), style);
                for row in row.saturating_add(1)..self.rows() {
                    self.clear_span_range(row, 0, self.columns(), style);
                }
            }
            ChildVtErase::Display(1) => {
                for row in 0..row {
                    self.clear_span_range(row, 0, self.columns(), style);
                }
                self.clear_span_range(row, 0, column.saturating_add(1), style);
            }
            ChildVtErase::Display(2) => {
                let screen = self.active_mut();
                blank(&mut screen.cells, style);
            }
            ChildVtErase::Display(3) => {
                Arc::make_mut(&mut self.active_mut().scrollback).clear();
            }
            ChildVtErase::Display(_) => {}
            ChildVtErase::Line(mode) => match mode {
                0 => self.clear_span_range(row, column, self.columns(), style),
                1 => self.clear_span_range(row, 0, column.saturating_add(1), style),
                2 => self.clear_span_range(row, 0, self.columns(), style),
                _ => {}
            },
            ChildVtErase::Characters(amount) => {
                let end = column.saturating_add(as_usize(amount)).min(self.columns());
                self.clear_span_range(row, column, end, style);
            }
        }
        self.active_mut().wrap_pending = false;
    }

    pub(super) fn clear_span_range(
        &mut self,
        row: usize,
        start: usize,
        end: usize,
        style: ChildVtStyleId,
    ) {
        let columns = self.columns();
        let end = end.min(columns);
        if start >= end {
            return;
        }
        // A wide grapheme that reaches into the range is cleared whole.
        let first = self.span_start(row, start).unwrap_or(start);
        let last = end.saturating_sub(1);
        let end = self.span_start(row, last).map_or(end, |head| {
            match self.active_screen().cell(row, head).map(ChildVtCell::role) {
                Some(ChildVtCellRole::Head { width }) => {
                    head.saturating_add(width).clamp(end, columns)
                }
                _ => end,
            }
        });
        let screen = self.active_mut();
        let cleared = cell_index(row, columns, first)..cell_index(row, columns, end);
        blank(&mut screen.cells[cleared], style);
    }

    fn span_start(&self, row: usize, column: usize) -> Option<usize> {
        let cell = self.active_screen().cell(row, column)?;
        match cell.role() {
            ChildVtCellRole::Empty => None,
            ChildVtCellRole::Head { .. } => Some(column),
            ChildVtCellRole::Continuation { head_column } => {
                (head_column < self.columns()).then_some(head_column)
            }
        }
    }

    fn apply_style_unchecked(&mut self, style: &ChildVtStyle) {
        let next = merge_style(self.current_style(), &style.params);
        if let Some(id) = self.intern_style(next) {
            self.active_mut().style = id;
        }
    }

    fn apply_mode_unchecked(&mut self, mode: ChildVtMode) {
        if let Some(previous) = self
            .modes
            .iter_mut()
            .find(|entry| entry.private == mode.private && entry.mode == mode.mode)
        {
            *previous = mode;
        } else {
            self.modes.push(mode);
        }
        if mode.private && mode.mode == 25 {
            self.cursor_visible = mode.enabled;
        }
        if mode.private && mode.mode == ORIGIN_MODE {
            self.home_cursor();
        }
        if mode.private && mode.mode == AUTOWRAP_MODE && !mode.enabled {
            self.active_mut().wrap_pending = false;
        }
    }

    /// Whether text past the last column continues on the next row; on until the child turns it off.
    pub(super) fn autowrap(&self) -> bool {
        !self.modes.iter().any(|mode| mode.private && mode.mode == AUTOWRAP_MODE && !mode.enabled)
    }

    /// The row a one-based address names: counted from the scroll region in origin mode.
    fn addressed_row(&self, row: u32) -> usize {
        if !self.mode(true, ORIGIN_MODE) {
            return one_based(row, self.rows());
        }
        let screen = self.active_screen();
        let height = screen.scroll_bottom.saturating_add(1).saturating_sub(screen.scroll_top);
        screen.scroll_top.saturating_add(one_based(row, height))
    }

    /// The one-based cursor position a child is told, counted as it addresses rows.
    pub(crate) fn reported_cursor(&self) -> (usize, usize) {
        let screen = self.active_screen();
        let first = if self.mode(true, ORIGIN_MODE) { screen.scroll_top } else { 0 };
        let row = screen.cursor_row.saturating_sub(first).saturating_add(1);
        (row, screen.cursor_column.saturating_add(1))
    }

    pub(super) fn home_cursor(&mut self) {
        let row = self.addressed_row(1);
        let screen = self.active_mut();
        screen.cursor_row = row;
        screen.cursor_column = 0;
        screen.wrap_pending = false;
    }

    fn set_alternate_screen(&mut self, enabled: bool) {
        let target =
            if enabled { ChildVtScreenKind::Alternate } else { ChildVtScreenKind::Primary };
        if target == self.active {
            return;
        }
        if enabled {
            self.alternate.clear(ChildVtStyleId(0), true);
        }
        self.active = target;
    }
}

pub(super) fn normalize_row(row: &mut [ChildVtCell]) {
    let columns = row.len();
    let mut column = 0;
    while column < columns {
        match row[column].role() {
            ChildVtCellRole::Empty => column = column.saturating_add(1),
            ChildVtCellRole::Head { width } => {
                if width == 0 || column.saturating_add(width) > columns {
                    for cell in &mut row[column..] {
                        *cell = ChildVtCell::empty();
                    }
                    break;
                }
                let valid = (1..width).all(|offset| {
                    matches!(row[column.saturating_add(offset)].role(), ChildVtCellRole::Continuation { head_column } if head_column == column)
                });
                if !valid {
                    for cell in &mut row[column..column.saturating_add(width)] {
                        *cell = ChildVtCell::empty();
                    }
                }
                column = column.saturating_add(width);
            }
            ChildVtCellRole::Continuation { .. } => {
                row[column] = ChildVtCell::empty();
                column = column.saturating_add(1);
            }
        }
    }
}

fn shifted_cell(cell: &ChildVtCell, offset: usize) -> ChildVtCell {
    let mut shifted = cell.clone();
    if let ChildVtCellRole::Continuation { head_column } = shifted.role() {
        shifted.set_role(ChildVtCellRole::Continuation {
            head_column: head_column.saturating_add(offset),
        });
    }
    shifted
}

pub(super) fn cell_index(row: usize, columns: usize, column: usize) -> usize {
    row.saturating_mul(columns).saturating_add(column)
}

pub(super) fn row_range(row: usize, columns: usize) -> std::ops::Range<usize> {
    cell_index(row, columns, 0)..cell_index(row, columns, columns)
}
