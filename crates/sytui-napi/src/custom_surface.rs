//! Node-API records for host-owned custom-surface rendering.

use napi_derive::napi;
use sytui_engine::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceLimits, CustomSurfacePoint,
    CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput, CustomSurfaceRunInput,
    CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle, MAX_CUSTOM_SURFACE_CELLS,
    MAX_CUSTOM_SURFACE_DIMENSION, MAX_CUSTOM_SURFACE_METADATA_BYTES,
    MAX_CUSTOM_SURFACE_OUTPUT_SPANS, MAX_CUSTOM_SURFACE_RUNS, MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES,
    MAX_CUSTOM_SURFACE_TEXT_BYTES, MAX_CUSTOM_SURFACE_TEXT_UNITS,
};
use sytui_protocol::CellSurfaceErrorKind;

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
    pub text_utf16: Vec<u16>,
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
    pub text_utf16: Vec<u16>,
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

const MAX_CUSTOM_SURFACE_OWNER_LENGTH: usize = 128;
const ANSI16_COLOR_NAMES: [&str; 16] = [
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "bright-black",
    "bright-red",
    "bright-green",
    "bright-yellow",
    "bright-blue",
    "bright-magenta",
    "bright-cyan",
    "bright-white",
];
const COLOR_LITERAL_PREFIXES: [&str; 8] =
    ["ansi16:", "ansi16-", "ansi256:", "ansi256-", "truecolor:", "truecolor-", "rgb:", "rgb-"];
const CUSTOM_SURFACE_PROFILES: [&str; 2] =
    ["sytui-unicode-17-narrow-v1", "sytui-unicode-17-cjk-wide-v1"];

#[derive(Clone, Copy, Debug, Default)]
struct NativeCustomSurfaceBudget {
    text_bytes: usize,
    text_units: usize,
    metadata_bytes: usize,
}

impl NativeCustomSurfaceBudget {
    fn add_text(
        &mut self,
        text: &str,
        raw_units: usize,
        limits: CustomSurfaceLimits,
    ) -> BindingResult<()> {
        self.text_units = self.text_units.checked_add(raw_units).ok_or_else(|| {
            BindingError::cell_surface(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "custom surface text unit budget overflowed",
            )
        })?;
        if self.text_units > limits.max_text_units {
            return Err(BindingError::cell_surface(
                CellSurfaceErrorKind::LimitExceeded,
                "custom surface text units exceed the native limit",
            ));
        }
        self.text_bytes = self.text_bytes.checked_add(text.len()).ok_or_else(|| {
            BindingError::cell_surface(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "custom surface text byte budget overflowed",
            )
        })?;
        if self.text_bytes > limits.max_text_bytes {
            return Err(BindingError::cell_surface(
                CellSurfaceErrorKind::LimitExceeded,
                "custom surface text bytes exceed the native limit",
            ));
        }
        Ok(())
    }

    fn add_metadata(&mut self, value: &str) -> BindingResult<()> {
        self.metadata_bytes = self.metadata_bytes.checked_add(value.len()).ok_or_else(|| {
            BindingError::cell_surface(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "custom surface metadata budget overflowed",
            )
        })?;
        if self.metadata_bytes > MAX_CUSTOM_SURFACE_METADATA_BYTES {
            return Err(BindingError::cell_surface(
                CellSurfaceErrorKind::LimitExceeded,
                "custom surface metadata exceeds the native limit",
            ));
        }
        Ok(())
    }
}

