//! A bounded, transport-free cell model for nested child terminal output.
//!
//! [`ChildVtParser`](crate::ChildVtParser) turns child bytes into typed
//! operations.  This module is the next, deliberately isolated boundary: it
//! applies those operations to two in-memory cell grids and never owns a
//! terminal writer or emits a parent-terminal control.

use std::{borrow::Borrow, fmt};

use crate::{
    ChildVtControl, ChildVtCursor, ChildVtErase, ChildVtFeed, ChildVtMode, ChildVtOperation,
    ChildVtStyle,
};

/// Default width of a nested child surface.
pub const DEFAULT_CHILD_VT_COLUMNS: usize = 80;
/// Default height of a nested child surface.
pub const DEFAULT_CHILD_VT_ROWS: usize = 24;
/// Default number of styles retained by one child model.
pub const DEFAULT_CHILD_VT_MAX_STYLES: usize = 256;
/// Default number of scrolled-off rows retained by one child screen.
pub const DEFAULT_CHILD_VT_MAX_SCROLLBACK: usize = 1_024;

/// Hard maximum width accepted by a nested child surface.
pub const MAX_CHILD_VT_COLUMNS: usize = 512;
/// Hard maximum height accepted by a nested child surface.
pub const MAX_CHILD_VT_ROWS: usize = 512;
/// Hard maximum cells in one primary or alternate child screen.
pub const MAX_CHILD_VT_CELLS: usize = 262_144;
/// Hard maximum distinct styles retained by one child model.
pub const MAX_CHILD_VT_STYLES: usize = 1_024;
/// Hard maximum scrollback rows retained by one child screen.
pub const MAX_CHILD_VT_SCROLLBACK: usize = 16_384;
/// Hard maximum SGR parameters accepted by the model in one style operation.
pub const MAX_CHILD_VT_STYLE_PARAMS: usize = 64;

/// Limits applied before a nested child screen allocates or retains state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtModelLimits {
    /// Maximum number of columns in either screen.
    pub max_columns: usize,
    /// Maximum number of rows in either screen.
    pub max_rows: usize,
    /// Maximum cells in either screen.
    pub max_cells: usize,
    /// Maximum distinct styles retained by the model.
    pub max_styles: usize,
    /// Maximum scrollback rows retained by either screen.
    pub max_scrollback: usize,
}

impl ChildVtModelLimits {
    /// Conservative defaults for an isolated child surface.
    pub const DEFAULT: Self = Self {
        max_columns: MAX_CHILD_VT_COLUMNS,
        max_rows: MAX_CHILD_VT_ROWS,
        max_cells: MAX_CHILD_VT_CELLS,
        max_styles: DEFAULT_CHILD_VT_MAX_STYLES,
        max_scrollback: DEFAULT_CHILD_VT_MAX_SCROLLBACK,
    };

    /// Validate limits against non-zero values and implementation caps.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidConfiguration`] when a limit is
    /// zero or exceeds its hard cap.
    pub fn validate(self) -> Result<(), ChildVtModelError> {
        if self.max_columns == 0
            || self.max_columns > MAX_CHILD_VT_COLUMNS
            || self.max_rows == 0
            || self.max_rows > MAX_CHILD_VT_ROWS
            || self.max_cells == 0
            || self.max_cells > MAX_CHILD_VT_CELLS
            || self.max_styles == 0
            || self.max_styles > MAX_CHILD_VT_STYLES
            || self.max_scrollback > MAX_CHILD_VT_SCROLLBACK
        {
            return Err(ChildVtModelError::InvalidConfiguration);
        }
        Ok(())
    }
}

impl Default for ChildVtModelLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// Errors returned while constructing or mutating a bounded child model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtModelError {
    /// A supplied limit set is zero or exceeds an implementation cap.
    InvalidConfiguration,
    /// A screen dimension is zero or exceeds its configured bound.
    InvalidDimensions { columns: usize, rows: usize },
    /// A screen would contain more cells than allowed.
    CellLimitExceeded { actual: usize, maximum: usize },
    /// A new style cannot be retained without exceeding the style bound.
    StyleLimitExceeded { actual: usize, maximum: usize },
    /// A style operation contains more parameters than the model admits.
    StyleParametersExceeded { actual: usize, maximum: usize },
}

impl fmt::Display for ChildVtModelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfiguration => formatter.write_str("child VT model limits are invalid"),
            Self::InvalidDimensions { columns, rows } => {
                write!(formatter, "invalid child VT dimensions {columns}x{rows}")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT screen exceeds {maximum} cells (got {actual})")
            }
            Self::StyleLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT styles exceed {maximum} (got {actual})")
            }
            Self::StyleParametersExceeded { actual, maximum } => {
                write!(formatter, "child VT style has {actual} parameters (maximum {maximum})")
            }
        }
    }
}

impl std::error::Error for ChildVtModelError {}

/// Which isolated screen currently receives child operations.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ChildVtScreenKind {
    /// The normal child screen.
    #[default]
    Primary,
    /// The alternate child screen.
    Alternate,
}

