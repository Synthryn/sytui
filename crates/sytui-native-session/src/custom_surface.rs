//! Node-API records for host-owned custom-surface rendering.

use napi_derive::napi;
use sytui_engine::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceLimits, CustomSurfacePoint,
    CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput, CustomSurfaceRunInput,
    CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle,
};
use sytui_protocol::CellSurfaceErrorKind;

use crate::{BindingError, BindingResult};

/// A cell coordinate in the surface.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfacePoint {
    /// Zero-based column.
    pub column: i32,
    /// Zero-based row.
    pub row: i32,
}

/// A rectangle of cells in the surface.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceRect {
    /// Zero-based left column.
    pub column: i32,
    /// Zero-based top row.
    pub row: i32,
    /// Width in columns.
    pub width: u32,
    /// Height in rows.
    pub height: u32,
}

/// Colors and attributes applied to host-owned surface text.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceStyle {
    /// Foreground color spelling, when set.
    pub foreground: Option<String>,
    /// Background color spelling, when set.
    pub background: Option<String>,
    /// Text attribute names, such as `bold`.
    pub attributes: Vec<String>,
}

/// One positioned grapheme cell submitted for rendering.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceCell {
    /// Zero-based column.
    pub column: i32,
    /// Zero-based row.
    pub row: i32,
    /// Cell text.
    pub text: String,
    /// Raw UTF-16 code units from JavaScript, retained for lone-surrogate
    /// diagnostics that a napi `String` conversion cannot preserve.
    pub text_utf16: Vec<u16>,
    /// Style applied to the cell, when set.
    pub style: Option<NativeCustomSurfaceStyle>,
    /// Owner reported to the semantic tree, when set.
    pub semantic_owner: Option<String>,
    /// Owner reported for hit testing, when set.
    pub hit_owner: Option<String>,
}

/// One positioned run of text, optionally wrapped, submitted for rendering.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceRun {
    /// Zero-based column.
    pub column: i32,
    /// Zero-based row.
    pub row: i32,
    /// Run text.
    pub text: String,
    /// Raw UTF-16 code units from JavaScript, retained for lone-surrogate
    /// diagnostics that a napi `String` conversion cannot preserve.
    pub text_utf16: Vec<u16>,
    /// Whether the run wraps within the clip instead of being cut.
    pub wrap: bool,
    /// Style applied to the run, when set.
    pub style: Option<NativeCustomSurfaceStyle>,
    /// Owner reported to the semantic tree, when set.
    pub semantic_owner: Option<String>,
    /// Owner reported for hit testing, when set.
    pub hit_owner: Option<String>,
}

/// Admission bounds for one render request.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceLimits {
    /// Most cells accepted.
    pub max_cells: u32,
    /// Most output spans produced.
    pub max_output_spans: u32,
    /// Most runs accepted.
    pub max_runs: u32,
    /// Most text bytes accepted.
    pub max_text_bytes: u32,
    /// Most UTF-16 code units accepted.
    pub max_text_units: u32,
}

/// A request to render host-owned cells and runs into a clipped surface.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceRenderRequest {
    /// Surface width in columns.
    pub columns: u32,
    /// Surface height in rows.
    pub rows: u32,
    /// Visible rectangle within the surface.
    pub clip: NativeCustomSurfaceRect,
    /// Position of the surface origin in the parent.
    pub origin: NativeCustomSurfacePoint,
    /// Terminal profile the output targets.
    pub profile: String,
    /// Positioned cells.
    pub cells: Vec<NativeCustomSurfaceCell>,
    /// Positioned runs.
    pub runs: Vec<NativeCustomSurfaceRun>,
    /// Admission bounds.
    pub limits: NativeCustomSurfaceLimits,
}

/// A horizontal span of grapheme text in the rendered surface.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceSpan {
    /// Zero-based column.
    pub column: i32,
    /// Zero-based row.
    pub row: i32,
    /// Span text.
    pub text: String,
    /// Width in columns.
    pub width: u32,
}

/// One rendered cell.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceCellOutput {
    /// Zero-based column.
    pub column: i32,
    /// Zero-based row.
    pub row: i32,
    /// Cell text.
    pub text: String,
    /// Width in columns.
    pub width: u32,
    /// Style applied to the cell, when set.
    pub style: Option<NativeCustomSurfaceStyle>,
    /// Owner reported to the semantic tree, when set.
    pub semantic_owner: Option<String>,
    /// Owner reported for hit testing, when set.
    pub hit_owner: Option<String>,
}

