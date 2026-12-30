use sytui_protocol::HostHandle;

use super::{HitRegion, HitTestResult, PointerEvents};
use crate::{EngineError, EngineResult, InteractionRect};

pub(super) fn region_allowed(active_modal_scope: Option<HostHandle>, region: &HitRegion) -> bool {
    if !region.visible || region.disabled || region.pointer_events == PointerEvents::None {
        return false;
    }
    match (active_modal_scope, region.modal_scope) {
        (None, None) => !region.modal_backdrop,
        (None, Some(_)) => false,
        (Some(active), Some(scope)) => active == scope,
        (Some(_), None) => region.modal_backdrop,
    }
}

pub(super) fn has_area(rect: InteractionRect) -> bool {
    rect.width > 0 && rect.height > 0
}

/// Squared distance from a cell to a rectangle, with a row counted as two columns.
pub(super) fn distance_to(rect: InteractionRect, column: i64, row: i64) -> i64 {
    let gap = |start: i64, extent: u32, at: i64| {
        (start - at).max(at - (start + i64::from(extent) - 1)).max(0)
    };
    let dx = gap(rect.column, rect.width, column);
    let dy = 2 * gap(rect.row, rect.height, row);
    dx.saturating_mul(dx).saturating_add(dy.saturating_mul(dy))
}

/// How far, in 256ths of a cell, a pointer inside its cell still is from the side facing `rect`.
///
/// Settles equal cell distances. A pointer known only to the cell counts as its middle, so
/// every side is equally far and paint order decides.
pub(super) fn approach(
    rect: InteractionRect,
    column: i64,
    row: i64,
    offset_column: u8,
    offset_row: u8,
) -> i64 {
    let side = |start: i64, extent: u32, at: i64, offset: u8| {
        let offset = if offset == 0 { 128 } else { i64::from(offset) };
        if at < start {
            256 - offset
        } else if at >= start + i64::from(extent) {
            offset
        } else {
            0
        }
    };
    side(rect.column, rect.width, column, offset_column).max(side(
        rect.row,
        rect.height,
        row,
        offset_row,
    ))
}

pub(super) fn keep_nearest(
    best: &mut Option<((i64, i64), HitTestResult)>,
    distance: (i64, i64),
    candidate: &HitTestResult,
) {
    let better = best.as_ref().is_none_or(|(held, hit)| {
        distance < *held || (distance == *held && is_higher(candidate, hit))
    });
    if better {
        *best = Some((distance, candidate.clone()));
    }
}

pub(super) fn with_slop(
    visible: Option<HitTestResult>,
    slop: Option<HitTestResult>,
) -> Option<HitTestResult> {
    match (visible, slop) {
        (Some(visible), Some(slop))
            if !(is_higher(&slop, &visible) && covers(visible.visible_rect, slop.visible_rect)) =>
        {
            Some(visible)
        }
        (_, Some(slop)) => Some(slop),
        (visible, None) => visible,
    }
}

fn covers(outer: InteractionRect, inner: InteractionRect) -> bool {
    let (Ok(outer_right), Ok(outer_bottom), Ok(inner_right), Ok(inner_bottom)) =
        (outer.right(), outer.bottom(), inner.right(), inner.bottom())
    else {
        return false;
    };
    outer.column <= inner.column
        && outer.row <= inner.row
        && outer_right >= inner_right
        && outer_bottom >= inner_bottom
}

pub(super) fn has_queryable_area(rect: InteractionRect) -> bool {
    rect.width > 0
        && rect.height > 0
        && rect.right().is_ok_and(|right| right > 0)
        && rect.bottom().is_ok_and(|bottom| bottom > 0)
}

pub(super) fn visible_rect(region: &HitRegion) -> EngineResult<InteractionRect> {
    let translated = if let Some(offset) = region.scroll_offset {
        InteractionRect::new(
            region.rect.column.checked_sub(offset.column).ok_or_else(|| {
                EngineError::invalid_input("hit rectangle horizontal scroll overflows")
            })?,
            region.rect.row.checked_sub(offset.row).ok_or_else(|| {
                EngineError::invalid_input("hit rectangle vertical scroll overflows")
            })?,
            region.rect.width,
            region.rect.height,
        )
    } else {
        region.rect
    };
    let clipped = match region.clip_rect {
        Some(clip) => crate::intersect_interaction_rects(translated, clip)?,
        None => translated,
    };
    match region.owner_span {
        Some(owner_span) => crate::intersect_interaction_rects(clipped, owner_span),
        None => Ok(clipped),
    }
}

/// [`visible_rect`], or the cells a box touches of which less than any cell of its own is shown,
/// such as the last pixels of a row scrolled out of its container.
pub(super) fn shown_rect(region: &HitRegion) -> EngineResult<InteractionRect> {
    let visible = visible_rect(region)?;
    match (region.exact, region.clip_rect) {
        (Some(_), Some(touched)) if !has_area(visible) => match region.owner_span {
            Some(owner_span) => crate::intersect_interaction_rects(touched, owner_span),
            None => Ok(touched),
        },
        _ => Ok(visible),
    }
}

pub(super) fn contains(rect: InteractionRect, column: i64, row: i64) -> bool {
    let Ok(right) = rect.right() else {
        return false;
    };
    let Ok(bottom) = rect.bottom() else {
        return false;
    };
    column >= rect.column && column < right && row >= rect.row && row < bottom
}

/// Whether a point in the rectangle of `region` is on one of its parts, when it has any.
pub(super) fn in_parts(region: &HitRegion, column: i64, row: i64) -> bool {
    let Some(parts) = &region.parts else {
        return true;
    };
    let scrolled = region.scroll_offset.map_or((0, 0), |offset| (offset.column, offset.row));
    let left = region.rect.column.saturating_sub(scrolled.0);
    let top = region.rect.row.saturating_sub(scrolled.1);
    parts.iter().any(|part| contains(*part, column - left, row - top))
}

pub(super) fn is_higher(candidate: &HitTestResult, current: &HitTestResult) -> bool {
    let layer = candidate.layer.rank().cmp(&current.layer.rank());
    if layer != std::cmp::Ordering::Equal {
        return layer == std::cmp::Ordering::Greater;
    }
    let paint_order = candidate.paint_order.cmp(&current.paint_order);
    if paint_order != std::cmp::Ordering::Equal {
        return paint_order == std::cmp::Ordering::Greater;
    }
    let target = candidate.target.node().cmp(&current.target.node());
    if target != std::cmp::Ordering::Equal {
        return target == std::cmp::Ordering::Greater;
    }
    let generation = candidate.target.generation().cmp(&current.target.generation());
    if generation != std::cmp::Ordering::Equal {
        return generation == std::cmp::Ordering::Greater;
    }
    candidate.owner.node() > current.owner.node()
}
