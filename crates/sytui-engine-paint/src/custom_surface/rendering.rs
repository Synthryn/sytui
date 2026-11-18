use std::collections::BTreeMap;

use super::{
    admission::{checked_metadata_add, validate_request},
    lifecycle::fingerprint_render_output,
    model::{
        CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceError, CustomSurfaceLimits,
        CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput, CustomSurfaceRenderOutput,
        CustomSurfaceRunInput, CustomSurfaceRunOutput, CustomSurfaceSpan, CustomSurfaceStyle,
        NATIVE_CUSTOM_SURFACE_PROVENANCE,
    },
    validation::{validate_coordinate, validate_metadata},
};
use crate::{UnicodeClusterKind, UnicodeProfile, unicode_profile};
use sytui_protocol::CellSurfaceErrorKind;

#[derive(Clone, Debug)]
struct NativeState {
    occupied: BTreeMap<i32, BTreeMap<i32, i32>>,
    output_spans: usize,
    text_bytes: usize,
    text_units: usize,
    retained_metadata_bytes: usize,
    malformed_text_clusters: usize,
    clipped: bool,
    spans: Vec<CustomSurfaceSpan>,
}

impl NativeState {
    fn new(profile: &str) -> Self {
        Self {
            occupied: BTreeMap::new(),
            output_spans: 0,
            text_bytes: 0,
            text_units: 0,
            retained_metadata_bytes: profile.len(),
            malformed_text_clusters: 0,
            clipped: false,
            spans: Vec::new(),
        }
    }

    fn add_text(
        &mut self,
        text: &str,
        limits: CustomSurfaceLimits,
    ) -> Result<(), CustomSurfaceError> {
        self.text_units =
            self.text_units.checked_add(text.encode_utf16().count()).ok_or_else(|| {
                CustomSurfaceError::structured(
                    CellSurfaceErrorKind::ArithmeticOverflow,
                    "text unit budget overflowed",
                )
            })?;
        if self.text_units > limits.max_text_units {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                format!("text units {} > {}", self.text_units, limits.max_text_units),
            ));
        }
        self.text_bytes = self.text_bytes.checked_add(text.len()).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "text byte budget overflowed",
            )
        })?;
        if self.text_bytes > limits.max_text_bytes {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                format!("text bytes {} > {}", self.text_bytes, limits.max_text_bytes),
            ));
        }
        Ok(())
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn reserve(&mut self, row: i32, column: i32, width: u32) -> Result<(), CustomSurfaceError> {
        let width = i32::try_from(width).map_err(|_| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidBounds,
                "visual width exceeds coordinate range",
            )
        })?;
        let end = column.checked_add(width).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "visual span coordinate overflowed",
            )
        })?;
        let intervals = self.occupied.entry(row).or_default();
        let overlaps_previous = intervals
            .range(..=column)
            .next_back()
            .is_some_and(|(_, occupied_end)| *occupied_end > column);
        let overlaps_next = intervals
            .range(column..)
            .next()
            .is_some_and(|(occupied_start, _)| *occupied_start < end);
        if overlaps_previous || overlaps_next {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidBounds,
                format!("overlapping visual span at {column},{row}"),
            ));
        }
        intervals.insert(column, end);
        Ok(())
    }

    fn push_span(
        &mut self,
        span: CustomSurfaceSpan,
        limits: CustomSurfaceLimits,
    ) -> Result<(), CustomSurfaceError> {
        self.output_spans = self.output_spans.checked_add(1).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "output span count overflowed",
            )
        })?;
        if self.output_spans > limits.max_output_spans {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                format!("output spans {} > {}", self.output_spans, limits.max_output_spans),
            ));
        }
        // Output text is a separate bounded representation. In particular,
        // a tab is one semantic unit but expands to several visual spaces.
        self.add_text(&span.text, limits)?;
        self.spans.push(span);
        Ok(())
    }

    fn add_retained_metadata(
        &mut self,
        style: Option<&CustomSurfaceStyle>,
        semantic_owner: Option<&String>,
        hit_owner: Option<&String>,
    ) -> Result<(), CustomSurfaceError> {
        for owner in [semantic_owner, hit_owner].into_iter().flatten() {
            self.retained_metadata_bytes =
                checked_metadata_add(self.retained_metadata_bytes, owner.len())?;
        }
        if let Some(style) = style {
            for color in
                [style.foreground.as_ref(), style.background.as_ref()].into_iter().flatten()
            {
                self.retained_metadata_bytes =
                    checked_metadata_add(self.retained_metadata_bytes, color.len())?;
            }
            for attribute in &style.attributes {
                self.retained_metadata_bytes =
                    checked_metadata_add(self.retained_metadata_bytes, attribute.len())?;
            }
        }
        Ok(())
    }
}
/// Measure, wrap and clip one custom surface in the native Unicode engine.
///
/// # Errors
///
/// Returns a [`CustomSurfaceError`] with a stable
/// [`CellSurfaceErrorKind`] when the request or semantic content violates a
/// native admission invariant.
pub fn render_custom_surface(
    input: CustomSurfaceRenderInput,
) -> Result<CustomSurfaceRenderOutput, CustomSurfaceError> {
    let usage = validate_request(&input)?;
    let profile = unicode_profile(&input.profile).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "unsupported Unicode profile",
        )
    })?;

    let mut state = NativeState::new(&input.profile);
    state.add_text(&input.profile, input.limits)?;
    let mut cells = Vec::new();
    let mut runs = Vec::new();
    for cell in &input.cells {
        render_cell(cell, &input, profile, &mut state, &mut cells)?;
    }
    for run in &input.runs {
        render_run(run, &input, profile, &mut state, &mut runs)?;
    }
    let spans = std::mem::take(&mut state.spans);
    let mut output = CustomSurfaceRenderOutput {
        cells,
        runs,
        clipped: state.clipped,
        malformed_text_clusters: state.malformed_text_clusters,
        frame_hash: 0,
        spans,
        profile: input.profile,
        columns: input.columns,
        rows: input.rows,
        clip: input.clip,
        origin: input.origin,
        provenance: NATIVE_CUSTOM_SURFACE_PROVENANCE,
        semantic_text_bytes: usage.text_bytes,
        semantic_text_units: usage.text_units,
        metadata_bytes: usage.metadata_bytes,
        native_malformed_text_clusters: state.malformed_text_clusters,
        native_clipped: state.clipped,
    };
    output.frame_hash = fingerprint_render_output(&output);
    Ok(output)
}
pub(super) fn absolute_coordinate(
    origin: CustomSurfacePoint,
    column: i32,
    row: i32,
) -> Result<(i32, i32), CustomSurfaceError> {
    let column = origin.column.checked_add(column).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "surface column overflowed",
        )
    })?;
    let row = origin.row.checked_add(row).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "surface row overflowed",
        )
    })?;
    validate_coordinate(column, "surface column")?;
    validate_coordinate(row, "surface row")?;
    Ok((column, row))
}

