//! Bounded, deterministic diffs between retained native screens.

use std::{collections::BTreeSet, fmt};

use crate::{CellRole, GlyphId, ScreenBuffer, ScreenBufferError, TextStyle};

/// Maximum number of operations admitted in one frame diff.
pub const MAX_FRAME_DIFF_OPERATIONS: usize = crate::MAX_SCREEN_CELLS;

/// A materialized glyph patch carried by one diff operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpanPatch {
    /// Stable grapheme identity.
    pub glyph_id: GlyphId,
    /// Display-ready grapheme text, stored once per changed span.
    pub text: Box<str>,
    /// Number of occupied cells.
    pub width: usize,
    /// Style identity.
    pub style: TextStyle,
    /// Selection metadata.
    pub selected: bool,
    /// Cursor metadata.
    pub cursor: bool,
}

/// One atomic replacement of a complete grapheme span.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpanReplacement {
    /// Row containing the span head.
    pub row: usize,
    /// Column containing the span head.
    pub column: usize,
    /// Width occupied by the old span, or zero when the destination was empty.
    pub old_width: usize,
    /// New span, or `None` when the destination is cleared.
    pub new: Option<SpanPatch>,
}

/// One ordered screen-diff operation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DiffOperation {
    /// Resize/reset the destination before applying replacements.
    Resize { columns: usize, rows: usize },
    /// Replace one complete grapheme span.
    ReplaceSpan(SpanReplacement),
}

/// A deterministic screen diff.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrameDiff {
    columns: usize,
    rows: usize,
    operations: Vec<DiffOperation>,
}

impl FrameDiff {
    /// Return the target screen dimensions.
    pub const fn dimensions(&self) -> (usize, usize) {
        (self.columns, self.rows)
    }

    /// Return ordered operations.
    pub fn operations(&self) -> &[DiffOperation] {
        &self.operations
    }

    /// Return whether applying this diff changes no cells.
    pub fn is_noop(&self) -> bool {
        self.operations.is_empty()
    }

    /// Return the number of operations.
    pub fn operation_count(&self) -> usize {
        self.operations.len()
    }
}

/// Errors returned by bounded frame diffing.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FrameDiffError {
    /// A source screen is invalid or exceeds the native bounds.
    Screen(ScreenBufferError),
    /// The diff would exceed the native operation bound.
    OperationLimitExceeded { actual: usize, maximum: usize },
}

impl fmt::Display for FrameDiffError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Screen(error) => error.fmt(formatter),
            Self::OperationLimitExceeded { actual, maximum } => {
                write!(formatter, "frame diff exceeds {maximum} operations (got {actual})")
            }
        }
    }
}

impl std::error::Error for FrameDiffError {}

impl From<ScreenBufferError> for FrameDiffError {
    fn from(error: ScreenBufferError) -> Self {
        Self::Screen(error)
    }
}

/// Compute a sparse, span-atomic diff from `previous` to `next`.
///
/// # Errors
///
/// Returns an error when the frame dimensions or span data are inconsistent.
pub fn diff_frames(
    previous: Option<&ScreenBuffer>,
    next: &ScreenBuffer,
) -> Result<FrameDiff, FrameDiffError> {
    let (columns, rows) = (next.columns(), next.rows());
    let resized =
        previous.is_some_and(|screen| screen.columns() != columns || screen.rows() != rows);
    let mut operations = Vec::new();
    if resized {
        operations.push(DiffOperation::Resize { columns, rows });
    }

    let mut starts = BTreeSet::new();
    if let Some(previous) = previous.filter(|_| !resized) {
        collect_span_starts(previous, &mut starts);
    }
    collect_span_starts(next, &mut starts);

    for (row, column) in starts {
        let old = previous.filter(|_| !resized).and_then(|screen| span_patch(screen, row, column));
        let new = span_patch(next, row, column);
        if old.as_ref() == new.as_ref() {
            continue;
        }
        operations.push(DiffOperation::ReplaceSpan(SpanReplacement {
            row,
            column,
            old_width: old.as_ref().map_or(0, |patch| patch.width),
            new,
        }));
        if operations.len() > MAX_FRAME_DIFF_OPERATIONS {
            return Err(FrameDiffError::OperationLimitExceeded {
                actual: operations.len(),
                maximum: MAX_FRAME_DIFF_OPERATIONS,
            });
        }
    }

    Ok(FrameDiff { columns, rows, operations })
}

fn collect_span_starts(screen: &ScreenBuffer, starts: &mut BTreeSet<(usize, usize)>) {
    for row in 0..screen.rows() {
        for column in 0..screen.columns() {
            let Some(cell) = screen.cell(row, column) else { continue };
            let Some(glyph_id) = cell.glyph_id() else { continue };
            let head_column = match cell.role() {
                CellRole::Head => column,
                CellRole::Continuation { head_column } => head_column,
                CellRole::Empty => continue,
            };
            if screen.glyph(glyph_id).is_some() {
                starts.insert((row, head_column));
            }
        }
    }
}

fn span_patch(screen: &ScreenBuffer, row: usize, column: usize) -> Option<SpanPatch> {
    let cell = screen.cell(row, column)?;
    let glyph_id = cell.glyph_id()?;
    let glyph = screen.glyph(glyph_id)?;
    Some(SpanPatch {
        glyph_id,
        text: glyph.text().into(),
        width: glyph.width(),
        style: cell.style(),
        selected: cell.selected(),
        cursor: cell.cursor(),
    })
}
