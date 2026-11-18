//! Collection of per-node damage bounds from old and new paint snapshots.

use super::damage_plan::CrossPlaneDamageKind;
use super::damage_planner::{
    CustomDamageContext, CustomDamageSnapshot, DamageAccumulators, DamageNode,
};
use super::geometry::{intersect_paint, transform_paint_rect, union_paint};
use super::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, MAX_CROSS_PLANE_DAMAGE_NODES, PaintIR, PaintNode,
    PaintPoint, PaintRect, PaintTransform, PaintTraversalEvent,
};

pub(super) fn collect_damage_nodes(
    paint: Option<&PaintIR>,
) -> Result<Vec<DamageNode<'_>>, CrossPlaneClipError> {
    let Some(paint) = paint else { return Ok(Vec::new()) };
    paint.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    let custom_damage = collect_custom_damage(paint)?;
    let mut nodes = Vec::new();
    for event in paint.events() {
        let PaintTraversalEvent::Enter { node, source_order, .. } = event else { continue };
        let (bounds, effect_bounds, damage_bounds) =
            if let Some(snapshot) = custom_damage.get(source_order).copied().flatten() {
                (snapshot.bounds, snapshot.effect_bounds, snapshot.damage_bounds)
            } else {
                let bounds = non_empty_damage_rect(node.bounds())?;
                let effect_bounds = node
                    .effective_bounds()
                    .map_err(|error| CrossPlaneClipError::from_paint(&error))?
                    .map(non_empty_damage_rect)
                    .transpose()?
                    .flatten();
                (bounds, effect_bounds, effect_bounds)
            };
        let output = effect_bounds;
        nodes.push(DamageNode {
            source_order,
            node,
            bounds,
            effect_bounds: output,
            damage_bounds,
            resource: node_resource(node),
            cell: node_has_cell_output(node) && output.is_some(),
            raster: node_has_raster_output(node) && output.is_some(),
            effect: node_has_damage_effect(node),
        });
    }
    if nodes.len() > MAX_CROSS_PLANE_DAMAGE_NODES {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!("cross-plane damage node count exceeds maximum {MAX_CROSS_PLANE_DAMAGE_NODES}"),
        ));
    }
    Ok(nodes)
}

pub(crate) fn collect_custom_damage(
    paint: &PaintIR,
) -> Result<Vec<Option<CustomDamageSnapshot>>, CrossPlaneClipError> {
    let mut snapshots = vec![None; paint.node_count()];
    let mut source_order = 0_usize;
    let context =
        CustomDamageContext { transform: PaintTransform::identity(), ..Default::default() };
    for node in paint.nodes() {
        collect_custom_damage_node(node, context, &mut source_order, &mut snapshots)?;
    }
    if source_order != paint.node_count() {
        return Err(CrossPlaneClipError::invalid(
            "custom paint damage traversal did not cover every admitted node",
        ));
    }
    Ok(snapshots)
}

pub(super) fn collect_custom_damage_node(
    node: &PaintNode,
    context: CustomDamageContext,
    source_order: &mut usize,
    snapshots: &mut [Option<CustomDamageSnapshot>],
) -> Result<(), CrossPlaneClipError> {
    let current = *source_order;
    *source_order = source_order.checked_add(1).ok_or_else(|| {
        CrossPlaneClipError::overflow("custom paint damage source order overflowed")
    })?;
    if current >= snapshots.len() {
        return Err(CrossPlaneClipError::invalid(
            "custom paint damage source order exceeds admitted node count",
        ));
    }
    if let PaintNode::Custom(custom) = node {
        let bounds = custom_damage_rect(custom.bounds(), context)?;
        let effect_bounds = custom
            .visible_bounds()
            .map(|visible| custom_damage_rect(visible, context))
            .transpose()?
            .flatten();
        let damage_bounds = if effect_bounds.is_some() {
            custom_damage_rect(custom.damage(), context)?
        } else {
            None
        };
        snapshots[current] = Some(CustomDamageSnapshot { bounds, effect_bounds, damage_bounds });
    }
    let child_context = custom_damage_child_context(node, context)?;
    for child in node.children() {
        collect_custom_damage_node(child, child_context, source_order, snapshots)?;
    }
    Ok(())
}

