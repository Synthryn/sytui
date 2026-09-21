use super::geometry::{edges_paint, transformed_rounded_shape, validate_cross_plane_geometry};
use super::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask, MAX_CROSS_PLANE_MASK_BYTES,
    MAX_CROSS_PLANE_MASK_DEPTH, MAX_CROSS_PLANE_MASK_PIXELS, MAX_CROSS_PLANE_MASK_WORK_PIXELS,
    PaintClipChain, PaintClipShape, PaintRect,
};

pub(super) fn mask_pixel_count(bounds: PaintRect) -> Result<usize, CrossPlaneClipError> {
    if bounds.width == 0 || bounds.height == 0 {
        return Err(CrossPlaneClipError::geometry(
            "cross-plane rounded clip mask bounds must be non-empty",
        ));
    }
    let width = usize::try_from(bounds.width)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask width overflowed"))?;
    let height = usize::try_from(bounds.height)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask height overflowed"))?;
    let pixels = width
        .checked_mul(height)
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask pixel count overflowed"))?;
    if pixels > MAX_CROSS_PLANE_MASK_PIXELS || pixels > MAX_CROSS_PLANE_MASK_BYTES {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!(
                "cross-plane rounded clip mask has {pixels} pixels; maximum is {MAX_CROSS_PLANE_MASK_PIXELS}"
            ),
        ));
    }
    Ok(pixels)
}

pub(super) fn build_rounded_mask(
    chain: &PaintClipChain,
    bounds: PaintRect,
    shape_generation: u64,
) -> Result<Option<CrossPlaneClipMask>, CrossPlaneClipError> {
    validate_cross_plane_geometry(chain)?;
    if chain.depth() > MAX_CROSS_PLANE_MASK_DEPTH {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!(
                "cross-plane rounded clip depth {} exceeds maximum {MAX_CROSS_PLANE_MASK_DEPTH}",
                chain.depth()
            ),
        ));
    }
    let pixels = mask_pixel_count(bounds)?;
    let width = usize::try_from(bounds.width)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask width overflowed"))?;
    let rounded_count = chain
        .clips()
        .iter()
        .filter(|clip| {
            matches!(clip.shape(), PaintClipShape::RoundedRect { radius, .. } if radius != 0)
        })
        .count();
    let work = pixels
        .checked_mul(rounded_count)
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask work overflowed"))?;
    if work > MAX_CROSS_PLANE_MASK_WORK_PIXELS {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!(
                "cross-plane rounded clip mask work {work} exceeds maximum {MAX_CROSS_PLANE_MASK_WORK_PIXELS}"
            ),
        ));
    }
    let mut mask = CrossPlaneClipMask::new(bounds, chain.depth(), shape_generation)?;
    for clip in chain.clips().iter().copied() {
        let PaintClipShape::RoundedRect { bounds: clip_bounds, radius } = clip.shape() else {
            continue;
        };
        if radius == 0 {
            continue;
        }
        let Some(shape) = transformed_rounded_shape(clip_bounds, radius, clip.transform())? else {
            mask.pixels.fill(0);
            break;
        };
        for y in 0..bounds.height {
            let mask_y = usize::try_from(y)
                .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask row overflowed"))?;
            let row = mask_y
                .checked_mul(width)
                .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask row overflowed"))?;
            let absolute_y = i64::from(bounds.y)
                .checked_add(i64::from(y))
                .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask y overflowed"))?;
            for x in 0..bounds.width {
                let index = row
                    .checked_add(usize::try_from(x).map_err(|_| {
                        CrossPlaneClipError::overflow("cross-plane mask column overflowed")
                    })?)
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow("cross-plane mask index overflowed")
                    })?;
                if mask.pixels[index] == 0 {
                    continue;
                }
                let absolute_x =
                    i64::from(bounds.x).checked_add(i64::from(x)).ok_or_else(|| {
                        CrossPlaneClipError::overflow("cross-plane mask x overflowed")
                    })?;
                if !crate::raster_solid::rounded_rect_contains_uniform_scaled(
                    shape.bounds,
                    shape.radius_x,
                    shape.radius_y,
                    absolute_x,
                    absolute_y,
                ) {
                    mask.pixels[index] = 0;
                }
            }
        }
    }
    Ok(Some(mask))
}

#[derive(Clone, Copy)]
pub(super) struct TransformedRoundedShape {
    pub(super) bounds: PaintRect,
    pub(super) radius_x: u64,
    pub(super) radius_y: u64,
}

pub(super) fn rounded_corner_conflict(
    chain: &PaintClipChain,
    visible: Option<PaintRect>,
) -> Result<bool, CrossPlaneClipError> {
    let Some(visible) = visible else { return Ok(false) };
    let Some(visible_edges) = edges_paint(visible) else { return Ok(false) };
    for clip in chain.clips().iter().copied() {
        let PaintClipShape::RoundedRect { bounds, radius } = clip.shape() else { continue };
        if radius == 0 {
            continue;
        }
        let Some(shape) = transformed_rounded_shape(bounds, radius, clip.transform())? else {
            return Ok(false);
        };
        let Some(shape_edges) = edges_paint(shape.bounds) else { return Ok(false) };
        let radius_x = i64::try_from(shape.radius_x)
            .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded radius overflowed"))?;
        let radius_y = i64::try_from(shape.radius_y)
            .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded radius overflowed"))?;
        let x_interior = visible_edges.0 >= shape_edges.0 + radius_x
            && visible_edges.2 <= shape_edges.2 - radius_x;
        let y_interior = visible_edges.1 >= shape_edges.1 + radius_y
            && visible_edges.3 <= shape_edges.3 - radius_y;
        if !x_interior && !y_interior {
            return Ok(true);
        }
    }
    Ok(false)
}
