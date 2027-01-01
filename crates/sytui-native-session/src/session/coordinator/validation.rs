//! Geometry projection and hit-region validation for the coordinator.

use super::super::{
    AppliedCommit, BindingError, BindingResult, CrossPlaneClipMask, Engine, HitRegion, HostHandle,
    InteractionRect, NativeGeometryHitRegion, NativeGeometryMask, NativeGeometryTarget,
    NativeInteractionGeometry, NodeGeneration, NodeId, PaintRect, PointerEvents, ScrollOffset,
    SessionId, VisualLayer, property_bool,
};
use crate::types::{IdMap, presented_at};
use sytui_engine::{
    ExactArea, HalfRows, HitTestIndex, LayoutOverlay, LayoutPlacements, LayoutResult, LayoutUnits,
    NodeSnapshotRef, VisitStage, count_visits,
};
use sytui_protocol::PropertyValue;

pub(in crate::session) fn native_hit_regions(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
    (layout, overlays, half_rows): (&LayoutResult, &[LayoutOverlay], Option<&HalfRows>),
    bind_modal_scopes: bool,
) -> BindingResult<Vec<HitRegion>> {
    let mut facts = HitNodeFacts::of(engine);
    let mut slops = Vec::new();
    let mut regions = Vec::with_capacity(geometry.hit_regions.len());
    for (index, region) in geometry.hit_regions.iter().enumerate() {
        let (hit, slop_pixels) = native_hit_region(&mut facts, region, bind_modal_scopes)?;
        if let Some(pixels) = slop_pixels {
            slops.push((index, pixels));
        }
        regions.push(hit);
    }
    if let Some(areas) = ExactAreas::of(layout, overlays, half_rows) {
        for region in &mut regions {
            region.exact = areas.of_region(region);
        }
    }
    apply_hit_slop(engine, regions, &slops)
}

/// How the boxes of a layout are drawn off their cells.
enum Drawn<'a> {
    /// They were solved in pixels.
    Solved(LayoutUnits, &'a LayoutPlacements),
    /// They are half a row off their cells.
    HalfRows(&'a HalfRows),
}

/// Where the boxes of a layout are drawn, for pointers that report pixels; absent where all of
/// them are drawn on their cells.
struct ExactAreas<'a> {
    drawn: Drawn<'a>,
    cells: &'a LayoutPlacements,
    by_node: IdMap<u64, usize>,
}

impl<'a> ExactAreas<'a> {
    fn of(
        layout: &'a LayoutResult,
        overlays: &[LayoutOverlay],
        half_rows: Option<&'a HalfRows>,
    ) -> Option<Self> {
        let cells = &layout.placements;
        let drawn = match cells.exact() {
            Some((units, solved)) => Drawn::Solved(units, solved),
            None => Drawn::HalfRows(half_rows?),
        };
        let boxes = cells.iter().enumerate().filter(|(_, placement)| !placement.is_overlay);
        let boxes = boxes.map(|(index, placement)| (placement.id, index));
        let by_node = boxes.chain(presented_at(cells, overlays)).collect();
        Some(Self { drawn, cells, by_node })
    }

    /// The visible part of the box `region` stands for; `None` where the box is on its cells, and
    /// where the region is something else, such as the lines of an inline element.
    fn of_region(&self, region: &HitRegion) -> Option<ExactArea> {
        let index = *self.by_node.get(&region.target.node().get())?;
        let placement = self.cells.get(index)?;
        let clip = placement.clipped_rect?;
        let clip = InteractionRect::new(clip.x.into(), clip.y.into(), clip.width, clip.height);
        if region.parts.is_some() || region.clip_rect != Some(clip) {
            return None;
        }
        let edge = |pixel: i64, cell: u32| (pixel * 256).div_euclid(i64::from(cell.max(1)));
        let part = |at: i32, size: u32, cell: u32| {
            (edge(at.into(), cell), edge(i64::from(at) + i64::from(size), cell))
        };
        let ((left, right), (top, bottom)) = match &self.drawn {
            Drawn::Solved(units, solved) => {
                let pixels = units.pixel_rect(solved.get(index)?.clipped_rect?);
                let (width, height) = units.cell_pixels();
                (part(pixels.x, pixels.width, width), part(pixels.y, pixels.height, height))
            }
            Drawn::HalfRows(half_rows) => {
                let height = half_rows.cell().height();
                let (top, bottom) = half_rows.visible_rows(index, placement)?;
                let columns = (clip.column * 256, (clip.column + i64::from(clip.width)) * 256);
                (columns, (edge(top, height), edge(bottom, height)))
            }
        };
        Some(ExactArea { left, top, right, bottom })
    }
}

