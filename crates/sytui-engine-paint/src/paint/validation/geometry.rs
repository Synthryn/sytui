use super::{
    MAX_PAINT_TRANSFORM_COMPONENT, PaintError, PaintPoint, PaintRect, PaintTransform, rect_edges,
    rect_from_edges, validate_coordinate,
};

pub(super) fn intersect_bounds(
    left: Option<PaintRect>,
    right: Option<PaintRect>,
    dimension: u32,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    match (left, right) {
        (None, _) | (_, None) => Ok(None),
        (Some(left), Some(right)) => {
            let (left_x, left_y, left_right, left_bottom) = rect_edges(left);
            let (right_x, right_y, right_right, right_bottom) = rect_edges(right);
            let x = left_x.max(right_x);
            let y = left_y.max(right_y);
            let right = left_right.min(right_right);
            let bottom = left_bottom.min(right_bottom);
            if right <= x || bottom <= y {
                return Ok(None);
            }
            rect_from_edges(x, y, right, bottom, dimension, label).map(Some)
        }
    }
}

pub(super) fn shadow_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
    dimension: u32,
) -> Result<PaintRect, PaintError> {
    let expansion = i64::from(blur_radius)
        .checked_add(i64::from(spread))
        .ok_or_else(|| PaintError::overflow("shadow expansion overflowed"))?;
    let (left, top, right, bottom) = rect_edges(bounds);
    let left = left
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_sub(expansion))
        .ok_or_else(|| PaintError::overflow("shadow horizontal bounds overflowed"))?;
    let top = top
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_sub(expansion))
        .ok_or_else(|| PaintError::overflow("shadow vertical bounds overflowed"))?;
    let right = right
        .checked_add(i64::from(offset.x))
        .and_then(|value| value.checked_add(expansion))
        .ok_or_else(|| PaintError::overflow("shadow horizontal bounds overflowed"))?;
    let bottom = bottom
        .checked_add(i64::from(offset.y))
        .and_then(|value| value.checked_add(expansion))
        .ok_or_else(|| PaintError::overflow("shadow vertical bounds overflowed"))?;
    rect_from_edges(left, top, right, bottom, dimension, "shadow output")
}

pub(in super::super) fn validate_transform(
    transform: PaintTransform,
    dimension: u32,
) -> Result<(), PaintError> {
    for (value, label) in [
        (transform.m11, "m11"),
        (transform.m12, "m12"),
        (transform.m21, "m21"),
        (transform.m22, "m22"),
    ] {
        if value.unsigned_abs() > MAX_PAINT_TRANSFORM_COMPONENT as u32 {
            return Err(PaintError::geometry(format!(
                "paint transform {label} exceeds coefficient bound"
            )));
        }
    }
    validate_coordinate(transform.tx, dimension, "paint transform tx")?;
    validate_coordinate(transform.ty, dimension, "paint transform ty")?;
    Ok(())
}

pub(super) fn transform_rect(
    bounds: PaintRect,
    transform: PaintTransform,
    dimension: u32,
    label: &str,
) -> Result<PaintRect, PaintError> {
    let (min_x, min_y, max_x, max_y) = transform_rect_edges(bounds, transform, label)?;
    rect_from_edges(min_x, min_y, max_x, max_y, dimension, label)
}

pub(super) fn transform_rect_optional(
    bounds: PaintRect,
    transform: PaintTransform,
    dimension: u32,
    label: &str,
) -> Result<Option<PaintRect>, PaintError> {
    let (min_x, min_y, max_x, max_y) = transform_rect_edges(bounds, transform, label)?;
    if max_x <= min_x || max_y <= min_y {
        return Ok(None);
    }
    rect_from_edges(min_x, min_y, max_x, max_y, dimension, label).map(Some)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn transform_rect_edges(
    bounds: PaintRect,
    transform: PaintTransform,
    label: &str,
) -> Result<(i64, i64, i64, i64), PaintError> {
    let (_left, _top, right, bottom) = rect_edges(bounds);
    let right = i32::try_from(right)
        .map_err(|_| PaintError::overflow(format!("{label} horizontal edge overflowed")))?;
    let bottom = i32::try_from(bottom)
        .map_err(|_| PaintError::overflow(format!("{label} vertical edge overflowed")))?;
    let corners = [
        PaintPoint::new(bounds.x, bounds.y),
        PaintPoint::new(right, bounds.y),
        PaintPoint::new(bounds.x, bottom),
        PaintPoint::new(right, bottom),
    ];
    let mut transformed = corners.into_iter().map(|point| transform.apply(point));
    let first =
        transformed.next().ok_or_else(|| PaintError::invalid("transform requires bounds"))??;
    let mut min_x = i64::from(first.x);
    let mut min_y = i64::from(first.y);
    let mut max_x = min_x;
    let mut max_y = min_y;
    for point in transformed {
        let point = point?;
        min_x = min_x.min(i64::from(point.x));
        min_y = min_y.min(i64::from(point.y));
        max_x = max_x.max(i64::from(point.x));
        max_y = max_y.max(i64::from(point.y));
    }
    Ok((min_x, min_y, max_x, max_y))
}