/// A zero-based cursor location and visibility state.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ChildVtCursorState {
    /// Zero-based row.
    pub row: usize,
    /// Zero-based column.
    pub column: usize,
    /// Whether the child requested a visible cursor.
    pub visible: bool,
}

impl ChildVtCursorState {
    /// Return the zero-based row.
    pub const fn row(self) -> usize {
        self.row
    }

    /// Return the zero-based column.
    pub const fn column(self) -> usize {
        self.column
    }

    /// Return whether the cursor is visible.
    pub const fn visible(self) -> bool {
        self.visible
    }
}

/// A single nested child terminal cell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCell {
    text: String,
    style: ChildVtStyle,
}

impl ChildVtCell {
    /// Return a default, empty cell.
    #[must_use]
    pub fn empty() -> Self {
        Self { text: String::new(), style: default_style() }
    }

    fn with_style(style: &ChildVtStyle) -> Self {
        Self { text: String::new(), style: style.clone() }
    }

    /// Return the display text in this cell.
    pub fn text(&self) -> Option<&str> {
        (!self.text.is_empty()).then_some(self.text.as_str())
    }

    /// Return the display text in this cell, or an empty string.
    pub fn display_text(&self) -> &str {
        &self.text
    }

    /// Return the first scalar in this cell, if it is occupied.
    pub fn character(&self) -> Option<char> {
        self.text.chars().next()
    }

    /// Alias for [`Self::character`].
    pub fn glyph(&self) -> Option<char> {
        self.character()
    }

    /// Return the effective style retained by this cell.
    pub fn style(&self) -> &ChildVtStyle {
        &self.style
    }

    /// Return the style parameters retained by this cell.
    pub fn style_params(&self) -> &[u32] {
        &self.style.params
    }

    /// Return whether this cell has no text.
    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }
}

/// One isolated child screen, including its own cursor and scrollback.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtScreen {
    columns: usize,
    rows: usize,
    cells: Vec<ChildVtCell>,
    scrollback: Vec<Vec<ChildVtCell>>,
    cursor_row: usize,
    cursor_column: usize,
    saved_cursor: Option<(usize, usize, ChildVtStyle)>,
    style: ChildVtStyle,
}

impl ChildVtScreen {
    fn new(columns: usize, rows: usize) -> Self {
        Self {
            columns,
            rows,
            cells: vec![ChildVtCell::empty(); columns * rows],
            scrollback: Vec::new(),
            cursor_row: 0,
            cursor_column: 0,
            saved_cursor: None,
            style: default_style(),
        }
    }

    /// Return the screen width in cells.
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the screen height in cells.
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return the number of resident cells.
    pub fn cell_count(&self) -> usize {
        self.cells.len()
    }

    /// Return cells in row-major order.
    pub fn cells(&self) -> &[ChildVtCell] {
        &self.cells
    }

    /// Return one cell by zero-based row and column.
    pub fn cell(&self, row: usize, column: usize) -> Option<&ChildVtCell> {
        self.index(row, column).and_then(|index| self.cells.get(index))
    }

    /// Return display text at one screen coordinate.
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.cell(row, column).and_then(ChildVtCell::text)
    }

    /// Return one row of cells by zero-based row.
    pub fn row(&self, row: usize) -> Option<&[ChildVtCell]> {
        if row >= self.rows {
            return None;
        }
        let start = row * self.columns;
        self.cells.get(start..start + self.columns)
    }

    /// Return occupied display text for one row.
    pub fn line_text(&self, row: usize) -> Option<String> {
        Some(self.row(row)?.iter().filter_map(ChildVtCell::text).collect())
    }

    /// Return all display rows joined with newline characters.
    pub fn text(&self) -> String {
        (0..self.rows)
            .map(|row| self.line_text(row).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Return the screen's scrolled-off rows from oldest to newest.
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        &self.scrollback
    }

    /// Return the number of retained scrolled-off rows.
    pub fn scrollback_len(&self) -> usize {
        self.scrollback.len()
    }

    /// Return this screen's cursor location without visibility.
    pub const fn cursor_position(&self) -> (usize, usize) {
        (self.cursor_row, self.cursor_column)
    }

    /// Return the effective style currently used by this screen.
    pub fn current_style(&self) -> &ChildVtStyle {
        &self.style
    }

    fn index(&self, row: usize, column: usize) -> Option<usize> {
        (row < self.rows && column < self.columns).then_some(row * self.columns + column)
    }

    fn clear(&mut self, style: &ChildVtStyle, clear_scrollback: bool) {
        let blank = ChildVtCell::with_style(style);
        self.cells.fill(blank);
        self.cursor_row = 0;
        self.cursor_column = 0;
        self.saved_cursor = None;
        self.style = style.clone();
        if clear_scrollback {
            self.scrollback.clear();
        }
    }

    fn resize(&mut self, columns: usize, rows: usize) {
        let mut cells = vec![ChildVtCell::empty(); columns * rows];
        let copied_rows = self.rows.min(rows);
        let copied_columns = self.columns.min(columns);
        for row in 0..copied_rows {
            let old_start = row * self.columns;
            let new_start = row * columns;
            cells[new_start..new_start + copied_columns]
                .clone_from_slice(&self.cells[old_start..old_start + copied_columns]);
        }
        for row in &mut self.scrollback {
            row.resize(columns, ChildVtCell::empty());
            row.truncate(columns);
        }
        self.cells = cells;
        self.columns = columns;
        self.rows = rows;
        self.cursor_row = self.cursor_row.min(rows - 1);
        self.cursor_column = self.cursor_column.min(columns - 1);
        if let Some((row, column, style)) = &mut self.saved_cursor {
            *row = (*row).min(rows - 1);
            *column = (*column).min(columns - 1);
            let _ = style;
        }
    }

    fn scroll_up(&mut self, max_scrollback: usize) {
        let start = self.columns;
        let row = self.cells[..start].to_vec();
        if max_scrollback != 0 {
            if self.scrollback.len() == max_scrollback {
                // ponytail: bounded row storage keeps the simple model; use a
                // ring only if scrollback profiling shows removal is hot.
                self.scrollback.remove(0);
            }
            self.scrollback.push(row);
        }
        self.cells.rotate_left(self.columns);
        let blank = ChildVtCell::with_style(&self.style);
        let end = self.cells.len();
        self.cells[end - self.columns..end].fill(blank);
    }

    fn scroll_down(&mut self) {
        self.cells.rotate_right(self.columns);
        let blank = ChildVtCell::with_style(&self.style);
        self.cells[..self.columns].fill(blank);
    }
}