/// The geometry of `layout` patched from `base`, the presented geometry, with the engine's
/// retained hit regions moved to match; `None` when the layout is not a patch of `base` or the
/// retained regions do not pair with its regions, leaving the engine untouched.
pub(in crate::session) fn patch_hit_geometry(
    engine: &mut Engine,
    base: &NativeInteractionGeometry,
    layout: &sytui_engine::LayoutResult,
    scroll_anchors: &[sytui_engine::LayoutVisibleChildAnchor],
    witness: crate::NativeGeometryWitness,
) -> Option<BindingResult<NativeInteractionGeometry>> {
    let retained = engine.hit_test_snapshot();
    if retained.region_count() != base.hit_regions.len() {
        return None;
    }
    let half_rows = engine.half_rows(layout);
    let patch = base.patched((layout, half_rows.as_ref()), scroll_anchors, witness)?;
    // No overlay is shown over a patched geometry.
    let areas = ExactAreas::of(layout, &[], half_rows.as_ref());
    let mut updates = Vec::with_capacity(patch.moved_regions.len());
    for index in &patch.moved_regions {
        let (Some(held), Some(moved)) =
            (retained.region(*index), patch.geometry.hit_regions.get(*index))
        else {
            return None;
        };
        let mut region = held.clone();
        region.rect = native_interaction_rect(&moved.rect);
        region.clip_rect = moved.clip_rect.as_ref().map(native_interaction_rect);
        region.owner_span = moved.owner_span.as_ref().map(native_interaction_rect);
        region.parts = moved.parts.as_deref().map(native_parts);
        region.visible = moved.visible;
        region.exact = areas.as_ref().and_then(|areas| areas.of_region(&region));
        updates.push((*index, region));
    }
    // A box can move by less than a cell where its cells stay the same, and has no area of its own
    // once it is drawn on its cells again.
    let had_areas = retained.has_exact();
    if areas.is_some() || had_areas {
        let moved = &patch.moved_regions;
        for index in (0..retained.region_count()).filter(|at| moved.binary_search(at).is_err()) {
            let held = retained.region(index)?;
            let exact = areas.as_ref().and_then(|areas| areas.of_region(held));
            if exact != held.exact {
                updates.push((index, HitRegion { exact, ..held.clone() }));
            }
        }
    }
    if !patch.moved_regions.is_empty()
        && let Err(error) = regrow_hit_slop(engine, &retained, &mut updates)
    {
        return Some(Err(error));
    }
    drop(retained);
    Some(engine.replace_hit_regions_at(updates).map(|()| patch.geometry).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry patch failed: {error}"))
    }))
}

/// The cell size that converts pixel hit slop when the terminal reported none (the 8x16 cell route).
const REFERENCE_CELL: (u32, u32) = (8, 16);

/// Grows every region whose node has a `hitSlop` property to its [`hit_slop_areas`]. `slops` lists
/// the `(region index, pixels)` of those regions, found while the regions were built.
fn apply_hit_slop(
    engine: &Engine,
    mut regions: Vec<HitRegion>,
    slops: &[(usize, u32)],
) -> BindingResult<Vec<HitRegion>> {
    let areas = hit_slop_areas(engine, slops, regions.len(), |index| regions.get(index))?;
    for (index, area) in areas {
        regions[index].slop = Some(area);
    }
    Ok(regions)
}