fn visible(clip: CustomSurfaceRect, column: i32, row: i32, width: u32) -> bool {
    let Some(end_column) = column.checked_add(i32::try_from(width).unwrap_or(i32::MAX)) else {
        return false;
    };
    let clip_end_column = clip.column.checked_add(i32::try_from(clip.width).unwrap_or(i32::MAX));
    let clip_end_row = clip.row.checked_add(i32::try_from(clip.height).unwrap_or(i32::MAX));
    row >= clip.row
        && clip_end_row.is_some_and(|end| row < end)
        && column >= clip.column
        && clip_end_column.is_some_and(|end| end_column <= end)
}
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn render_cell(
    cell: &CustomSurfaceCellInput,
    input: &CustomSurfaceRenderInput,
    profile: UnicodeProfile,
    state: &mut NativeState,
    output: &mut Vec<CustomSurfaceCellOutput>,
) -> Result<(), CustomSurfaceError> {
    validate_coordinate(cell.column, "cell column")?;
    validate_coordinate(cell.row, "cell row")?;
    validate_metadata(cell.style.as_ref(), cell.semantic_owner.as_ref(), cell.hit_owner.as_ref())?;
    let decoded = decode_surface_text(&cell.text, &cell.text_utf16)?;
    state.add_text(&decoded.text, input.limits)?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(decoded.malformed_count);
    let segmented = crate::try_segment_utf8(decoded.text.as_bytes(), profile).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "cell text exceeds native Unicode limits",
        )
    })?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(segmented.malformed_count());
    let cluster = segmented.clusters().first().ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "cell text must contain one grapheme",
        )
    })?;
    if segmented.clusters().len() != 1
        || cluster.kind == UnicodeClusterKind::HardBreak
        || cluster.width == 0
        || cluster.width > 2
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            "cell text must contain one bounded non-breaking grapheme",
        ));
    }
    let width = u32::try_from(cluster.width).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "cell width exceeds native range",
        )
    })?;
    let (column, row) = absolute_coordinate(input.origin, cell.column, cell.row)?;
    if !visible(input.clip, column, row, width) {
        state.clipped = true;
        return Ok(());
    }
    state.reserve(row, column, width)?;
    state.push_span(
        CustomSurfaceSpan { column, row, text: cluster.text.clone(), width },
        input.limits,
    )?;
    state.add_retained_metadata(
        cell.style.as_ref(),
        cell.semantic_owner.as_ref(),
        cell.hit_owner.as_ref(),
    )?;
    output.push(CustomSurfaceCellOutput {
        column,
        row,
        text: cluster.text.clone(),
        width,
        style: cell.style.clone(),
        semantic_owner: cell.semantic_owner.clone(),
        hit_owner: cell.hit_owner.clone(),
    });
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn render_run(
    run: &CustomSurfaceRunInput,
    input: &CustomSurfaceRenderInput,
    profile: UnicodeProfile,
    state: &mut NativeState,
    output: &mut Vec<CustomSurfaceRunOutput>,
) -> Result<(), CustomSurfaceError> {
    validate_coordinate(run.column, "run column")?;
    validate_coordinate(run.row, "run row")?;
    validate_metadata(run.style.as_ref(), run.semantic_owner.as_ref(), run.hit_owner.as_ref())?;
    let decoded = decode_surface_text(&run.text, &run.text_utf16)?;
    state.add_text(&decoded.text, input.limits)?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(decoded.malformed_count);
    let segmented = crate::try_segment_utf8(decoded.text.as_bytes(), profile).map_err(|_| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::LimitExceeded,
            "run text exceeds native Unicode limits",
        )
    })?;
    state.malformed_text_clusters =
        state.malformed_text_clusters.saturating_add(segmented.malformed_count());
    let (base_column, base_row) = absolute_coordinate(input.origin, run.column, run.row)?;
    let initial_column = usize::try_from(base_column.max(0)).unwrap_or(0);
    let mut column = base_column;
    let mut row = base_row;
    let wrap_column = wrap_start(base_column, input.columns);
    let mut current: Option<PendingRun> = None;
    for cluster in segmented.clusters() {
        if cluster.kind == UnicodeClusterKind::HardBreak {
            flush_run(&mut current, state, output, input.limits)?;
            row = row.saturating_add(1);
            column = wrap_column;
            let clip_end_row =
                input.clip.row.checked_add(i32::try_from(input.clip.height).unwrap_or(i32::MAX));
            if row < input.clip.row || clip_end_row.is_none_or(|end| row >= end) {
                state.clipped = true;
            }
            continue;
        }
        let width = cluster_width(cluster, column, profile, initial_column);
        if width == 0 {
            continue;
        }
        if run.wrap && (column < 0 || exceeds_columns(column, width, input.columns)) {
            flush_run(&mut current, state, output, input.limits)?;
            row = row.saturating_add(1);
            column = wrap_column;
        }
        let width = u32::try_from(width).map_err(|_| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidBounds,
                "run width exceeds native range",
            )
        })?;
        if visible(input.clip, column, row, width) {
            state.reserve(row, column, width)?;
            let adjacent = current.as_ref().is_some_and(|pending| {
                pending.row == row
                    && pending
                        .column
                        .saturating_add(i32::try_from(pending.width).unwrap_or(i32::MAX))
                        == column
            });
            if adjacent {
                if let Some(pending) = current.as_mut() {
                    pending.text.push_str(&cluster_text(cluster, width, column, profile));
                    pending.width = pending.width.saturating_add(width);
                }
            } else {
                flush_run(&mut current, state, output, input.limits)?;
                state.add_retained_metadata(
                    run.style.as_ref(),
                    run.semantic_owner.as_ref(),
                    run.hit_owner.as_ref(),
                )?;
                current = Some(PendingRun {
                    column,
                    row,
                    text: cluster_text(cluster, width, column, profile),
                    width,
                    style: run.style.clone(),
                    semantic_owner: run.semantic_owner.clone(),
                    hit_owner: run.hit_owner.clone(),
                });
            }
        } else {
            flush_run(&mut current, state, output, input.limits)?;
            state.clipped = true;
        }
        column = column.saturating_add(i32::try_from(width).unwrap_or(i32::MAX));
    }
    flush_run(&mut current, state, output, input.limits)
}
struct DecodedSurfaceText {
    text: String,
    malformed_count: usize,
}

