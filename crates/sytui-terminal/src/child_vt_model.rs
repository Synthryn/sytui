//! A bounded, transport-free cell model for nested child terminal output.
//!
//! [`ChildVtParser`](crate::ChildVtParser) turns child bytes into typed
//! operations. This module applies those operations to two in-memory cell
//! grids and never owns a terminal writer or emits a parent-terminal control.

use std::{borrow::Borrow, fmt, sync::Arc};

use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

const _: () = assert!(unicode_segmentation::UNICODE_VERSION.0 == 17);
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.1 == 0);
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.2 == 0);
const _: () = assert!(unicode_width::UNICODE_VERSION.0 == 17);
const _: () = assert!(unicode_width::UNICODE_VERSION.1 == 0);
const _: () = assert!(unicode_width::UNICODE_VERSION.2 == 0);

use crate::{
    ChildVtControl, ChildVtCursor, ChildVtErase, ChildVtFeed, ChildVtMode, ChildVtOperation,
    ChildVtStyle,
};

/// Default width of a nested child surface.
pub const DEFAULT_CHILD_VT_COLUMNS: usize = 80;
/// Default height of a nested child surface.
pub const DEFAULT_CHILD_VT_ROWS: usize = 24;
/// Default number of styles retained by one child model, including reset.
pub const DEFAULT_CHILD_VT_MAX_STYLES: usize = 256;
/// Default number of scrolled-off rows retained by one child screen.
pub const DEFAULT_CHILD_VT_MAX_SCROLLBACK: usize = 1_024;
/// Default total retained cell payload budget across both screens.
pub const DEFAULT_CHILD_VT_MAX_CELLS: usize = 262_144;
/// Default total retained UTF-8 cell payload budget across both screens.
pub const DEFAULT_CHILD_VT_MAX_BYTES: usize = 4 * 1024 * 1024;

/// Hard maximum width accepted by a nested child surface.
pub const MAX_CHILD_VT_COLUMNS: usize = 512;
/// Hard maximum height accepted by a nested child surface.
pub const MAX_CHILD_VT_ROWS: usize = 512;
/// Hard maximum total retained cells across both screens and scrollback.
pub const MAX_CHILD_VT_CELLS: usize = 262_144;
/// Hard maximum distinct styles retained by one child model.
pub const MAX_CHILD_VT_STYLES: usize = 1_024;
/// Hard maximum scrollback rows retained by one child screen.
pub const MAX_CHILD_VT_SCROLLBACK: usize = 16_384;
/// Hard maximum UTF-8 cell payload bytes retained by one child model.
pub const MAX_CHILD_VT_BYTES: usize = 16 * 1024 * 1024;
/// Hard maximum UTF-8 bytes in one public text operation.
pub const MAX_CHILD_VT_TEXT_BYTES: usize = 1024 * 1024;
/// Hard maximum operations admitted by one public batch.
pub const MAX_CHILD_VT_OPERATIONS: usize = 65_536;
/// Hard maximum SGR parameters accepted in one style operation.
pub const MAX_CHILD_VT_STYLE_PARAMS: usize = 64;
/// Hard maximum explicitly tracked mode entries.
pub const MAX_CHILD_VT_MODES: usize = 16;

/// Limits applied before a nested child screen allocates or retains state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChildVtModelLimits {
    /// Maximum number of columns in either screen.
    pub max_columns: usize,
    /// Maximum number of rows in either screen.
    pub max_rows: usize,
    /// Maximum total retained cells across both screens and scrollback.
    pub max_cells: usize,
    /// Maximum distinct styles retained by the model, including reset.
    pub max_styles: usize,
    /// Maximum scrollback rows retained by either screen.
    pub max_scrollback: usize,
    /// Maximum total UTF-8 cell payload bytes across both screens and scrollback.
    pub max_bytes: usize,
}

impl ChildVtModelLimits {
    /// Construct an explicit model limit set.
    #[must_use]
    pub const fn new(
        max_columns: usize,
        max_rows: usize,
        max_cells: usize,
        max_styles: usize,
        max_scrollback: usize,
        max_bytes: usize,
    ) -> Self {
        Self { max_columns, max_rows, max_cells, max_styles, max_scrollback, max_bytes }
    }

    /// Conservative defaults for an isolated child surface.
    pub const DEFAULT: Self = Self {
        max_columns: MAX_CHILD_VT_COLUMNS,
        max_rows: MAX_CHILD_VT_ROWS,
        max_cells: DEFAULT_CHILD_VT_MAX_CELLS,
        max_styles: DEFAULT_CHILD_VT_MAX_STYLES,
        max_scrollback: DEFAULT_CHILD_VT_MAX_SCROLLBACK,
        max_bytes: DEFAULT_CHILD_VT_MAX_BYTES,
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
            || self.max_bytes == 0
            || self.max_bytes > MAX_CHILD_VT_BYTES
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
    /// A model would retain more cells than allowed.
    CellLimitExceeded { actual: usize, maximum: usize },
    /// A model would retain more UTF-8 payload bytes than allowed.
    ByteLimitExceeded { actual: usize, maximum: usize },
    /// A public text operation exceeds the admission bound.
    TextLimitExceeded { actual: usize, maximum: usize },
    /// A new style cannot be retained without exceeding the style bound.
    StyleLimitExceeded { actual: usize, maximum: usize },
    /// A style operation contains more parameters than the model admits.
    StyleParametersExceeded { actual: usize, maximum: usize },
    /// A batch contains more operations than the public admission bound.
    OperationLimitExceeded { actual: usize, maximum: usize },
    /// A mode is not admitted by the child model allowlist.
    UnsupportedMode { private: bool, mode: u32 },
    /// The bounded mode table cannot retain another distinct mode.
    ModeLimitExceeded { actual: usize, maximum: usize },
}

impl fmt::Display for ChildVtModelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfiguration => formatter.write_str("child VT model limits are invalid"),
            Self::InvalidDimensions { columns, rows } => {
                write!(formatter, "invalid child VT dimensions {columns}x{rows}")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT cells exceed {maximum} (got {actual})")
            }
            Self::ByteLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT bytes exceed {maximum} (got {actual})")
            }
            Self::TextLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT text exceeds {maximum} bytes (got {actual})")
            }
            Self::StyleLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT styles exceed {maximum} (got {actual})")
            }
            Self::StyleParametersExceeded { actual, maximum } => {
                write!(formatter, "child VT style has {actual} parameters (maximum {maximum})")
            }
            Self::OperationLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT operations exceed {maximum} (got {actual})")
            }
            Self::UnsupportedMode { private, mode } => {
                write!(
                    formatter,
                    "unsupported child VT mode {}{mode}",
                    if *private { "?" } else { "" }
                )
            }
            Self::ModeLimitExceeded { actual, maximum } => {
                write!(formatter, "child VT modes exceed {maximum} (got {actual})")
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

/// A stable identity for one interned child style.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ChildVtStyleId(usize);

impl ChildVtStyleId {
    /// Return the zero-based style-table index.
    pub const fn value(self) -> usize {
        self.0
    }

    /// Alias for [`Self::value`].
    pub const fn index(self) -> usize {
        self.0
    }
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

/// Ownership role of one grapheme in a child cell grid.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtCellRole {
    /// No grapheme occupies this cell.
    Empty,
    /// The first cell of a grapheme and its occupied width.
    Head { width: usize },
    /// A continuation cell owned by the head at this row column.
    Continuation { head_column: usize },
}

/// A single nested child terminal cell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCell {
    text: Option<String>,
    style: ChildVtStyleId,
    role: ChildVtCellRole,
}