/// Grows the `retained` regions again that have a hit slop, with `updates` in place: such an area
/// follows its parent's bounds, so a move of one region can change that of another.
fn regrow_hit_slop(
    engine: &Engine,
    retained: &HitTestIndex,
    updates: &mut Vec<(usize, HitRegion)>,
) -> BindingResult<()> {
    let count = retained.region_count();
    let mut slops = Vec::new();
    for index in 0..count {
        if let Some(region) = retained.region(index).filter(|region| region.slop.is_some())
            && let Some(pixels) = hit_slop_pixels(&hit_slop_node(engine, region)?)
        {
            slops.push((index, pixels));
        }
    }
    if slops.is_empty() {
        return Ok(());
    }
    let mut moved = updates
        .iter()
        .enumerate()
        .map(|(at, (index, _))| (*index, at))
        .collect::<std::collections::HashMap<_, _>>();
    let areas = hit_slop_areas(engine, &slops, count, |index| match moved.get(&index) {
        Some(at) => updates.get(*at).map(|(_, region)| region),
        None => retained.region(index),
    })?;
    for (index, area) in areas {
        let slop = Some(area);
        if let Some(at) = moved.get(&index) {
            updates[*at].1.slop = slop;
        } else if let Some(held) = retained.region(index).filter(|held| held.slop != slop) {
            moved.insert(index, updates.len());
            updates.push((index, HitRegion { slop, ..held.clone() }));
        }
    }
    Ok(())
}

fn hit_slop_node<'a>(engine: &'a Engine, region: &HitRegion) -> BindingResult<NodeSnapshotRef<'a>> {
    engine.node_ref(region.target).map_err(|error| {
        BindingError::invalid_input(format!("native hit target style failed: {error}"))
    })
}

/// The minimum hit size in pixels a node asks for.
fn hit_slop_pixels(node: &NodeSnapshotRef<'_>) -> Option<u32> {
    match node.properties().get("hitSlop") {
        Some(PropertyValue::Integer(pixels)) => u32::try_from(*pixels).ok(),
        _ => None,
    }
    .filter(|pixels| *pixels > 0)
}

/// The hit area of each region in `slops`, `(region index, pixels)`: the whole cells covering that
/// many pixels, clipped to the parent region's visible rectangle. `region` gives each of the
/// `count` regions.
fn hit_slop_areas<'r>(
    engine: &Engine,
    slops: &[(usize, u32)],
    count: usize,
    region: impl Fn(usize) -> Option<&'r HitRegion>,
) -> BindingResult<Vec<(usize, InteractionRect)>> {
    if slops.is_empty() {
        return Ok(Vec::new());
    }
    let (cell_width, cell_height) =
        engine.cell_pixel_metrics().map_or(REFERENCE_CELL, |cell| (cell.width(), cell.height()));
    let mut grown = Vec::with_capacity(slops.len());
    // The first region of each parent, the one its visible rectangle is read from.
    let mut parents = IdMap::<u64, Option<&HitRegion>>::default();
    for (index, pixels) in slops {
        let Some(held) = region(*index) else { continue };
        let parent = hit_slop_node(engine, held)?.parent_id().map(NodeId::get);
        if let Some(parent) = parent {
            parents.insert(parent, None);
        }
        grown.push((*index, held, *pixels, parent));
    }
    for index in 0..count {
        if let Some(held) = region(index)
            && let Some(first) = parents.get_mut(&held.target.node().get())
        {
            first.get_or_insert(held);
        }
    }
    let slop_error =
        |error| BindingError::invalid_input(format!("native hit slop failed: {error}"));
    grown
        .into_iter()
        .map(|(index, held, pixels, parent)| {
            let bounds = match parent.and_then(|parent| parents.get(&parent).copied().flatten()) {
                Some(parent) => parent.visible_bounds().map_err(slop_error)?,
                None => held.rect,
            };
            let (columns, rows) = (pixels.div_ceil(cell_width), pixels.div_ceil(cell_height));
            let area = held.hit_slop_area(columns, rows, bounds).map_err(slop_error)?;
            Ok((index, area))
        })
        .collect()
}