/// One rendered run.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceRunOutput {
    /// Zero-based column.
    pub column: i32,
    /// Zero-based row.
    pub row: i32,
    /// Run text.
    pub text: String,
    /// Width in columns.
    pub width: u32,
    /// Style applied to the run, when set.
    pub style: Option<NativeCustomSurfaceStyle>,
    /// Owner reported to the semantic tree, when set.
    pub semantic_owner: Option<String>,
    /// Owner reported for hit testing, when set.
    pub hit_owner: Option<String>,
}

/// The result of rendering a custom surface.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCustomSurfaceRenderOutput {
    /// Rendered cells.
    pub cells: Vec<NativeCustomSurfaceCellOutput>,
    /// Rendered runs.
    pub runs: Vec<NativeCustomSurfaceRunOutput>,
    /// Whether any content was cut by the clip.
    pub clipped: bool,
    /// Count of text clusters that were malformed and replaced.
    pub malformed_text_clusters: u32,
    /// Stable hash of the rendered frame.
    pub frame_hash: String,
    /// Rendered spans.
    pub spans: Vec<NativeCustomSurfaceSpan>,
    /// Terminal profile the output targets.
    pub profile: String,
    /// Surface width in columns.
    pub columns: u32,
    /// Surface height in rows.
    pub rows: u32,
}

impl NativeCustomSurfaceRenderRequest {
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn into_engine(self) -> BindingResult<CustomSurfaceRenderInput> {
        Ok(CustomSurfaceRenderInput {
            columns: self.columns,
            rows: self.rows,
            clip: CustomSurfaceRect {
                column: self.clip.column,
                row: self.clip.row,
                width: self.clip.width,
                height: self.clip.height,
            },
            origin: CustomSurfacePoint { column: self.origin.column, row: self.origin.row },
            profile: self.profile,
            cells: self.cells.into_iter().map(native_cell_input).collect(),
            runs: self.runs.into_iter().map(native_run_input).collect(),
            limits: native_limits(&self.limits)?,
        })
    }
}

fn native_limits(limits: &NativeCustomSurfaceLimits) -> BindingResult<CustomSurfaceLimits> {
    Ok(CustomSurfaceLimits {
        max_cells: native_limit(limits.max_cells, "custom surface cell limit")?,
        max_output_spans: native_limit(
            limits.max_output_spans,
            "custom surface output span limit",
        )?,
        max_runs: native_limit(limits.max_runs, "custom surface run limit")?,
        max_text_bytes: native_limit(limits.max_text_bytes, "custom surface text byte limit")?,
        max_text_units: native_limit(limits.max_text_units, "custom surface text unit limit")?,
    })
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn native_limit(value: u32, label: &str) -> BindingResult<usize> {
    usize::try_from(value).map_err(|_| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidLimit,
            format!("{label} is out of range"),
        )
    })
}

/// # Errors
///
/// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub fn native_custom_surface_output(
    output: CustomSurfaceRenderOutput,
) -> BindingResult<NativeCustomSurfaceRenderOutput> {
    let malformed_text_clusters = u32::try_from(output.malformed_text_clusters).map_err(|_| {
        BindingError::internal("custom surface malformed text count exceeds Node-API range")
    })?;
    Ok(NativeCustomSurfaceRenderOutput {
        cells: output.cells.into_iter().map(native_cell_output).collect(),
        runs: output.runs.into_iter().map(native_run_output).collect(),
        clipped: output.clipped,
        malformed_text_clusters,
        frame_hash: output.frame_hash.to_string(),
        spans: output.spans.into_iter().map(native_span).collect(),
        profile: output.profile,
        columns: output.columns,
        rows: output.rows,
    })
}

fn native_style(style: CustomSurfaceStyle) -> NativeCustomSurfaceStyle {
    NativeCustomSurfaceStyle {
        foreground: style.foreground,
        background: style.background,
        attributes: style.attributes,
    }
}

fn engine_style(style: NativeCustomSurfaceStyle) -> CustomSurfaceStyle {
    CustomSurfaceStyle {
        foreground: style.foreground,
        background: style.background,
        attributes: style.attributes,
    }
}