/// A detached snapshot of the active child screen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCellFrame {
    columns: usize,
    rows: usize,
    cells: Vec<ChildVtCell>,
    cursor: ChildVtCursorState,
    scrollback: Vec<Vec<ChildVtCell>>,
    screen: ChildVtScreenKind,
}

impl ChildVtCellFrame {
    /// Return the frame width.
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the frame height.
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return row-major frame cells.
    pub fn cells(&self) -> &[ChildVtCell] {
        &self.cells
    }

    /// Return one frame cell.
    pub fn cell(&self, row: usize, column: usize) -> Option<&ChildVtCell> {
        (row < self.rows && column < self.columns)
            .then_some(row * self.columns + column)
            .and_then(|index| self.cells.get(index))
    }

    /// Return display text at one frame coordinate.
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.cell(row, column).and_then(ChildVtCell::text)
    }

    /// Return display text for one frame row.
    pub fn line_text(&self, row: usize) -> Option<String> {
        if row >= self.rows {
            return None;
        }
        let start = row * self.columns;
        Some(self.cells[start..start + self.columns].iter().filter_map(ChildVtCell::text).collect())
    }

    /// Return all display rows joined with newline characters.
    pub fn text(&self) -> String {
        (0..self.rows)
            .map(|row| self.line_text(row).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Return the active cursor.
    pub const fn cursor(&self) -> ChildVtCursorState {
        self.cursor
    }

    /// Return whether the frame was captured from the alternate screen.
    pub const fn screen(&self) -> ChildVtScreenKind {
        self.screen
    }

    /// Return the detached scrollback rows.
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        &self.scrollback
    }
}

/// Bounded nested child terminal state with isolated primary and alternate screens.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtModel {
    limits: ChildVtModelLimits,
    primary: ChildVtScreen,
    alternate: ChildVtScreen,
    active: ChildVtScreenKind,
    cursor_visible: bool,
    modes: Vec<ChildVtMode>,
    styles: Vec<ChildVtStyle>,
    wrap_pending: bool,
}

impl ChildVtModel {
    /// Allocate a model with default limits.
    ///
    /// # Errors
    ///
    /// Returns a dimension or cell-limit error when the requested surface is
    /// not admitted by the default bounds.
    pub fn new(columns: usize, rows: usize) -> Result<Self, ChildVtModelError> {
        Self::with_limits(columns, rows, ChildVtModelLimits::DEFAULT)
    }

    /// Allocate a model with explicit hard limits.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits or requested dimensions are invalid.
    pub fn with_limits(
        columns: usize,
        rows: usize,
        limits: ChildVtModelLimits,
    ) -> Result<Self, ChildVtModelError> {
        limits.validate()?;
        checked_dimensions(columns, rows, limits)?;
        let primary = ChildVtScreen::new(columns, rows);
        let alternate = ChildVtScreen::new(columns, rows);
        Ok(Self {
            limits,
            primary,
            alternate,
            active: ChildVtScreenKind::Primary,
            cursor_visible: true,
            modes: Vec::new(),
            styles: Vec::new(),
            wrap_pending: false,
        })
    }

    /// Alternate constructor matching parser-style limit-first call sites.
    ///
    /// # Errors
    ///
    /// Returns an error when the limits or requested dimensions are invalid.
    pub fn from_limits(
        limits: ChildVtModelLimits,
        columns: usize,
        rows: usize,
    ) -> Result<Self, ChildVtModelError> {
        Self::with_limits(columns, rows, limits)
    }

    /// Return the active model limits.
    pub const fn limits(&self) -> ChildVtModelLimits {
        self.limits
    }

