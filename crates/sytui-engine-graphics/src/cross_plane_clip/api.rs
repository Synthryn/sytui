use super::damage::CrossPlaneDamage;
use super::geometry::{
    damage_from_visible, edges_interaction, edges_layout, edges_paint, intersect_edges,
    layout_from_edges,
};
use super::{CrossPlaneClipError, InteractionRect, LayoutRect, PaintRect};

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
/// The two rectangles stay separate so a far move does not become one huge
/// repaint; [`CrossPlaneDamage::bounds`] is their union.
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

/// Return the intersection of two layout rectangles, or `None` when they do not overlap.
pub fn intersect_layout_rects(left: LayoutRect, right: LayoutRect) -> Option<LayoutRect> {
    intersect_edges(edges_layout(left)?, edges_layout(right)?).and_then(layout_from_edges)
}

/// Return the intersection of two hit rectangles; a disjoint pair gives a zero-sized one.
///
/// # Errors
///
/// Returns an error when a rectangle edge overflows.
pub fn intersect_interaction_rects(
    left: InteractionRect,
    right: InteractionRect,
) -> crate::EngineResult<InteractionRect> {
    let empty =
        || InteractionRect::new(left.column.max(right.column), left.row.max(right.row), 0, 0);
    let (Some(left_edges), Some(right_edges)) =
        (edges_interaction(left)?, edges_interaction(right)?)
    else {
        return Ok(empty());
    };
    let Some((column, row, right_column, bottom_row)) = intersect_edges(left_edges, right_edges)
    else {
        return Ok(empty());
    };
    Ok(InteractionRect::new(
        column,
        row,
        u32::try_from(right_column - column).unwrap_or(u32::MAX),
        u32::try_from(bottom_row - row).unwrap_or(u32::MAX),
    ))
}

/// Return whether a cell span lies fully inside the visible rectangle after offsetting by `origin`.
#[must_use]
pub fn cell_span_fits(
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
