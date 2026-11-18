use super::mask_build::TransformedRoundedShape;
use super::{
    ClipRect, CrossPlaneClipError, InteractionRect, LayoutRect, PaintClipChain, PaintPoint,
    PaintRect, PaintTransform,
};

pub(super) fn transformed_rounded_shape(
    bounds: PaintRect,
    radii: crate::CornerRadii,
    transform: crate::PaintTransform,
) -> Result<Option<TransformedRoundedShape>, CrossPlaneClipError> {
    let Some(bounds) = transform_paint_rect(bounds, transform)? else { return Ok(None) };
    let scale_x = u64::from(transform.m11.unsigned_abs());
    let scale_y = u64::from(transform.m22.unsigned_abs());
    if scale_x == 0 || scale_y == 0 {
        return Ok(None);
    }
    let scale = |radius: u32| -> Result<(u64, u64), CrossPlaneClipError> {
        let overflow = || CrossPlaneClipError::overflow("cross-plane rounded radius overflowed");
        Ok((
            u64::from(radius).checked_mul(scale_x).ok_or_else(overflow)?,
            u64::from(radius).checked_mul(scale_y).ok_or_else(overflow)?,
        ))
    };
    let [top_left, top_right, bottom_right, bottom_left] = radii.to_array();
    let (mut top_left, mut top_right, mut bottom_right, mut bottom_left) =
        (scale(top_left)?, scale(top_right)?, scale(bottom_right)?, scale(bottom_left)?);
    // A mirrored axis swaps which source corner lands on each side.
    if transform.m11 < 0 {
        std::mem::swap(&mut top_left, &mut top_right);
        std::mem::swap(&mut bottom_left, &mut bottom_right);
    }
    if transform.m22 < 0 {
        std::mem::swap(&mut top_left, &mut bottom_left);
        std::mem::swap(&mut top_right, &mut bottom_right);
    }
    Ok(Some(TransformedRoundedShape {
        bounds,
        radii: [top_left, top_right, bottom_right, bottom_left],
    }))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn transform_paint_rect(
    bounds: PaintRect,
    transform: PaintTransform,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    let right =
        i32::try_from(i64::from(bounds.x).checked_add(i64::from(bounds.width)).ok_or_else(
            || CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"),
        )?)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"))?;
    let bottom =
        i32::try_from(i64::from(bounds.y).checked_add(i64::from(bounds.height)).ok_or_else(
            || CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"),
        )?)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"))?;
    let mut corners = [
        transform.apply(PaintPoint::new(bounds.x, bounds.y)),
        transform.apply(PaintPoint::new(right, bounds.y)),
        transform.apply(PaintPoint::new(bounds.x, bottom)),
        transform.apply(PaintPoint::new(right, bottom)),
    ]
    .into_iter();
    let first = corners
        .next()
        .ok_or_else(|| CrossPlaneClipError::invalid("cross-plane rounded bounds are missing"))??;
    let mut min_x = i64::from(first.x);
    let mut min_y = i64::from(first.y);
    let mut max_x = min_x;
    let mut max_y = min_y;
    for corner in corners {
        let corner = corner?;
        min_x = min_x.min(i64::from(corner.x));
        min_y = min_y.min(i64::from(corner.y));
        max_x = max_x.max(i64::from(corner.x));
        max_y = max_y.max(i64::from(corner.y));
    }
    if max_x <= min_x || max_y <= min_y {
        return Ok(None);
    }
    paint_from_edges(min_x, min_y, max_x, max_y, "cross-plane rounded bounds").map(Some)
}

pub(super) fn clip_chain_fingerprint(chain: &PaintClipChain) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for clip in chain.clips().iter().copied() {
        hash ^= u64::from(clip.kind() as u8);
        hash = hash.wrapping_mul(1_099_511_628_211);
        if let Some(bounds) = clip.bounds() {
            fingerprint_rect(&mut hash, bounds);
        } else {
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        for radius in clip.shape().radii().unwrap_or_default().to_array() {
            hash ^= u64::from(radius);
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        let transform = clip.transform();
        for value in
            [transform.m11, transform.m12, transform.m21, transform.m22, transform.tx, transform.ty]
        {
            hash ^= u64::from_ne_bytes(i64::from(value).to_ne_bytes());
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash ^= u64::try_from(clip.parent().unwrap_or(usize::MAX)).unwrap_or(u64::MAX);
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(clip.space() as u8);
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    hash
}

pub(super) fn validate_cross_plane_geometry(
    chain: &PaintClipChain,
) -> Result<(), CrossPlaneClipError> {
    for clip in chain.clips() {
        let transform = clip.transform();
        if transform.m12 != 0 || transform.m21 != 0 {
            return Err(CrossPlaneClipError::unsupported_transform(
                "cross-plane clips require translation or axis-aligned scale",
            ));
        }
    }
    Ok(())
}

pub(super) type Edges = (i64, i64, i64, i64);

pub(super) fn edges_paint(rect: PaintRect) -> Option<Edges> {
    if rect.width == 0 || rect.height == 0 {
        return None;
    }
    Some((
        i64::from(rect.x),
        i64::from(rect.y),
        i64::from(rect.x).checked_add(i64::from(rect.width))?,
        i64::from(rect.y).checked_add(i64::from(rect.height))?,
    ))
}

pub(super) fn edges_layout(rect: LayoutRect) -> Option<Edges> {
    if rect.width == 0 || rect.height == 0 {
        return None;
    }
    Some((
        i64::from(rect.x),
        i64::from(rect.y),
        i64::from(rect.x).checked_add(i64::from(rect.width))?,
        i64::from(rect.y).checked_add(i64::from(rect.height))?,
    ))
}

pub(super) fn edges_interaction(rect: InteractionRect) -> crate::EngineResult<Option<Edges>> {
    if rect.width == 0 || rect.height == 0 {
        return Ok(None);
    }
    Ok(Some((
        rect.column,
        rect.row,
        rect.column
            .checked_add(i64::from(rect.width))
            .ok_or_else(|| crate::EngineError::invalid_input("hit rectangle edge overflows"))?,
        rect.row
            .checked_add(i64::from(rect.height))
            .ok_or_else(|| crate::EngineError::invalid_input("hit rectangle edge overflows"))?,
    )))
}

pub(super) fn intersect_edges(left: Edges, right: Edges) -> Option<Edges> {
    let output =
        (left.0.max(right.0), left.1.max(right.1), left.2.min(right.2), left.3.min(right.3));
    (output.0 < output.2 && output.1 < output.3).then_some(output)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn paint_from_edges(
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
    label: &str,
) -> Result<PaintRect, CrossPlaneClipError> {
    if right <= left || bottom <= top {
        return Err(CrossPlaneClipError::geometry(format!("{label} is empty")));
    }
    let rect = PaintRect::new(
        i32::try_from(left)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} x overflowed")))?,
        i32::try_from(top)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} y overflowed")))?,
        u32::try_from(right - left)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} width overflowed")))?,
        u32::try_from(bottom - top)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} height overflowed")))?,
    );
    rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    Ok(rect)
}

pub(super) fn layout_from_edges(edges: Edges) -> Option<LayoutRect> {
    Some(LayoutRect {
        x: i32::try_from(edges.0).ok()?,
        y: i32::try_from(edges.1).ok()?,
        width: u32::try_from(edges.2.checked_sub(edges.0)?).ok()?,
        height: u32::try_from(edges.3.checked_sub(edges.1)?).ok()?,
    })
}

pub(super) fn interaction_from_edges(edges: Edges) -> Option<InteractionRect> {
    Some(InteractionRect::new(
        edges.0,
        edges.1,
        u32::try_from(edges.2.checked_sub(edges.0)?).ok()?,
        u32::try_from(edges.3.checked_sub(edges.1)?).ok()?,
    ))
}

pub(super) fn paint_rect_from_layout(rect: LayoutRect) -> Result<PaintRect, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        return Ok(PaintRect::new(rect.x, rect.y, rect.width, rect.height));
    }
    let _ = edges_layout(rect)
        .ok_or_else(|| CrossPlaneClipError::overflow("layout rectangle edge overflowed"))?;
    let result = PaintRect::new(rect.x, rect.y, rect.width, rect.height);
    result.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    Ok(result)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn paint_rect_from_interaction(
    rect: InteractionRect,
) -> Result<PaintRect, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        let x = i32::try_from(rect.column)
            .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle x overflowed"))?;
        let y = i32::try_from(rect.row)
            .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle y overflowed"))?;
        return Ok(PaintRect::new(x, y, rect.width, rect.height));
    }
    let edges = edges_interaction(rect)
        .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle edge overflowed"))?
        .ok_or_else(|| CrossPlaneClipError::overflow("interaction rectangle edge overflowed"))?;
    paint_from_edges(edges.0, edges.1, edges.2, edges.3, "interaction rectangle")
}