    /// Return the active screen kind.
    pub const fn screen_kind(&self) -> ChildVtScreenKind {
        self.active
    }

    /// Return whether the alternate screen is active.
    pub const fn is_alternate_screen(&self) -> bool {
        matches!(self.active, ChildVtScreenKind::Alternate)
    }

    /// Return the active screen.
    pub fn active_screen(&self) -> &ChildVtScreen {
        match self.active {
            ChildVtScreenKind::Primary => &self.primary,
            ChildVtScreenKind::Alternate => &self.alternate,
        }
    }

    /// Return the primary screen without switching to it.
    pub const fn primary_screen(&self) -> &ChildVtScreen {
        &self.primary
    }

    /// Return the alternate screen without switching to it.
    pub const fn alternate_screen(&self) -> &ChildVtScreen {
        &self.alternate
    }

    /// Alias for [`Self::active_screen`].
    pub fn screen(&self) -> &ChildVtScreen {
        self.active_screen()
    }

    /// Return the active screen width.
    pub const fn columns(&self) -> usize {
        self.primary.columns
    }

    /// Return the active screen height.
    pub const fn rows(&self) -> usize {
        self.primary.rows
    }

    /// Return active cells in row-major order.
    pub fn cells(&self) -> &[ChildVtCell] {
        self.active_screen().cells()
    }

    /// Return one active cell by zero-based coordinates.
    pub fn cell(&self, row: usize, column: usize) -> Option<&ChildVtCell> {
        self.active_screen().cell(row, column)
    }

    /// Return display text at one active coordinate.
    pub fn text_at(&self, row: usize, column: usize) -> Option<&str> {
        self.active_screen().text_at(row, column)
    }

    /// Return occupied active screen text.
    pub fn text(&self) -> String {
        self.active_screen().text()
    }