/// The hit region of `region` and the `hitSlop` pixels its node asks for, if any.
fn native_hit_region(
    facts: &mut HitNodeFacts,
    region: &NativeGeometryHitRegion,
    bind_modal_scope: bool,
) -> BindingResult<(HitRegion, Option<u32>)> {
    let target = native_geometry_handle(&region.target, "native hit target")?;
    let owner = native_geometry_handle(&region.owner, "native hit owner")?;
    let mut hit = HitRegion::new(target, owner, native_interaction_rect(&region.rect));
    hit.clip_rect = region.clip_rect.as_ref().map(native_interaction_rect);
    hit.owner_span = region.owner_span.as_ref().map(native_interaction_rect);
    hit.parts = region.parts.as_deref().map(native_parts);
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
    let node = facts.target(target)?;
    let slop_pixels = node.slop_pixels;
    hit.disabled = node.disabled;
    hit.pointer_events = facts.pointer_events(target).ok_or_else(|| {
        BindingError::invalid_input("native hit target pointer-events style is unsupported")
    })?;
    hit.modal_backdrop = region.backdrop;
    hit.actionable = facts.within_actionable(target, owner);
    hit.surface = facts.nearest(target, |node| node.overlay);
    hit.modal_scope = bind_modal_scope
        .then_some(region.modal_scope.as_ref())
        .flatten()
        .map(|scope| native_geometry_handle(scope, "native modal scope"))
        .transpose()?;
    hit.rounded_mask = region
        .rounded_mask
        .as_ref()
        .map(|mask| native_rounded_mask(mask, region.clip_rect.as_ref()))
        .transpose()?;
    Ok((hit, slop_pixels))
}

/// A `pointer-events` value a node declares; `None` is one hit testing does not support.
type OwnPointerEvents = Option<PointerEvents>;

/// What a hit region reads of its node.
struct NodeFacts {
    generation: u64,
    parent: Option<u64>,
    actionable: bool,
    /// The node's own ID when it is an overlay.
    overlay: Option<NodeId>,
    /// The node's own `pointer-events` style; unset inherits the parent's.
    pointer_events: Option<OwnPointerEvents>,
    /// Whether the node's own `visibility` hides it; unset inherits the parent's.
    hidden: Option<bool>,
    disabled: bool,
    slop_pixels: Option<u32>,
}

/// The facts of every node, read in one pass over the tree, and whether each is actionable,
/// remembered per node so the regions of one subtree share one walk up the tree.
struct HitNodeFacts {
    nodes: IdMap<u64, NodeFacts>,
    actionable: IdMap<u64, bool>,
}

impl HitNodeFacts {
    fn of(engine: &Engine) -> Self {
        let mut nodes = IdMap::default();
        count_visits(VisitStage::HitRegions, engine.node_count());
        engine.visit_nodes(|node| {
            let pointer_events = ["pointerEvents", "pointer-events"]
                .iter()
                .find_map(|name| match node.styles().get(*name) {
                    Some(PropertyValue::Text(value)) => Some(value.as_str()),
                    _ => None,
                })
                .map(|value| match value {
                    "auto" => Some(PointerEvents::Auto),
                    "none" => Some(PointerEvents::None),
                    _ => None,
                });
            let slop_pixels = hit_slop_pixels(&node);
            nodes.insert(
                node.handle().node().get(),
                NodeFacts {
                    generation: node.handle().generation().get(),
                    parent: node.parent_id().map(NodeId::get),
                    actionable: node.callback_token().is_some()
                        || property_bool(node.properties(), "actionable"),
                    overlay: property_bool(node.properties(), "overlay")
                        .then(|| node.handle().node()),
                    pointer_events,
                    hidden: match node.styles().get("visibility") {
                        Some(PropertyValue::Text(value)) => Some(value.as_str() == "hidden"),
                        _ => None,
                    },
                    disabled: property_bool(node.styles(), "disabled")
                        || property_bool(node.properties(), "disabled"),
                    slop_pixels,
                },
            );
        });
        Self { nodes, actionable: IdMap::default() }
    }

