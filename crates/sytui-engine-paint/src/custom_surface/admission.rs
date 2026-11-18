//! Admission of custom surface requests: sizes, text budgets and semantic content.

use super::{
    model::{
        CustomSurfaceError, CustomSurfaceLimits, CustomSurfaceRenderInput, CustomSurfaceStyle,
        MAX_CUSTOM_SURFACE_CELLS, MAX_CUSTOM_SURFACE_METADATA_BYTES,
        MAX_CUSTOM_SURFACE_OUTPUT_SPANS, MAX_CUSTOM_SURFACE_RUNS, MAX_CUSTOM_SURFACE_TEXT_BYTES,
        MAX_CUSTOM_SURFACE_TEXT_UNITS,
    },
    validation::{
        matches_canonical_utf16, validate_coordinate, validate_dimension, validate_limit,
        validate_metadata, validate_rect,
    },
};
use sytui_protocol::CellSurfaceErrorKind;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct CustomSurfaceUsage {
    pub(super) text_bytes: usize,
    pub(super) text_units: usize,
    pub(super) metadata_bytes: usize,
}
pub(super) fn validate_request(
    input: &CustomSurfaceRenderInput,
) -> Result<CustomSurfaceUsage, CustomSurfaceError> {
    validate_dimension(input.columns, "columns")?;
    validate_dimension(input.rows, "rows")?;
    validate_coordinate(input.origin.column, "origin column")?;
    validate_coordinate(input.origin.row, "origin row")?;
    validate_rect(input.clip, input.columns, input.rows)?;
    if input.limits.max_cells == 0
        || input.limits.max_output_spans == 0
        || input.limits.max_runs == 0
        || input.limits.max_text_bytes == 0
        || input.limits.max_text_units == 0
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidLimit,
            "custom surface limits must be non-zero",
        ));
    }
    validate_limit(input.limits.max_cells, MAX_CUSTOM_SURFACE_CELLS, "custom surface cell limit")?;
    validate_limit(input.limits.max_runs, MAX_CUSTOM_SURFACE_RUNS, "custom surface run limit")?;
    validate_limit(
        input.limits.max_output_spans,
        MAX_CUSTOM_SURFACE_OUTPUT_SPANS,
        "custom surface output span limit",
    )?;
    validate_limit(
        input.limits.max_text_bytes,
        MAX_CUSTOM_SURFACE_TEXT_BYTES,
        "custom surface text byte limit",
    )?;
    validate_limit(
        input.limits.max_text_units,
        MAX_CUSTOM_SURFACE_TEXT_UNITS,
        "custom surface text unit limit",
    )?;
    validate_semantic_content(input)
}

fn validate_semantic_content(
    input: &CustomSurfaceRenderInput,
) -> Result<CustomSurfaceUsage, CustomSurfaceError> {
    if input.cells.len() > input.limits.max_cells {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("cells {} > {}", input.cells.len(), input.limits.max_cells),
        ));
    }
    if input.runs.len() > input.limits.max_runs {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("runs {} > {}", input.runs.len(), input.limits.max_runs),
        ));
    }
    let semantic_entries = input.cells.len().checked_add(input.runs.len()).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "semantic entry count overflowed",
        )
    })?;
    if semantic_entries > input.limits.max_output_spans {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("semantic entries {} > {}", semantic_entries, input.limits.max_output_spans),
        ));
    }

    let mut text_units = input.profile.encode_utf16().count();
    let mut text_bytes = input.profile.len();
    let mut metadata_bytes = input.profile.len();
    if text_units > input.limits.max_text_units || text_bytes > input.limits.max_text_bytes {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "profile exceeds the native text limit",
        ));
    }
    if metadata_bytes > MAX_CUSTOM_SURFACE_METADATA_BYTES {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "profile exceeds the native metadata limit",
        ));
    }
    for cell in &input.cells {
        validate_coordinate(cell.column, "cell column")?;
        validate_coordinate(cell.row, "cell row")?;
        validate_text_budget(
            &cell.text,
            &cell.text_utf16,
            &mut text_units,
            &mut text_bytes,
            input.limits,
        )?;
        validate_metadata(
            cell.style.as_ref(),
            cell.semantic_owner.as_ref(),
            cell.hit_owner.as_ref(),
        )?;
        add_metadata_budget(
            &mut metadata_bytes,
            cell.style.as_ref(),
            cell.semantic_owner.as_ref(),
            cell.hit_owner.as_ref(),
        )?;
    }
    for run in &input.runs {
        validate_coordinate(run.column, "run column")?;
        validate_coordinate(run.row, "run row")?;
        validate_text_budget(
            &run.text,
            &run.text_utf16,
            &mut text_units,
            &mut text_bytes,
            input.limits,
        )?;
        validate_metadata(run.style.as_ref(), run.semantic_owner.as_ref(), run.hit_owner.as_ref())?;
        add_metadata_budget(
            &mut metadata_bytes,
            run.style.as_ref(),
            run.semantic_owner.as_ref(),
            run.hit_owner.as_ref(),
        )?;
    }
    Ok(CustomSurfaceUsage { text_bytes, text_units, metadata_bytes })
}

fn validate_text_budget(
    text: &str,
    raw_utf16: &[u16],
    text_units: &mut usize,
    text_bytes: &mut usize,
    limits: CustomSurfaceLimits,
) -> Result<(), CustomSurfaceError> {
    *text_units = text_units.checked_add(raw_utf16.len()).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "text unit budget overflowed",
        )
    })?;
    if *text_units > limits.max_text_units {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("text units {} > {}", *text_units, limits.max_text_units),
        ));
    }
    *text_bytes = text_bytes.checked_add(text.len()).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "text byte budget overflowed",
        )
    })?;
    if *text_bytes > limits.max_text_bytes {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            format!("text bytes {} > {}", *text_bytes, limits.max_text_bytes),
        ));
    }
    if !matches_canonical_utf16(text, raw_utf16) {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "semantic text does not match its raw UTF-16 encoding",
        ));
    }
    Ok(())
}

fn add_metadata_budget(
    total: &mut usize,
    style: Option<&CustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
) -> Result<(), CustomSurfaceError> {
    for owner in [semantic_owner, hit_owner].into_iter().flatten() {
        *total = checked_metadata_add(*total, owner.len())?;
    }
    if let Some(style) = style {
        for color in [style.foreground.as_ref(), style.background.as_ref()].into_iter().flatten() {
            *total = checked_metadata_add(*total, color.len())?;
        }
        for attribute in &style.attributes {
            *total = checked_metadata_add(*total, attribute.len())?;
        }
    }
    Ok(())
}

pub(super) fn checked_metadata_add(
    total: usize,
    amount: usize,
) -> Result<usize, CustomSurfaceError> {
    let total = total.checked_add(amount).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "metadata budget overflowed",
        )
    })?;
    if total > MAX_CUSTOM_SURFACE_METADATA_BYTES {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "metadata exceeds the native limit",
        ));
    }
    Ok(total)
}
