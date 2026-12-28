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
    model::{AUTOWRAP_MODE, ORIGIN_MODE, SavedCursor},
    parsing::merge_style,
    tabs::TabStops,
    validation::{as_usize, checked_dimensions, one_based, screens_totals},
};

impl ChildVtScreen {
    pub(super) fn index(&self, row: usize, column: usize) -> Option<usize> {
        (row < self.rows && column < self.columns).then_some(cell_index(row, self.columns, column))
    }

    fn clear(&mut self, style: ChildVtStyleId, clear_scrollback: bool) {
        Arc::make_mut(&mut self.cells).fill(ChildVtCell::blank(style));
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

    fn resized(&self, columns: usize, rows: usize) -> Self {
        let mut next = Self::new(columns, rows);
        next.style = self.style;
        next.cursor_row = self.cursor_row.min(rows.saturating_sub(1));
        next.cursor_column = self.cursor_column.min(columns.saturating_sub(1));
        next.wrap_pending = self.wrap_pending && next.cursor_column.saturating_add(1) == columns;
        next.saved_cursor = self.saved_cursor.clone().map(|mut saved| {
            saved.row = saved.row.min(rows.saturating_sub(1));
            saved.column = saved.column.min(columns.saturating_sub(1));
            saved
        });
        for row in 0..self.rows.min(rows) {
            for column in 0..self.columns.min(columns) {
                let source = &self.cells[cell_index(row, self.columns, column)];
                Arc::make_mut(&mut next.cells)[cell_index(row, columns, column)] = source.clone();
            }
        }
        for row in self.scrollback.iter() {
            let mut resized = row.iter().take(columns).cloned().collect::<Vec<_>>();
            resized.resize(columns, ChildVtCell::empty());
            Arc::make_mut(&mut next.scrollback).push_back(resized);
        }
        next.normalize_all_rows();
        next
    }

    fn normalize_all_rows(&mut self) {
        let cells = Arc::make_mut(&mut self.cells);
        for row in 0..self.rows {
            normalize_row(&mut cells[row_range(row, self.columns)]);
        }
        for row in Arc::make_mut(&mut self.scrollback) {
            normalize_row(row);
        }
    }
}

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
        if operations.len() > MAX_CHILD_VT_OPERATIONS {
            return Err(ChildVtModelError::OperationLimitExceeded {
                actual: operations.len(),
                maximum: MAX_CHILD_VT_OPERATIONS,
            });
        }
        self.preflight(operations)?;
        for operation in operations {
            self.apply_unchecked(operation);
        }
        // Once per batch: totals are a scan of every retained cell, too much to repeat per grapheme.
        self.recount();
        debug_assert!(self.retained_cells <= self.limits.max_cells);
        debug_assert!(self.retained_bytes <= self.limits.max_bytes);
        Ok(())
    }

    /// Resize both isolated screens, preserving their top-left contents.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested dimensions exceed configured
    /// dimension, cell, or byte bounds.
    pub fn resize(&mut self, columns: usize, rows: usize) -> Result<(), ChildVtModelError> {
        checked_dimensions(columns, rows, self.limits)?;
        let mut primary = self.primary.resized(columns, rows);
        let mut alternate = self.alternate.resized(columns, rows);
        let keep = self.scrollback_rows(columns, rows);
        for screen in [&mut primary, &mut alternate] {
            let scrollback = Arc::make_mut(&mut screen.scrollback);
            let excess = scrollback.len().saturating_sub(keep);
            scrollback.drain(..excess);
        }
        let (retained_cells, retained_bytes) = screens_totals(&primary, &alternate);
        if retained_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: retained_cells,
                maximum: self.limits.max_cells,
            });
        }
        if retained_bytes > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual: retained_bytes,
                maximum: self.limits.max_bytes,
            });
        }
        self.primary = primary;
        self.alternate = alternate;
        self.tabs.resize(columns);
        self.retained_cells = retained_cells;
        self.retained_bytes = retained_bytes;
        Ok(())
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
        }
    }

    pub(super) fn active_mut(&mut self) -> &mut ChildVtScreen {
        match self.active {
            ChildVtScreenKind::Primary => &mut self.primary,
            ChildVtScreenKind::Alternate => &mut self.alternate,
        }
    }

    fn write_text(&mut self, text: &str) {
        let mut printable = String::new();
        for character in text.chars() {
            if character.is_control() {
                self.write_graphemes(&printable);
                printable.clear();
                match character {
                    '\n' => self.apply_control(ChildVtControl::LineFeed),
                    '\r' => self.apply_control(ChildVtControl::CarriageReturn),
                    '\t' => self.apply_control(ChildVtControl::HorizontalTab),
                    '\u{8}' => self.apply_control(ChildVtControl::Backspace),
                    _ => {}
                }
            } else {
                printable.push(character);
            }
        }
        self.write_graphemes(&printable);
    }

    fn write_graphemes(&mut self, text: &str) {
        for grapheme in text.graphemes(true) {
            self.write_grapheme(grapheme);
        }
    }

    fn write_grapheme(&mut self, grapheme: &str) {
        let width = grapheme.width();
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
        let cells = Arc::make_mut(&mut screen.cells);
        cells[head] = ChildVtCell {
            text: Some(grapheme.to_owned()),
            style,
            role: ChildVtCellRole::Head { width },
        };
        for offset in 1..width {
            cells[head.saturating_add(offset)] = ChildVtCell {
                text: None,
                style,
                role: ChildVtCellRole::Continuation { head_column: column },
            };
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
        Arc::make_mut(&mut screen.cells)[row_range(row, columns)].clone_from_slice(&next);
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
        if let Some(text) = Arc::make_mut(&mut screen.cells)[index].text.as_mut() {
            text.push_str(grapheme);
        }
    }

    fn apply_control(&mut self, control: ChildVtControl) {
        match control {
            ChildVtControl::Bell => {}
            ChildVtControl::Backspace => {
                let screen = self.active_mut();
                screen.cursor_column = screen.cursor_column.saturating_sub(1);
                screen.wrap_pending = false;
            }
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

    pub(super) fn line_feed(&mut self, wrapped: bool) {
        let screen = self.active_screen();
        let row = screen.cursor_position().0;
        let rows = screen.rows();
        if row == screen.scroll_bottom {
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

    /// Scrolls the region up one row; a full-screen region keeps the outgoing row as scrollback.
    fn scroll_up(&mut self) {
        let screen = self.active_screen();
        let full = screen.scroll_top == 0 && screen.scroll_bottom.saturating_add(1) == screen.rows;
        if full {
            let columns = self.columns();
            let outgoing = self.active_screen().cells[..columns].to_vec();
            let max_scrollback = self.scrollback_rows(self.columns(), self.rows());
            let screen = self.active_mut();
            if max_scrollback != 0 {
                let scrollback = Arc::make_mut(&mut screen.scrollback);
                let excess = (scrollback.len().saturating_add(1)).saturating_sub(max_scrollback);
                scrollback.drain(..excess);
                scrollback.push_back(outgoing);
            }
        }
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
                let saved = self.active_screen().saved_cursor.clone();
                if let Some(saved) = &saved
                    && let Some(mode) =
                        self.modes.iter_mut().find(|mode| mode.private && mode.mode == ORIGIN_MODE)
                {
                    mode.enabled = saved.origin;
                }
                let screen = self.active_mut();
                if let Some(saved) = saved {
                    screen.cursor_row = saved.row.min(screen.rows.saturating_sub(1));
                    screen.cursor_column = saved.column.min(screen.columns.saturating_sub(1));
                    screen.style = saved.style;
                }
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
                Arc::make_mut(&mut screen.cells).fill(ChildVtCell::blank(style));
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
        if start >= end {
            return;
        }
        let mut spans = Vec::new();
        for column in start..end.min(self.columns()) {
            if let Some(head) = self.span_start(row, column)
                && !spans.contains(&head)
            {
                spans.push(head);
            }
        }
        let columns = self.columns();
        let screen = self.active_mut();
        for head in spans {
            if head >= screen.columns {
                continue;
            }
            let width = match screen.cells[cell_index(row, screen.columns, head)].role {
                ChildVtCellRole::Head { width } => width,
                _ => 1,
            };
            let end = (head.saturating_add(width)).min(screen.columns);
            for column in head..end {
                Arc::make_mut(&mut screen.cells)[cell_index(row, screen.columns, column)] =
                    ChildVtCell::blank(style);
            }
        }
        for column in start..end.min(columns) {
            let index = cell_index(row, columns, column);
            if matches!(screen.cells[index].role, ChildVtCellRole::Empty) {
                Arc::make_mut(&mut screen.cells)[index] = ChildVtCell::blank(style);
            }
        }
    }

    fn span_start(&self, row: usize, column: usize) -> Option<usize> {
        let cell = self.active_screen().cell(row, column)?;
        match cell.role {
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
        self.recount();
    }

    pub(super) fn recount(&mut self) {
        (self.retained_cells, self.retained_bytes) = screens_totals(&self.primary, &self.alternate);
    }

    pub(super) fn admit_totals(&self) -> Result<(), ChildVtModelError> {
        if self.retained_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: self.retained_cells,
                maximum: self.limits.max_cells,
            });
        }
        if self.retained_bytes > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual: self.retained_bytes,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(())
    }
}

pub(super) fn normalize_row(row: &mut [ChildVtCell]) {
    let columns = row.len();
    let mut column = 0;
    while column < columns {
        match row[column].role {
            ChildVtCellRole::Empty => column = column.saturating_add(1),
            ChildVtCellRole::Head { width } => {
                if width == 0 || column.saturating_add(width) > columns {
                    for cell in &mut row[column..] {
                        *cell = ChildVtCell::empty();
                    }
                    break;
                }
                let valid = (1..width).all(|offset| {
                    matches!(row[column.saturating_add(offset)].role, ChildVtCellRole::Continuation { head_column } if head_column == column)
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
    if let ChildVtCellRole::Continuation { head_column } = shifted.role {
        shifted.role =
            ChildVtCellRole::Continuation { head_column: head_column.saturating_add(offset) };
    }
    shifted
}

fn cell_index(row: usize, columns: usize, column: usize) -> usize {
    row.saturating_mul(columns).saturating_add(column)
}

fn row_range(row: usize, columns: usize) -> std::ops::Range<usize> {
    cell_index(row, columns, 0)..cell_index(row, columns, columns)
}
