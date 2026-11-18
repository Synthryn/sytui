use std::fmt;

use super::{MAX_TEXT_ROWS, model::TextLayoutOptions};

pub(super) fn validate_layout_options(
    columns: usize,
    options: TextLayoutOptions,
    source_length: usize,
) -> Result<(), TextRunError> {
    if columns == 0 || columns > crate::MAX_LINE_COLUMNS {
        return Err(TextRunError::InvalidColumns {
            actual: columns,
            maximum: crate::MAX_LINE_COLUMNS,
        });
    }
    if let Some(selection) = options.selection
        && selection.end > source_length
    {
        return Err(TextRunError::InvalidSelection { start: selection.start, end: selection.end });
    }
    if let Some(cursor) = options.cursor
        && cursor.offset > source_length
    {
        return Err(TextRunError::InvalidCursor { actual: cursor.offset, maximum: source_length });
    }
    Ok(())
}

pub(super) fn validate_dimensions(columns: usize, rows: usize) -> Result<(), TextRunError> {
    if columns == 0 || columns > crate::MAX_LINE_COLUMNS || rows == 0 || rows > MAX_TEXT_ROWS {
        return Err(TextRunError::InvalidDimensions { columns, rows });
    }
    Ok(())
}

/// Errors returned by bounded text-run and cell-span operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum TextRunError {
    /// The supplied profile is not one of the canonical engine profiles.
    InvalidProfile,
    /// Aggregate source bytes exceeded the run-buffer bound.
    InputTooLarge {
        /// Total source bytes supplied.
        actual: usize,
        /// Run-buffer bound.
        maximum: usize,
    },
    /// Too many runs were supplied.
    RunLimitExceeded {
        /// Runs supplied.
        actual: usize,
        /// Largest accepted run count.
        maximum: usize,
    },
    /// Too many output cells were requested.
    CellLimitExceeded {
        /// Cells requested.
        actual: usize,
        /// Largest accepted cell count.
        maximum: usize,
    },
    /// Invalid viewport dimensions.
    InvalidColumns {
        /// Requested viewport width.
        actual: usize,
        /// Largest accepted viewport width.
        maximum: usize,
    },
    /// Invalid grid or frame dimensions.
    InvalidDimensions {
        /// Requested columns.
        columns: usize,
        /// Requested rows.
        rows: usize,
    },
    /// An ordered selection range was invalid.
    InvalidSelection {
        /// Selection start offset.
        start: usize,
        /// Selection end offset.
        end: usize,
    },
    /// A cursor exceeded the concatenated source length.
    InvalidCursor {
        /// Cursor offset supplied.
        actual: usize,
        /// Source length bound.
        maximum: usize,
    },
    /// A display run did not provide an ordered source mapping.
    InvalidSourceMap,
    /// A span did not fit the destination grid.
    InvalidSpan {
        /// Span row.
        row: usize,
        /// Span starting column.
        column: usize,
        /// Span width in cells.
        width: usize,
    },
}

impl fmt::Display for TextRunError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidProfile => f.write_str("text runs require a canonical Unicode profile"),
            Self::InputTooLarge { actual, maximum } => {
                write!(f, "text runs exceed {maximum} bytes (got {actual})")
            }
            Self::RunLimitExceeded { actual, maximum } => {
                write!(f, "text runs exceed {maximum} runs (got {actual})")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(f, "text runs exceed {maximum} cells (got {actual})")
            }
            Self::InvalidColumns { actual, maximum } => {
                write!(f, "text columns must be in 1..={maximum}, got {actual}")
            }
            Self::InvalidDimensions { columns, rows } => {
                write!(f, "invalid text grid dimensions {columns}x{rows}")
            }
            Self::InvalidSelection { start, end } => {
                write!(f, "invalid text selection {start}..{end}")
            }
            Self::InvalidCursor { actual, maximum } => {
                write!(f, "text cursor offset {actual} exceeds {maximum}")
            }
            Self::InvalidSourceMap => f.write_str("text run source mapping is invalid"),
            Self::InvalidSpan { row, column, width } => {
                write!(f, "text span at ({row},{column}) has invalid width {width}")
            }
        }
    }
}

impl std::error::Error for TextRunError {}