fn native_cell_input(cell: NativeCustomSurfaceCell) -> CustomSurfaceCellInput {
    CustomSurfaceCellInput {
        column: cell.column,
        row: cell.row,
        text: cell.text,
        text_utf16: cell.text_utf16,
        style: cell.style.map(engine_style),
        semantic_owner: cell.semantic_owner,
        hit_owner: cell.hit_owner,
    }
}

fn native_run_input(run: NativeCustomSurfaceRun) -> CustomSurfaceRunInput {
    CustomSurfaceRunInput {
        column: run.column,
        row: run.row,
        text: run.text,
        text_utf16: run.text_utf16,
        wrap: run.wrap,
        style: run.style.map(engine_style),
        semantic_owner: run.semantic_owner,
        hit_owner: run.hit_owner,
    }
}

fn native_cell_output(cell: CustomSurfaceCellOutput) -> NativeCustomSurfaceCellOutput {
    NativeCustomSurfaceCellOutput {
        column: cell.column,
        row: cell.row,
        text: cell.text,
        width: cell.width,
        style: cell.style.map(native_style),
        semantic_owner: cell.semantic_owner,
        hit_owner: cell.hit_owner,
    }
}

fn native_run_output(run: CustomSurfaceRunOutput) -> NativeCustomSurfaceRunOutput {
    NativeCustomSurfaceRunOutput {
        column: run.column,
        row: run.row,
        text: run.text,
        width: run.width,
        style: run.style.map(native_style),
        semantic_owner: run.semantic_owner,
        hit_owner: run.hit_owner,
    }
}

