//! Resident-memory accounting for the text frames of overlays.

use super::{
    FramePipelineError, MAX_OVERLAY_PAINT_MEMORY_BYTES, OVERLAY_ALLOCATION_OVERHEAD_BYTES,
    OVERLAY_MAP_ENTRY_OVERHEAD_BYTES, OverlayPaintKey, OverlayPaintPlan,
};
use crate::{EngineError, LayoutResult, PaintSurface, TextCell, TextFrame, UnicodeProfile};

pub(super) fn overlay_metadata_bytes(
    layout: &LayoutResult,
    unique_frames: usize,
) -> Result<usize, FramePipelineError> {
    let map_entry_bytes = size_of::<OverlayPaintKey>()
        .saturating_mul(2)
        .saturating_add(size_of::<OverlayPaintPlan>())
        .saturating_add(size_of::<TextFrame>())
        .saturating_add(OVERLAY_MAP_ENTRY_OVERHEAD_BYTES.saturating_mul(2));
    let map_bytes = unique_frames.checked_mul(map_entry_bytes).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint resident-byte accounting overflowed",
        ))
    })?;
    let arc_bytes =
        unique_frames.checked_mul(OVERLAY_ALLOCATION_OVERHEAD_BYTES).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    let surface_bytes =
        layout.placements.len().checked_mul(size_of::<PaintSurface>()).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    map_bytes.checked_add(arc_bytes).and_then(|bytes| bytes.checked_add(surface_bytes)).ok_or_else(
        || {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        },
    )
}
pub(super) fn estimate_overlay_frame_bytes(
    source_bytes: usize,
    width: usize,
    rows: usize,
    profile: UnicodeProfile,
) -> Result<usize, FramePipelineError> {
    let cells = width.checked_mul(rows).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint resident-byte accounting overflowed",
        ))
    })?;
    let span_count = cells.min(source_bytes);
    let span_capacity = if span_count == 0 { 0 } else { span_count.saturating_mul(2).max(4) };
    let span_text_bytes = source_bytes.checked_mul(profile.tab_size.max(1)).ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input(
            "overlay paint resident-byte accounting overflowed",
        ))
    })?;
    let string_allocations = span_count
        .checked_mul(OVERLAY_ALLOCATION_OVERHEAD_BYTES.saturating_mul(2))
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    let grid_bytes = size_of::<crate::CellGrid>()
        .checked_add(cells.checked_mul(size_of::<TextCell>()).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?)
        .and_then(|bytes| bytes.checked_add(span_text_bytes))
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })?;
    size_of::<TextFrame>()
        .checked_add(size_of::<crate::CellSpan>())
        .and_then(|bytes| {
            bytes.checked_add(span_capacity.checked_mul(size_of::<crate::CellSpan>())?)
        })
        .and_then(|bytes| bytes.checked_add(span_text_bytes))
        .and_then(|bytes| bytes.checked_add(grid_bytes))
        .and_then(|bytes| bytes.checked_add(string_allocations))
        .and_then(|bytes| bytes.checked_add(OVERLAY_ALLOCATION_OVERHEAD_BYTES.saturating_mul(2)))
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "overlay paint resident-byte accounting overflowed",
            ))
        })
}

pub(super) fn overlay_memory_limit_error(actual: usize) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(format!(
        "overlay paint resident bytes {actual} exceed maximum {MAX_OVERLAY_PAINT_MEMORY_BYTES}"
    )))
}
