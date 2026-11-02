use crate::{
    CrossPlaneClipMask, CrossPlaneLogicalVisibility, PaintIR, PaintNode, PaintPoint, PaintRect,
    PaintStackingContextKind, PaintStackingScope, PaintTransform,
};

use super::model::CellLoweringError;
use super::validation::cross_plane_error;

pub(super) fn combine_alpha(color: u8, context: u8) -> u8 {
    let value = u16::from(color).saturating_mul(u16::from(context)).saturating_add(127) / 255;
    u8::try_from(value).unwrap_or(u8::MAX)
}

pub(super) fn resolve_visibility(
    bounds: PaintRect,
    context: &ContextFacts,
) -> Result<(CrossPlaneLogicalVisibility, Option<CrossPlaneClipMask>), CellLoweringError> {
    let clip = context.clip.map(|rect| crate::LayoutRect {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
    });
    if context.empty_clip {
        return crate::cross_plane_clip::resolve_logical_visibility(
            crate::LayoutRect {
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
            },
            clip,
            true,
        )
        .map(|visibility| (visibility, None))
        .map_err(|error| cross_plane_error(&error));
    }
    let Some(rounded_chain) = context.rounded_chain.as_ref() else {
        return crate::cross_plane_clip::resolve_logical_visibility(
            crate::LayoutRect {
                x: bounds.x,
                y: bounds.y,
                width: bounds.width,
                height: bounds.height,
            },
            clip,
            false,
        )
        .map(|visibility| (visibility, None))
        .map_err(|error| cross_plane_error(&error));
    };
    let rounded_chain = if let Some(clip) = clip {
        rounded_chain
            .with_root_rect(crate::PaintRect::new(clip.x, clip.y, clip.width, clip.height))
            .map_err(|error| cross_plane_error(&error))?
    } else {
        rounded_chain.clone()
    };
    let resolved =
        rounded_chain.resolve_with_mask(bounds).map_err(|error| cross_plane_error(&error))?;
    Ok((resolved.logical_visibility(), resolved.mask().cloned()))
}

/// Mark graphical nodes that would paint above an overlapping required text
/// span. The cell path keeps the required text native and downgrades only the
/// conflicting graphics instead of silently promoting the protected span.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) struct ContextFacts {
    pub(super) clip: Option<PaintRect>,
    pub(super) empty_clip: bool,
    pub(super) rounded_clip: bool,
    pub(super) rounded_chain: Option<crate::CrossPlaneClipChain>,
    pub(super) clip_transform: ClipTransformState,
    pub(super) transformed: bool,
    pub(super) opacity: u8,
}

impl ContextFacts {
    pub(super) fn add_context(
        mut self,
        context: &crate::PaintStackingContext<'_>,
    ) -> Result<Self, CellLoweringError> {
        match context.kind() {
            PaintStackingContextKind::Transform
                if context.transform() != PaintTransform::identity() =>
            {
                self.transformed = true;
            }
            PaintStackingContextKind::Opacity if context.opacity() != u8::MAX => {
                self.opacity = combine_alpha(self.opacity, context.opacity());
            }
            _ => {}
        }
        if let Some(scope) = context.scope() {
            match scope {
                PaintStackingScope::Clip(rect) => self.add_clip(rect, false)?,
                PaintStackingScope::ClipChain(chain) => {
                    if chain.is_effectively_empty() {
                        self.empty_clip = true;
                    } else if let Some(bounds) = chain.effective_bounds() {
                        if chain.clips().iter().any(|clip| {
                            let transform = clip.transform();
                            transform.m12 != 0 || transform.m21 != 0
                        }) {
                            self.clip_transform = ClipTransformState::Unsupported;
                        }
                        let rounded = chain.clips().iter().any(|clip| {
                            matches!(
                                clip.shape(),
                                crate::PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero()
                            )
                        });
                        self.add_clip(bounds, rounded)?;
                        if rounded {
                            for clip in chain.clips().iter().copied().filter(|clip| {
                                matches!(
                                    clip.shape(),
                                    crate::PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero()
                                )
                            }) {
                                let rounded_chain = self.rounded_chain.take().unwrap_or_default();
                                self.rounded_chain = Some(
                                    rounded_chain
                                        .with_paint_clip(clip)
                                        .map_err(|error| cross_plane_error(&error))?,
                                );
                            }
                        }
                    }
                }
            }
        }
        Ok(self)
    }

