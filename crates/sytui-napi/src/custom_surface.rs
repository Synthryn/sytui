//! Node-API records for host-owned custom-surface rendering.

use napi_derive::napi;
use sytui_engine::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceLimits, CustomSurfacePoint,
    CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput, CustomSurfaceRunInput,
    CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle, MAX_CUSTOM_SURFACE_DIMENSION,
};

use crate::{BindingError, BindingResult};

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfacePoint {
    pub column: i32,
    pub row: i32,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceRect {
    pub column: i32,
    pub row: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceStyle {
    pub foreground: Option<String>,
    pub background: Option<String>,
    pub attributes: Vec<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceCell {
    pub column: i32,
    pub row: i32,
    pub text: String,
    /// Raw UTF-16 code units from JavaScript, retained for lone-surrogate
    /// diagnostics that a napi `String` conversion cannot preserve.
    pub text_utf16: Option<Vec<u16>>,
    pub style: Option<NativeCustomSurfaceStyle>,
    pub semantic_owner: Option<String>,
    pub hit_owner: Option<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceRun {
    pub column: i32,
    pub row: i32,
    pub text: String,
    /// Raw UTF-16 code units from JavaScript, retained for lone-surrogate
    /// diagnostics that a napi `String` conversion cannot preserve.
    pub text_utf16: Option<Vec<u16>>,
    pub wrap: bool,
    pub style: Option<NativeCustomSurfaceStyle>,
    pub semantic_owner: Option<String>,
    pub hit_owner: Option<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceLimits {
    pub max_cells: u32,
    pub max_output_spans: u32,
    pub max_runs: u32,
    pub max_text_bytes: u32,
    pub max_text_units: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceRenderRequest {
    pub columns: u32,
    pub rows: u32,
    pub clip: NativeCustomSurfaceRect,
    pub origin: NativeCustomSurfacePoint,
    pub profile: String,
    pub cells: Vec<NativeCustomSurfaceCell>,
    pub runs: Vec<NativeCustomSurfaceRun>,
    pub limits: NativeCustomSurfaceLimits,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceSpan {
    pub column: i32,
    pub row: i32,
    pub text: String,
    pub width: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceCellOutput {
    pub column: i32,
    pub row: i32,
    pub text: String,
    pub width: u32,
    pub style: Option<NativeCustomSurfaceStyle>,
    pub semantic_owner: Option<String>,
    pub hit_owner: Option<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceRunOutput {
    pub column: i32,
    pub row: i32,
    pub text: String,
    pub width: u32,
    pub style: Option<NativeCustomSurfaceStyle>,
    pub semantic_owner: Option<String>,
    pub hit_owner: Option<String>,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeCustomSurfaceRenderOutput {
    pub cells: Vec<NativeCustomSurfaceCellOutput>,
    pub runs: Vec<NativeCustomSurfaceRunOutput>,
    pub clipped: bool,
    pub malformed_text_clusters: u32,
    pub frame_hash: String,
    pub spans: Vec<NativeCustomSurfaceSpan>,
    pub profile: String,
    pub columns: u32,
    pub rows: u32,
}

impl NativeCustomSurfaceRenderRequest {
    pub(crate) fn into_engine(self) -> BindingResult<CustomSurfaceRenderInput> {
        let limits = CustomSurfaceLimits {
            max_cells: usize::try_from(self.limits.max_cells).map_err(|_| {
                BindingError::invalid_input("custom surface cell limit is out of range")
            })?,
            max_output_spans: usize::try_from(self.limits.max_output_spans).map_err(|_| {
                BindingError::invalid_input("custom surface output span limit is out of range")
            })?,
            max_runs: usize::try_from(self.limits.max_runs).map_err(|_| {
                BindingError::invalid_input("custom surface run limit is out of range")
            })?,
            max_text_bytes: usize::try_from(self.limits.max_text_bytes).map_err(|_| {
                BindingError::invalid_input("custom surface text byte limit is out of range")
            })?,
            max_text_units: usize::try_from(self.limits.max_text_units).map_err(|_| {
                BindingError::invalid_input("custom surface text unit limit is out of range")
            })?,
        };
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
            limits,
        })
    }
}

pub(crate) fn native_custom_surface_output(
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

const _: () = assert!(MAX_CUSTOM_SURFACE_DIMENSION > 0);