fn decode_surface_text(
    fallback: &str,
    utf16: &[u16],
) -> Result<DecodedSurfaceText, CustomSurfaceError> {
    if !super::validation::matches_canonical_utf16(fallback, utf16) {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidContinuation,
            "semantic text does not match its raw UTF-16 encoding",
        ));
    }
    let mut text = String::new();
    let mut malformed_count: usize = 0;
    let mut index = 0;
    while let Some(&unit) = utf16.get(index) {
        if (0xd800..=0xdbff).contains(&unit) {
            if let Some(&low) = utf16.get(index + 1) {
                if (0xdc00..=0xdfff).contains(&low) {
                    let code_point =
                        0x1_0000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(low) - 0xdc00);
                    let character = char::from_u32(code_point).ok_or_else(|| {
                        CustomSurfaceError::structured(
                            CellSurfaceErrorKind::InvalidContinuation,
                            "UTF-16 surrogate pair is outside the Unicode scalar range",
                        )
                    })?;
                    text.push(character);
                    index += 2;
                    continue;
                }
            }
            text.push('\u{fffd}');
            malformed_count = malformed_count.saturating_add(1);
            index += 1;
            continue;
        }
        if (0xdc00..=0xdfff).contains(&unit) {
            text.push('\u{fffd}');
            malformed_count = malformed_count.saturating_add(1);
            index += 1;
            continue;
        }
        let character = char::from_u32(u32::from(unit)).ok_or_else(|| {
            CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidContinuation,
                "UTF-16 unit is outside the Unicode range",
            )
        })?;
        text.push(character);
        index += 1;
    }
    Ok(DecodedSurfaceText { text, malformed_count })
}
#[derive(Clone, Debug)]
struct PendingRun {
    column: i32,
    row: i32,
    text: String,
    width: u32,
    style: Option<CustomSurfaceStyle>,
    semantic_owner: Option<String>,
    hit_owner: Option<String>,
}