fn native_span(span: CustomSurfaceSpan) -> NativeCustomSurfaceSpan {
    NativeCustomSurfaceSpan {
        column: span.column,
        row: span.row,
        text: span.text,
        width: span.width,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BindingErrorKind;
    use sytui_engine::render_custom_surface;

    fn request() -> NativeCustomSurfaceRenderRequest {
        NativeCustomSurfaceRenderRequest {
            columns: 20,
            rows: 1,
            clip: NativeCustomSurfaceRect { column: 0, row: 0, width: 20, height: 1 },
            origin: NativeCustomSurfacePoint { column: 0, row: 0 },
            profile: String::from("sytui-unicode-17-narrow-v1"),
            cells: Vec::new(),
            runs: Vec::new(),
            limits: NativeCustomSurfaceLimits {
                max_cells: 32,
                max_output_spans: 64,
                max_runs: 32,
                max_text_bytes: 1024,
                max_text_units: 1024,
            },
        }
    }

    fn cell(text: &str, text_utf16: Vec<u16>) -> NativeCustomSurfaceCell {
        NativeCustomSurfaceCell {
            column: 0,
            row: 0,
            text: String::from(text),
            text_utf16,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        }
    }

    fn run(text: &str, text_utf16: Vec<u16>) -> NativeCustomSurfaceRun {
        NativeCustomSurfaceRun {
            column: 0,
            row: 0,
            text: String::from(text),
            text_utf16,
            wrap: false,
            style: None,
            semantic_owner: None,
            hit_owner: None,
        }
    }

    fn render(input: NativeCustomSurfaceRenderRequest) -> BindingResult<CustomSurfaceRenderOutput> {
        input.into_engine().and_then(|input| {
            render_custom_surface(input)
                .map_err(|error| BindingError::cell_surface(error.kind(), error.message()))
        })
    }

    fn invalid(result: BindingResult<CustomSurfaceRenderOutput>) -> BindingError {
        match result {
            Ok(_) => BindingError::internal("test expected custom surface input rejection"),
            Err(error) => error,
        }
    }

    #[test]
    fn native_render_rejects_contradictory_text_and_raw_units() {
        let mut input = request();
        input.cells.push(cell("x", vec![u16::from(b'y')]));

        let error = invalid(render(input));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.invalid_continuation");
        assert!(error.message().contains("raw UTF-16"));
    }

    #[test]
    fn native_render_accepts_canonical_malformed_utf16_and_preserves_identity() {
        let mut input = request();
        input.runs.push(run("�", vec![0xd800]));

        let result = render(input).map_err(|error| error.message().to_owned());
        assert!(result.is_ok());
        if let Ok(CustomSurfaceRenderOutput { runs, malformed_text_clusters, .. }) = result {
            assert_eq!(runs.first().map(|value| value.text.as_str()), Some("�"));
            assert_eq!(malformed_text_clusters, 1);
        }
    }

    #[test]
    fn native_render_rejects_oversized_raw_utf16_before_decoding() {
        let mut input = request();
        input.cells.push(cell("x", vec![0; 1_000_001]));

        let error = invalid(render(input));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");
        assert!(error.message().contains("text units"));
    }

    #[test]
    fn native_render_rejects_oversized_colors_and_retained_metadata() {
        let mut color = request();
        color.cells.push(NativeCustomSurfaceCell {
            column: 0,
            row: 0,
            text: String::from("x"),
            text_utf16: vec![u16::from(b'x')],
            style: Some(NativeCustomSurfaceStyle {
                foreground: Some("x".repeat(129)),
                background: None,
                attributes: Vec::new(),
            }),
            semantic_owner: None,
            hit_owner: None,
        });
        let error = invalid(render(color));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.invalid_style");
        assert!(error.message().contains("color reference"));

        let rows = 8_200;
        let mut metadata = request();
        metadata.rows = rows;
        metadata.clip.height = rows;
        metadata.limits.max_cells = rows;
        metadata.limits.max_output_spans = rows;
        metadata.limits.max_text_bytes = 100_000;
        metadata.limits.max_text_units = 100_000;
        let owner = "a".repeat(128);
        metadata.cells = (0..rows)
            .map(|row| NativeCustomSurfaceCell {
                column: 0,
                row: i32::try_from(row).unwrap_or(i32::MAX),
                text: String::from("x"),
                text_utf16: vec![u16::from(b'x')],
                style: None,
                semantic_owner: Some(owner.clone()),
                hit_owner: None,
            })
            .collect();
        let error = invalid(render(metadata));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");
        assert!(error.message().contains("metadata"));
    }

    #[test]
    fn native_render_rejects_aggregate_text_and_entry_bounds() {
        let mut text_units = request();
        text_units.limits.max_text_units = 1;
        text_units
            .cells
            .extend([cell("x", vec![u16::from(b'x')]), cell("x", vec![u16::from(b'x')])]);
        let error = invalid(render(text_units));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");

        let mut text_bytes = request();
        text_bytes.limits.max_text_bytes = 1;
        text_bytes
            .cells
            .extend([cell("x", vec![u16::from(b'x')]), cell("x", vec![u16::from(b'x')])]);
        let error = invalid(render(text_bytes));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");

        let mut entries = request();
        entries.limits.max_output_spans = 1;
        entries.cells.push(cell("x", vec![u16::from(b'x')]));
        entries.runs.push(run("x", vec![u16::from(b'x')]));
        let error = invalid(render(entries));
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");
    }

    #[test]
    fn native_render_rejects_unsupported_style_with_the_cell_surface_code() {
        let mut input = request();
        input.cells.push(NativeCustomSurfaceCell {
            column: 0,
            row: 0,
            text: String::from("x"),
            text_utf16: vec![u16::from(b'x')],
            style: Some(NativeCustomSurfaceStyle {
                foreground: Some(String::from("ansi256:256")),
                background: None,
                attributes: Vec::new(),
            }),
            semantic_owner: None,
            hit_owner: None,
        });

        let error = invalid(render(input));
        assert_eq!(error.code(), "cell_surface.invalid_style");
        let napi_error: napi::Error = error.into();
        assert!(napi_error.reason.starts_with("cell_surface.invalid_style: "));
    }

    #[test]
    fn native_render_preserves_invalid_limit_code_for_zero_limits() {
        let mut input = request();
        input.limits.max_cells = 0;

        let error = invalid(render(input));
        assert_eq!(error.code(), "cell_surface.invalid_limit");
        let napi_error: napi::Error = error.into();
        assert!(napi_error.reason.starts_with("cell_surface.invalid_limit: "));
    }

    #[test]
    fn native_render_accepts_supported_colors_and_metadata() {
        let mut input = request();
        input.cells.push(NativeCustomSurfaceCell {
            column: 0,
            row: 0,
            text: String::from("x"),
            text_utf16: vec![u16::from(b'x')],
            style: Some(NativeCustomSurfaceStyle {
                foreground: Some(String::from("TRUECOLOR:12ABef")),
                background: Some(String::from("ansi256-255")),
                attributes: vec![String::from("bold"), String::from("underline")],
            }),
            semantic_owner: Some(String::from("surface.owner")),
            hit_owner: Some(String::from("@hit")),
        });

        render(input).unwrap();
    }
}
