//! Bounded terminal line layout over the engine's Unicode profile.
//!
//! Line layout consumes the already materialized grapheme clusters from the
//! Unicode seam.  It never creates a boundary inside a cluster, and every
//! decision is made from the selected profile rather than the host runtime.

use std::fmt;

use crate::{UnicodeInputError, UnicodeProfile};

mod break_classification;
mod break_data;
mod break_data_ranges_0;
mod break_data_ranges_1;
mod break_data_ranges_2;
mod break_rules;
mod break_types;
mod window;
mod wrapping;

pub use window::{
    MAX_WRAP_WINDOW_ROWS, WrapWindow, WrapWindowRequest, WrapWindowRow, wrap_row_count, wrap_window,
};

/// Maximum terminal columns accepted by the native line-layout seam.
pub const MAX_LINE_COLUMNS: usize = 32_768;

/// A boundary that can be used by the terminal line wrapper.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LineBreakOpportunity {
    /// Keep the adjacent clusters on the same line unless a hard bound forces
    /// a grapheme-safe split.
    Prohibited,
    /// Prefer this boundary when the next cluster would exceed the viewport.
    Allowed,
    /// End the current line and consume the hard-break cluster.
    Mandatory,
}

/// One deterministic wrapped line.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WrappedLine {
    /// Materialized display text, excluding a mandatory line terminator.
    pub text: String,
    /// Inclusive source byte offset of the first cluster on this line.
    pub source_start: usize,
    /// Exclusive source byte offset of the last visible cluster on this line.
    pub source_end: usize,
    /// Occupied terminal cells before any viewport clipping.
    pub width: usize,
    /// Whether this line ends at an explicit hard break.
    pub hard_break: bool,
    /// Whether one grapheme is wider than the viewport or starts after a
    /// non-zero initial column.
    pub overflow: bool,
}

impl WrappedLine {
    /// Return whether this line fits entirely within the requested viewport.
    pub const fn fits(&self, columns: usize) -> bool {
        !self.overflow && self.width <= columns
    }
}

/// Error returned by bounded line-layout operations.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LineLayoutError {
    /// The retained text admission bound was exceeded.
    Input(UnicodeInputError),
    /// A viewport width was zero or exceeded the native bound.
    InvalidColumns { actual: usize, maximum: usize },
    /// An initial occupied column was outside the viewport.
    InvalidInitialColumn { actual: usize, columns: usize },
    /// A window row limit was zero or exceeded the bounded window size.
    InvalidWindow { actual: usize, maximum: usize },
}

impl fmt::Display for LineLayoutError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Input(error) => error.fmt(formatter),
            Self::InvalidColumns { actual, maximum } => {
                write!(formatter, "line-layout columns must be in 1..={maximum}, got {actual}")
            }
            Self::InvalidInitialColumn { actual, columns } => {
                write!(formatter, "line-layout initial column {actual} exceeds {columns}")
            }
            Self::InvalidWindow { actual, maximum } => {
                write!(formatter, "line-layout window rows must be in 1..={maximum}, got {actual}")
            }
        }
    }
}

impl std::error::Error for LineLayoutError {}

impl From<UnicodeInputError> for LineLayoutError {
    fn from(error: UnicodeInputError) -> Self {
        Self::Input(error)
    }
}

/// Wrap bounded UTF-8 at terminal line-break opportunities.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn wrap_text<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    wrap_text_at(input, columns, 0, profile)
}

/// Wrap bounded UTF-8 with an explicitly occupied first-line column.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn wrap_text_at<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    initial_column: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    validate_columns(columns)?;
    if initial_column > columns {
        return Err(LineLayoutError::InvalidInitialColumn { actual: initial_column, columns });
    }
    let segmented = crate::unicode::try_segment_utf8(input.as_ref(), profile)?;
    Ok(wrapping::wrap_clusters(segmented.clusters(), columns, initial_column, profile))
}

/// Compatibility spelling for callers that name the operation after its
/// line-break policy.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn wrap_line_breaks<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<Vec<WrappedLine>, LineLayoutError> {
    wrap_text(input, columns, profile)
}

/// Return the longest grapheme-safe prefix that fits one terminal line.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn hard_bound<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<String, LineLayoutError> {
    validate_columns(columns)?;
    let segmented = crate::unicode::try_segment_utf8(input.as_ref(), profile)?;
    Ok(wrapping::prefix_to_cells(segmented.clusters(), columns, 0, profile).0)
}