pub(super) fn custom_damage_rect(
    rect: PaintRect,
    context: CustomDamageContext,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if context.empty {
        return Ok(None);
    }
    let transformed = transform_paint_rect(rect, context.transform)?;
    let Some(transformed) = transformed else { return Ok(None) };
    match context.clip {
        Some(clip) => intersect_paint(transformed, Some(clip)),
        None => Ok(Some(transformed)),
    }
}

pub(super) fn custom_damage_child_context(
    node: &PaintNode,
    context: CustomDamageContext,
) -> Result<CustomDamageContext, CrossPlaneClipError> {
    let mut child = context;
    match node {
        PaintNode::Clip(clip) => {
            child = child.with_clip(clip.rect)?;
        }
        PaintNode::ClipChain(clip) => {
            if clip.chain.is_effectively_empty() {
                child.empty = true;
            } else if let Some(bounds) = clip.chain.effective_bounds() {
                child = child.with_clip(bounds)?;
            }
        }
        PaintNode::Transform(transform) => {
            child.transform = compose_damage_transforms(context.transform, transform.transform)?;
        }
        PaintNode::Custom(_)
        | PaintNode::Path(_)
        | PaintNode::OpacityGroup(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => {}
    }
    Ok(child)
}

impl CustomDamageContext {
    fn with_clip(mut self, clip: PaintRect) -> Result<Self, CrossPlaneClipError> {
        let clip = transform_paint_rect(clip, self.transform)?;
        self.clip = match clip {
            Some(clip) => match self.clip {
                Some(previous) => intersect_paint(previous, Some(clip))?,
                None => Some(clip),
            },
            None => None,
        };
        if self.clip.is_none() {
            self.empty = true;
        }
        Ok(self)
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(super) fn compose_damage_transforms(
    parent: PaintTransform,
    child: PaintTransform,
) -> Result<PaintTransform, CrossPlaneClipError> {
    let multiply = |left: i32, right: i32| {
        i64::from(left).checked_mul(i64::from(right)).ok_or_else(|| {
            CrossPlaneClipError::overflow("custom paint transform multiplication overflowed")
        })
    };
    let add = |values: [Result<i64, CrossPlaneClipError>; 3]| {
        values.into_iter().try_fold(0_i64, |sum, value| {
            sum.checked_add(value?).ok_or_else(|| {
                CrossPlaneClipError::overflow("custom paint transform addition overflowed")
            })
        })
    };
    let result = PaintTransform::new(
        i32::try_from(add([
            multiply(parent.m11, child.m11),
            multiply(parent.m21, child.m12),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m11 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m12, child.m11),
            multiply(parent.m22, child.m12),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m12 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m11, child.m21),
            multiply(parent.m21, child.m22),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m21 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m12, child.m21),
            multiply(parent.m22, child.m22),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m22 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m11, child.tx),
            multiply(parent.m21, child.ty),
            Ok(i64::from(parent.tx)),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform tx overflowed"))?,
        i32::try_from(add([
            multiply(parent.m12, child.tx),
            multiply(parent.m22, child.ty),
            Ok(i64::from(parent.ty)),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform ty overflowed"))?,
    );
    Ok(result)
}

pub(super) fn cell_damage_bounds(node: &DamageNode<'_>) -> Option<PaintRect> {
    match node.node {
        PaintNode::Custom(_) => node.damage_bounds,
        _ => node.bounds,
    }
}

pub(super) fn visual_damage_bounds(node: &DamageNode<'_>) -> Option<PaintRect> {
    match node.node {
        PaintNode::Custom(_) => node.damage_bounds,
        _ => node.effect_bounds,
    }
}

pub(super) fn compare_damage_nodes(
    previous: &DamageNode<'_>,
    current: &DamageNode<'_>,
    accumulators: &mut DamageAccumulators,
) {
    if previous.node == current.node
        && previous.source_order == current.source_order
        && previous.node.stacking() == current.node.stacking()
    {
        return;
    }

    let geometry_changed = previous.bounds != current.bounds
        || previous.effect_bounds != current.effect_bounds
        || previous.damage_bounds != current.damage_bounds;
    let effect_changed = visual_effect_changed(previous.node, current.node);
    let placement_changed = previous.source_order != current.source_order
        || previous.node.stacking() != current.node.stacking();
    if same_visual_appearance(previous.node, current.node) {
        if !geometry_changed && !effect_changed && !placement_changed {
            // A metadata difference that does not affect geometry is still a
            // paint change and is handled conservatively below.
            return;
        }
        if previous.cell || current.cell {
            accumulators.pair(
                cell_damage_bounds(previous),
                cell_damage_bounds(current),
                CrossPlaneDamageKind::Cell,
            );
        }
        if previous.effect || current.effect || effect_changed {
            accumulators.pair(
                visual_damage_bounds(previous),
                visual_damage_bounds(current),
                CrossPlaneDamageKind::EffectOutset,
            );
        }
        if geometry_changed || effect_changed || placement_changed {
            accumulators.pair(
                visual_damage_bounds(previous),
                visual_damage_bounds(current),
                CrossPlaneDamageKind::Placement,
            );
            if visual_damage_bounds(previous).is_some() {
                accumulators.pair(
                    visual_damage_bounds(previous),
                    None,
                    CrossPlaneDamageKind::Cleanup,
                );
            }
        }
        return;
    }

    if previous.cell || current.cell {
        accumulators.pair(
            cell_damage_bounds(previous),
            cell_damage_bounds(current),
            CrossPlaneDamageKind::Cell,
        );
    }
    if previous.raster || current.raster {
        accumulators.pair(
            visual_damage_bounds(previous),
            visual_damage_bounds(current),
            CrossPlaneDamageKind::Raster,
        );
    }
    if previous.effect || current.effect || geometry_changed {
        accumulators.pair(
            visual_damage_bounds(previous),
            visual_damage_bounds(current),
            CrossPlaneDamageKind::EffectOutset,
        );
    }
    if geometry_changed
        || previous.resource != current.resource
        || previous.raster
        || current.raster
    {
        accumulators.pair(
            visual_damage_bounds(previous),
            visual_damage_bounds(current),
            CrossPlaneDamageKind::Placement,
        );
    }
    if visual_damage_bounds(previous).is_some() {
        accumulators.pair(visual_damage_bounds(previous), None, CrossPlaneDamageKind::Cleanup);
    }
}

pub(super) fn add_removed_damage(node: &DamageNode<'_>, accumulators: &mut DamageAccumulators) {
    if node.cell {
        accumulators.pair(cell_damage_bounds(node), None, CrossPlaneDamageKind::Cell);
    }
    if node.raster {
        accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::Raster);
    }
    if node.effect {
        accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::EffectOutset);
    }
    accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::Placement);
    accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::Cleanup);
}

pub(super) fn add_added_damage(node: &DamageNode<'_>, accumulators: &mut DamageAccumulators) {
    if node.cell {
        accumulators.pair(None, cell_damage_bounds(node), CrossPlaneDamageKind::Cell);
    }
    if node.raster {
        accumulators.pair(None, visual_damage_bounds(node), CrossPlaneDamageKind::Raster);
    }
    if node.effect {
        accumulators.pair(None, visual_damage_bounds(node), CrossPlaneDamageKind::EffectOutset);
    }
    accumulators.pair(None, visual_damage_bounds(node), CrossPlaneDamageKind::Placement);
}

pub(super) fn same_visual_appearance(previous: &PaintNode, current: &PaintNode) -> bool {
    match (previous, current) {
        (PaintNode::Custom(previous), PaintNode::Custom(current)) => previous == current,
        (PaintNode::Path(previous), PaintNode::Path(current)) => previous == current,
        (PaintNode::NativeTextAnchor(previous), PaintNode::NativeTextAnchor(current)) => {
            previous.resource == current.resource
                && previous.baseline == current.baseline
                && previous.policy == current.policy
                && previous.source == current.source
                && previous.promotion == current.promotion
        }
        (PaintNode::CellSurface(previous), PaintNode::CellSurface(current)) => {
            previous.resource == current.resource
        }
        (PaintNode::Rect(previous), PaintNode::Rect(current)) => previous.fill == current.fill,
        (PaintNode::RoundedRect(previous), PaintNode::RoundedRect(current)) => {
            previous.radii == current.radii
                && previous.fill == current.fill
                && previous.stroke == current.stroke
        }
        (PaintNode::Gradient(previous), PaintNode::Gradient(current)) => {
            relative_point(previous.bounds, previous.start)
                == relative_point(current.bounds, current.start)
                && relative_point(previous.bounds, previous.end)
                    == relative_point(current.bounds, current.end)
                && previous.stops == current.stops
                && previous.shape == current.shape
        }
        (PaintNode::Shadow(previous), PaintNode::Shadow(current)) => {
            previous.offset == current.offset
                && previous.blur_radius == current.blur_radius
                && previous.spread == current.spread
                && previous.color == current.color
                && previous.inset == current.inset
        }
        (PaintNode::Image(previous), PaintNode::Image(current)) => {
            previous.resource == current.resource && previous.opacity == current.opacity
        }
        (PaintNode::Clip(previous), PaintNode::Clip(current)) => {
            same_visual_children(&previous.children, &current.children)
        }
        (PaintNode::ClipChain(previous), PaintNode::ClipChain(current)) => {
            same_visual_children(&previous.children, &current.children)
        }
        (PaintNode::Transform(previous), PaintNode::Transform(current)) => {
            same_transform_shape(previous.transform, current.transform)
                && same_visual_children(&previous.children, &current.children)
        }
        (PaintNode::OpacityGroup(previous), PaintNode::OpacityGroup(current)) => {
            previous.opacity == current.opacity
                && same_visual_children(&previous.children, &current.children)
        }
        _ => false,
    }
}

pub(super) fn same_visual_children(previous: &[PaintNode], current: &[PaintNode]) -> bool {
    previous.len() == current.len()
        && previous
            .iter()
            .zip(current)
            .all(|(previous, current)| same_visual_appearance(previous, current))
}

pub(super) fn same_reorder_identity(previous: &PaintNode, current: &PaintNode) -> bool {
    same_visual_appearance(previous, current)
        && node_resource(previous)
            .zip(node_resource(current))
            .is_some_and(|(left, right)| left == right)
}

pub(super) fn visual_effect_changed(previous: &PaintNode, current: &PaintNode) -> bool {
    match (previous, current) {
        (PaintNode::Custom(previous), PaintNode::Custom(current)) => {
            previous.clip() != current.clip() || previous.damage() != current.damage()
        }
        (PaintNode::Clip(previous), PaintNode::Clip(current)) => previous.rect != current.rect,
        (PaintNode::ClipChain(previous), PaintNode::ClipChain(current)) => {
            previous.chain != current.chain
        }
        (PaintNode::Transform(previous), PaintNode::Transform(current)) => {
            previous.transform != current.transform
        }
        (PaintNode::Image(previous), PaintNode::Image(current)) => {
            previous.source != current.source
        }
        _ => false,
    }
}

pub(super) fn same_transform_shape(previous: PaintTransform, current: PaintTransform) -> bool {
    previous.m11 == current.m11
        && previous.m12 == current.m12
        && previous.m21 == current.m21
        && previous.m22 == current.m22
}

pub(super) fn relative_point(bounds: PaintRect, point: PaintPoint) -> (i64, i64) {
    (i64::from(point.x) - i64::from(bounds.x), i64::from(point.y) - i64::from(bounds.y))
}

pub(super) fn node_resource(node: &PaintNode) -> Option<crate::PaintResourceRef> {
    match node {
        PaintNode::NativeTextAnchor(node) => Some(node.resource),
        PaintNode::CellSurface(node) => Some(node.resource),
        PaintNode::Image(node) => Some(node.resource),
        PaintNode::Rect(_)
        | PaintNode::Path(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Custom(_) => None,
        PaintNode::Clip(node) => node.children.iter().find_map(node_resource),
        PaintNode::ClipChain(node) => node.children.iter().find_map(node_resource),
        PaintNode::Transform(node) => node.children.iter().find_map(node_resource),
        PaintNode::OpacityGroup(node) => node.children.iter().find_map(node_resource),
    }
}

pub(super) fn node_has_cell_output(node: &PaintNode) -> bool {
    match node {
        PaintNode::Path(path) => path.alt.as_ref().is_some_and(|alt| !alt.is_empty()),
        PaintNode::Custom(node) => node.fallback().is_some_and(crate::CustomPaintFallback::is_cell),
        PaintNode::NativeTextAnchor(node) => !node.is_promoted(),
        PaintNode::CellSurface(_) => true,
        PaintNode::Clip(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::ClipChain(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::Transform(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::OpacityGroup(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => false,
    }
}

pub(super) fn node_has_raster_output(node: &PaintNode) -> bool {
    match node {
        PaintNode::Custom(node) => node.fallback().is_some_and(|fallback| !fallback.is_cell()),
        PaintNode::NativeTextAnchor(node) => node.is_promoted(),
        PaintNode::CellSurface(_) => false,
        PaintNode::Rect(_)
        | PaintNode::Path(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => true,
        PaintNode::Clip(node) => node.children.iter().any(node_has_raster_output),
        PaintNode::ClipChain(node) => node.children.iter().any(node_has_raster_output),
        PaintNode::Transform(node) => node.children.iter().any(node_has_raster_output),
        PaintNode::OpacityGroup(node) => node.children.iter().any(node_has_raster_output),
    }
}

pub(super) fn node_has_damage_effect(node: &PaintNode) -> bool {
    match node {
        PaintNode::Clip(_)
        | PaintNode::Path(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Shadow(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Custom(_) => true,
        PaintNode::Transform(node) => {
            node.transform != PaintTransform::identity()
                || node.children.iter().any(node_has_damage_effect)
        }
        PaintNode::OpacityGroup(node) => {
            node.opacity != u8::MAX || node.children.iter().any(node_has_damage_effect)
        }
        PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Image(_) => false,
    }
}

pub(super) fn raster_resource_set(
    nodes: &[DamageNode<'_>],
) -> std::collections::BTreeSet<crate::PaintResourceRef> {
    let mut resources = std::collections::BTreeSet::new();
    for node in nodes {
        collect_raster_resources(node.node, &mut resources);
    }
    resources
}

pub(super) fn collect_raster_resources(
    node: &PaintNode,
    resources: &mut std::collections::BTreeSet<crate::PaintResourceRef>,
) {
    match node {
        PaintNode::NativeTextAnchor(node) if node.is_promoted() => {
            resources.insert(node.resource);
        }
        PaintNode::Image(node) => {
            resources.insert(node.resource);
        }
        PaintNode::Clip(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::ClipChain(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::Transform(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::OpacityGroup(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::NativeTextAnchor(_)
        | PaintNode::Path(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Custom(_) => {}
    }
}

pub(super) fn non_empty_damage_rect(
    rect: PaintRect,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        return Ok(None);
    }
    rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    Ok(Some(rect))
}

pub(super) fn validate_damage_rect(rect: PaintRect) -> Result<(), CrossPlaneClipError> {
    non_empty_damage_rect(rect)?.ok_or_else(|| {
        CrossPlaneClipError::geometry("cross-plane damage rectangle must be non-empty")
    })?;
    Ok(())
}

pub(super) fn union_damage_rects(
    rects: &[PaintRect],
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    let mut output = None;
    for rect in rects.iter().copied() {
        validate_damage_rect(rect)?;
        output = Some(match output {
            Some(current) => union_paint(current, rect)?,
            None => rect,
        });
    }
    Ok(output)
}