impl NativeCustomSurfaceRenderRequest {
    pub(crate) fn into_engine(self) -> BindingResult<CustomSurfaceRenderInput> {
        let limits = native_limits(&self.limits)?;
        preflight_request(&self, limits)?;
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

fn native_limits(limits: &NativeCustomSurfaceLimits) -> BindingResult<CustomSurfaceLimits> {
    Ok(CustomSurfaceLimits {
        max_cells: bounded_limit(
            limits.max_cells,
            MAX_CUSTOM_SURFACE_CELLS,
            "custom surface cell limit",
        )?,
        max_output_spans: bounded_limit(
            limits.max_output_spans,
            MAX_CUSTOM_SURFACE_OUTPUT_SPANS,
            "custom surface output span limit",
        )?,
        max_runs: bounded_limit(
            limits.max_runs,
            MAX_CUSTOM_SURFACE_RUNS,
            "custom surface run limit",
        )?,
        max_text_bytes: bounded_limit(
            limits.max_text_bytes,
            MAX_CUSTOM_SURFACE_TEXT_BYTES,
            "custom surface text byte limit",
        )?,
        max_text_units: bounded_limit(
            limits.max_text_units,
            MAX_CUSTOM_SURFACE_TEXT_UNITS,
            "custom surface text unit limit",
        )?,
    })
}

fn bounded_limit(value: u32, maximum: usize, label: &str) -> BindingResult<usize> {
    let value = usize::try_from(value).map_err(|_| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidLimit,
            format!("{label} is out of range"),
        )
    })?;
    if value == 0 || value > maximum {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidLimit,
            format!("{label} is out of range"),
        ));
    }
    Ok(value)
}

fn preflight_request(
    request: &NativeCustomSurfaceRenderRequest,
    limits: CustomSurfaceLimits,
) -> BindingResult<()> {
    preflight_geometry(request)?;
    if !CUSTOM_SURFACE_PROFILES.contains(&request.profile.as_str()) {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidShape,
            "custom surface Unicode profile is unsupported",
        ));
    }
    if request.cells.len() > limits.max_cells {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::LimitExceeded,
            "custom surface cell count exceeds its native limit",
        ));
    }
    if request.runs.len() > limits.max_runs {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::LimitExceeded,
            "custom surface run count exceeds its native limit",
        ));
    }
    let semantic_entries =
        request.cells.len().checked_add(request.runs.len()).ok_or_else(|| {
            BindingError::cell_surface(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "custom surface entry count overflowed",
            )
        })?;
    if semantic_entries > limits.max_output_spans {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::LimitExceeded,
            "custom surface semantic entry count exceeds its output limit",
        ));
    }

    let mut budget = NativeCustomSurfaceBudget::default();
    budget.add_metadata(&request.profile)?;
    for cell in &request.cells {
        preflight_cell(cell, limits, &mut budget)?;
    }
    for run in &request.runs {
        preflight_run(run, limits, &mut budget)?;
    }
    Ok(())
}

fn preflight_geometry(request: &NativeCustomSurfaceRenderRequest) -> BindingResult<()> {
    if request.columns > MAX_CUSTOM_SURFACE_DIMENSION as u32
        || request.rows > MAX_CUSTOM_SURFACE_DIMENSION as u32
    {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidShape,
            "custom surface viewport exceeds the native dimension bound",
        ));
    }
    validate_coordinate(request.origin.column, "origin column")?;
    validate_coordinate(request.origin.row, "origin row")?;
    let clip = &request.clip;
    validate_coordinate(clip.column, "clip column")?;
    validate_coordinate(clip.row, "clip row")?;
    if clip.column < 0 || clip.row < 0 {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidBounds,
            "custom surface clip origin must be inside the viewport",
        ));
    }
    if clip.width > MAX_CUSTOM_SURFACE_DIMENSION as u32
        || clip.height > MAX_CUSTOM_SURFACE_DIMENSION as u32
    {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidBounds,
            "custom surface clip dimensions exceed the native bound",
        ));
    }
    let clip_width = i32::try_from(clip.width).map_err(|_| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "custom surface clip width is out of range",
        )
    })?;
    let clip_height = i32::try_from(clip.height).map_err(|_| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "custom surface clip height is out of range",
        )
    })?;
    let clip_end_column = clip.column.checked_add(clip_width).ok_or_else(|| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "custom surface clip column overflowed",
        )
    })?;
    let clip_end_row = clip.row.checked_add(clip_height).ok_or_else(|| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "custom surface clip row overflowed",
        )
    })?;
    let columns = i32::try_from(request.columns).map_err(|_| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "custom surface columns are out of range",
        )
    })?;
    let rows = i32::try_from(request.rows).map_err(|_| {
        BindingError::cell_surface(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "custom surface rows are out of range",
        )
    })?;
    if clip_end_column > columns || clip_end_row > rows {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidBounds,
            "custom surface clip must remain inside the viewport",
        ));
    }
    Ok(())
}