/// Truncate one logical line with a grapheme-safe marker when needed.
///
/// # Errors
///
/// Returns an error when the input, marker, or requested columns exceed layout bounds.
pub fn truncate_to_cells<T: AsRef<[u8]>, M: AsRef<[u8]>>(
    input: T,
    columns: usize,
    marker: M,
    profile: UnicodeProfile,
) -> Result<String, LineLayoutError> {
    validate_columns(columns)?;
    let segmented = crate::unicode::try_segment_utf8(input.as_ref(), profile)?;
    let clusters = segmented.clusters();
    let (prefix, width, ended_at_break) = wrapping::prefix_to_cells(clusters, columns, 0, profile);
    if ended_at_break || (width <= columns && wrapping::line_fits(clusters, columns, profile)) {
        return Ok(prefix);
    }

    let marker_text = wrapping::materialized_marker(marker.as_ref(), profile)?;
    let marker_width = marker_text.1;
    if marker_width == 0 || marker_width > columns {
        return Ok(wrapping::prefix_to_cells(clusters, columns, 0, profile).0);
    }
    let prefix_budget = columns - marker_width;
    let prefix = wrapping::prefix_to_cells(clusters, prefix_budget, 0, profile).0;
    Ok(format!("{prefix}{}", marker_text.0))
}

/// Truncate one logical line with the conventional three-cell ASCII marker.
///
/// # Errors
///
/// Returns an error when `input` or the requested columns exceed layout bounds.
pub fn truncate_text<T: AsRef<[u8]>>(
    input: T,
    columns: usize,
    profile: UnicodeProfile,
) -> Result<String, LineLayoutError> {
    truncate_to_cells(input, columns, b"...", profile)
}

fn validate_columns(columns: usize) -> Result<(), LineLayoutError> {
    if columns == 0 || columns > MAX_LINE_COLUMNS {
        return Err(LineLayoutError::InvalidColumns { actual: columns, maximum: MAX_LINE_COLUMNS });
    }
    Ok(())
}

#[cfg(test)]
use break_classification::classify_boundaries;

#[cfg(test)]
mod tests {
    use super::{LineBreakOpportunity, hard_bound, truncate_text, wrap_text, wrap_text_at};
    use crate::{CJK_WIDE_UNICODE_PROFILE, default_unicode_profile, segment_utf8};

