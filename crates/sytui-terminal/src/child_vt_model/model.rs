//! Child VT model: limits, screens, cells, errors and the defaults of each.

use std::{collections::VecDeque, fmt, sync::Arc};

use crate::{ChildVtMode, ChildVtStyle};

use super::tabs::TabStops;

use super::validation::checked_dimensions;

/// Default width of a nested child surface.
pub const DEFAULT_CHILD_VT_COLUMNS: usize = 80;
/// Default height of a nested child surface.
pub const DEFAULT_CHILD_VT_ROWS: usize = 24;
/// Default number of styles retained by one child model, including reset.
pub const DEFAULT_CHILD_VT_MAX_STYLES: usize = 4_096;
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
pub const MAX_CHILD_VT_STYLES: usize = 16_384;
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

/// DEC private mode: row addresses count from the scroll region.
pub(super) const ORIGIN_MODE: u32 = 6;
/// DEC private mode: text past the last column continues on the next row.
pub(super) const AUTOWRAP_MODE: u32 = 7;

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
}

impl Default for ChildVtModelLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}
/// Errors returned while constructing or mutating a bounded child model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ChildVtModelError {
    /// A supplied limit set is zero or exceeds an implementation cap.
    InvalidConfiguration,
    /// A screen dimension is zero or exceeds its configured bound.
    InvalidDimensions {
        /// Requested columns.
        columns: usize,
        /// Requested rows.
        rows: usize,
    },
    /// A model would retain more cells than allowed.
    CellLimitExceeded {
        /// Cells required.
        actual: usize,
        /// Cell bound.
        maximum: usize,
    },
    /// A model would retain more UTF-8 payload bytes than allowed.
    ByteLimitExceeded {
        /// Bytes required.
        actual: usize,
        /// Byte bound.
        maximum: usize,
    },
    /// A public text operation exceeds the admission bound.
    TextLimitExceeded {
        /// Text bytes supplied.
        actual: usize,
        /// Text bound.
        maximum: usize,
    },
    /// A style operation contains more parameters than the model admits.
    StyleParametersExceeded {
        /// Parameters supplied.
        actual: usize,
        /// Parameter bound.
        maximum: usize,
    },
    /// A batch contains more operations than the public admission bound.
    OperationLimitExceeded {
        /// Operations supplied.
        actual: usize,
        /// Operation bound.
        maximum: usize,
    },
    /// A mode is not admitted by the child model allowlist.
    UnsupportedMode {
        /// Whether the mode is a private (`?`) mode.
        private: bool,
        /// Mode number.
        mode: u32,
    },
    /// The bounded mode table cannot retain another distinct mode.
    ModeLimitExceeded {
        /// Distinct modes required.
        actual: usize,
        /// Mode table bound.
        maximum: usize,
    },
}

impl fmt::Display for ChildVtModelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfiguration => f.write_str("child VT model limits are invalid"),
            Self::InvalidDimensions { columns, rows } => {
                write!(f, "invalid child VT dimensions {columns}x{rows}")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(f, "child VT cells exceed {maximum} (got {actual})")
            }
            Self::ByteLimitExceeded { actual, maximum } => {
                write!(f, "child VT bytes exceed {maximum} (got {actual})")
            }
            Self::TextLimitExceeded { actual, maximum } => {
                write!(f, "child VT text exceeds {maximum} bytes (got {actual})")
            }
            Self::StyleParametersExceeded { actual, maximum } => {
                write!(f, "child VT style has {actual} parameters (maximum {maximum})")
            }
            Self::OperationLimitExceeded { actual, maximum } => {
                write!(f, "child VT operations exceed {maximum} (got {actual})")
            }
            Self::UnsupportedMode { private, mode } => {
                write!(f, "unsupported child VT mode {}{mode}", if *private { "?" } else { "" })
            }
            Self::ModeLimitExceeded { actual, maximum } => {
                write!(f, "child VT modes exceed {maximum} (got {actual})")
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
pub struct ChildVtStyleId(pub(super) usize);

impl ChildVtStyleId {
    /// Return the zero-based style-table index.
    #[must_use]
    pub const fn value(self) -> usize {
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

/// Ownership role of one grapheme in a child cell grid.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtCellRole {
    /// No grapheme occupies this cell.
    Empty,
    /// The first cell of a grapheme and its occupied width.
    Head {
        /// Occupied width in cells.
        width: usize,
    },
    /// A continuation cell owned by the head at this row column.
    Continuation {
        /// Column of the head cell.
        head_column: usize,
    },
}

/// A single nested child terminal cell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCell {
    pub(super) text: Option<String>,
    pub(super) style: ChildVtStyleId,
    pub(super) role: ChildVtCellRole,
}

impl ChildVtCell {
    /// Return a default, empty cell.
    #[must_use]
    pub const fn empty() -> Self {
        Self { text: None, style: ChildVtStyleId(0), role: ChildVtCellRole::Empty }
    }

    pub(super) fn blank(style: ChildVtStyleId) -> Self {
        Self { text: None, style, role: ChildVtCellRole::Empty }
    }

    /// Return the display text in this cell. Continuation and empty cells have
    /// no independent text.
    #[must_use]
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }

    /// Return the display text, or an empty string for blank cells.
    #[must_use]
    pub fn display_text(&self) -> &str {
        self.text.as_deref().unwrap_or_default()
    }

    /// Return the interned style identity retained by this cell.
    #[must_use]
    pub const fn style(&self) -> ChildVtStyleId {
        self.style
    }

    /// Return the cell's grapheme ownership role.
    #[must_use]
    pub const fn role(&self) -> ChildVtCellRole {
        self.role
    }

    /// Return whether this cell has no grapheme text.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        matches!(self.role, ChildVtCellRole::Empty)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct SavedCursor {
    pub(super) row: usize,
    pub(super) column: usize,
    pub(super) style: ChildVtStyleId,
    pub(super) origin: bool,
}