    /// The facts of `handle`'s node, refused as `Engine::node_ref` refuses a stale or absent one.
    fn target(&self, handle: HostHandle) -> BindingResult<&NodeFacts> {
        let refusal = |reason: &str| {
            BindingError::invalid_input(format!("native hit target style failed: {reason}"))
        };
        let node = self
            .nodes
            .get(&handle.node().get())
            .ok_or_else(|| refusal("retained node does not exist"))?;
        if node.generation != handle.generation().get() {
            return Err(refusal("retained node generation is stale"));
        }
        Ok(node)
    }

    /// `pointer-events` of `target` as CSS inherits it. A hidden node takes no pointer.
    fn pointer_events(&self, target: HostHandle) -> Option<PointerEvents> {
        if self.nearest(target, |node| node.hidden).unwrap_or(false) {
            return Some(PointerEvents::None);
        }
        self.nearest(target, |node| node.pointer_events).unwrap_or(Some(PointerEvents::Auto))
    }

    /// The nearest declaration of an inherited style, from `target` on the way up.
    fn nearest<T>(
        &self,
        target: HostHandle,
        declared: impl Fn(&NodeFacts) -> Option<T>,
    ) -> Option<T> {
        let mut current = self.nodes.get(&target.node().get());
        while let Some(node) = current {
            if let Some(value) = declared(node) {
                return Some(value);
            }
            current = node.parent.and_then(|parent| self.nodes.get(&parent));
        }
        None
    }

    /// An element is actionable when it, its semantic owner, or an ancestor takes a press or
    /// owns a callback; decorative nodes only paint and pass the pointer through.
    fn within_actionable(&mut self, target: HostHandle, owner: HostHandle) -> bool {
        [target, owner].into_iter().any(|start| self.chain(start))
    }

    fn chain(&mut self, start: HostHandle) -> bool {
        if self.target(start).is_err() {
            return false;
        }
        let mut walked = Vec::new();
        let mut current = Some(start.node().get());
        let mut found = false;
        while let Some(id) = current {
            if let Some(known) = self.actionable.get(&id) {
                found = *known;
                break;
            }
            walked.push(id);
            let Some(node) = self.nodes.get(&id) else { break };
            if node.actionable {
                found = true;
                break;
            }
            current = node.parent;
        }
        for id in walked {
            self.actionable.insert(id, found);
        }
        found
    }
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
                .map(|scope| (placement.z_index, placement.source_order, scope))
        })
        .max_by_key(|(z_index, source_order, _)| (*z_index, *source_order));
    let Some((_, _, scope)) = scope else { return Ok(None) };
    let session = engine
        .session()
        .ok_or_else(|| BindingError::invalid_state("native modal scope has no session"))?;
    let node = NodeId::new(scope.native_node.get()).map_err(|cause| {
        BindingError::invalid_input("native modal scope node is invalid").with_source(&cause)
    })?;
    let generation = NodeGeneration::new(scope.generation.get()).map_err(|cause| {
        BindingError::invalid_input("native modal scope generation is invalid").with_source(&cause)
    })?;
    Ok(Some(HostHandle::new(session, node, generation)))
}

pub(in crate::session) fn native_geometry_handle(
    target: &NativeGeometryTarget,
    label: &str,
) -> BindingResult<HostHandle> {
    let session = SessionId::new(1).map_err(|cause| {
        BindingError::internal("native hit session generation is invalid").with_source(&cause)
    })?;
    let node = NodeId::new(target.native_node.get()).map_err(|cause| {
        BindingError::internal(format!("{label} native node is invalid")).with_source(&cause)
    })?;
    let generation = NodeGeneration::new(target.generation.get()).map_err(|cause| {
        BindingError::internal(format!("{label} generation is invalid")).with_source(&cause)
    })?;
    Ok(HostHandle::new(session, node, generation))
}

pub(in crate::session) fn native_interaction_rect(
    rect: &crate::NativeGeometryRect,
) -> InteractionRect {
    InteractionRect::new(i64::from(rect.column), i64::from(rect.row), rect.width, rect.height)
}

fn native_parts(parts: &[crate::NativeGeometryRect]) -> Vec<InteractionRect> {
    parts.iter().map(native_interaction_rect).collect()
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