impl ChildVtCell {
    /// Return a default, empty cell.
    #[must_use]
    pub const fn empty() -> Self {
        Self { text: None, style: ChildVtStyleId(0), role: ChildVtCellRole::Empty }
    }

    fn blank(style: ChildVtStyleId) -> Self {
        Self { text: None, style, role: ChildVtCellRole::Empty }
    }

    /// Return the display text in this cell. Continuation and empty cells have
    /// no independent text.
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }

    /// Return the display text, or an empty string for blank cells.
    pub fn display_text(&self) -> &str {
        self.text.as_deref().unwrap_or_default()
    }

    /// Return the first scalar in this cell, if it is occupied.
    pub fn character(&self) -> Option<char> {
        self.text().and_then(|text| text.chars().next())
    }

    /// Alias for [`Self::character`].
    pub fn glyph(&self) -> Option<char> {
        self.character()
    }

    /// Return the interned style identity retained by this cell.
    pub const fn style(&self) -> ChildVtStyleId {
        self.style
    }

    /// Return the interned style identity retained by this cell.
    pub const fn style_id(&self) -> ChildVtStyleId {
        self.style
    }

    /// Return the cell's grapheme ownership role.
    pub const fn role(&self) -> ChildVtCellRole {
        self.role
    }

    /// Return whether this cell has no grapheme text.
    pub const fn is_empty(&self) -> bool {
        matches!(self.role, ChildVtCellRole::Empty)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct SavedCursor {
    row: usize,
    column: usize,
    style: ChildVtStyleId,
}

#[derive(Clone, Copy)]
struct AdmissionCursor {
    row: usize,
    column: usize,
    wrap_pending: bool,
}

/// One isolated child screen, including its own cursor, wrap state, and scrollback.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtScreen {
    columns: usize,
    rows: usize,
    cells: Arc<Vec<ChildVtCell>>,
    scrollback: Arc<Vec<Vec<ChildVtCell>>>,
    cursor_row: usize,
    cursor_column: usize,
    saved_cursor: Option<SavedCursor>,
    style: ChildVtStyleId,
    wrap_pending: bool,
}

