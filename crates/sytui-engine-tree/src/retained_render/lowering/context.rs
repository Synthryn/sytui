//! What a paint context and the ones around it do to what they hold: opacity, clips and bounds.

use super::{
    EngineError, FramePipelineError, GraphicsBudget, PaintOrder, PaintRect, RasterClipShape,
    RasterPromotionContext, RgbaSurface, Shared, TextRaster, intersect_rect, raster_group,
    scope_shapes,
};

pub(in super::super) fn raster_promotion_context(
    context: &RasterPromotionContext,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    text: &mut TextRaster<'_>,
    holes: &[PaintRect],
) -> Result<Option<RgbaSurface>, FramePipelineError> {
    let mut positions: Vec<usize> = context
        .source_orders()
        .iter()
        .filter_map(|source_order| order.position_of_source_order(*source_order))
        .collect();
    positions.sort_unstable();
    positions.dedup();
    let entries = order.entries();
    raster_group(
        positions.into_iter().filter_map(|position| entries.get(position)),
        context.context(),
        bounds,
        order,
        budget,
        Some(text),
        Shared { corner: false, holes },
    )
}

pub(in super::super) fn effective_context_opacity(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> u8 {
    let mut current = Some(context);
    let mut alpha = u16::from(u8::MAX);
    while let Some(id) = current {
        let Some(context) = order.context(id) else { break };
        alpha = alpha.saturating_mul(u16::from(context.opacity())).saturating_add(127) / 255;
        current = context.parent();
    }
    u8::try_from(alpha).unwrap_or(u8::MAX)
}

/// The opacity `context` adds to that of the contexts it shares with `other`.
pub(in super::super) fn opacity_beside(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    other: crate::PaintContextId,
) -> u8 {
    let parent = |id: &crate::PaintContextId| order.context(*id)?.parent();
    let shared: Vec<_> = std::iter::successors(Some(other), parent).collect();
    let own = std::iter::successors(Some(context), parent).take_while(|id| !shared.contains(id));
    let alpha =
        own.filter_map(|id| order.context(id)).fold(u16::from(u8::MAX), |alpha, context| {
            alpha.saturating_mul(u16::from(context.opacity())).saturating_add(127) / 255
        });
    u8::try_from(alpha).unwrap_or(u8::MAX)
}

pub(in super::super) fn opacity_owner_context(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> crate::PaintContextId {
    let mut owner = context;
    let mut current = Some(context);
    while let Some(id) = current {
        let Some(value) = order.context(id) else { break };
        if value.kind() == crate::PaintStackingContextKind::Opacity {
            owner = id;
        }
        current = value.parent();
    }
    owner
}

fn context_clip(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
) -> Result<Option<crate::CrossPlaneClipChain>, FramePipelineError> {
    context_clip_until(order, context, None)
}

pub(in super::super) fn context_clip_until(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    stop: Option<crate::PaintContextId>,
) -> Result<Option<crate::CrossPlaneClipChain>, FramePipelineError> {
    let mut scopes = Vec::new();
    let mut current = Some(context);
    while let Some(id) = current {
        if stop == Some(id) {
            break;
        }
        let Some(context) = order.context(id) else { break };
        if let Some(scope) = context.scope() {
            scopes.push(scope);
        }
        current = context.parent();
    }
    if scopes.is_empty() {
        return Ok(None);
    }
    let mut chain = crate::CrossPlaneClipChain::new();
    for scope in scopes.into_iter().rev() {
        chain = match scope {
            crate::PaintStackingScope::Clip(rect) => chain.with_rect(rect).map_err(|error| {
                FramePipelineError::Engine(EngineError::invalid_input(error.message()))
            })?,
            crate::PaintStackingScope::ClipChain(value) => {
                let mut output = chain;
                for clip in value {
                    output = output.with_paint_clip(*clip).map_err(|error| {
                        FramePipelineError::Engine(EngineError::invalid_input(error.message()))
                    })?;
                }
                output
            }
        };
    }
    Ok(Some(chain))
}

/// Rectangle arithmetic cannot decide the visible bounds; the caller resolves a per-pixel mask.
struct NotRectangular;

/// The visible part of `bounds` when rectangle arithmetic alone decides it,
/// else [`NotRectangular`].
///
/// That holds when every clip is an untransformed rectangle or a rounded
/// rectangle whose arcs miss what is left of `bounds`. One rounded clip may
/// instead have whole corners inside it: the arc then ends on two edges of the
/// remainder, so its bounding box is unchanged.
fn rectangular_visible_bounds(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    bounds: PaintRect,
    viewport: PaintRect,
) -> Result<Option<PaintRect>, NotRectangular> {
    let shapes = scope_shapes(order, context, None);
    let mut visible = intersect_rect(bounds, viewport);
    let mut rounded = Vec::new();
    for shape in &shapes {
        let clip_bounds = match shape {
            RasterClipShape::Rect(rect) => *rect,
            RasterClipShape::Paint(clip) => {
                if clip.transform() != crate::PaintTransform::identity()
                    || clip.space() != crate::PaintClipSpace::Local
                {
                    return Err(NotRectangular);
                }
                match clip.shape() {
                    crate::PaintClipShape::Rect(rect) => rect,
                    crate::PaintClipShape::RoundedRect { bounds, radii } => {
                        rounded.push((bounds, radii));
                        bounds
                    }
                    crate::PaintClipShape::Empty => return Ok(None),
                }
            }
        };
        visible = visible.and_then(|rest| intersect_rect(rest, clip_bounds));
    }
    let Some(rest) = visible else { return Ok(None) };
    let mut holding_corners = 0;
    for (clip_bounds, radii) in rounded {
        let mut whole = false;
        for square in crate::corner_squares(clip_bounds, radii) {
            match intersect_rect(square, rest) {
                None => {}
                Some(shared) if shared == square => whole = true,
                Some(_) => return Err(NotRectangular),
            }
        }
        holding_corners += usize::from(whole);
    }
    if holding_corners <= 1 { Ok(Some(rest)) } else { Err(NotRectangular) }
}

pub(in super::super) fn context_visible_bounds(
    order: &PaintOrder<'_>,
    context: crate::PaintContextId,
    bounds: PaintRect,
    viewport: PaintRect,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let visible = intersect_rect(bounds, viewport);
    if let Ok(visible) = rectangular_visible_bounds(order, context, bounds, viewport) {
        return Ok(visible);
    }
    let Some(scope) = context_clip(order, context)? else { return Ok(visible) };
    // Only the visible rectangle matters here; the rounded mask is built when the surface paints.
    let visibility = scope
        .resolve(bounds)
        .map_err(|error| FramePipelineError::Engine(EngineError::invalid_input(error.message())))?;
    Ok(visible
        .and_then(|value| visibility.visible_bounds().and_then(|clip| intersect_rect(value, clip))))
}
