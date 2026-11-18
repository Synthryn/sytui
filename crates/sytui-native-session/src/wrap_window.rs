//! Node-API records for bounded Rust-canonical wrap-window queries.
//!
//! The request carries one immutable text and the wrap profile; the output
//! carries only the requested physical-row window plus scalar counts, so the
//! data crossing into JavaScript is bounded by the window, not the document.

use napi_derive::napi;
use sytui_engine::{
    UnicodeProfile, WrapWindowRequest, WrapWindowRow, default_unicode_profile, unicode_profile,
    wrap_row_count, wrap_window,
};

use crate::{BindingError, BindingResult};

/// Request one window of physical rows from wrapped text.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeWrapWindowRequest {
    /// Original logical text. Must be well-formed Unicode.
    pub text: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Columns already occupied on the first row.
    pub initial_column: u32,
    /// Zero-based first physical row of the window.
    pub first_row: u32,
    /// Most rows in the window.
    pub row_limit: u32,
    /// Unicode profile identifier; the default profile when omitted.
    pub profile: Option<String>,
}

/// Request the physical row count of wrapped text.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeWrapRowCountRequest {
    /// Original logical text. Must be well-formed Unicode.
    pub text: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Columns already occupied on the first row.
    pub initial_column: u32,
    /// Unicode profile identifier; the default profile when omitted.
    pub profile: Option<String>,
}

/// One materialized physical row with original-source continuation ranges.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeWrapWindowRow {
    /// Display text with tabs expanded at the row's actual column.
    pub text: String,
    /// Source UTF-8 byte offsets into the original text.
    pub source_start: u32,
    /// End of the row's range, as a UTF-8 byte offset.
    pub source_end: u32,
    /// Source UTF-16 code-unit offsets into the original text.
    pub source_start_utf16: u32,
    /// End of the row's range, as a UTF-16 code-unit offset.
    pub source_end_utf16: u32,
    /// Width of the display text in columns.
    pub width: u32,
    /// Whether the row ends at a hard line break.
    pub hard_break: bool,
    /// Whether the row's content overflows the viewport width.
    pub overflow: bool,
}

/// The requested window and the complete physical row count.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeWrapWindowOutput {
    /// Physical rows in the whole wrapped text.
    pub total_rows: u32,
    /// Zero-based index of the first row of the window.
    pub first_row: u32,
    /// Rows of the window.
    pub rows: Vec<NativeWrapWindowRow>,
}

/// Wrap one text and return only the requested physical-row window.
///
/// A pure data query: it reads no session, frame, input or selection
/// authority and retains nothing after returning.
///
/// # Errors
///
/// Returns an invalid-input error when the text, columns, initial column, row
/// limit or profile are outside the bounded layout contract.
pub fn native_wrap_window(
    request: NativeWrapWindowRequest,
) -> BindingResult<NativeWrapWindowOutput> {
    let NativeWrapWindowRequest { text, columns, initial_column, first_row, row_limit, profile } =
        request;
    let engine = WrapWindowRequest {
        columns: to_usize(columns, "wrap columns")?,
        initial_column: to_usize(initial_column, "wrap initial column")?,
        first_row: to_usize(first_row, "wrap first row")?,
        row_limit: to_usize(row_limit, "wrap row limit")?,
    };
    let profile = resolve_profile(profile.as_deref())?;
    let window = wrap_window(&text, engine, profile)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let rows = window.rows.into_iter().map(native_row).collect::<BindingResult<Vec<_>>>()?;
    Ok(NativeWrapWindowOutput {
        total_rows: to_u32(window.total_rows, "wrap total rows")?,
        first_row: to_u32(window.first_row, "wrap first row")?,
        rows,
    })
}

