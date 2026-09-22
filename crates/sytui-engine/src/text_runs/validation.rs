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
    if let Some(selection) = options.selection {
        if selection.end > source_length {
            return Err(TextRunError::InvalidSelection {
                start: selection.start,
                end: selection.end,
            });
        }
    }
    if let Some(cursor) = options.cursor {
        if cursor.offset > source_length {
            return Err(TextRunError::InvalidCursor {
                actual: cursor.offset,
                maximum: source_length,
            });
        }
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
pub enum TextRunError {
    /// The supplied profile is not one of the canonical engine profiles.
    InvalidProfile,
    /// Aggregate source bytes exceeded the run-buffer bound.
    InputTooLarge { actual: usize, maximum: usize },
    /// Too many runs were supplied.
    RunLimitExceeded { actual: usize, maximum: usize },
    /// Too many output cells were requested.
    CellLimitExceeded { actual: usize, maximum: usize },
    /// Invalid viewport dimensions.
    InvalidColumns { actual: usize, maximum: usize },
    /// Invalid grid or frame dimensions.
    InvalidDimensions { columns: usize, rows: usize },
    /// An ordered selection range was invalid.
    InvalidSelection { start: usize, end: usize },
    /// A cursor exceeded the concatenated source length.
    InvalidCursor { actual: usize, maximum: usize },
    /// A display run did not provide an ordered source mapping.
    InvalidSourceMap,
    /// A span did not fit the destination grid.
    InvalidSpan { row: usize, column: usize, width: usize },
}

impl fmt::Display for TextRunError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidProfile => {
                formatter.write_str("text runs require a canonical Unicode profile")
            }
            Self::InputTooLarge { actual, maximum } => {
                write!(formatter, "text runs exceed {maximum} bytes (got {actual})")
            }
            Self::RunLimitExceeded { actual, maximum } => {
                write!(formatter, "text runs exceed {maximum} runs (got {actual})")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(formatter, "text runs exceed {maximum} cells (got {actual})")
            }
            Self::InvalidColumns { actual, maximum } => {
                write!(formatter, "text columns must be in 1..={maximum}, got {actual}")
            }
            Self::InvalidDimensions { columns, rows } => {
                write!(formatter, "invalid text grid dimensions {columns}x{rows}")
            }
            Self::InvalidSelection { start, end } => {
                write!(formatter, "invalid text selection {start}..{end}")
            }
            Self::InvalidCursor { actual, maximum } => {
                write!(formatter, "text cursor offset {actual} exceeds {maximum}")
            }
            Self::InvalidSourceMap => formatter.write_str("text run source mapping is invalid"),
            Self::InvalidSpan { row, column, width } => {
                write!(formatter, "text span at ({row},{column}) has invalid width {width}")
            }
        }
    }
}

impl std::error::Error for TextRunError {}