    /// Return active screen scrollback.
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        self.active_screen().scrollback()
    }

    /// Return the number of retained scrolled-off rows on the active screen.
    pub fn scrollback_len(&self) -> usize {
        self.active_screen().scrollback_len()
    }

    /// Return the model cursor.
    pub fn cursor(&self) -> ChildVtCursorState {
        let (row, column) = self.active_screen().cursor_position();
        ChildVtCursorState { row, column, visible: self.cursor_visible }
    }

    /// Return the currently selected style.
    pub fn current_style(&self) -> &ChildVtStyle {
        self.active_screen().current_style()
    }

    /// Return all retained distinct styles in stable insertion order.
    pub fn styles(&self) -> &[ChildVtStyle] {
        &self.styles
    }

    /// Return the number of retained distinct styles.
    pub fn style_count(&self) -> usize {
        self.styles.len()
    }

    /// Return a mode's current enabled state.
    pub fn mode(&self, private: bool, mode: u32) -> bool {
        self.modes
            .iter()
            .find(|entry| entry.private == private && entry.mode == mode)
            .is_some_and(|entry| entry.enabled)
    }

    /// Return all explicitly tracked non-alternate modes.
    pub fn modes(&self) -> &[ChildVtMode] {
        &self.modes
    }

    /// Return a detached frame of the active screen.
    pub fn frame(&self) -> ChildVtCellFrame {
        let screen = self.active_screen();
        ChildVtCellFrame {
            columns: screen.columns,
            rows: screen.rows,
            cells: screen.cells.clone(),
            cursor: self.cursor(),
            scrollback: screen.scrollback.clone(),
            screen: self.active,
        }
    }

    /// Apply one typed child operation without forwarding it anywhere.
    ///
    /// # Errors
    ///
    /// Returns a style-limit error when the operation would retain a new
    /// style beyond the configured bound.
    pub fn apply<T>(&mut self, operation: T) -> Result<(), ChildVtModelError>
    where
        T: Borrow<ChildVtOperation>,
    {
        match operation.borrow() {
            ChildVtOperation::Text(text) => {
                self.write_text(text);
                Ok(())
            }
            ChildVtOperation::Control(control) => {
                self.apply_control(*control);
                Ok(())
            }
            ChildVtOperation::Cursor(cursor) => {
                self.apply_cursor(*cursor);
                Ok(())
            }
            ChildVtOperation::Erase(erase) => {
                self.apply_erase(*erase);
                Ok(())
            }
            ChildVtOperation::Style(style) => self.apply_style(style),
            ChildVtOperation::Mode(mode) => {
                self.apply_mode(*mode);
                Ok(())
            }
            ChildVtOperation::AlternateScreen { enabled } => {
                self.set_alternate_screen(*enabled);
                Ok(())
            }
            ChildVtOperation::Reset => {
                self.reset();
                Ok(())
            }
        }
    }

    /// Apply a feed of typed operations in input order.
    ///
    /// # Errors
    ///
    /// Returns the first error produced while applying a contained operation;
    /// no operation is committed when an error occurs.
    pub fn apply_feed(&mut self, feed: &ChildVtFeed) -> Result<(), ChildVtModelError> {
        self.apply_operations(&feed.operations)
    }

    /// Apply typed operations in input order.
    ///
    /// # Errors
    ///
    /// Returns the first error produced while applying a contained operation;
    /// no operation is committed when an error occurs.
    pub fn apply_operations(
        &mut self,
        operations: &[ChildVtOperation],
    ) -> Result<(), ChildVtModelError> {
        let mut candidate = self.clone();
        for operation in operations {
            candidate.apply(operation)?;
        }
        *self = candidate;
        Ok(())
    }

    /// Alias for [`Self::apply_operations`].
    ///
    /// # Errors
    ///
    /// Returns the first error produced while applying a contained operation.
    pub fn apply_ops(&mut self, operations: &[ChildVtOperation]) -> Result<(), ChildVtModelError> {
        self.apply_operations(operations)
    }

    /// Resize both isolated screens, preserving their top-left contents.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested dimensions exceed configured
    /// dimension or cell bounds.
    pub fn resize(&mut self, columns: usize, rows: usize) -> Result<(), ChildVtModelError> {
        checked_dimensions(columns, rows, self.limits)?;
        self.primary.resize(columns, rows);
        self.alternate.resize(columns, rows);
        self.truncate_scrollback();
        self.wrap_pending = false;
        Ok(())
    }

    /// Reset both screens, styles, modes, cursor, and scrollback.
    pub fn reset(&mut self) {
        let style = default_style();
        self.primary.clear(&style, true);
        self.alternate.clear(&style, true);
        self.active = ChildVtScreenKind::Primary;
        self.cursor_visible = true;
        self.modes.clear();
        self.styles.clear();
        self.wrap_pending = false;
    }

    fn active_mut(&mut self) -> &mut ChildVtScreen {
        match self.active {
            ChildVtScreenKind::Primary => &mut self.primary,
            ChildVtScreenKind::Alternate => &mut self.alternate,
        }
    }

    fn write_text(&mut self, text: &str) {
        for character in text.chars() {
            match character {
                '\n' => self.apply_control(ChildVtControl::LineFeed),
                '\r' => self.apply_control(ChildVtControl::CarriageReturn),
                '\t' => self.apply_control(ChildVtControl::HorizontalTab),
                '\u{8}' => self.apply_control(ChildVtControl::Backspace),
                character if !character.is_control() => {
                    self.write_character(character);
                }
                _ => {}
            }
        }
    }

    fn write_character(&mut self, character: char) {
        if self.wrap_pending {
            self.line_feed();
            self.active_mut().cursor_column = 0;
        }
        let style = self.current_style().clone();
        let screen = self.active_mut();
        let index = screen.cursor_row * screen.columns + screen.cursor_column;
        screen.cells[index] = ChildVtCell { text: character.to_string(), style };
        if screen.cursor_column + 1 == screen.columns {
            self.wrap_pending = true;
        } else {
            screen.cursor_column += 1;
            self.wrap_pending = false;
        }
    }

    fn apply_control(&mut self, control: ChildVtControl) {
        match control {
            ChildVtControl::Bell => {}
            ChildVtControl::Backspace => {
                let screen = self.active_mut();
                screen.cursor_column = screen.cursor_column.saturating_sub(1);
                self.wrap_pending = false;
            }
            ChildVtControl::HorizontalTab => {
                let screen = self.active_mut();
                let next = ((screen.cursor_column / 8) + 1) * 8;
                screen.cursor_column = next.min(screen.columns - 1);
                self.wrap_pending = false;
            }
            ChildVtControl::LineFeed | ChildVtControl::VerticalTab | ChildVtControl::FormFeed => {
                self.line_feed();
                if self.mode(false, 20) {
                    self.active_mut().cursor_column = 0;
                }
            }
            ChildVtControl::CarriageReturn => {
                self.active_mut().cursor_column = 0;
                self.wrap_pending = false;
            }
        }
    }

    fn line_feed(&mut self) {
        let max_scrollback = self.limits.max_scrollback;
        let screen = self.active_mut();
        if screen.cursor_row + 1 < screen.rows {
            screen.cursor_row += 1;
        } else {
            screen.scroll_up(max_scrollback);
        }
        self.wrap_pending = false;
    }

    fn apply_cursor(&mut self, cursor: ChildVtCursor) {
        match cursor {
            ChildVtCursor::Up(amount) => self.move_vertical(amount, true),
            ChildVtCursor::Down(amount) => self.move_vertical(amount, false),
            ChildVtCursor::Left(amount) => {
                let screen = self.active_mut();
                screen.cursor_column = screen.cursor_column.saturating_sub(as_usize(amount));
                self.wrap_pending = false;
            }
            ChildVtCursor::Right(amount) => {
                let screen = self.active_mut();
                screen.cursor_column =
                    screen.cursor_column.saturating_add(as_usize(amount)).min(screen.columns - 1);
                self.wrap_pending = false;
            }
            ChildVtCursor::NextLine(amount) => {
                self.move_vertical(amount, false);
                self.active_mut().cursor_column = 0;
            }
            ChildVtCursor::PreviousLine(amount) => {
                self.move_vertical(amount, true);
                self.active_mut().cursor_column = 0;
            }
            ChildVtCursor::Column(column) => {
                self.active_mut().cursor_column =
                    one_based(column, self.columns()).min(self.columns() - 1);
                self.wrap_pending = false;
            }
            ChildVtCursor::Row(row) => {
                self.active_mut().cursor_row = one_based(row, self.rows()).min(self.rows() - 1);
                self.wrap_pending = false;
            }
            ChildVtCursor::Position { row, column } => {
                let screen = self.active_mut();
                screen.cursor_row = one_based(row, screen.rows).min(screen.rows - 1);
                screen.cursor_column = one_based(column, screen.columns).min(screen.columns - 1);
                self.wrap_pending = false;
            }
            ChildVtCursor::Save => {
                let screen = self.active_mut();
                screen.saved_cursor =
                    Some((screen.cursor_row, screen.cursor_column, screen.style.clone()));
                self.wrap_pending = false;
            }
            ChildVtCursor::Restore => {
                let screen = self.active_mut();
                if let Some((row, column, style)) = screen.saved_cursor.clone() {
                    screen.cursor_row = row.min(screen.rows - 1);
                    screen.cursor_column = column.min(screen.columns - 1);
                    screen.style = style;
                }
                self.wrap_pending = false;
            }
            ChildVtCursor::Index => self.line_feed(),
            ChildVtCursor::ReverseIndex => {
                let screen = self.active_mut();
                if screen.cursor_row == 0 {
                    screen.scroll_down();
                } else {
                    screen.cursor_row -= 1;
                }
                self.wrap_pending = false;
            }
        }
    }

    fn move_vertical(&mut self, amount: u32, up: bool) {
        let amount = as_usize(amount);
        let screen = self.active_mut();
        if up {
            screen.cursor_row = screen.cursor_row.saturating_sub(amount);
        } else {
            screen.cursor_row = screen.cursor_row.saturating_add(amount).min(screen.rows - 1);
        }
        self.wrap_pending = false;
    }

    fn apply_erase(&mut self, erase: ChildVtErase) {
        let style = self.current_style().clone();
        let screen = self.active_mut();
        match erase {
            ChildVtErase::Display(mode) => match mode {
                0 => {
                    clear_range(
                        &mut screen.cells,
                        screen.cursor_row * screen.columns + screen.cursor_column,
                        (screen.cursor_row + 1) * screen.columns,
                        &style,
                    );
                    for row in screen.cursor_row + 1..screen.rows {
                        clear_range(
                            &mut screen.cells,
                            row * screen.columns,
                            (row + 1) * screen.columns,
                            &style,
                        );
                    }
                }
                1 => {
                    for row in 0..screen.cursor_row {
                        clear_range(
                            &mut screen.cells,
                            row * screen.columns,
                            (row + 1) * screen.columns,
                            &style,
                        );
                    }
                    clear_range(
                        &mut screen.cells,
                        screen.cursor_row * screen.columns,
                        screen.cursor_row * screen.columns + screen.cursor_column + 1,
                        &style,
                    );
                }
                2 | 3 => {
                    screen.cells.fill(ChildVtCell::with_style(&style));
                    if mode == 3 {
                        screen.scrollback.clear();
                    }
                }
                _ => {}
            },
            ChildVtErase::Line(mode) => {
                let row_start = screen.cursor_row * screen.columns;
                match mode {
                    0 => clear_range(
                        &mut screen.cells,
                        row_start + screen.cursor_column,
                        row_start + screen.columns,
                        &style,
                    ),
                    1 => clear_range(
                        &mut screen.cells,
                        row_start,
                        row_start + screen.cursor_column + 1,
                        &style,
                    ),
                    2 => clear_range(
                        &mut screen.cells,
                        row_start,
                        row_start + screen.columns,
                        &style,
                    ),
                    _ => {}
                }
            }
            ChildVtErase::Characters(amount) => {
                let start = screen.cursor_row * screen.columns + screen.cursor_column;
                let end = start
                    .saturating_add(as_usize(amount))
                    .min((screen.cursor_row + 1) * screen.columns);
                clear_range(&mut screen.cells, start, end, &style);
            }
        }
        self.wrap_pending = false;
    }

    fn apply_style(&mut self, style: &ChildVtStyle) -> Result<(), ChildVtModelError> {
        if style.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
            return Err(ChildVtModelError::StyleParametersExceeded {
                actual: style.params.len(),
                maximum: MAX_CHILD_VT_STYLE_PARAMS,
            });
        }
        let current = self.current_style().clone();
        let next = merge_style(&current, &style.params);
        if next.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
            return Err(ChildVtModelError::StyleParametersExceeded {
                actual: next.params.len(),
                maximum: MAX_CHILD_VT_STYLE_PARAMS,
            });
        }
        let known =
            next.params.is_empty() || self.styles.iter().any(|candidate| candidate == &next);
        if !known {
            let actual = self.styles.len() + 1;
            if actual > self.limits.max_styles {
                return Err(ChildVtModelError::StyleLimitExceeded {
                    actual,
                    maximum: self.limits.max_styles,
                });
            }
            self.styles.push(next.clone());
        }
        self.active_mut().style = next;
        Ok(())
    }

    fn apply_mode(&mut self, mode: ChildVtMode) {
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
    }

    fn set_alternate_screen(&mut self, enabled: bool) {
        let target =
            if enabled { ChildVtScreenKind::Alternate } else { ChildVtScreenKind::Primary };
        if target == self.active {
            return;
        }
        if enabled {
            let style = default_style();
            self.alternate.clear(&style, true);
        }
        self.active = target;
        self.wrap_pending = false;
    }

    fn truncate_scrollback(&mut self) {
        for screen in [&mut self.primary, &mut self.alternate] {
            while screen.scrollback.len() > self.limits.max_scrollback {
                screen.scrollback.remove(0);
            }
        }
    }
}