#[derive(Clone, Copy)]
pub(super) struct AdmissionCursor {
    pub(super) row: usize,
    pub(super) column: usize,
    pub(super) wrap_pending: bool,
}

impl AdmissionCursor {
    pub(super) const HOME: Self = Self { row: 0, column: 0, wrap_pending: false };
}

/// One isolated child screen, including its own cursor, wrap state, and scrollback.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtScreen {
    pub(super) columns: usize,
    pub(super) rows: usize,
    pub(super) cells: Arc<Vec<ChildVtCell>>,
    pub(super) scrollback: Arc<VecDeque<Vec<ChildVtCell>>>,
    pub(super) cursor_row: usize,
    pub(super) cursor_column: usize,
    pub(super) saved_cursor: Option<SavedCursor>,
    pub(super) style: ChildVtStyleId,
    pub(super) wrap_pending: bool,
    /// First and last row (inclusive) of the scroll region.
    pub(super) scroll_top: usize,
    pub(super) scroll_bottom: usize,
}

impl ChildVtScreen {
    pub(super) fn new(columns: usize, rows: usize) -> Self {
        Self {
            columns,
            rows,
            cells: Arc::new(vec![ChildVtCell::empty(); columns * rows]),
            scrollback: Arc::new(VecDeque::new()),
            cursor_row: 0,
            cursor_column: 0,
            saved_cursor: None,
            style: ChildVtStyleId(0),
            wrap_pending: false,
            scroll_top: 0,
            scroll_bottom: rows.saturating_sub(1),
        }
    }
}

/// A detached snapshot of the active child screen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCellFrame {
    pub(super) columns: usize,
    pub(super) rows: usize,
    pub(super) cells: Arc<Vec<ChildVtCell>>,
    pub(super) cursor: ChildVtCursorState,
    pub(super) scrollback: Arc<VecDeque<Vec<ChildVtCell>>>,
    pub(super) screen: ChildVtScreenKind,
    pub(super) styles: Arc<Vec<ChildVtStyle>>,
}
/// Bounded nested child terminal state with isolated primary and alternate screens.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtModel {
    pub(super) limits: ChildVtModelLimits,
    pub(super) primary: ChildVtScreen,
    pub(super) alternate: ChildVtScreen,
    pub(super) active: ChildVtScreenKind,
    pub(super) cursor_visible: bool,
    pub(super) modes: Vec<ChildVtMode>,
    pub(super) tabs: TabStops,
    pub(super) styles: Arc<Vec<ChildVtStyle>>,
    pub(super) retained_cells: usize,
    pub(super) retained_bytes: usize,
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
            tabs: TabStops::new(columns),
            styles: Arc::new(vec![ChildVtStyle::default()]),
            retained_cells: 0,
            retained_bytes: 0,
        };
        model.recount();
        model.admit_totals()?;
        Ok(model)
    }
}
