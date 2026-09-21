use super::chain::CrossPlaneClipChain;
use super::damage::CrossPlaneDamage;
use super::geometry::{
    damage_from_visible, edges_interaction, edges_layout, edges_paint, intersect_edges,
    intersect_paint, layout_from_edges, source_to_paint,
};
use super::{
    CrossPlaneClipError, CrossPlaneClipResult, CrossPlaneClipVisibility,
    CrossPlaneLogicalVisibility, InteractionRect, LayoutRect, PaintClipChain, PaintRect,
};

/// Resolve one `PaintIR` chain and source bounds.
///
/// This free-function spelling keeps the canonical pass convenient for
/// lowerers that do not need to retain a chain wrapper.
///
/// # Errors
///
/// Returns an error when the chain contains unsupported geometry or `source`
/// is outside the bounded `PaintIR` coordinate domain.
pub fn resolve_cross_plane_clip(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
    CrossPlaneClipChain::from_chain(chain)?.resolve(source)
}

/// Resolve one `PaintIR` chain and retain an exact rounded mask when needed.
///
/// # Errors
///
/// Returns an error when chain geometry, transform support, source geometry, or
/// bounded mask allocation is invalid.
pub fn resolve_cross_plane_clip_with_mask(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
    CrossPlaneClipChain::from_chain(chain)?.resolve_with_mask(source)
}

/// Alias for [`resolve_cross_plane_clip_with_mask`].
///
/// # Errors
///
/// Returns an error when chain geometry, transform support, source geometry, or
/// bounded mask allocation is invalid.
pub fn resolve_clip_chain_with_mask(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
    resolve_cross_plane_clip_with_mask(chain, source)
}

/// Alias for [`resolve_cross_plane_clip`].
///
/// # Errors
///
/// Returns an error when the chain contains unsupported geometry or `source`
/// is outside the bounded `PaintIR` coordinate domain.
pub fn resolve_clip_chain(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
    resolve_cross_plane_clip(chain, source)
}

/// Compute the repaint/clear union for old and new visible bounds.
///
/// Equal bounds return `None`, while a removed or narrowed visible rectangle
/// retains the complete old bounds so no stale pixels survive.
///
/// # Errors
///
/// Returns an error when a non-empty bound is malformed or the union cannot be
/// represented in the bounded `PaintIR` coordinate domain.
pub fn damage_bounds(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    Ok(damage_regions(previous, current)?.bounds())
}

/// Compute bounded old/new regions for a visibility replacement.
///
/// The returned region set contains at most the previous and current visible
/// rectangles. Keeping them separate avoids turning a far move into one huge
/// repaint rectangle; [`CrossPlaneDamage::bounds`] remains available as a
/// conservative union for callers that explicitly need it.
///
/// # Errors
///
/// Returns an error when a non-empty bound is malformed or the union cannot be
/// represented in the bounded `PaintIR` coordinate domain.
pub fn damage_regions(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
    for rect in [previous, current].into_iter().flatten() {
        if rect.width == 0 || rect.height == 0 {
            return Err(CrossPlaneClipError::geometry(
                "cross-plane damage rectangle must be non-empty",
            ));
        }
        rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    }
    let bounds = damage_from_visible(previous, current)?;
    Ok(CrossPlaneDamage::new(previous, current, bounds))
}

/// Alias for [`damage_bounds`].
///
/// # Errors
///
/// Returns an error when a non-empty bound is malformed or the union cannot be
/// represented in the bounded `PaintIR` coordinate domain.
pub fn cross_plane_damage(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    damage_bounds(previous, current)
}

pub(crate) fn intersect_paint_rects(
    left: PaintRect,
    right: PaintRect,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    intersect_paint(left, Some(right))
}

pub(crate) fn resolve_rect_visibility_with_metadata(
    source: PaintRect,
    clip: Option<PaintRect>,
    empty_clip: bool,
    shape_hash: u64,
    requires_mask: bool,
) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
    let source_is_empty = source.width == 0 || source.height == 0;
    if !source_is_empty {
        source.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    }
    let visible = if source_is_empty || empty_clip {
        None
    } else {
        match clip {
            Some(clip) => intersect_paint(source, Some(clip))?,
            None => Some(source),
        }
    };
    Ok(CrossPlaneClipResult {
        source,
        clip,
        visible,
        unbounded: clip.is_none() && !empty_clip,
        shape_hash,
        shape_generation: 0,
        requires_mask,
    })
}

pub(crate) fn resolve_logical_visibility(
    source: LayoutRect,
    clip: Option<LayoutRect>,
    empty_clip: bool,
) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
    resolve_logical_visibility_with_metadata(source, clip, empty_clip, 0, false)
}

pub(crate) fn resolve_logical_visibility_with_metadata(
    source: LayoutRect,
    clip: Option<LayoutRect>,
    empty_clip: bool,
    shape_hash: u64,
    requires_mask: bool,
) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
    let source = source_to_paint(source)?;
    let clip = clip.map(source_to_paint).transpose()?;
    resolve_rect_visibility_with_metadata(source, clip, empty_clip, shape_hash, requires_mask)
        .map(CrossPlaneClipResult::logical_visibility)
}

pub(crate) fn intersect_layout_rects(left: LayoutRect, right: LayoutRect) -> Option<LayoutRect> {
    intersect_edges(edges_layout(left)?, edges_layout(right)?).and_then(layout_from_edges)
}

pub(crate) fn intersect_interaction_rects(
    left: InteractionRect,
    right: InteractionRect,
) -> crate::EngineResult<InteractionRect> {
    let left_edges = edges_interaction(left)?;
    let right_edges = edges_interaction(right)?;
    let Some(left_edges) = left_edges else {
        return Ok(InteractionRect::new(
            left.column.max(right.column),
            left.row.max(right.row),
            0,
            0,
        ));
    };
    let Some(right_edges) = right_edges else {
        return Ok(InteractionRect::new(
            left.column.max(right.column),
            left.row.max(right.row),
            0,
            0,
        ));
    };
    let Some((column, row, right_column, bottom_row)) = intersect_edges(left_edges, right_edges)
    else {
        return Ok(InteractionRect::new(
            left.column.max(right.column),
            left.row.max(right.row),
            0,
            0,
        ));
    };
    Ok(InteractionRect::new(
        column,
        row,
        u32::try_from(right_column - column).unwrap_or(u32::MAX),
        u32::try_from(bottom_row - row).unwrap_or(u32::MAX),
    ))
}

pub(crate) fn cell_span_fits(
    visible: Option<PaintRect>,
    row: usize,
    column: usize,
    width: usize,
    origin: (i32, i32),
) -> bool {
    let Some(visible) = visible else { return false };
    if width == 0 {
        return false;
    }
    let Ok(column) = i64::try_from(column) else { return false };
    let Ok(row) = i64::try_from(row) else { return false };
    let Ok(width) = i64::try_from(width) else { return false };
    let Some(column) = column.checked_add(i64::from(origin.0)) else { return false };
    let Some(row) = row.checked_add(i64::from(origin.1)) else { return false };
    let Some(right) = column.checked_add(width) else { return false };
    let Some(bottom) = row.checked_add(1) else { return false };
    let Some((left, top, clip_right, clip_bottom)) = edges_paint(visible) else { return false };
    column >= left && right <= clip_right && row >= top && bottom <= clip_bottom
}