/// Count the physical rows of one wrapped text without materializing rows.
///
/// # Errors
///
/// Returns an invalid-input error when the request is outside the bounded
/// layout contract.
pub fn native_wrap_row_count(request: NativeWrapRowCountRequest) -> BindingResult<u32> {
    let NativeWrapRowCountRequest { text, columns, initial_column, profile } = request;
    let profile = resolve_profile(profile.as_deref())?;
    let rows = wrap_row_count(
        &text,
        to_usize(columns, "wrap columns")?,
        to_usize(initial_column, "wrap initial column")?,
        profile,
    )
    .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    to_u32(rows, "wrap row count")
}

fn native_row(row: WrapWindowRow) -> BindingResult<NativeWrapWindowRow> {
    Ok(NativeWrapWindowRow {
        source_start: to_u32(row.source_start, "wrap source start")?,
        source_end: to_u32(row.source_end, "wrap source end")?,
        source_start_utf16: to_u32(row.source_start_utf16, "wrap source UTF-16 start")?,
        source_end_utf16: to_u32(row.source_end_utf16, "wrap source UTF-16 end")?,
        width: to_u32(row.width, "wrap row width")?,
        text: row.text,
        hard_break: row.hard_break,
        overflow: row.overflow,
    })
}

fn resolve_profile(id: Option<&str>) -> BindingResult<UnicodeProfile> {
    match id {
        None => Ok(default_unicode_profile()),
        Some(id) => unicode_profile(id)
            .ok_or_else(|| BindingError::invalid_input("wrap unicode profile is unsupported")),
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn to_usize(value: u32, label: &str) -> BindingResult<usize> {
    usize::try_from(value)
        .map_err(|_| BindingError::invalid_input(format!("{label} is out of range")))
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn to_u32(value: usize, label: &str) -> BindingResult<u32> {
    u32::try_from(value).map_err(|_| BindingError::internal(format!("{label} exceeds u32")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BindingErrorKind;

    fn window(text: &str, columns: u32, first_row: u32, row_limit: u32) -> NativeWrapWindowRequest {
        NativeWrapWindowRequest {
            text: text.to_owned(),
            columns,
            initial_column: 0,
            first_row,
            row_limit,
            profile: None,
        }
    }

    #[test]
    fn window_carries_scalar_totals_and_utf16_source_ranges() {
        let output = native_wrap_window(window("ab😀 bb\r\ncc", 3, 1, 5)).expect("window");
        assert_eq!(output.total_rows, 4);
        assert_eq!(output.first_row, 1);
        let rows = output
            .rows
            .iter()
            .map(|row| (row.text.as_str(), row.source_start_utf16, row.source_end_utf16))
            .collect::<Vec<_>>();
        // Rows: "ab", "😀 " (a surrogate pair plus a space), "bb" ending at CRLF, "cc".
        assert_eq!(rows, [("😀 ", 2, 5), ("bb", 5, 7), ("cc", 9, 11)]);
        assert!(output.rows[1].hard_break);
        assert_eq!((output.rows[1].source_start, output.rows[1].source_end), (7, 9));
    }

    #[test]
    fn row_count_matches_the_window_total_without_rows() {
        let text = "one two three four five six";
        let total = native_wrap_window(window(text, 7, 0, 1)).expect("window").total_rows;
        let count = native_wrap_row_count(NativeWrapRowCountRequest {
            text: text.to_owned(),
            columns: 7,
            initial_column: 0,
            profile: None,
        })
        .expect("count");
        assert_eq!(count, total);
    }

    #[test]
    fn out_of_contract_requests_are_invalid_input() {
        for request in [window("x", 0, 0, 1), window("x", 4, 0, 0), window("x", 4, 0, 1_025)] {
            let error = native_wrap_window(request).expect_err("rejected");
            assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        }
        let mut unknown = window("x", 4, 0, 1);
        unknown.profile = Some(String::from("sytui-unicode-0-unknown"));
        assert_eq!(
            native_wrap_window(unknown).expect_err("profile").kind(),
            BindingErrorKind::InvalidInput
        );
        let oversize = window(&"a".repeat(65_537), 4, 0, 1);
        assert_eq!(
            native_wrap_window(oversize).expect_err("oversize").kind(),
            BindingErrorKind::InvalidInput
        );
    }
}