impl Default for ChildVtModel {
    fn default() -> Self {
        Self::with_limits(
            DEFAULT_CHILD_VT_COLUMNS,
            DEFAULT_CHILD_VT_ROWS,
            ChildVtModelLimits::DEFAULT,
        )
        .unwrap_or_else(|_| Self {
            limits: ChildVtModelLimits::DEFAULT,
            primary: ChildVtScreen::new(DEFAULT_CHILD_VT_COLUMNS, DEFAULT_CHILD_VT_ROWS),
            alternate: ChildVtScreen::new(DEFAULT_CHILD_VT_COLUMNS, DEFAULT_CHILD_VT_ROWS),
            active: ChildVtScreenKind::Primary,
            cursor_visible: true,
            modes: Vec::new(),
            styles: Vec::new(),
            wrap_pending: false,
        })
    }
}

/// Alias for callers that name the model by its retained cell frame.
pub type ChildVtCellModel = ChildVtModel;
/// Alias for callers that use the shorter frame name.
pub type ChildVtFrame = ChildVtCellFrame;
/// Alias for callers that call an isolated screen a grid.
pub type ChildVtGrid = ChildVtScreen;

fn checked_dimensions(
    columns: usize,
    rows: usize,
    limits: ChildVtModelLimits,
) -> Result<(), ChildVtModelError> {
    if columns == 0 || rows == 0 || columns > limits.max_columns || rows > limits.max_rows {
        return Err(ChildVtModelError::InvalidDimensions { columns, rows });
    }
    let cells = columns.checked_mul(rows).ok_or(ChildVtModelError::CellLimitExceeded {
        actual: usize::MAX,
        maximum: limits.max_cells,
    })?;
    if cells > limits.max_cells {
        return Err(ChildVtModelError::CellLimitExceeded {
            actual: cells,
            maximum: limits.max_cells,
        });
    }
    Ok(())
}

