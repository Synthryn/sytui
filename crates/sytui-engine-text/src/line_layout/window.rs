//! Bounded physical-row windows over Rust-canonical wrapped text.
//!
//! A window query scans the whole admitted text once to count rows, but only
//! the requested rows are materialized and returned. Work is bounded by the
//! admitted text (at most [`crate::MAX_UNICODE_INPUT_BYTES`] bytes); output is
//! bounded by [`MAX_WRAP_WINDOW_ROWS`] rows, so the data crossing a foreign
//! boundary never grows with the document.

use crate::UnicodeProfile;

use super::{
    LineLayoutError, MAX_LINE_COLUMNS,
    wrapping::{LineSpan, materialize_line, scan_lines, span_source_range},
};

/// Maximum rows one window query may materialize (viewport plus overscan).
pub const MAX_WRAP_WINDOW_ROWS: usize = 1_024;

/// One bounded wrap-window query.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WrapWindowRequest {
    /// Viewport width in terminal columns, `1..=MAX_LINE_COLUMNS`.
    pub columns: usize,
    /// Columns already occupied on the first row, `0..=columns`.
    pub initial_column: usize,
    /// Zero-based first physical row to materialize.
    pub first_row: usize,
    /// Number of rows to materialize, `1..=MAX_WRAP_WINDOW_ROWS`.
    pub row_limit: usize,
}

/// One materialized physical row with original-source continuation ranges.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrapWindowRow {
    /// Display text with tabs expanded at the row's actual column.
    pub text: String,
    /// Inclusive source byte offset into the original text.
    pub source_start: usize,
    /// Exclusive source byte offset; excludes a mandatory line terminator.
    pub source_end: usize,
    /// Inclusive source offset in UTF-16 code units of the original text.
    pub source_start_utf16: usize,
    /// Exclusive source offset in UTF-16 code units of the original text.
    pub source_end_utf16: usize,
    /// Occupied terminal cells before any viewport clipping.
    pub width: usize,
    /// Whether this row ends at an explicit hard break.
    pub hard_break: bool,
    /// Whether one grapheme is wider than the viewport.
    pub overflow: bool,
}

/// The rows of one window and the document's total physical row count.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrapWindow {
    /// Physical rows in the complete wrapped text.
    pub total_rows: usize,
    /// The requested first row; `rows` is empty when it is at or past the end.
    pub first_row: usize,
    /// At most `row_limit` consecutive rows starting at `first_row`.
    pub rows: Vec<WrapWindowRow>,
}

/// Wrap `input` and return only the requested physical-row window.
///
/// # Errors
///
/// Returns an error when `input`, the columns, the initial column or the row
/// limit exceed the bounded layout contract.
pub fn wrap_window(
    input: &str,
    request: WrapWindowRequest,
    profile: UnicodeProfile,
) -> Result<WrapWindow, LineLayoutError> {
    validate(request.columns, request.initial_column)?;
    if request.row_limit == 0 || request.row_limit > MAX_WRAP_WINDOW_ROWS {
        return Err(LineLayoutError::InvalidWindow {
            actual: request.row_limit,
            maximum: MAX_WRAP_WINDOW_ROWS,
        });
    }
    let segmented = crate::unicode::try_segment_utf8(input.as_bytes(), profile)?;
    let clusters = segmented.clusters();
    let last_row = request.first_row.saturating_add(request.row_limit);
    let mut selected: Vec<LineSpan> = Vec::with_capacity(request.row_limit.min(64));
    let mut total_rows = 0_usize;
    scan_lines(clusters, request.columns, request.initial_column, profile, &mut |span| {
        if total_rows >= request.first_row && total_rows < last_row {
            selected.push(span);
        }
        total_rows += 1;
    });
    let mut offsets = Utf16Offsets::new(input.as_bytes());
    let rows = selected
        .into_iter()
        .map(|span| {
            let line = materialize_line(clusters, span, profile);
            let (start, end) = span_source_range(clusters, span);
            WrapWindowRow {
                source_start_utf16: offsets.at(start),
                source_end_utf16: offsets.at(end),
                text: line.text,
                source_start: start,
                source_end: end,
                width: line.width,
                hard_break: line.hard_break,
                overflow: line.overflow,
            }
        })
        .collect();
    Ok(WrapWindow { total_rows, first_row: request.first_row, rows })
}

/// Count the physical rows of wrapped `input` without materializing any row.
///
/// # Errors
///
/// Returns an error when `input` or the columns exceed the bounded layout contract.
pub fn wrap_row_count(
    input: &str,
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> Result<usize, LineLayoutError> {
    validate(columns, initial_column)?;
    let segmented = crate::unicode::try_segment_utf8(input.as_bytes(), profile)?;
    let mut rows = 0_usize;
    scan_lines(segmented.clusters(), columns, initial_column, profile, &mut |_| rows += 1);
    Ok(rows)
}

fn validate(columns: usize, initial_column: usize) -> Result<(), LineLayoutError> {
    if columns == 0 || columns > MAX_LINE_COLUMNS {
        return Err(LineLayoutError::InvalidColumns { actual: columns, maximum: MAX_LINE_COLUMNS });
    }
    if initial_column > columns {
        return Err(LineLayoutError::InvalidInitialColumn { actual: initial_column, columns });
    }
    Ok(())
}

/// Monotonic byte-offset to UTF-16-offset converter over valid UTF-8.
///
/// Rows are emitted in source order, so one forward pass over the text serves
/// every row without a per-row prefix scan.
struct Utf16Offsets<'a> {
    bytes: &'a [u8],
    byte: usize,
    units: usize,
}

impl<'a> Utf16Offsets<'a> {
    const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, byte: 0, units: 0 }
    }

    fn at(&mut self, target: usize) -> usize {
        let target = target.min(self.bytes.len());
        if target > self.byte {
            for lead in &self.bytes[self.byte..target] {
                // Continuation bytes add nothing; a four-byte scalar is a surrogate pair.
                if lead & 0xC0 != 0x80 {
                    self.units += if *lead >= 0xF0 { 2 } else { 1 };
                }
            }
            self.byte = target;
        }
        self.units
    }
}
