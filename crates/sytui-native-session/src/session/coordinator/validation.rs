//! Geometry projection and hit-region validation for the coordinator.

use super::super::{
    AppliedCommit, BindingError, BindingResult, CrossPlaneClipMask, Engine, HitRegion, HostHandle,
    InteractionRect, NativeGeometryHitRegion, NativeGeometryMask, NativeGeometryTarget,
    NativeInteractionGeometry, NodeGeneration, NodeId, PaintRect, PointerEvents, ScrollOffset,
    SessionId, VisualLayer, property_bool, property_text,
};
use sytui_protocol::PropertyValue;

pub(in crate::session) fn native_hit_regions(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
    bind_modal_scopes: bool,
) -> BindingResult<Vec<HitRegion>> {
    let regions = geometry
        .hit_regions
        .iter()
        .map(|region| native_hit_region(engine, region, bind_modal_scopes))
        .collect::<BindingResult<Vec<_>>>()?;
    apply_hit_slop(engine, regions)
}

/// The cell size that converts pixel hit slop when the terminal reported none (the 8x16 cell route).
const REFERENCE_CELL: (u32, u32) = (8, 16);

/// Grows every region whose node has a `hitSlop` property (a minimum hit size in pixels) to the
/// whole cells covering it, clipped to the parent region's visible rectangle.
fn apply_hit_slop(engine: &Engine, mut regions: Vec<HitRegion>) -> BindingResult<Vec<HitRegion>> {
    let (cell_width, cell_height) =
        engine.cell_pixel_metrics().map_or(REFERENCE_CELL, |cell| (cell.width(), cell.height()));
    let first_by_node = regions.iter().enumerate().fold(
        std::collections::BTreeMap::new(),
        |mut by_node, (index, region)| {
            by_node.entry(region.target.node().get()).or_insert(index);
            by_node
        },
    );
    let slop_error =
        |error| BindingError::invalid_input(format!("native hit slop failed: {error}"));
    let mut slops = Vec::with_capacity(regions.len());
    for region in &regions {
        let node = engine.node_ref(region.target).map_err(|error| {
            BindingError::invalid_input(format!("native hit target style failed: {error}"))
        })?;
        let pixels = match node.properties().get("hitSlop") {
            Some(PropertyValue::Integer(pixels)) => u32::try_from(*pixels).ok(),
            _ => None,
        };
        let Some(pixels) = pixels.filter(|pixels| *pixels > 0) else {
            slops.push(None);
            continue;
        };
        let parent = node
            .parent()
            .and_then(|parent| first_by_node.get(&parent.node().get()))
            .map(|index| &regions[*index]);
        let bounds = match parent {
            Some(parent) => parent.visible_bounds().map_err(slop_error)?,
            None => region.rect,
        };
        slops.push(Some(
            region
                .hit_slop_area(pixels.div_ceil(cell_width), pixels.div_ceil(cell_height), bounds)
                .map_err(slop_error)?,
        ));
    }
    for (region, slop) in regions.iter_mut().zip(slops) {
        region.slop = slop;
    }
    Ok(regions)
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(in crate::session) fn native_hit_region(
    engine: &Engine,
    region: &NativeGeometryHitRegion,
    bind_modal_scope: bool,
) -> BindingResult<HitRegion> {
    let target = native_geometry_handle(&region.target, "native hit target")?;
    let owner = native_geometry_handle(&region.owner, "native hit owner")?;
    let mut hit = HitRegion::new(target, owner, native_interaction_rect(&region.rect));
    hit.clip_rect = region.clip_rect.as_ref().map(native_interaction_rect);
    hit.owner_span = region.owner_span.as_ref().map(native_interaction_rect);
    hit.scroll_offset = Some(ScrollOffset::new(
        i64::from(region.scroll_offset.columns),
        i64::from(region.scroll_offset.rows),
    ));
    hit.layer = if region.backdrop || region.modal_scope.is_some() {
        VisualLayer::Modal
    } else {
        VisualLayer::Content
    };
    hit.paint_order = u64::from(region.paint_order);
    hit.visible = region.visible;
    let node = engine.node_ref(target).map_err(|error| {
        BindingError::invalid_input(format!("native hit target style failed: {error}"))
    })?;
    hit.pointer_events =
        match property_text(node.styles(), &["pointerEvents", "pointer-events"]).as_deref() {
            None | Some("auto") => PointerEvents::Auto,
            Some("none") => PointerEvents::None,
            Some(_) => {
                return Err(BindingError::invalid_input(
                    "native hit target pointer-events style is unsupported",
                ));
            }
        };
    hit.disabled =
        property_bool(node.styles(), "disabled") || property_bool(node.properties(), "disabled");
    hit.modal_backdrop = region.backdrop;
    hit.actionable = within_actionable(engine, target, owner);
    hit.modal_scope = bind_modal_scope
        .then_some(region.modal_scope.as_ref())
        .flatten()
        .map(|scope| native_geometry_handle(scope, "native modal scope"))
        .transpose()?;
    if let Some(mask) = region.rounded_mask.as_ref() {
        let shape_generation = mask.shape_generation.parse::<u64>().map_err(|cause| {
            BindingError::invalid_input("native rounded hit mask shape generation is invalid")
                .with_source(&cause)
        })?;
        if shape_generation == 0 {
            return Err(BindingError::invalid_input(
                "native rounded hit mask shape generation must be non-zero",
            ));
        }
        let bounds = PaintRect::new(
            mask.bounds.column,
            mask.bounds.row,
            mask.bounds.width,
            mask.bounds.height,
        );
        if region.clip_rect.as_ref().is_some_and(|clip| {
            native_interaction_rect(clip) != native_interaction_rect(&mask.bounds)
        }) {
            return Err(BindingError::invalid_input(
                "native rounded hit mask bounds do not match its clip bounds",
            ));
        }
        let depth = usize::try_from(mask.depth)
            .map_err(|_| BindingError::invalid_input("native rounded hit mask depth is invalid"))?;
        hit.rounded_mask = Some(
            CrossPlaneClipMask::from_binary_data(bounds, depth, shape_generation, &mask.data)
                .map_err(|error| {
                    BindingError::invalid_input(format!(
                        "native rounded hit mask was rejected: {error}"
                    ))
                })?,
        );
    }
    Ok(hit)
}

/// An element is actionable when it, its semantic owner, or an ancestor owns a
/// callback; decorative nodes only paint and pass the pointer through.
fn within_actionable(engine: &Engine, target: HostHandle, owner: HostHandle) -> bool {
    [target, owner].into_iter().any(|start| {
        let mut current = Some(start);
        while let Some(handle) = current {
            let Ok(node) = engine.node_ref(handle) else { return false };
            if node.callback_token().is_some() {
                return true;
            }
            current = node.parent();
        }
        false
    })
}

pub(in crate::session) fn topmost_modal_scope(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
) -> BindingResult<Option<HostHandle>> {
    let scope = geometry
        .placements
        .iter()
        .filter(|placement| placement.is_overlay && !placement.backdrop)
        .filter_map(|placement| {
            placement
                .modal_scope
                .as_ref()
                .map(|scope| (placement.z_index, placement.source_order, scope.clone()))
        })
        .max_by_key(|(z_index, source_order, _)| (*z_index, *source_order));
    let Some((_, _, scope)) = scope else { return Ok(None) };
    let session = engine
        .session()
        .ok_or_else(|| BindingError::invalid_state("native modal scope has no session"))?;
    let node = scope.native_node.parse::<u64>().map_err(|cause| {
        BindingError::invalid_input("native modal scope node is not an unsigned 64-bit integer")
            .with_source(&cause)
    })?;
    let node = NodeId::new(node).map_err(|cause| {
        BindingError::invalid_input("native modal scope node is invalid").with_source(&cause)
    })?;
    let generation = scope.generation.parse::<u64>().map_err(|cause| {
        BindingError::invalid_input(
            "native modal scope generation is not an unsigned 64-bit integer",
        )
        .with_source(&cause)
    })?;
    let generation = NodeGeneration::new(generation).map_err(|cause| {
        BindingError::invalid_input("native modal scope generation is invalid").with_source(&cause)
    })?;
    Ok(Some(HostHandle::new(session, node, generation)))
}

pub(in crate::session) fn native_geometry_handle(
    target: &NativeGeometryTarget,
    label: &str,
) -> BindingResult<HostHandle> {
    let node = target.native_node.parse::<u64>().map_err(|cause| {
        ({
            BindingError::internal(format!("{label} native node is not an unsigned 64-bit integer"))
        })
        .with_source(&cause)
    })?;
    let generation = target.generation.parse::<u64>().map_err(|cause| {
        ({
            BindingError::internal(format!("{label} generation is not an unsigned 64-bit integer"))
        })
        .with_source(&cause)
    })?;
    let session = SessionId::new(1).map_err(|cause| {
        BindingError::internal("native hit session generation is invalid").with_source(&cause)
    })?;
    let node = NodeId::new(node).map_err(|cause| {
        BindingError::internal(format!("{label} native node is invalid")).with_source(&cause)
    })?;
    let generation = NodeGeneration::new(generation).map_err(|cause| {
        BindingError::internal(format!("{label} generation is invalid")).with_source(&cause)
    })?;
    Ok(HostHandle::new(session, node, generation))
}

pub(in crate::session) fn native_interaction_rect(
    rect: &crate::NativeGeometryRect,
) -> InteractionRect {
    InteractionRect::new(i64::from(rect.column), i64::from(rect.row), rect.width, rect.height)
}

pub(in crate::session) fn same_geometry_target(
    left: &NativeGeometryTarget,
    right: &NativeGeometryTarget,
) -> bool {
    left.node == right.node
        && left.generation == right.generation
        && left.native_node == right.native_node
}

#[expect(
    clippy::too_many_arguments,
    reason = "The witness fields are intentionally explicit at this trust boundary."
)]
pub(in crate::session) fn ensure_hit_witness(
    transaction: &str,
    session_generation: &str,
    scene_revision: &str,
    root_epoch: &str,
    columns: u32,
    rows: u32,
    geometry_hash: &str,
    applied: &AppliedCommit,
) -> BindingResult<()> {
    let current = &applied.applied;
    if transaction != current.transaction
        || session_generation != current.session_generation
        || scene_revision != current.scene_revision
        || root_epoch != current.root_epoch
        || columns != current.columns
        || rows != current.rows
        || geometry_hash != current.geometry.geometry_hash
    {
        return Err(BindingError::invalid_input("native hit-test commit witness is stale"));
    }
    Ok(())
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(in crate::session) fn native_rounded_mask(
    mask: &NativeGeometryMask,
    clip_rect: Option<&crate::NativeGeometryRect>,
) -> BindingResult<CrossPlaneClipMask> {
    let shape_generation = mask.shape_generation.parse::<u64>().map_err(|cause| {
        BindingError::invalid_input("native rounded hit mask shape generation is invalid")
            .with_source(&cause)
    })?;
    if shape_generation == 0 {
        return Err(BindingError::invalid_input(
            "native rounded hit mask shape generation must be non-zero",
        ));
    }
    if clip_rect
        .is_some_and(|clip| native_interaction_rect(clip) != native_interaction_rect(&mask.bounds))
    {
        return Err(BindingError::invalid_input(
            "native rounded hit mask bounds do not match its clip bounds",
        ));
    }
    let expected_pixels = u64::from(mask.bounds.width)
        .checked_mul(u64::from(mask.bounds.height))
        .and_then(|pixels| usize::try_from(pixels).ok())
        .ok_or_else(|| BindingError::invalid_input("native rounded hit mask bounds are invalid"))?;
    if expected_pixels != mask.data.len() {
        return Err(BindingError::invalid_input(
            "native rounded hit mask data length does not match its bounds",
        ));
    }
    let bounds =
        PaintRect::new(mask.bounds.column, mask.bounds.row, mask.bounds.width, mask.bounds.height);
    let depth = usize::try_from(mask.depth)
        .map_err(|_| BindingError::invalid_input("native rounded hit mask depth is invalid"))?;
    CrossPlaneClipMask::from_binary_data(bounds, depth, shape_generation, &mask.data).map_err(
        |error| {
            BindingError::invalid_input(format!("native rounded hit mask was rejected: {error}"))
        },
    )
}