fn default_style() -> ChildVtStyle {
    ChildVtStyle::default()
}

fn as_usize(value: u32) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

fn one_based(value: u32, bound: usize) -> usize {
    as_usize(value).saturating_sub(1).min(bound - 1)
}

fn clear_range(cells: &mut [ChildVtCell], start: usize, end: usize, style: &ChildVtStyle) {
    cells[start..end].fill(ChildVtCell::with_style(style));
}

fn merge_style(current: &ChildVtStyle, params: &[u32]) -> ChildVtStyle {
    if params.is_empty() {
        return default_style();
    }
    let mut active = current.params.clone();
    let mut index = 0;
    while index < params.len() {
        let parameter = params[index];
        match parameter {
            0 => active.clear(),
            1 | 2 => replace_group(&mut active, &[1, 2], parameter),
            3 => replace_group(&mut active, &[3], parameter),
            4 | 21 => replace_group(&mut active, &[4, 21], parameter),
            5 | 6 => replace_group(&mut active, &[5, 6], parameter),
            7 => replace_group(&mut active, &[7], parameter),
            8 => replace_group(&mut active, &[8], parameter),
            9 => replace_group(&mut active, &[9], parameter),
            10..=20 | 53 => replace_group(&mut active, &[parameter], parameter),
            22 => remove_group(&mut active, &[1, 2]),
            23 => remove_group(&mut active, &[3]),
            24 => remove_group(&mut active, &[4, 21]),
            25 => remove_group(&mut active, &[5, 6]),
            27 => remove_group(&mut active, &[7]),
            28 => remove_group(&mut active, &[8]),
            29 => remove_group(&mut active, &[9]),
            30..=37 | 90..=97 | 39 => {
                remove_color_group(&mut active, 38);
                if parameter != 39 {
                    active.push(parameter);
                }
            }
            40..=47 | 100..=107 | 49 => {
                remove_color_group(&mut active, 48);
                if parameter != 49 {
                    active.push(parameter);
                }
            }
            38 | 48 | 58 => {
                let length = if params.get(index + 1) == Some(&5) { 3 } else { 5 };
                remove_color_group(&mut active, parameter);
                let end = index.saturating_add(length).min(params.len());
                active.extend_from_slice(&params[index..end]);
                index = end;
                continue;
            }
            54 | 55 | 59 => remove_group(&mut active, &[53, 54, 55, 58, 59]),
            _ => {
                if !active.contains(&parameter) {
                    active.push(parameter);
                }
            }
        }
        index += 1;
    }
    ChildVtStyle { params: active }
}

