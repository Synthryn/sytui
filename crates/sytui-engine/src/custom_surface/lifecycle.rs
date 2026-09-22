use super::model::{
    CustomSurfaceError, CustomSurfaceRect, CustomSurfaceRenderOutput, CustomSurfaceStyle,
    MAX_CUSTOM_SURFACE_METADATA_BYTES, MAX_CUSTOM_SURFACE_TEXT_BYTES,
    MAX_CUSTOM_SURFACE_TEXT_UNITS, NATIVE_CUSTOM_SURFACE_PROVENANCE,
};
use sytui_protocol::CellSurfaceErrorKind;

/// Validate native provenance and private aggregate evidence before a cell
/// surface is retained by another engine subsystem.
pub(crate) fn validate_render_output(
    output: &CustomSurfaceRenderOutput,
) -> Result<(), CustomSurfaceError> {
    if output.provenance != NATIVE_CUSTOM_SURFACE_PROVENANCE {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "custom cell output lacks native provenance",
        ));
    }
    if output.native_malformed_text_clusters != output.malformed_text_clusters
        || output.native_clipped != output.clipped
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "custom cell output aggregate evidence is stale",
        ));
    }
    if output.semantic_text_bytes > MAX_CUSTOM_SURFACE_TEXT_BYTES
        || output.semantic_text_units > MAX_CUSTOM_SURFACE_TEXT_UNITS
        || output.metadata_bytes > MAX_CUSTOM_SURFACE_METADATA_BYTES
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "custom cell output private aggregate exceeds the native limit",
        ));
    }
    if output.native_malformed_text_clusters > output.semantic_text_units {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "custom cell malformed text count exceeds its UTF-16 aggregate",
        ));
    }
    Ok(())
}
pub(crate) fn fingerprint_render_output(output: &CustomSurfaceRenderOutput) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    fingerprint_u64(&mut hash, u64::from(output.columns));
    fingerprint_u64(&mut hash, u64::from(output.rows));
    fingerprint_bytes(&mut hash, output.profile.as_bytes());
    fingerprint_rect(&mut hash, output.clip);
    fingerprint_u64(&mut hash, u64::from_ne_bytes(i64::from(output.origin.column).to_ne_bytes()));
    fingerprint_u64(&mut hash, u64::from_ne_bytes(i64::from(output.origin.row).to_ne_bytes()));
    fingerprint_u64(&mut hash, u64::from(output.clipped));
    fingerprint_u64(&mut hash, u64::try_from(output.malformed_text_clusters).unwrap_or(u64::MAX));
    fingerprint_u64(&mut hash, u64::try_from(output.semantic_text_bytes).unwrap_or(u64::MAX));
    fingerprint_u64(&mut hash, u64::try_from(output.semantic_text_units).unwrap_or(u64::MAX));
    fingerprint_u64(&mut hash, u64::try_from(output.metadata_bytes).unwrap_or(u64::MAX));
    fingerprint_u64(
        &mut hash,
        u64::try_from(output.native_malformed_text_clusters).unwrap_or(u64::MAX),
    );
    fingerprint_u64(&mut hash, u64::from(output.native_clipped));
    fingerprint_u64(&mut hash, u64::try_from(output.cells.len()).unwrap_or(u64::MAX));
    for cell in &output.cells {
        fingerprint_cell(
            &mut hash,
            cell.column,
            cell.row,
            &cell.text,
            cell.width,
            cell.style.as_ref(),
            [cell.semantic_owner.as_deref(), cell.hit_owner.as_deref()],
        );
    }
    fingerprint_u64(&mut hash, u64::try_from(output.runs.len()).unwrap_or(u64::MAX));
    for run in &output.runs {
        fingerprint_cell(
            &mut hash,
            run.column,
            run.row,
            &run.text,
            run.width,
            run.style.as_ref(),
            [run.semantic_owner.as_deref(), run.hit_owner.as_deref()],
        );
    }
    fingerprint_u64(&mut hash, u64::try_from(output.spans.len()).unwrap_or(u64::MAX));
    for span in &output.spans {
        fingerprint_u64(&mut hash, u64::from_le_bytes(i64::from(span.row).to_le_bytes()));
        fingerprint_u64(&mut hash, u64::from_le_bytes(i64::from(span.column).to_le_bytes()));
        fingerprint_u64(&mut hash, u64::from(span.width));
        fingerprint_bytes(&mut hash, span.text.as_bytes());
    }
    if hash == 0 { 1 } else { hash }
}

fn fingerprint_rect(hash: &mut u64, rect: CustomSurfaceRect) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(rect.column).to_ne_bytes()));
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(rect.row).to_ne_bytes()));
    fingerprint_u64(hash, u64::from(rect.width));
    fingerprint_u64(hash, u64::from(rect.height));
}

fn fingerprint_cell(
    hash: &mut u64,
    column: i32,
    row: i32,
    text: &str,
    width: u32,
    style: Option<&CustomSurfaceStyle>,
    owners: [Option<&str>; 2],
) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(column).to_ne_bytes()));
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(row).to_ne_bytes()));
    fingerprint_u64(hash, u64::from(width));
    fingerprint_bytes(hash, text.as_bytes());
    fingerprint_style(hash, style);
    fingerprint_option_text(hash, owners[0]);
    fingerprint_option_text(hash, owners[1]);
}

fn fingerprint_style(hash: &mut u64, style: Option<&CustomSurfaceStyle>) {
    let Some(style) = style else {
        fingerprint_u64(hash, 0);
        return;
    };
    fingerprint_u64(hash, 1);
    fingerprint_option_text(hash, style.foreground.as_deref());
    fingerprint_option_text(hash, style.background.as_deref());
    fingerprint_u64(hash, u64::try_from(style.attributes.len()).unwrap_or(u64::MAX));
    for attribute in &style.attributes {
        fingerprint_bytes(hash, attribute.as_bytes());
    }
}

fn fingerprint_option_text(hash: &mut u64, value: Option<&str>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_bytes(hash, value.as_bytes());
        }
        None => fingerprint_u64(hash, 0),
    }
}

fn fingerprint_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn fingerprint_bytes(hash: &mut u64, bytes: &[u8]) {
    fingerprint_u64(hash, u64::try_from(bytes.len()).unwrap_or(u64::MAX));
    for byte in bytes {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}