fn validate_coordinate(value: i32, label: &str) -> BindingResult<()> {
    if value.unsigned_abs() > MAX_CUSTOM_SURFACE_DIMENSION as u32 {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidBounds,
            format!("custom surface {label} is outside the native coordinate bound"),
        ));
    }
    Ok(())
}

fn preflight_cell(
    cell: &NativeCustomSurfaceCell,
    limits: CustomSurfaceLimits,
    budget: &mut NativeCustomSurfaceBudget,
) -> BindingResult<()> {
    validate_coordinate(cell.column, "cell column")?;
    validate_coordinate(cell.row, "cell row")?;
    preflight_text(&cell.text, &cell.text_utf16, limits, budget)?;
    preflight_metadata(
        cell.style.as_ref(),
        cell.semantic_owner.as_ref(),
        cell.hit_owner.as_ref(),
        budget,
    )
}

fn preflight_run(
    run: &NativeCustomSurfaceRun,
    limits: CustomSurfaceLimits,
    budget: &mut NativeCustomSurfaceBudget,
) -> BindingResult<()> {
    validate_coordinate(run.column, "run column")?;
    validate_coordinate(run.row, "run row")?;
    preflight_text(&run.text, &run.text_utf16, limits, budget)?;
    preflight_metadata(
        run.style.as_ref(),
        run.semantic_owner.as_ref(),
        run.hit_owner.as_ref(),
        budget,
    )
}

fn preflight_text(
    text: &str,
    raw_utf16: &[u16],
    limits: CustomSurfaceLimits,
    budget: &mut NativeCustomSurfaceBudget,
) -> BindingResult<()> {
    budget.add_text(text, raw_utf16.len(), limits)?;
    if !matches_canonical_utf16(text, raw_utf16) {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidContinuation,
            "custom surface text does not match its raw UTF-16 encoding",
        ));
    }
    Ok(())
}

fn matches_canonical_utf16(text: &str, raw_utf16: &[u16]) -> bool {
    let mut characters = text.chars();
    let mut index = 0;
    while let Some(&unit) = raw_utf16.get(index) {
        let (character, consumed) = if (0xd800..=0xdbff).contains(&unit) {
            if let Some(&low) = raw_utf16.get(index + 1) {
                if (0xdc00..=0xdfff).contains(&low) {
                    let code_point =
                        0x1_0000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(low) - 0xdc00);
                    let Some(character) = char::from_u32(code_point) else {
                        return false;
                    };
                    (character, 2)
                } else {
                    ('\u{fffd}', 1)
                }
            } else {
                ('\u{fffd}', 1)
            }
        } else if (0xdc00..=0xdfff).contains(&unit) {
            ('\u{fffd}', 1)
        } else {
            let Some(character) = char::from_u32(u32::from(unit)) else {
                return false;
            };
            (character, 1)
        };
        if characters.next() != Some(character) {
            return false;
        }
        index += consumed;
    }
    characters.next().is_none()
}

fn preflight_metadata(
    style: Option<&NativeCustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
    budget: &mut NativeCustomSurfaceBudget,
) -> BindingResult<()> {
    if let Some(owner) = semantic_owner {
        validate_identifier(owner, "semantic owner", CellSurfaceErrorKind::InvalidShape)?;
        budget.add_metadata(owner)?;
    }
    if let Some(owner) = hit_owner {
        validate_identifier(owner, "hit owner", CellSurfaceErrorKind::InvalidShape)?;
        budget.add_metadata(owner)?;
    }
    let Some(style) = style else { return Ok(()) };
    if let Some(foreground) = style.foreground.as_deref() {
        validate_color_reference(foreground, "foreground")?;
        budget.add_metadata(foreground)?;
    }
    if let Some(background) = style.background.as_deref() {
        validate_color_reference(background, "background")?;
        budget.add_metadata(background)?;
    }
    if style.attributes.len() > MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::LimitExceeded,
            "custom surface style attributes exceed the native limit",
        ));
    }
    let mut seen = [false; MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES];
    for attribute in &style.attributes {
        let Some(index) = style_attribute_index(attribute) else {
            return Err(BindingError::cell_surface(
                CellSurfaceErrorKind::InvalidStyle,
                "custom surface style attributes contain an unsupported name",
            ));
        };
        if seen[index] {
            return Err(BindingError::cell_surface(
                CellSurfaceErrorKind::InvalidStyle,
                "custom surface style attributes must be unique",
            ));
        }
        seen[index] = true;
        budget.add_metadata(attribute)?;
    }
    Ok(())
}