fn replace_group(active: &mut Vec<u32>, group: &[u32], parameter: u32) {
    remove_group(active, group);
    active.push(parameter);
}

fn remove_group(active: &mut Vec<u32>, group: &[u32]) {
    active.retain(|value| !group.contains(value));
}

fn remove_color_group(active: &mut Vec<u32>, parameter: u32) {
    let group = match parameter {
        48 => &[40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 100, 101, 102, 103, 104, 105, 106, 107][..],
        58 => &[58, 59][..],
        _ => &[30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 90, 91, 92, 93, 94, 95, 96, 97][..],
    };
    let mut index = 0;
    while index < active.len() {
        if active[index] == parameter {
            let length = active.get(index + 1).map_or(1, |mode| if *mode == 5 { 3 } else { 5 });
            active.drain(index..(index + length).min(active.len()));
        } else if group.contains(&active[index]) {
            active.remove(index);
        } else {
            index += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(columns: usize, rows: usize) -> ChildVtModel {
        ChildVtModel::new(columns, rows).expect("valid model")
    }

    #[test]
    fn text_and_cursor_are_applied_deterministically() {
        let mut model = model(5, 2);
        model.apply(ChildVtOperation::Text("ab".into())).expect("text");
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 2, column: 5 }))
            .expect("position");
        model.apply(ChildVtOperation::Text("Z".into())).expect("text");
        assert_eq!(model.text_at(0, 0), Some("a"));
        assert_eq!(model.text_at(0, 1), Some("b"));
        assert_eq!(model.text_at(1, 4), Some("Z"));
        assert_eq!(model.cursor().row(), 1);
        assert_eq!(model.cursor().column(), 4);
    }

    #[test]
    fn erase_style_and_reset_are_isolated() {
        let mut model = model(4, 2);
        model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![31] })).expect("style");
        model.apply(ChildVtOperation::Text("red".into())).expect("text");
        assert_eq!(model.cell(0, 0).expect("cell").style_params(), &[31]);
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
            .expect("position");
        model.apply(ChildVtOperation::Erase(ChildVtErase::Line(2))).expect("erase");
        assert!(model.cell(0, 2).expect("cell").is_empty());
        model.apply(ChildVtOperation::Reset).expect("reset");
        assert!(model.text().chars().all(|character| character == ' ' || character == '\n'));
        assert_eq!(model.cursor(), ChildVtCursorState { row: 0, column: 0, visible: true });
    }

    #[test]
    fn style_parameters_merge_without_reinterpreting_extended_colors() {
        let mut model = model(4, 1);
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![1, 38, 5, 196] }))
            .expect("style");
        assert_eq!(model.current_style().params, [1, 38, 5, 196]);
        model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![32] })).expect("style");
        assert_eq!(model.current_style().params, [1, 32]);
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![38, 5, 196] }))
            .expect("style");
        model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![39] })).expect("style");
        assert_eq!(model.current_style().params, [1]);
    }

    #[test]
    fn scrolling_and_scrollback_are_bounded() {
        let limits = ChildVtModelLimits { max_scrollback: 1, ..ChildVtModelLimits::DEFAULT };
        let mut model = ChildVtModel::with_limits(3, 2, limits).expect("valid model");
        for part in ["one", "\r\n", "two", "\r\n", "three"] {
            model.apply(ChildVtOperation::Text(part.into())).expect("text");
        }
        assert_eq!(model.scrollback_len(), 1);
        assert_eq!(model.scrollback()[0][0].text(), Some("t"));
        assert_eq!(model.text_at(1, 0), Some("e"));
    }

    #[test]
    fn alternate_screen_never_changes_primary_screen() {
        let mut model = model(4, 2);
        model.apply(ChildVtOperation::Text("main".into())).expect("main");
        model.apply(ChildVtOperation::AlternateScreen { enabled: true }).expect("alternate");
        model.apply(ChildVtOperation::Text("alt".into())).expect("alt");
        assert_eq!(model.text(), "alt\n");
        model.apply(ChildVtOperation::AlternateScreen { enabled: false }).expect("primary");
        assert_eq!(model.primary_screen().text_at(0, 0), Some("m"));
        assert_eq!(model.alternate_screen().text_at(0, 0), Some("a"));
    }

    #[test]
    fn limits_reject_dimensions_and_new_styles_atomically() {
        let limits =
            ChildVtModelLimits { max_cells: 4, max_styles: 1, ..ChildVtModelLimits::DEFAULT };
        assert!(matches!(
            ChildVtModel::with_limits(3, 2, limits),
            Err(ChildVtModelError::CellLimitExceeded { .. })
        ));
        let mut model = ChildVtModel::with_limits(2, 2, limits).expect("valid model");
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![31] }))
            .expect("first style");
        let error = model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![32] }))
            .expect_err("style limit");
        assert!(matches!(error, ChildVtModelError::StyleLimitExceeded { .. }));
        assert_eq!(model.current_style().params, [31]);
    }
}