fn flush_run(
    current: &mut Option<PendingRun>,
    state: &mut NativeState,
    output: &mut Vec<CustomSurfaceRunOutput>,
    limits: CustomSurfaceLimits,
) -> Result<(), CustomSurfaceError> {
    let Some(pending) = current.take() else {
        return Ok(());
    };
    state.push_span(
        CustomSurfaceSpan {
            column: pending.column,
            row: pending.row,
            text: pending.text.clone(),
            width: pending.width,
        },
        limits,
    )?;
    output.push(CustomSurfaceRunOutput {
        column: pending.column,
        row: pending.row,
        text: pending.text,
        width: pending.width,
        style: pending.style,
        semantic_owner: pending.semantic_owner,
        hit_owner: pending.hit_owner,
    });
    Ok(())
}
fn cluster_width(
    cluster: &crate::UnicodeCluster,
    column: i32,
    profile: UnicodeProfile,
    initial_column: usize,
) -> usize {
    if cluster.kind == UnicodeClusterKind::Tab {
        let current = usize::try_from(column.max(0)).unwrap_or(initial_column);
        let tab_size = profile.tab_size.max(1);
        tab_size - (current % tab_size)
    } else {
        cluster.width
    }
}

fn cluster_text(
    cluster: &crate::UnicodeCluster,
    width: u32,
    _column: i32,
    _profile: UnicodeProfile,
) -> String {
    if cluster.kind == UnicodeClusterKind::Tab {
        " ".repeat(usize::try_from(width).unwrap_or(0))
    } else {
        cluster.text.clone()
    }
}

fn wrap_start(base_column: i32, columns: u32) -> i32 {
    let columns = i32::try_from(columns).unwrap_or(i32::MAX);
    if base_column >= 0 && base_column < columns { base_column } else { 0 }
}

fn exceeds_columns(column: i32, width: usize, columns: u32) -> bool {
    let Some(end) = column.checked_add(i32::try_from(width).unwrap_or(i32::MAX)) else {
        return true;
    };
    end > i32::try_from(columns).unwrap_or(i32::MAX)
}