fn validate_identifier(value: &str, label: &str, kind: CellSurfaceErrorKind) -> BindingResult<()> {
    if value.is_empty() || value.len() > MAX_CUSTOM_SURFACE_OWNER_LENGTH {
        return Err(BindingError::cell_surface(
            kind,
            format!("custom surface {label} is out of range"),
        ));
    }
    for (index, byte) in value.bytes().enumerate() {
        let valid = if index == 0 {
            byte.is_ascii_alphanumeric() || byte == b'@'
        } else {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')
        };
        if !valid {
            return Err(BindingError::cell_surface(
                kind,
                format!("custom surface {label} is not an identifier"),
            ));
        }
    }
    Ok(())
}

fn style_attribute_index(attribute: &str) -> Option<usize> {
    match attribute {
        "bold" => Some(0),
        "dim" => Some(1),
        "inverse" => Some(2),
        "italic" => Some(3),
        "underline" => Some(4),
        _ => None,
    }
}

fn validate_color_reference(value: &str, label: &str) -> BindingResult<()> {
    if value.is_empty() || value.len() > MAX_CUSTOM_SURFACE_OWNER_LENGTH {
        return Err(BindingError::cell_surface(
            CellSurfaceErrorKind::InvalidStyle,
            format!("custom surface {label} is not a bounded color reference"),
        ));
    }
    let normalized = value.to_ascii_lowercase();
    if normalized == "default"
        || ANSI16_COLOR_NAMES.iter().any(|name| normalized == *name)
        || supported_color_literal(&normalized)
    {
        return Ok(());
    }
    if !looks_like_color_literal(&normalized) {
        return validate_identifier(value, label, CellSurfaceErrorKind::InvalidStyle);
    }
    Err(BindingError::cell_surface(
        CellSurfaceErrorKind::InvalidStyle,
        format!("custom surface {label} is not a supported color reference"),
    ))
}