    #[test]
    fn wraps_at_words_then_falls_back_to_grapheme_boundaries() {
        let lines = wrap_text("ab cd", 3, default_unicode_profile()).expect("wrap");
        assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["ab ", "cd"]);
        let long = wrap_text("a\u{301}bc", 1, default_unicode_profile()).expect("grapheme wrap");
        assert_eq!(
            long.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["a\u{301}", "b", "c"]
        );
    }

    #[test]
    fn an_overflowing_space_hangs_at_the_row_end_instead_of_opening_a_row() {
        let profile = default_unicode_profile();
        let lines = wrap_text("three four five", 5, profile).expect("wrap");
        assert_eq!(
            lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["three ", "four ", "five"]
        );
        // The hung space takes no columns: the row still fits the viewport.
        assert_eq!(lines.iter().map(|line| line.width).collect::<Vec<_>>(), [5, 5, 4]);
        assert!(lines.iter().all(|line| line.fits(5)));
        // The hung space stays inside the source range of its row.
        assert_eq!((lines[0].source_start, lines[0].source_end), (0, 6));
        assert_eq!(lines[1].source_start, 6);
        // A run of spaces longer than the row hangs one and keeps the rest visible.
        let spaces = wrap_text("ab    cd", 3, profile).expect("spaces");
        assert_eq!(
            spaces.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().concat(),
            "ab    cd"
        );
        assert!(spaces.iter().all(|line| line.fits(3)));
    }

    #[test]
    fn wide_clusters_report_overflow_without_invalid_cell_geometry() {
        let lines = wrap_text("界a", 1, default_unicode_profile()).expect("narrow wrap");
        assert_eq!(lines[0].text, "界");
        assert!(lines[0].overflow);
        assert_eq!(lines[1].text, "a");
        let repeated = wrap_text("界界", 1, default_unicode_profile()).expect("repeated wide wrap");
        assert_eq!(repeated.len(), 2);
        assert!(repeated.iter().all(|line| line.overflow));
        let wide = wrap_text("·a", 2, CJK_WIDE_UNICODE_PROFILE).expect("wide profile");
        assert_eq!(wide.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["·", "a"]);
    }

    #[test]
    fn hard_breaks_produce_multiline_ranges_and_truncation_is_safe() {
        let lines = wrap_text("A\r\nB", 4, default_unicode_profile()).expect("multiline wrap");
        assert_eq!(lines.len(), 2);
        assert!(lines[0].hard_break);
        assert_eq!((lines[0].source_start, lines[0].source_end), (0, 1));
        assert_eq!(lines[1].text, "B");
        assert_eq!(
            truncate_text("界abcdef", 5, default_unicode_profile()).expect("truncate"),
            "界..."
        );
        assert_eq!(hard_bound("界abcdef", 1, default_unicode_profile()).expect("hard bound"), "�");
    }

    #[test]
    fn bounded_unicode_17_line_break_vectors_match_the_adapter() {
        assert_line_break_fixture(
            include_str!("../tests/fixtures/LineBreakTest-17.0.0.bounded.txt"),
            14,
        );
    }

    #[test]
    fn full_unicode_17_line_break_corpus_matches_the_adapter() {
        assert_line_break_fixture(
            include_str!("../tests/fixtures/LineBreakTest-17.0.0.txt"),
            19_338,
        );
    }

    fn assert_line_break_fixture(fixture: &str, expected_vectors: usize) {
        let mut vector_count = 0;
        for line in fixture.lines() {
            let body = line.split('#').next().unwrap_or_default().trim();
            if body.is_empty() {
                continue;
            }
            let tokens = body.split_whitespace().collect::<Vec<_>>();
            let markers = tokens
                .iter()
                .filter(|token| **token == "×" || **token == "÷")
                .copied()
                .collect::<Vec<_>>();
            let code_points = tokens
                .iter()
                .filter(|token| **token != "×" && **token != "÷")
                .map(|token| u32::from_str_radix(token, 16).expect("code point"))
                .collect::<Vec<_>>();
            assert_eq!(markers.len(), code_points.len() + 1, "vector {line}");

            let source = code_points
                .iter()
                .map(|code_point| char::from_u32(*code_point).expect("scalar"))
                .collect::<String>();
            let segmented = segment_utf8(source.as_bytes(), default_unicode_profile());
            let boundaries = super::classify_boundaries(segmented.clusters());
            let mut offset = 0;
            for (index, code_point) in code_points.iter().enumerate() {
                offset += char::from_u32(*code_point).expect("scalar").len_utf8();
                let marker = if offset == source.len() {
                    "÷"
                } else if let Some(cluster_index) =
                    segmented.clusters().iter().position(|cluster| cluster.source_end == offset)
                {
                    match boundaries.get(cluster_index).copied() {
                        Some(LineBreakOpportunity::Allowed | LineBreakOpportunity::Mandatory) => {
                            "÷"
                        }
                        _ => "×",
                    }
                } else {
                    // Line-break data includes code-point boundaries inside a
                    // grapheme, while the renderer intentionally exposes only
                    // grapheme-safe opportunities.
                    continue;
                };
                assert_eq!(marker, markers[index + 1], "vector {line}");
            }
            vector_count += 1;
        }
        assert_eq!(vector_count, expected_vectors);
    }

    #[test]
    fn zero_width_controls_keep_their_structural_line_break_rules() {
        let zwsp = wrap_text("a\u{200b}b", 1, default_unicode_profile()).expect("ZWSP");
        assert_eq!(
            zwsp.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["a\u{200b}", "b"]
        );
        assert_eq!(zwsp[0].width, 1);

        let word_joiner = wrap_text("a\u{2060}b", 1, default_unicode_profile()).expect("WJ");
        assert_eq!(word_joiner[0].text, "a\u{2060}");
        assert_eq!(word_joiner[0].width, 1);
    }

    #[test]
    fn paired_numeric_and_combining_boundaries_are_grapheme_safe() {
        let paired = segment_utf8("a(b)".as_bytes(), default_unicode_profile());
        assert!(
            super::classify_boundaries(paired.clusters())
                .iter()
                .all(|kind| *kind == LineBreakOpportunity::Prohibited)
        );

        let numeric = segment_utf8("12,34".as_bytes(), default_unicode_profile());
        assert!(
            super::classify_boundaries(numeric.clusters())
                .iter()
                .all(|kind| *kind == LineBreakOpportunity::Prohibited)
        );

        let combining = wrap_text("a\u{301}b", 1, default_unicode_profile()).expect("combining");
        assert_eq!(
            combining.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["a\u{301}", "b"]
        );
    }

    #[test]
    fn tabs_materialize_at_the_actual_initial_column_and_after_wraps() {
        let initial = wrap_text_at("\tABC", 5, 1, default_unicode_profile()).expect("initial tab");
        assert_eq!(
            initial.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["   ", "ABC"]
        );
        assert_eq!(initial.iter().map(|line| line.width).collect::<Vec<_>>(), [3, 3]);

        let wrapped = wrap_text("A\tX\tY", 4, default_unicode_profile()).expect("wrapped tab");
        assert_eq!(
            wrapped.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
            ["A   ", "X   ", "Y"]
        );
        assert_eq!(wrapped.iter().map(|line| line.width).collect::<Vec<_>>(), [4, 4, 1]);
    }

    #[test]
    fn hard_bound_accounts_for_tab_cell_geometry() {
        assert_eq!(
            hard_bound("A\tB", 4, default_unicode_profile()).expect("tab hard bound"),
            "A   "
        );
    }

    #[test]
    fn truncation_only_marks_lines_that_overshoot_cell_width() {
        let profile = default_unicode_profile();
        assert_eq!(truncate_text("abcd", 4, profile).expect("exact fit"), "abcd");
        assert_eq!(truncate_text("abc", 4, profile).expect("underfilled"), "abc");
        assert_eq!(truncate_text("A\tB", 4, profile).expect("tab overshoot"), "A...");
        assert_eq!(truncate_text("abc界", 4, profile).expect("wide overshoot"), "a...");
    }
}