impl ChildVtScreen {
    fn new(columns: usize, rows: usize) -> Self {
        Self {
            columns,
            rows,
            cells: Arc::new(vec![ChildVtCell::empty(); columns * rows]),
            scrollback: Arc::new(Vec::new()),
            cursor_row: 0,
            cursor_column: 0,
            saved_cursor: None,
            style: ChildVtStyleId(0),
            wrap_pending: false,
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

    /// Return the number of resident cells in this visible screen.
    pub fn cell_count(&self) -> usize {
        self.cells.len()
    }

    /// Return cells in row-major order.
    pub fn cells(&self) -> &[ChildVtCell] {
        self.cells.as_slice()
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

    /// Return all occupied display rows joined with newline characters.
    pub fn text(&self) -> String {
        (0..self.rows)
            .map(|row| self.line_text(row).unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Return the screen's scrolled-off rows from oldest to newest.
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        self.scrollback.as_slice()
    }

    /// Return the number of retained scrolled-off rows.
    pub fn scrollback_len(&self) -> usize {
        self.scrollback.len()
    }

    /// Return this screen's cursor location without visibility.
    pub const fn cursor_position(&self) -> (usize, usize) {
        (self.cursor_row, self.cursor_column)
    }

    /// Return this screen's interned current style.
    pub const fn current_style_id(&self) -> ChildVtStyleId {
        self.style
    }

    fn index(&self, row: usize, column: usize) -> Option<usize> {
        (row < self.rows && column < self.columns).then_some(row * self.columns + column)
    }

    fn clear(&mut self, style: ChildVtStyleId, clear_scrollback: bool) {
        Arc::make_mut(&mut self.cells).fill(ChildVtCell::blank(style));
        self.cursor_row = 0;
        self.cursor_column = 0;
        self.saved_cursor = None;
        self.style = style;
        self.wrap_pending = false;
        if clear_scrollback {
            Arc::make_mut(&mut self.scrollback).clear();
        }
    }

    fn resized(&self, columns: usize, rows: usize) -> Self {
        let mut next = Self::new(columns, rows);
        next.style = self.style;
        next.cursor_row = self.cursor_row.min(rows - 1);
        next.cursor_column = self.cursor_column.min(columns - 1);
        next.wrap_pending = self.wrap_pending && next.cursor_column + 1 == columns;
        next.saved_cursor = self.saved_cursor.clone().map(|mut saved| {
            saved.row = saved.row.min(rows - 1);
            saved.column = saved.column.min(columns - 1);
            saved
        });
        for row in 0..self.rows.min(rows) {
            for column in 0..self.columns.min(columns) {
                let source = &self.cells[row * self.columns + column];
                Arc::make_mut(&mut next.cells)[row * columns + column] = source.clone();
            }
        }
        for row in self.scrollback.iter() {
            let mut resized = row.iter().take(columns).cloned().collect::<Vec<_>>();
            resized.resize(columns, ChildVtCell::empty());
            Arc::make_mut(&mut next.scrollback).push(resized);
        }
        next.normalize_all_rows();
        next
    }

    fn normalize_all_rows(&mut self) {
        let cells = Arc::make_mut(&mut self.cells);
        for row in 0..self.rows {
            normalize_row(&mut cells[row * self.columns..(row + 1) * self.columns]);
        }
        for row in Arc::make_mut(&mut self.scrollback) {
            normalize_row(row);
        }
    }
}

/// A detached snapshot of the active child screen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCellFrame {
    columns: usize,
    rows: usize,
    cells: Arc<Vec<ChildVtCell>>,
    cursor: ChildVtCursorState,
    scrollback: Arc<Vec<Vec<ChildVtCell>>>,
    screen: ChildVtScreenKind,
    styles: Arc<Vec<ChildVtStyle>>,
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
        self.cells.as_slice()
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

    /// Return whether this frame is from the alternate screen.
    pub const fn screen(&self) -> ChildVtScreenKind {
        self.screen
    }

    /// Return detached scrollback rows.
    pub fn scrollback(&self) -> &[Vec<ChildVtCell>] {
        self.scrollback.as_slice()
    }

    /// Resolve an interned style identity.
    pub fn style(&self, id: ChildVtStyleId) -> Option<&ChildVtStyle> {
        self.styles.get(id.0)
    }

    /// Resolve the style at one frame coordinate.
    pub fn style_at(&self, row: usize, column: usize) -> Option<&ChildVtStyle> {
        let id = self.cell(row, column)?.style();
        self.style(id)
    }

    /// Return all styles in stable insertion order.
    pub fn styles(&self) -> &[ChildVtStyle] {
        self.styles.as_slice()
    }

    /// Copy one visible region without splitting a grapheme span.
    ///
    /// A head or continuation that would be clipped by the region is replaced
    /// with a blank cell. The returned frame owns an immutable snapshot and
    /// never exposes the child terminal's control bytes or mutable state.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidDimensions`] when the region is
    /// empty or outside this frame.
    pub fn copy_region(
        &self,
        column: usize,
        row: usize,
        width: usize,
        height: usize,
    ) -> Result<Self, ChildVtModelError> {
        let Some(right) = column.checked_add(width) else {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        };
        let Some(bottom) = row.checked_add(height) else {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        };
        if width == 0 || height == 0 || column >= self.columns || row >= self.rows {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        }
        if right > self.columns || bottom > self.rows {
            return Err(ChildVtModelError::InvalidDimensions { columns: width, rows: height });
        }

        let mut cells = Vec::with_capacity(width.saturating_mul(height));
        for source_row in row..bottom {
            for source_column in column..right {
                let source = &self.cells[source_row * self.columns + source_column];
                let copied = match source.role {
                    ChildVtCellRole::Empty => source.clone(),
                    ChildVtCellRole::Head { width: span_width }
                        if source_column
                            .checked_add(span_width)
                            .is_some_and(|span_end| span_end <= right) =>
                    {
                        source.clone()
                    }
                    ChildVtCellRole::Continuation { head_column }
                        if head_column >= column
                            && head_column < right
                            && matches!(
                                self.cells[source_row * self.columns + head_column].role,
                                ChildVtCellRole::Head { width: span_width }
                                    if head_column
                                        .checked_add(span_width)
                                        .is_some_and(|span_end| span_end <= right)
                            ) =>
                    {
                        let mut copied = source.clone();
                        copied.role =
                            ChildVtCellRole::Continuation { head_column: head_column - column };
                        copied
                    }
                    ChildVtCellRole::Head { .. } | ChildVtCellRole::Continuation { .. } => {
                        ChildVtCell::blank(source.style)
                    }
                };
                cells.push(copied);
            }
            let row_start = cells.len() - width;
            normalize_row(&mut cells[row_start..]);
        }

        let cursor = if self.cursor.row >= row
            && self.cursor.row < bottom
            && self.cursor.column >= column
            && self.cursor.column < right
        {
            ChildVtCursorState {
                row: self.cursor.row - row,
                column: self.cursor.column - column,
                visible: self.cursor.visible,
            }
        } else {
            ChildVtCursorState { row: 0, column: 0, visible: false }
        };
        Ok(Self {
            columns: width,
            rows: height,
            cells: Arc::new(cells),
            cursor,
            scrollback: Arc::new(Vec::new()),
            screen: self.screen,
            styles: self.styles.clone(),
        })
    }

    /// Alias for [`Self::copy_region`].
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidDimensions`] when the region is
    /// empty or outside this frame.
    pub fn region(
        &self,
        column: usize,
        row: usize,
        width: usize,
        height: usize,
    ) -> Result<Self, ChildVtModelError> {
        self.copy_region(column, row, width, height)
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
    styles: Arc<Vec<ChildVtStyle>>,
    retained_cells: usize,
    retained_bytes: usize,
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
        let mut model = Self {
            limits,
            primary,
            alternate,
            active: ChildVtScreenKind::Primary,
            cursor_visible: true,
            modes: Vec::new(),
            styles: Arc::new(vec![ChildVtStyle::default()]),
            retained_cells: 0,
            retained_bytes: 0,
        };
        model.recount();
        model.admit_totals()?;
        Ok(model)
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
    pub const fn active_screen(&self) -> &ChildVtScreen {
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
    pub const fn screen(&self) -> &ChildVtScreen {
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

    /// Return total retained cells across visible screens and scrollback.
    pub const fn retained_cell_count(&self) -> usize {
        self.retained_cells
    }

    /// Return total retained UTF-8 cell payload bytes.
    pub const fn retained_bytes(&self) -> usize {
        self.retained_bytes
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

    /// Resolve the style at one active coordinate.
    pub fn style_at(&self, row: usize, column: usize) -> Option<&ChildVtStyle> {
        self.cell(row, column).and_then(|cell| self.style(cell.style()))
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
        self.style(self.active_screen().current_style_id()).unwrap_or(&self.styles[0])
    }

    /// Return the currently selected style identity.
    pub const fn current_style_id(&self) -> ChildVtStyleId {
        self.active_screen().current_style_id()
    }

    /// Resolve an interned style identity.
    pub fn style(&self, id: ChildVtStyleId) -> Option<&ChildVtStyle> {
        self.styles.get(id.0)
    }

    /// Return all retained distinct styles in stable insertion order.
    pub fn styles(&self) -> &[ChildVtStyle] {
        self.styles.as_slice()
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

    /// Return all explicitly tracked modes.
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
            styles: self.styles.clone(),
        }
    }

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
        debug_assert!(self.retained_cells <= self.limits.max_cells);
        debug_assert!(self.retained_bytes <= self.limits.max_bytes);
        Ok(())
    }

    /// Alias for [`Self::apply_operations`].
    ///
    /// # Errors
    ///
    /// Returns the first admission error.
    pub fn apply_ops(&mut self, operations: &[ChildVtOperation]) -> Result<(), ChildVtModelError> {
        self.apply_operations(operations)
    }

    /// Resize both isolated screens, preserving their top-left contents.
    ///
    /// # Errors
    ///
    /// Returns an error when the requested dimensions exceed configured
    /// dimension, cell, or byte bounds.
    pub fn resize(&mut self, columns: usize, rows: usize) -> Result<(), ChildVtModelError> {
        checked_dimensions(columns, rows, self.limits)?;
        let primary = self.primary.resized(columns, rows);
        let alternate = self.alternate.resized(columns, rows);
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
        let styles = Arc::make_mut(&mut self.styles);
        styles.truncate(1);
        styles[0] = ChildVtStyle::default();
        self.recount();
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The admission pass keeps every bounded operation case explicit before mutation."
    )]
    fn preflight(&self, operations: &[ChildVtOperation]) -> Result<(), ChildVtModelError> {
        let mut styles = self.styles.as_ref().clone();
        let mut active = self.active;
        let mut primary_style = self.primary.style;
        let mut alternate_style = self.alternate.style;
        let mut modes = self.modes.clone();
        let mut cursors = [
            AdmissionCursor {
                row: self.primary.cursor_row,
                column: self.primary.cursor_column,
                wrap_pending: self.primary.wrap_pending,
            },
            AdmissionCursor {
                row: self.alternate.cursor_row,
                column: self.alternate.cursor_column,
                wrap_pending: self.alternate.wrap_pending,
            },
        ];
        let mut saved_cursors = [
            self.primary.saved_cursor.as_ref().map(|saved| (saved.row, saved.column)),
            self.alternate.saved_cursor.as_ref().map(|saved| (saved.row, saved.column)),
        ];
        let mut additional_bytes = 0usize;
        let mut potential_scroll_rows =
            [self.primary.scrollback.len(), self.alternate.scrollback.len()];
        let mut potential_cells = self.retained_cells;
        let mut potential_scroll_bytes = 0usize;
        let mut newline_mode = self.mode(false, 20);
        for operation in operations {
            match operation {
                ChildVtOperation::Text(text) => {
                    if text.len() > MAX_CHILD_VT_TEXT_BYTES {
                        return Err(ChildVtModelError::TextLimitExceeded {
                            actual: text.len(),
                            maximum: MAX_CHILD_VT_TEXT_BYTES,
                        });
                    }
                    for grapheme in text.graphemes(true) {
                        if grapheme.len() > MAX_GRAPHEME_BYTES {
                            return Err(ChildVtModelError::ByteLimitExceeded {
                                actual: grapheme.len(),
                                maximum: MAX_GRAPHEME_BYTES,
                            });
                        }
                    }
                    additional_bytes = additional_bytes.saturating_add(text_payload_bytes(text));
                    let (cells, bytes) = self.potential_text(
                        text,
                        active,
                        &mut cursors[screen_index(active)],
                        &mut potential_scroll_rows,
                        newline_mode,
                    );
                    potential_cells = potential_cells.saturating_add(cells);
                    potential_scroll_bytes = potential_scroll_bytes.saturating_add(bytes);
                }
                ChildVtOperation::Control(control) => {
                    if matches!(
                        control,
                        ChildVtControl::LineFeed
                            | ChildVtControl::VerticalTab
                            | ChildVtControl::FormFeed
                    ) {
                        let (cells, bytes) = self.potential_control(
                            *control,
                            active,
                            &mut cursors[screen_index(active)],
                            &mut potential_scroll_rows,
                            newline_mode,
                        );
                        potential_cells = potential_cells.saturating_add(cells);
                        potential_scroll_bytes = potential_scroll_bytes.saturating_add(bytes);
                    } else {
                        self.potential_control(
                            *control,
                            active,
                            &mut cursors[screen_index(active)],
                            &mut potential_scroll_rows,
                            newline_mode,
                        );
                    }
                }
                ChildVtOperation::Style(style) => {
                    if style.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
                        return Err(ChildVtModelError::StyleParametersExceeded {
                            actual: style.params.len(),
                            maximum: MAX_CHILD_VT_STYLE_PARAMS,
                        });
                    }
                    let current = if matches!(active, ChildVtScreenKind::Primary) {
                        styles[primary_style.0].clone()
                    } else {
                        styles[alternate_style.0].clone()
                    };
                    let next = merge_style(&current, &style.params);
                    if next.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
                        return Err(ChildVtModelError::StyleParametersExceeded {
                            actual: next.params.len(),
                            maximum: MAX_CHILD_VT_STYLE_PARAMS,
                        });
                    }
                    let id = intern_style(&mut styles, next, self.limits.max_styles)?;
                    if matches!(active, ChildVtScreenKind::Primary) {
                        primary_style = id;
                    } else {
                        alternate_style = id;
                    }
                }
                ChildVtOperation::Mode(mode) => {
                    validate_mode(*mode)?;
                    if !modes
                        .iter()
                        .any(|entry| entry.private == mode.private && entry.mode == mode.mode)
                    {
                        modes.push(*mode);
                        if modes.len() > MAX_CHILD_VT_MODES {
                            return Err(ChildVtModelError::ModeLimitExceeded {
                                actual: modes.len(),
                                maximum: MAX_CHILD_VT_MODES,
                            });
                        }
                    }
                }
                ChildVtOperation::AlternateScreen { enabled } => {
                    active = if *enabled {
                        ChildVtScreenKind::Alternate
                    } else {
                        ChildVtScreenKind::Primary
                    };
                    if *enabled {
                        alternate_style = ChildVtStyleId(0);
                        potential_scroll_rows[1] = 0;
                        cursors[1] = AdmissionCursor { row: 0, column: 0, wrap_pending: false };
                        saved_cursors[1] = None;
                    }
                }
                ChildVtOperation::Cursor(cursor) => {
                    let index = screen_index(active);
                    let (cells, bytes) = self.potential_cursor(
                        *cursor,
                        &mut cursors[index],
                        &mut saved_cursors[index],
                        active,
                        &mut potential_scroll_rows,
                    );
                    potential_cells = potential_cells.saturating_add(cells);
                    potential_scroll_bytes = potential_scroll_bytes.saturating_add(bytes);
                }
                ChildVtOperation::Erase(ChildVtErase::Display(3)) => {
                    potential_scroll_rows[screen_index(active)] = 0;
                }
                ChildVtOperation::Erase(_) => {}
                ChildVtOperation::Reset => {
                    styles.clear();
                    styles.push(default_style());
                    primary_style = ChildVtStyleId(0);
                    alternate_style = ChildVtStyleId(0);
                    potential_scroll_rows = [0, 0];
                    potential_cells = self.columns().saturating_mul(self.rows()).saturating_mul(2);
                    modes.clear();
                    active = ChildVtScreenKind::Primary;
                    cursors = [
                        AdmissionCursor { row: 0, column: 0, wrap_pending: false },
                        AdmissionCursor { row: 0, column: 0, wrap_pending: false },
                    ];
                    saved_cursors = [None, None];
                    newline_mode = false;
                }
            }
            if let ChildVtOperation::Mode(mode) = operation {
                if !mode.private && mode.mode == 20 {
                    newline_mode = mode.enabled;
                }
            }
        }
        if potential_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: potential_cells,
                maximum: self.limits.max_cells,
            });
        }
        let actual = self
            .retained_bytes
            .saturating_add(additional_bytes)
            .saturating_add(potential_scroll_bytes);
        if actual > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(())
    }

    fn potential_text(
        &self,
        text: &str,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
        newline_mode: bool,
    ) -> (usize, usize) {
        let mut printable = String::new();
        let mut cells: usize = 0;
        let mut bytes: usize = 0;
        for character in text.chars() {
            if matches!(character, '\n' | '\r' | '\t' | '\u{8}') || character.is_control() {
                let (added_cells, added_bytes) =
                    self.potential_graphemes(&printable, active, cursor, scrollback_rows);
                cells = cells.saturating_add(added_cells);
                bytes = bytes.saturating_add(added_bytes);
                printable.clear();
                let (added_cells, added_bytes) = self.potential_control(
                    match character {
                        '\n' => ChildVtControl::LineFeed,
                        '\r' => ChildVtControl::CarriageReturn,
                        '\t' => ChildVtControl::HorizontalTab,
                        '\u{8}' => ChildVtControl::Backspace,
                        _ => ChildVtControl::Bell,
                    },
                    active,
                    cursor,
                    scrollback_rows,
                    newline_mode,
                );
                cells = cells.saturating_add(added_cells);
                bytes = bytes.saturating_add(added_bytes);
            } else {
                printable.push(character);
            }
        }
        let (added_cells, added_bytes) =
            self.potential_graphemes(&printable, active, cursor, scrollback_rows);
        (cells.saturating_add(added_cells), bytes.saturating_add(added_bytes))
    }

    fn potential_graphemes(
        &self,
        text: &str,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
    ) -> (usize, usize) {
        let mut cells: usize = 0;
        let mut bytes: usize = 0;
        for grapheme in text.graphemes(true) {
            let width = grapheme.width();
            if width == 0 || width > self.columns() {
                continue;
            }
            if cursor.wrap_pending || cursor.column.saturating_add(width) > self.columns() {
                let (added_cells, added_bytes) =
                    self.potential_line_feed(active, cursor, scrollback_rows, true);
                cells = cells.saturating_add(added_cells);
                bytes = bytes.saturating_add(added_bytes);
            }
            cursor.column = if cursor.column + width == self.columns() {
                self.columns() - 1
            } else {
                cursor.column + width
            };
            cursor.wrap_pending = cursor.column + 1 == self.columns();
        }
        (cells, bytes)
    }

    fn potential_control(
        &self,
        control: ChildVtControl,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
        newline_mode: bool,
    ) -> (usize, usize) {
        match control {
            ChildVtControl::LineFeed | ChildVtControl::VerticalTab | ChildVtControl::FormFeed => {
                let result = self.potential_line_feed(active, cursor, scrollback_rows, false);
                if newline_mode {
                    cursor.column = 0;
                }
                result
            }
            ChildVtControl::CarriageReturn => {
                cursor.column = 0;
                cursor.wrap_pending = false;
                (0, 0)
            }
            ChildVtControl::Backspace => {
                cursor.column = cursor.column.saturating_sub(1);
                cursor.wrap_pending = false;
                (0, 0)
            }
            ChildVtControl::HorizontalTab => {
                cursor.column = (((cursor.column / 8) + 1) * 8).min(self.columns() - 1);
                cursor.wrap_pending = false;
                (0, 0)
            }
            ChildVtControl::Bell => (0, 0),
        }
    }

    fn potential_cursor(
        &self,
        cursor_operation: ChildVtCursor,
        cursor: &mut AdmissionCursor,
        saved: &mut Option<(usize, usize)>,
        active: ChildVtScreenKind,
        scrollback_rows: &mut [usize; 2],
    ) -> (usize, usize) {
        let mut result = (0, 0);
        match cursor_operation {
            ChildVtCursor::Up(amount) => {
                cursor.row = cursor.row.saturating_sub(as_usize(amount));
            }
            ChildVtCursor::Down(amount) => {
                cursor.row = cursor.row.saturating_add(as_usize(amount)).min(self.rows() - 1);
            }
            ChildVtCursor::Left(amount) => {
                cursor.column = cursor.column.saturating_sub(as_usize(amount));
            }
            ChildVtCursor::Right(amount) => {
                cursor.column =
                    cursor.column.saturating_add(as_usize(amount)).min(self.columns() - 1);
            }
            ChildVtCursor::NextLine(amount) => {
                cursor.row = cursor.row.saturating_add(as_usize(amount)).min(self.rows() - 1);
                cursor.column = 0;
            }
            ChildVtCursor::PreviousLine(amount) => {
                cursor.row = cursor.row.saturating_sub(as_usize(amount));
                cursor.column = 0;
            }
            ChildVtCursor::Column(column) => cursor.column = one_based(column, self.columns()),
            ChildVtCursor::Row(row) => cursor.row = one_based(row, self.rows()),
            ChildVtCursor::Position { row, column } => {
                cursor.row = one_based(row, self.rows());
                cursor.column = one_based(column, self.columns());
            }
            ChildVtCursor::Save => *saved = Some((cursor.row, cursor.column)),
            ChildVtCursor::Restore => {
                if let Some((row, column)) = *saved {
                    cursor.row = row.min(self.rows() - 1);
                    cursor.column = column.min(self.columns() - 1);
                }
            }
            ChildVtCursor::Index => {
                result = self.potential_line_feed(active, cursor, scrollback_rows, false);
            }
            ChildVtCursor::ReverseIndex => {
                if cursor.row == 0 {
                    cursor.wrap_pending = false;
                } else {
                    cursor.row -= 1;
                }
            }
        }
        cursor.wrap_pending = false;
        result
    }

    fn potential_line_feed(
        &self,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
        wrapped: bool,
    ) -> (usize, usize) {
        if cursor.row + 1 < self.rows() {
            cursor.row += 1;
            if wrapped {
                cursor.column = 0;
            }
            cursor.wrap_pending = false;
            return (0, 0);
        }
        if wrapped {
            cursor.column = 0;
        }
        cursor.wrap_pending = false;
        self.potential_scroll(scrollback_rows, active)
    }

    fn potential_scroll(
        &self,
        scrollback_rows: &mut [usize; 2],
        active: ChildVtScreenKind,
    ) -> (usize, usize) {
        if self.limits.max_scrollback == 0 {
            return (0, 0);
        }
        let index = screen_index(active);
        let rows = 1;
        let available = self.limits.max_scrollback.saturating_sub(scrollback_rows[index]);
        let added = rows.min(available).saturating_mul(self.columns());
        scrollback_rows[index] =
            scrollback_rows[index].saturating_add(rows).min(self.limits.max_scrollback);
        let row_bytes = self.max_row_bytes(active);
        (added, rows.saturating_mul(row_bytes))
    }

    fn max_row_bytes(&self, active: ChildVtScreenKind) -> usize {
        self.screen_for(active)
            .cells
            .chunks(self.columns())
            .map(cells_bytes)
            .max()
            .unwrap_or_default()
    }

    fn screen_for(&self, screen: ChildVtScreenKind) -> &ChildVtScreen {
        match screen {
            ChildVtScreenKind::Primary => &self.primary,
            ChildVtScreenKind::Alternate => &self.alternate,
        }
    }

    fn apply_unchecked(&mut self, operation: &ChildVtOperation) {
        match operation {
            ChildVtOperation::Text(text) => self.write_text(text),
            ChildVtOperation::Control(control) => self.apply_control(*control),
            ChildVtOperation::Cursor(cursor) => self.apply_cursor(*cursor),
            ChildVtOperation::Erase(erase) => self.apply_erase(*erase),
            ChildVtOperation::Style(style) => self.apply_style_unchecked(style),
            ChildVtOperation::Mode(mode) => self.apply_mode_unchecked(*mode),
            ChildVtOperation::AlternateScreen { enabled } => self.set_alternate_screen(*enabled),
            ChildVtOperation::Reset => self.reset(),
        }
    }

    fn active_mut(&mut self) -> &mut ChildVtScreen {
        match self.active {
            ChildVtScreenKind::Primary => &mut self.primary,
            ChildVtScreenKind::Alternate => &mut self.alternate,
        }
    }

    fn write_text(&mut self, text: &str) {
        let mut printable = String::new();
        for character in text.chars() {
            if matches!(character, '\n' | '\r' | '\t' | '\u{8}') || character.is_control() {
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
        let mut width = grapheme.width();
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
        if self.active_screen().cursor_column.saturating_add(width) > self.columns() {
            self.line_feed(true);
        }
        width = width.min(self.columns());
        let row = self.active_screen().cursor_row;
        let column = self.active_screen().cursor_column;
        let style = self.active_screen().style;
        if self.mode(false, 4) {
            self.insert_cells(row, column, width, style);
        }
        self.clear_intersecting(row, column, width, style);
        let text = grapheme.to_owned();
        let screen = self.active_mut();
        let head = row * screen.columns + column;
        let cells = Arc::make_mut(&mut screen.cells);
        cells[head] =
            ChildVtCell { text: Some(text), style, role: ChildVtCellRole::Head { width } };
        for offset in 1..width {
            cells[head + offset] = ChildVtCell {
                text: None,
                style,
                role: ChildVtCellRole::Continuation { head_column: column },
            };
        }
        if column.saturating_add(width) >= screen.columns {
            screen.cursor_column = screen.columns - 1;
            screen.wrap_pending = true;
        } else {
            screen.cursor_column += width;
            screen.wrap_pending = false;
        }
        self.recount();
    }

    fn insert_cells(&mut self, row: usize, column: usize, width: usize, style: ChildVtStyleId) {
        let columns = self.columns();
        if width >= columns.saturating_sub(column) {
            self.clear_span_range(row, column, columns, style);
            return;
        }
        let screen = self.active_mut();
        let start = row * columns;
        let previous = screen.cells[start..start + columns].to_vec();
        let mut next = vec![ChildVtCell::blank(style); columns];
        for (source, cell) in previous.iter().enumerate().take(columns - width).skip(column) {
            let destination = source + width;
            next[destination] = shifted_cell(cell, width);
        }
        normalize_row(&mut next);
        Arc::make_mut(&mut screen.cells)[start..start + columns].clone_from_slice(&next);
        self.recount();
    }

    fn append_combining(&mut self, grapheme: &str) {
        if self.active_screen().cursor_column == 0 {
            return;
        }
        let row = self.active_screen().cursor_row;
        let column = self.active_screen().cursor_column - 1;
        let Some(head_column) = self.span_start(row, column) else { return };
        let index = row * self.columns() + head_column;
        let screen = self.active_mut();
        if let Some(text) = Arc::make_mut(&mut screen.cells)[index].text.as_mut() {
            text.push_str(grapheme);
        }
        self.recount();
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
                let screen = self.active_mut();
                let next = ((screen.cursor_column / 8) + 1) * 8;
                screen.cursor_column = next.min(screen.columns - 1);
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

    fn line_feed(&mut self, wrapped: bool) {
        let screen = self.active_screen();
        let row = screen.cursor_position().0;
        let rows = screen.rows();
        if row + 1 < rows {
            let screen = self.active_mut();
            screen.cursor_row += 1;
            if wrapped {
                screen.cursor_column = 0;
            }
            screen.wrap_pending = false;
        } else {
            self.scroll_up();
            if wrapped {
                self.active_mut().cursor_column = 0;
            }
        }
    }

    fn scroll_up(&mut self) {
        let max_scrollback = self.limits.max_scrollback;
        let style = self.active_screen().style;
        let columns = self.columns();
        let outgoing = self.active_screen().cells[..columns].to_vec();
        let screen = self.active_mut();
        if max_scrollback != 0 {
            let scrollback = Arc::make_mut(&mut screen.scrollback);
            if scrollback.len() == max_scrollback {
                // ponytail: bounded row storage keeps the simple model; use a
                // ring only if profiling makes oldest-row removal hot.
                scrollback.remove(0);
            }
            scrollback.push(outgoing);
        }
        let cells = Arc::make_mut(&mut screen.cells);
        cells.rotate_left(columns);
        let end = cells.len();
        cells[end - columns..end].fill(ChildVtCell::blank(style));
        screen.cursor_row = screen.rows - 1;
        screen.wrap_pending = false;
        self.recount();
    }

    fn scroll_down(&mut self) {
        let style = self.active_screen().style;
        let columns = self.columns();
        let screen = self.active_mut();
        let cells = Arc::make_mut(&mut screen.cells);
        cells.rotate_right(columns);
        cells[..columns].fill(ChildVtCell::blank(style));
        self.recount();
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
                screen.cursor_column =
                    screen.cursor_column.saturating_add(as_usize(amount)).min(screen.columns - 1);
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
                let value = one_based(row, self.rows());
                let screen = self.active_mut();
                screen.cursor_row = value;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Position { row, column } => {
                let row = one_based(row, self.rows());
                let column = one_based(column, self.columns());
                let screen = self.active_mut();
                screen.cursor_row = row;
                screen.cursor_column = column;
                screen.wrap_pending = false;
            }
            ChildVtCursor::Save => {
                let screen = self.active_mut();
                screen.saved_cursor = Some(SavedCursor {
                    row: screen.cursor_row,
                    column: screen.cursor_column,
                    style: screen.style,
                });
                screen.wrap_pending = false;
            }
            ChildVtCursor::Restore => {
                let screen = self.active_mut();
                if let Some(saved) = screen.saved_cursor.clone() {
                    screen.cursor_row = saved.row.min(screen.rows - 1);
                    screen.cursor_column = saved.column.min(screen.columns - 1);
                    screen.style = saved.style;
                }
                screen.wrap_pending = false;
            }
            ChildVtCursor::Index => self.line_feed(false),
            ChildVtCursor::ReverseIndex => {
                if self.active_screen().cursor_row == 0 {
                    self.scroll_down();
                } else {
                    self.active_mut().cursor_row -= 1;
                }
                self.active_mut().wrap_pending = false;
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
        screen.wrap_pending = false;
    }

    fn apply_erase(&mut self, erase: ChildVtErase) {
        let style = self.active_screen().style;
        let row = self.active_screen().cursor_row;
        let column = self.active_screen().cursor_column;
        match erase {
            ChildVtErase::Display(0) => {
                self.clear_span_range(row, column, self.columns(), style);
                for row in row + 1..self.rows() {
                    self.clear_span_range(row, 0, self.columns(), style);
                }
            }
            ChildVtErase::Display(1) => {
                for row in 0..row {
                    self.clear_span_range(row, 0, self.columns(), style);
                }
                self.clear_span_range(row, 0, column + 1, style);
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
                1 => self.clear_span_range(row, 0, column + 1, style),
                2 => self.clear_span_range(row, 0, self.columns(), style),
                _ => {}
            },
            ChildVtErase::Characters(amount) => {
                let end = column.saturating_add(as_usize(amount)).min(self.columns());
                self.clear_span_range(row, column, end, style);
            }
        }
        self.active_mut().wrap_pending = false;
        self.recount();
    }

    fn clear_span_range(&mut self, row: usize, start: usize, end: usize, style: ChildVtStyleId) {
        if start >= end {
            return;
        }
        let mut spans = Vec::new();
        for column in start..end.min(self.columns()) {
            if let Some(head) = self.span_start(row, column) {
                if !spans.contains(&head) {
                    spans.push(head);
                }
            }
        }
        let columns = self.columns();
        let screen = self.active_mut();
        for head in spans {
            if head >= screen.columns {
                continue;
            }
            let width = match screen.cells[row * screen.columns + head].role {
                ChildVtCellRole::Head { width } => width,
                _ => 1,
            };
            let end = (head + width).min(screen.columns);
            for column in head..end {
                Arc::make_mut(&mut screen.cells)[row * screen.columns + column] =
                    ChildVtCell::blank(style);
            }
        }
        for column in start..end.min(columns) {
            let index = row * columns + column;
            if matches!(screen.cells[index].role, ChildVtCellRole::Empty) {
                Arc::make_mut(&mut screen.cells)[index] = ChildVtCell::blank(style);
            }
        }
    }

    fn clear_intersecting(
        &mut self,
        row: usize,
        start: usize,
        width: usize,
        style: ChildVtStyleId,
    ) {
        self.clear_span_range(row, start, start.saturating_add(width), style);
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
        let current = self.current_style().clone();
        let next = merge_style(&current, &style.params);
        let id = if let Some((index, _)) =
            self.styles.iter().enumerate().find(|(_, candidate)| **candidate == next)
        {
            ChildVtStyleId(index)
        } else {
            Arc::make_mut(&mut self.styles).push(next);
            ChildVtStyleId(self.styles.len() - 1)
        };
        self.active_mut().style = id;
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

    fn recount(&mut self) {
        (self.retained_cells, self.retained_bytes) = screens_totals(&self.primary, &self.alternate);
    }

    fn admit_totals(&self) -> Result<(), ChildVtModelError> {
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
            styles: Arc::new(vec![ChildVtStyle::default()]),
            retained_cells: DEFAULT_CHILD_VT_COLUMNS * DEFAULT_CHILD_VT_ROWS * 2,
            retained_bytes: 0,
        })
    }
}

/// Alias for callers that name the model by its retained cell frame.
pub type ChildVtCellModel = ChildVtModel;
/// Alias for callers that use the shorter frame name.
pub type ChildVtFrame = ChildVtCellFrame;
/// Alias for callers that call an isolated screen a grid.
pub type ChildVtGrid = ChildVtScreen;
/// Alias for callers that name the limits after the retained cell model.
pub type ChildVtCellModelLimits = ChildVtModelLimits;
/// Alias for callers that name a cursor location explicitly.
pub type ChildVtCursorPosition = ChildVtCursorState;

const MAX_GRAPHEME_BYTES: usize = 4 * 1024;

fn screen_index(screen: ChildVtScreenKind) -> usize {
    match screen {
        ChildVtScreenKind::Primary => 0,
        ChildVtScreenKind::Alternate => 1,
    }
}

fn checked_dimensions(
    columns: usize,
    rows: usize,
    limits: ChildVtModelLimits,
) -> Result<(), ChildVtModelError> {
    if columns == 0 || rows == 0 || columns > limits.max_columns || rows > limits.max_rows {
        return Err(ChildVtModelError::InvalidDimensions { columns, rows });
    }
    let visible = columns.checked_mul(rows).and_then(|count| count.checked_mul(2)).ok_or(
        ChildVtModelError::CellLimitExceeded { actual: usize::MAX, maximum: limits.max_cells },
    )?;
    if visible > limits.max_cells {
        return Err(ChildVtModelError::CellLimitExceeded {
            actual: visible,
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

fn cells_bytes(cells: &[ChildVtCell]) -> usize {
    cells.iter().filter_map(ChildVtCell::text).map(str::len).fold(0, usize::saturating_add)
}

fn text_payload_bytes(text: &str) -> usize {
    text.chars().filter(|character| !character.is_control()).map(char::len_utf8).sum()
}

fn screens_totals(primary: &ChildVtScreen, alternate: &ChildVtScreen) -> (usize, usize) {
    let mut cells: usize = 0;
    let mut bytes: usize = 0;
    for screen in [primary, alternate] {
        cells = cells.saturating_add(screen.cells.len());
        bytes = bytes.saturating_add(cells_bytes(&screen.cells));
        for row in screen.scrollback.iter() {
            cells = cells.saturating_add(row.len());
            bytes = bytes.saturating_add(cells_bytes(row));
        }
    }
    (cells, bytes)
}

fn validate_mode(mode: ChildVtMode) -> Result<(), ChildVtModelError> {
    let supported = (mode.private
        && matches!(mode.mode, 1 | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004))
        || (!mode.private && matches!(mode.mode, 4 | 20));
    if supported {
        Ok(())
    } else {
        Err(ChildVtModelError::UnsupportedMode { private: mode.private, mode: mode.mode })
    }
}

fn intern_style(
    styles: &mut Vec<ChildVtStyle>,
    style: ChildVtStyle,
    maximum: usize,
) -> Result<ChildVtStyleId, ChildVtModelError> {
    if let Some((index, _)) = styles.iter().enumerate().find(|(_, candidate)| **candidate == style)
    {
        return Ok(ChildVtStyleId(index));
    }
    let actual = styles.len() + 1;
    if actual > maximum {
        return Err(ChildVtModelError::StyleLimitExceeded { actual, maximum });
    }
    styles.push(style);
    Ok(ChildVtStyleId(styles.len() - 1))
}

fn normalize_row(row: &mut [ChildVtCell]) {
    let columns = row.len();
    let mut column = 0;
    while column < columns {
        match row[column].role {
            ChildVtCellRole::Empty => column += 1,
            ChildVtCellRole::Head { width } => {
                if width == 0 || column + width > columns {
                    for cell in &mut row[column..] {
                        *cell = ChildVtCell::empty();
                    }
                    break;
                }
                let valid = (1..width).all(|offset| {
                    matches!(row[column + offset].role, ChildVtCellRole::Continuation { head_column } if head_column == column)
                });
                if !valid {
                    for cell in &mut row[column..column + width] {
                        *cell = ChildVtCell::empty();
                    }
                }
                column += width;
            }
            ChildVtCellRole::Continuation { .. } => {
                row[column] = ChildVtCell::empty();
                column += 1;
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
            10..=20 => replace_group(&mut active, &[parameter], parameter),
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
            53 => replace_group(&mut active, &[53], parameter),
            54 => remove_group(&mut active, &[51, 52, 54]),
            55 => remove_group(&mut active, &[53, 55]),
            59 => remove_color_group(&mut active, 58),
            _ => {
                if !active.contains(&parameter) {
                    active.push(parameter);
                }
            }
        }
        index += 1;
    }
    ChildVtStyle { params: canonicalize_style(&active) }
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

fn canonicalize_style(params: &[u32]) -> Vec<u32> {
    let mut groups: Vec<(u32, Vec<u32>)> = Vec::new();
    let mut index = 0;
    while index < params.len() {
        let parameter = params[index];
        let length = if matches!(parameter, 38 | 48 | 58) {
            if params.get(index + 1) == Some(&5) { 3 } else { 5 }
        } else {
            1
        };
        let end = index.saturating_add(length).min(params.len());
        let group = params[index..end].to_vec();
        groups.push((style_group_key(parameter), group));
        index = end;
    }
    groups.sort_by_key(|(key, group)| (*key, group.first().copied().unwrap_or_default()));
    groups.into_iter().flat_map(|(_, group)| group).collect()
}

fn style_group_key(parameter: u32) -> u32 {
    match parameter {
        1 | 2 => 1,
        3 => 2,
        4 | 21 => 3,
        5 | 6 => 4,
        7 => 5,
        8 => 6,
        9 => 7,
        10..=20 => 8,
        30..=39 | 90..=97 => 9,
        40..=49 | 100..=107 => 10,
        53..=59 => 11,
        _ => 100,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(columns: usize, rows: usize) -> ChildVtModel {
        ChildVtModel::new(columns, rows).expect("valid model")
    }

    #[test]
    fn grapheme_width_and_continuation_are_atomic_at_right_edge() {
        let mut model = model(4, 2);
        model.apply(ChildVtOperation::Text("e\u{301}界👩‍💻".into())).expect("text");
        assert_eq!(model.text_at(0, 0), Some("e\u{301}"));
        assert_eq!(model.cell(0, 0).expect("head").role(), ChildVtCellRole::Head { width: 1 });
        assert_eq!(model.cell(0, 1).expect("head").text(), Some("界"));
        assert_eq!(
            model.cell(0, 2).expect("continuation").role(),
            ChildVtCellRole::Continuation { head_column: 1 }
        );
        assert_eq!(model.cell(1, 0).expect("head").text(), Some("👩‍💻"));
        assert_eq!(
            model.cell(1, 1).expect("continuation").role(),
            ChildVtCellRole::Continuation { head_column: 0 }
        );
    }

    #[test]
    fn overwrite_and_erase_clear_whole_grapheme_span() {
        let mut model = model(4, 1);
        model.apply(ChildVtOperation::Text("界".into())).expect("text");
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
            .expect("position");
        model.apply(ChildVtOperation::Text("x".into())).expect("overwrite");
        assert_eq!(model.text_at(0, 1), Some("x"));
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 1 }))
            .expect("position");
        model.apply(ChildVtOperation::Text("界".into())).expect("text");
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
            .expect("position");
        model.apply(ChildVtOperation::Erase(ChildVtErase::Characters(1))).expect("erase");
        assert!(model.cell(0, 0).expect("cell").is_empty());
        assert!(model.cell(0, 1).expect("cell").is_empty());
    }

    #[test]
    fn insert_mode_shifts_complete_spans_and_drops_the_right_edge() {
        let mut model = model(4, 1);
        model.apply(ChildVtOperation::Text("ab界".into())).expect("text");
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 1 }))
            .expect("position");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: false, mode: 4, enabled: true }))
            .expect("insert mode");
        model.apply(ChildVtOperation::Text("X".into())).expect("insert");
        assert_eq!(model.text_at(0, 0), Some("X"));
        assert_eq!(model.text_at(0, 1), Some("a"));
        assert_eq!(model.text_at(0, 2), Some("b"));
        assert!(model.cell(0, 3).expect("edge").is_empty());
    }

    #[test]
    fn style_ids_are_interned_and_resets_are_independent() {
        let mut model = model(4, 1);
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![10, 11, 53] }))
            .expect("style");
        let first = model.current_style_id();
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![54] }))
            .expect("reset frame");
        assert_eq!(model.current_style().params, [10, 11, 53]);
        model.apply(ChildVtOperation::Text("x".into())).expect("styled text");
        assert_eq!(model.cell(0, 0).expect("cell").style(), first);
        assert_eq!(model.style(first).expect("interned style").params, [10, 11, 53]);
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![55] }))
            .expect("reset overline");
        assert_eq!(model.current_style().params, [10, 11]);
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![58, 5, 1] }))
            .expect("underline color");
        model
            .apply(ChildVtOperation::Style(ChildVtStyle { params: vec![59] }))
            .expect("reset underline color");
        assert_eq!(model.current_style().params, [10, 11]);
        model.apply(ChildVtOperation::Style(ChildVtStyle { params: vec![0] })).expect("reset");
        assert_eq!(model.current_style_id(), ChildVtStyleId(0));
        assert_ne!(first, model.current_style_id());
    }

    #[test]
    fn scrollback_and_total_limits_reject_before_mutation() {
        let limits = ChildVtModelLimits {
            max_cells: 16,
            max_scrollback: 1,
            max_bytes: 3,
            ..ChildVtModelLimits::DEFAULT
        };
        let mut model = ChildVtModel::with_limits(2, 2, limits).expect("visible cells");
        let before = model.clone();
        let error = model.apply(ChildVtOperation::Text("abcd".into())).expect_err("byte limit");
        assert!(matches!(error, ChildVtModelError::ByteLimitExceeded { .. }));
        assert_eq!(model, before);
    }

    #[test]
    fn erase_display_three_clears_scrollback_but_not_visible_cells() {
        let mut model = model(2, 1);
        model.apply(ChildVtOperation::Text("ab\r\ncd".into())).expect("text");
        assert_eq!(model.scrollback_len(), 1);
        model.apply(ChildVtOperation::Erase(ChildVtErase::Display(3))).expect("erase scrollback");
        assert_eq!(model.scrollback_len(), 0);
        assert_eq!(model.text_at(0, 0), Some("c"));
    }

    #[test]
    fn disabled_scrollback_does_not_consume_the_byte_budget() {
        let limits =
            ChildVtModelLimits { max_scrollback: 0, max_bytes: 4, ..ChildVtModelLimits::DEFAULT };
        let mut model = ChildVtModel::with_limits(2, 1, limits).expect("visible cells");
        model.apply(ChildVtOperation::Text("ab\r\ncd".into())).expect("scroll without retention");
        assert_eq!(model.retained_bytes(), 2);
        assert!(model.scrollback().is_empty());
    }

    #[test]
    fn resize_rejects_without_clipping_a_grapheme_head() {
        let mut model = model(3, 1);
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 2 }))
            .expect("position");
        model.apply(ChildVtOperation::Text("界".into())).expect("text");
        model.resize(2, 1).expect("resize");
        assert!(model.text_at(0, 1).is_none());
        assert!(model.cell(0, 1).expect("cell").is_empty());
    }

    #[test]
    fn alternate_and_reset_keep_screens_isolated() {
        let mut model = model(4, 2);
        model.apply(ChildVtOperation::Text("main".into())).expect("main");
        model.apply(ChildVtOperation::AlternateScreen { enabled: true }).expect("alternate");
        model.apply(ChildVtOperation::Text("alt".into())).expect("alt");
        assert_eq!(model.primary_screen().text_at(0, 0), Some("m"));
        assert_eq!(model.alternate_screen().text_at(0, 0), Some("a"));
        model.apply(ChildVtOperation::Reset).expect("reset");
        assert_eq!(model.screen_kind(), ChildVtScreenKind::Primary);
        assert!(model.primary_screen().text_at(0, 0).is_none());
        assert!(model.alternate_screen().text_at(0, 0).is_none());
    }

    #[test]
    fn detached_frames_use_copy_on_write_storage() {
        let mut model = model(3, 1);
        model.apply(ChildVtOperation::Text("old".into())).expect("text");
        let frame = model.frame();
        model
            .apply(ChildVtOperation::Cursor(ChildVtCursor::Position { row: 1, column: 1 }))
            .expect("position");
        model.apply(ChildVtOperation::Text("new".into())).expect("text");
        assert_eq!(frame.text_at(0, 0), Some("o"));
        assert_eq!(model.text_at(0, 0), Some("n"));
    }

    #[test]
    fn wrap_pending_belongs_to_each_isolated_screen() {
        let mut model = model(2, 2);
        model.apply(ChildVtOperation::Text("ab".into())).expect("primary edge");
        model.apply(ChildVtOperation::AlternateScreen { enabled: true }).expect("alternate");
        model.apply(ChildVtOperation::Text("b".into())).expect("alternate text");
        model.apply(ChildVtOperation::AlternateScreen { enabled: false }).expect("primary");
        model.apply(ChildVtOperation::Text("c".into())).expect("primary wrap");
        assert_eq!(model.text_at(1, 0), Some("c"));
    }

    #[test]
    fn parser_feed_applies_without_parent_output() {
        let feed = crate::parse_child_vt("A\x1b[31m\u{754c}".as_bytes());
        let mut model = model(4, 1);
        model.apply_feed(feed).expect("child feed");
        assert_eq!(model.text_at(0, 0), Some("A"));
        assert_eq!(model.text_at(0, 1), Some("\u{754c}"));
        assert_eq!(
            model.cell(0, 2).expect("continuation").role(),
            ChildVtCellRole::Continuation { head_column: 1 }
        );
        assert_eq!(model.style_at(0, 1).expect("style").params, [31]);
    }
}