fn supported_color_literal(value: &str) -> bool {
    let ansi16 = color_literal_payload(value, "ansi16");
    if ansi16.is_some_and(|payload| ANSI16_COLOR_NAMES.contains(&payload)) {
        return true;
    }
    let ansi256 = color_literal_payload(value, "ansi256");
    if ansi256.is_some_and(|payload| {
        payload.len() <= 3
            && !payload.is_empty()
            && payload.bytes().all(|byte| byte.is_ascii_digit())
            && payload.parse::<u16>().is_ok_and(|index| index <= 255)
    }) {
        return true;
    }
    let truecolor =
        color_literal_payload(value, "truecolor").or_else(|| color_literal_payload(value, "rgb"));
    if truecolor.is_some_and(|payload| {
        payload.len() == 6 && payload.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return true;
    }
    value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn color_literal_payload<'a>(value: &'a str, kind: &str) -> Option<&'a str> {
    COLOR_LITERAL_PREFIXES
        .iter()
        .find_map(|prefix| {
            prefix.strip_suffix(':').and_then(|prefix_kind| {
                if prefix_kind == kind && value.starts_with(prefix) {
                    Some(&value[prefix.len()..])
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            COLOR_LITERAL_PREFIXES.iter().find_map(|prefix| {
                let prefix_kind = prefix.strip_suffix('-')?;
                if prefix_kind == kind && value.starts_with(prefix) {
                    Some(&value[prefix.len()..])
                } else {
                    None
                }
            })
        })
}

fn looks_like_color_literal(value: &str) -> bool {
    value.starts_with('#') || COLOR_LITERAL_PREFIXES.iter().any(|prefix| value.starts_with(prefix))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BindingErrorKind;
    use sytui_engine::{CustomSurfaceRenderOutput, render_custom_surface};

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

    fn invalid(result: BindingResult<CustomSurfaceRenderInput>) -> BindingError {
        match result {
            Ok(_) => BindingError::internal("test expected custom surface input rejection"),
            Err(error) => error,
        }
    }

    #[test]
    fn preflight_rejects_contradictory_text_and_raw_units() {
        let mut input = request();
        input.cells.push(cell("x", vec![u16::from(b'y')]));

        let error = invalid(input.into_engine());
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.invalid_continuation");
        assert!(error.message().contains("raw UTF-16"));
    }

    #[test]
    fn preflight_accepts_canonical_malformed_utf16_and_preserves_identity() {
        let mut input = request();
        input.runs.push(run("�", vec![0xd800]));

        let result = input
            .into_engine()
            .map_err(|error| error.message().to_owned())
            .and_then(|input| render_custom_surface(input).map_err(|error| error.to_string()));
        assert!(result.is_ok());
        if let Ok(CustomSurfaceRenderOutput { runs, malformed_text_clusters, .. }) = result {
            assert_eq!(runs.first().map(|value| value.text.as_str()), Some("�"));
            assert_eq!(malformed_text_clusters, 1);
        }
    }

    #[test]
    fn preflight_rejects_oversized_raw_utf16_before_decoding() {
        let mut input = request();
        input.cells.push(cell("x", vec![0; MAX_CUSTOM_SURFACE_TEXT_UNITS.saturating_add(1)]));

        let error = invalid(input.into_engine());
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");
        assert!(error.message().contains("text units"));
    }

    #[test]
    fn preflight_rejects_oversized_colors_and_retained_metadata() {
        let mut color = request();
        color.cells.push(NativeCustomSurfaceCell {
            column: 0,
            row: 0,
            text: String::from("x"),
            text_utf16: vec![u16::from(b'x')],
            style: Some(NativeCustomSurfaceStyle {
                foreground: Some("x".repeat(MAX_CUSTOM_SURFACE_OWNER_LENGTH + 1)),
                background: None,
                attributes: Vec::new(),
            }),
            semantic_owner: None,
            hit_owner: None,
        });
        let error = invalid(color.into_engine());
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
        let owner = "a".repeat(MAX_CUSTOM_SURFACE_OWNER_LENGTH);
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
        let error = invalid(metadata.into_engine());
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");
        assert!(error.message().contains("metadata"));
    }

    #[test]
    fn preflight_rejects_aggregate_text_and_entry_bounds() {
        let mut text_units = request();
        text_units.limits.max_text_units = 1;
        text_units
            .cells
            .extend([cell("x", vec![u16::from(b'x')]), cell("x", vec![u16::from(b'x')])]);
        let error = invalid(text_units.into_engine());
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");

        let mut text_bytes = request();
        text_bytes.limits.max_text_bytes = 1;
        text_bytes
            .cells
            .extend([cell("x", vec![u16::from(b'x')]), cell("x", vec![u16::from(b'x')])]);
        let error = invalid(text_bytes.into_engine());
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");

        let mut entries = request();
        entries.limits.max_output_spans = 1;
        entries.cells.push(cell("x", vec![u16::from(b'x')]));
        entries.runs.push(run("x", vec![u16::from(b'x')]));
        let error = invalid(entries.into_engine());
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert_eq!(error.code(), "cell_surface.limit_exceeded");
    }

    #[test]
    fn preflight_rejects_unsupported_style_with_the_cell_surface_code() {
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

        let error = invalid(input.into_engine());
        assert_eq!(error.code(), "cell_surface.invalid_style");
        let napi_error: napi::Error = error.into();
        assert!(napi_error.reason.starts_with("cell_surface.invalid_style: "));
    }

    #[test]
    fn preflight_preserves_invalid_limit_code_for_zero_limits() {
        let mut input = request();
        input.limits.max_cells = 0;

        let error = invalid(input.into_engine());
        assert_eq!(error.code(), "cell_surface.invalid_limit");
        let napi_error: napi::Error = error.into();
        assert!(napi_error.reason.starts_with("cell_surface.invalid_limit: "));
    }

    #[test]
    fn preflight_accepts_supported_colors_and_metadata() {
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

        assert!(input.into_engine().is_ok());
    }
}