pub(super) fn intersect_paint(
    left: PaintRect,
    right: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if left.width == 0 || left.height == 0 {
        return Ok(None);
    }
    let Some(right) = right else { return Ok(None) };
    if right.width == 0 || right.height == 0 {
        return Ok(None);
    }
    let left = ClipRect::new(left.x, left.y, left.width, left.height);
    let right = ClipRect::new(right.x, right.y, right.width, right.height);
    let Some(intersection) = left.intersect(right) else { return Ok(None) };
    paint_from_edges(
        i64::from(intersection.x),
        i64::from(intersection.y),
        i64::from(intersection.x) + i64::from(intersection.width),
        i64::from(intersection.y) + i64::from(intersection.height),
        "cross-plane visibility",
    )
    .map(Some)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn union_paint(
    left: PaintRect,
    right: PaintRect,
) -> Result<PaintRect, CrossPlaneClipError> {
    let left = ClipRect::new(left.x, left.y, left.width, left.height);
    let right = ClipRect::new(right.x, right.y, right.width, right.height);
    let union = left.union(right).map_err(|_| {
        CrossPlaneClipError::overflow("cross-plane damage union is not representable")
    })?;
    paint_from_edges(
        i64::from(union.x),
        i64::from(union.y),
        i64::from(union.x) + i64::from(union.width),
        i64::from(union.y) + i64::from(union.height),
        "cross-plane damage",
    )
}

pub(super) fn damage_from_visible(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if previous == current {
        return Ok(None);
    }
    match (previous, current) {
        (None, None) => Ok(None),
        (Some(previous), None) => Ok(Some(previous)),
        (None, Some(current)) => Ok(Some(current)),
        (Some(previous), Some(current)) => union_paint(previous, current).map(Some),
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn scaled_floor(
    offset: i64,
    extent: i64,
    source_extent: u32,
) -> Result<i64, CrossPlaneClipError> {
    if extent <= 0 || offset < 0 {
        return Err(CrossPlaneClipError::invalid("cross-plane source crop interval is invalid"));
    }
    let numerator = i128::from(offset)
        .checked_mul(i128::from(source_extent))
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))?;
    i64::try_from(numerator / i128::from(extent))
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn scaled_ceil(
    offset: i64,
    extent: i64,
    source_extent: u32,
) -> Result<i64, CrossPlaneClipError> {
    if extent <= 0 || offset < 0 {
        return Err(CrossPlaneClipError::invalid("cross-plane source crop interval is invalid"));
    }
    let numerator = i128::from(offset)
        .checked_mul(i128::from(source_extent))
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))?;
    let extent = i128::from(extent);
    let quotient = numerator / extent;
    let remainder = numerator % extent;
    let rounded = if remainder == 0 { quotient } else { quotient + 1 };
    i64::try_from(rounded)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))
}

pub(super) fn fingerprint_rect(hash: &mut u64, rect: PaintRect) {
    for value in [
        u64::from_ne_bytes(i64::from(rect.x).to_ne_bytes()),
        u64::from_ne_bytes(i64::from(rect.y).to_ne_bytes()),
        u64::from(rect.width),
        u64::from(rect.height),
    ] {
        *hash ^= value;
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

pub(super) fn fingerprint_layout_rect(hash: &mut u64, rect: LayoutRect) {
    fingerprint_rect(hash, PaintRect::new(rect.x, rect.y, rect.width, rect.height));
}

pub(super) fn fingerprint_option_rect(hash: &mut u64, rect: Option<PaintRect>) {
    if let Some(rect) = rect {
        *hash ^= 1;
        *hash = hash.wrapping_mul(1_099_511_628_211);
        fingerprint_rect(hash, rect);
    } else {
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

pub(super) fn fingerprint_option_layout_rect(hash: &mut u64, rect: Option<LayoutRect>) {
    fingerprint_option_rect(
        hash,
        rect.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
    );
}