    pub(super) fn add_clip(
        &mut self,
        clip: PaintRect,
        rounded: bool,
    ) -> Result<(), CellLoweringError> {
        self.rounded_clip |= rounded;
        self.clip = match self.clip {
            None => Some(clip),
            Some(previous) => crate::cross_plane_clip::intersect_paint_rects(previous, clip)
                .map_err(|error| cross_plane_error(&error))?,
        };
        if self.clip.is_none() {
            self.empty_clip = true;
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) enum ClipTransformState {
    #[default]
    AxisAligned,
    Unsupported,
}

/// A conservative world-space footprint used for cell/native interleaving.
///
/// `Uncertain` retains an outer bound when one is available. Disjoint outer
/// bounds are enough to prove that two entries cannot overlap; otherwise the
/// cell path promotes conservatively instead of guessing through a mask or
/// unsupported transform.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Footprint {
    Empty,
    Known(PaintRect),
    Uncertain(Option<PaintRect>),
    Unknown,
}

impl Footprint {
    pub(crate) fn bounds(self) -> Option<PaintRect> {
        match self {
            Self::Known(bounds) | Self::Uncertain(Some(bounds)) => Some(bounds),
            Self::Empty | Self::Uncertain(None) | Self::Unknown => None,
        }
    }

    pub(crate) fn may_overlap(self, other: Self) -> bool {
        match (self, other) {
            (Self::Empty, _) | (_, Self::Empty) => false,
            (
                Self::Known(left) | Self::Uncertain(Some(left)),
                Self::Known(right) | Self::Uncertain(Some(right)),
            ) => paint_rects_overlap(left, right),
            (Self::Uncertain(None) | Self::Unknown, _)
            | (_, Self::Uncertain(None) | Self::Unknown) => true,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct WorldFootprintContext {
    transform: Option<PaintTransform>,
    clip: Option<PaintRect>,
    empty: bool,
    uncertain: bool,
}

pub(crate) fn world_footprints(paint: &PaintIR) -> Result<Vec<Footprint>, CellLoweringError> {
    let mut footprints = vec![Footprint::Unknown; paint.node_count()];
    let mut source_order = 0;
    let context = WorldFootprintContext {
        transform: Some(PaintTransform::identity()),
        ..WorldFootprintContext::default()
    };
    for node in paint.nodes() {
        collect_world_footprints(node, context, &mut source_order, &mut footprints)?;
    }
    if source_order != paint.node_count() {
        return Err(CellLoweringError::invalid(
            "paint footprint traversal did not cover every admitted node",
        ));
    }
    Ok(footprints)
}

fn collect_world_footprints(
    node: &PaintNode,
    context: WorldFootprintContext,
    source_order: &mut usize,
    footprints: &mut [Footprint],
) -> Result<(), CellLoweringError> {
    let current = *source_order;
    *source_order = (*source_order).saturating_add(1);
    if current >= footprints.len() {
        return Err(CellLoweringError::invalid(
            "paint footprint source order exceeds admitted node count",
        ));
    }
    if is_paintable_node(node) {
        footprints[current] = world_footprint(node, context);
    }
    let child_context = child_footprint_context(node, context);
    for child in node.children() {
        collect_world_footprints(child, child_context, source_order, footprints)?;
    }
    Ok(())
}

fn world_footprint(node: &PaintNode, context: WorldFootprintContext) -> Footprint {
    if context.empty {
        return Footprint::Empty;
    }
    let Some((bounds, node_uncertain)) = local_footprint(node) else {
        return Footprint::Empty;
    };
    let Some(transform) = context.transform else {
        return Footprint::Uncertain(None);
    };
    let Some(bounds) = transform_rect_bounds(bounds, transform) else {
        return Footprint::Empty;
    };
    let local_clip = match node {
        PaintNode::Custom(custom) => {
            custom.clip().and_then(|clip| transform_rect_bounds(clip, transform))
        }
        _ => None,
    };
    let Some(bounds) = intersect_optional(Some(bounds), local_clip) else {
        return Footprint::Empty;
    };
    let Some(bounds) = intersect_optional(Some(bounds), context.clip) else {
        return Footprint::Empty;
    };
    if context.uncertain || node_uncertain {
        Footprint::Uncertain(Some(bounds))
    } else {
        Footprint::Known(bounds)
    }
}

fn local_footprint(node: &PaintNode) -> Option<(PaintRect, bool)> {
    match node {
        PaintNode::Custom(custom) => {
            Some((custom.bounds(), custom.fallback().is_none_or(|fallback| !fallback.is_cell())))
        }
        PaintNode::NativeTextAnchor(anchor) => Some((anchor.bounds, false)),
        PaintNode::CellSurface(surface) => Some((surface.bounds, false)),
        PaintNode::Rect(rect) => (rect.fill.alpha != 0).then_some((rect.bounds, false)),
        PaintNode::RoundedRect(rect) => {
            (rect.fill.alpha != 0).then_some((rect.bounds, !rect.radii.is_zero()))
        }
        PaintNode::Gradient(gradient) => gradient
            .stops
            .iter()
            .any(|stop| stop.color.alpha != 0)
            .then_some((gradient.bounds, false)),
        PaintNode::Shadow(shadow) => {
            if shadow.color.alpha == 0 {
                return None;
            }
            if shadow.inset {
                return Some((shadow.bounds, true));
            }
            shadow_bounds(shadow.bounds, shadow.offset, shadow.blur_radius, shadow.spread)
                .map(|bounds| (bounds, shadow.blur_radius != 0 || shadow.spread != 0))
        }
        PaintNode::Image(image) => (image.opacity != 0).then_some((image.bounds, false)),
        PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_) => None,
    }
}

fn child_footprint_context(
    node: &PaintNode,
    context: WorldFootprintContext,
) -> WorldFootprintContext {
    match node {
        PaintNode::Clip(clip) => {
            clip_context(context, clip.rect, false, PaintTransform::identity())
        }
        PaintNode::ClipChain(clip) => {
            if clip.chain.is_unbounded() {
                return context;
            }
            let Some(bounds) = clip.chain.effective_bounds() else {
                return WorldFootprintContext { empty: true, ..context };
            };
            let masked =
                clip.chain.clips().iter().any(|entry| {
                    matches!(
                        entry.shape(),
                        crate::PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero()
                    )
                }) || clip.chain.clips().iter().any(|entry| !axis_aligned(entry.transform()));
            clip_context(context, bounds, masked, PaintTransform::identity())
        }
        PaintNode::Transform(transform) => {
            let combined = context
                .transform
                .and_then(|parent| compose_transforms(parent, transform.transform));
            WorldFootprintContext {
                transform: combined,
                uncertain: context.uncertain
                    || !axis_aligned(transform.transform)
                    || combined.is_none(),
                ..context
            }
        }
        PaintNode::OpacityGroup(group) if group.opacity == 0 => {
            WorldFootprintContext { empty: true, ..context }
        }
        PaintNode::OpacityGroup(_)
        | PaintNode::Custom(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => context,
    }
}

fn clip_context(
    context: WorldFootprintContext,
    bounds: PaintRect,
    masked: bool,
    local_transform: PaintTransform,
) -> WorldFootprintContext {
    if context.empty {
        return context;
    }
    let Some(parent_transform) = context.transform else {
        return WorldFootprintContext { uncertain: true, ..context };
    };
    let Some(transform) = compose_transforms(parent_transform, local_transform) else {
        return WorldFootprintContext { transform: None, uncertain: true, ..context };
    };
    let Some(bounds) = transform_rect_bounds(bounds, transform) else {
        return WorldFootprintContext { empty: true, ..context };
    };
    let clip = intersect_optional(context.clip, Some(bounds));
    WorldFootprintContext {
        clip,
        empty: clip.is_none(),
        uncertain: context.uncertain || masked || !axis_aligned(local_transform),
        ..context
    }
}

fn compose_transforms(parent: PaintTransform, child: PaintTransform) -> Option<PaintTransform> {
    let multiply = |left: i32, right: i32| i64::from(left).checked_mul(i64::from(right));
    let add = |values: [Option<i64>; 3]| {
        values.into_iter().try_fold(0_i64, |sum, value| sum.checked_add(value?))
    };
    let m11 = add([multiply(parent.m11, child.m11), multiply(parent.m21, child.m12), Some(0)])?;
    let m12 = add([multiply(parent.m12, child.m11), multiply(parent.m22, child.m12), Some(0)])?;
    let m21 = add([multiply(parent.m11, child.m21), multiply(parent.m21, child.m22), Some(0)])?;
    let m22 = add([multiply(parent.m12, child.m21), multiply(parent.m22, child.m22), Some(0)])?;
    let tx = add([
        multiply(parent.m11, child.tx),
        multiply(parent.m21, child.ty),
        Some(i64::from(parent.tx)),
    ])?;
    let ty = add([
        multiply(parent.m12, child.tx),
        multiply(parent.m22, child.ty),
        Some(i64::from(parent.ty)),
    ])?;
    Some(PaintTransform::new(
        i32::try_from(m11).ok()?,
        i32::try_from(m12).ok()?,
        i32::try_from(m21).ok()?,
        i32::try_from(m22).ok()?,
        i32::try_from(tx).ok()?,
        i32::try_from(ty).ok()?,
    ))
}

fn transform_rect_bounds(rect: PaintRect, transform: PaintTransform) -> Option<PaintRect> {
    let right = i32::try_from(i64::from(rect.x).checked_add(i64::from(rect.width))?).ok()?;
    let bottom = i32::try_from(i64::from(rect.y).checked_add(i64::from(rect.height))?).ok()?;
    let mut corners = [
        transform.apply(PaintPoint::new(rect.x, rect.y)).ok()?,
        transform.apply(PaintPoint::new(right, rect.y)).ok()?,
        transform.apply(PaintPoint::new(rect.x, bottom)).ok()?,
        transform.apply(PaintPoint::new(right, bottom)).ok()?,
    ]
    .into_iter();
    let first = corners.next()?;
    let (mut min_x, mut max_x) = (i64::from(first.x), i64::from(first.x));
    let (mut min_y, mut max_y) = (i64::from(first.y), i64::from(first.y));
    for corner in corners {
        min_x = min_x.min(i64::from(corner.x));
        max_x = max_x.max(i64::from(corner.x));
        min_y = min_y.min(i64::from(corner.y));
        max_y = max_y.max(i64::from(corner.y));
    }
    if max_x <= min_x || max_y <= min_y {
        return None;
    }
    Some(PaintRect::new(
        i32::try_from(min_x).ok()?,
        i32::try_from(min_y).ok()?,
        u32::try_from(max_x.checked_sub(min_x)?).ok()?,
        u32::try_from(max_y.checked_sub(min_y)?).ok()?,
    ))
}

fn intersect_optional(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let left_edge = i64::from(left.x).checked_add(i64::from(left.width))?;
            let right_edge = i64::from(right.x).checked_add(i64::from(right.width))?;
            let top_edge = i64::from(left.y).checked_add(i64::from(left.height))?;
            let bottom_edge = i64::from(right.y).checked_add(i64::from(right.height))?;
            let x = i64::from(left.x).max(i64::from(right.x));
            let y = i64::from(left.y).max(i64::from(right.y));
            let right = left_edge.min(right_edge);
            let bottom = top_edge.min(bottom_edge);
            (right > x && bottom > y).then_some(PaintRect::new(
                i32::try_from(x).ok()?,
                i32::try_from(y).ok()?,
                u32::try_from(right - x).ok()?,
                u32::try_from(bottom - y).ok()?,
            ))
        }
    }
}

fn shadow_bounds(
    bounds: PaintRect,
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
) -> Option<PaintRect> {
    let expansion = i64::from(blur_radius).checked_add(i64::from(spread))?;
    let left = i64::from(bounds.x).checked_add(i64::from(offset.x))?.checked_sub(expansion)?;
    let top = i64::from(bounds.y).checked_add(i64::from(offset.y))?.checked_sub(expansion)?;
    let right = i64::from(bounds.x)
        .checked_add(i64::from(bounds.width))?
        .checked_add(i64::from(offset.x))?
        .checked_add(expansion)?;
    let bottom = i64::from(bounds.y)
        .checked_add(i64::from(bounds.height))?
        .checked_add(i64::from(offset.y))?
        .checked_add(expansion)?;
    if right <= left || bottom <= top {
        return None;
    }
    Some(PaintRect::new(
        i32::try_from(left).ok()?,
        i32::try_from(top).ok()?,
        u32::try_from(right - left).ok()?,
        u32::try_from(bottom - top).ok()?,
    ))
}

pub(crate) const fn axis_aligned(transform: PaintTransform) -> bool {
    transform.m12 == 0 && transform.m21 == 0
}

const fn is_paintable_node(node: &PaintNode) -> bool {
    matches!(
        node,
        PaintNode::Custom(_)
            | PaintNode::NativeTextAnchor(_)
            | PaintNode::CellSurface(_)
            | PaintNode::Rect(_)
            | PaintNode::RoundedRect(_)
            | PaintNode::Gradient(_)
            | PaintNode::Shadow(_)
            | PaintNode::Image(_)
    )
}

fn paint_rects_overlap(left: PaintRect, right: PaintRect) -> bool {
    if left.width == 0 || left.height == 0 || right.width == 0 || right.height == 0 {
        return false;
    }
    let left_edge = i64::from(left.x).saturating_add(i64::from(left.width));
    let right_edge = i64::from(right.x).saturating_add(i64::from(right.width));
    let top_edge = i64::from(left.y).saturating_add(i64::from(left.height));
    let bottom_edge = i64::from(right.y).saturating_add(i64::from(right.height));
    i64::from(left.x) < right_edge
        && i64::from(right.x) < left_edge
        && i64::from(left.y) < bottom_edge
        && i64::from(right.y) < top_edge
}
