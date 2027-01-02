//! Geometry projection and hit-region validation for the coordinator.

use super::super::{
    AppliedCommit, BindingError, BindingResult, CrossPlaneClipMask, Engine, HitRegion, HostHandle,
    InteractionRect, NativeGeometryHitRegion, NativeGeometryMask, NativeGeometryTarget,
    NodeGeneration, NodeId, PaintRect, PointerEvents, ScrollOffset, SessionId, VisualLayer,
    property_bool,
};
use crate::types::KeptGeometry;
use sytui_engine::{
    DrawnHit, ExactArea, HalfRows, IdMap, LayoutResult, NodeSnapshotRef, VisitStage, count_visits,
};
use sytui_protocol::PropertyValue;

/// The hit regions of what shows of `layout`, whose geometry is `kept`: nothing else can take the
/// pointer.
pub(super) fn shown_hit_regions(
    engine: &Engine,
    kept: &KeptGeometry,
    layout: &LayoutResult,
    half_rows: Option<&HalfRows<'_>>,
) -> BindingResult<Vec<HitRegion>> {
    let bind_modal_scopes = kept.top_scope().is_some();
    let shown: Vec<_> = kept
        .shown()
        .into_iter()
        .filter_map(|index| Some((index, kept.hit_region(index)?)))
        .collect();
    let mut facts = HitNodeFacts::around(
        engine,
        shown.iter().flat_map(|(_, region)| {
            [region.target.native_node.get(), region.owner.native_node.get()]
        }),
    );
    let mut regions = Vec::with_capacity(shown.len());
    for (index, region) in &shown {
        let (mut hit, slop_pixels) = native_hit_region(&mut facts, region, bind_modal_scopes)?;
        let drawn = kept.drawn_hit(*index).filter(|_| hit.parts.is_none());
        if let Some(drawn) = drawn {
            put_where_drawn(engine, kept, &mut hit, &drawn);
        } else if hit.parts.is_none() {
            hit.exact = kept.shown_at(*index).and_then(|at| exact_area(layout, half_rows, at));
        }
        if let Some(pixels) = slop_pixels {
            hit.slop = Some(hit_slop_area(engine, kept, &hit, pixels)?);
        }
        regions.push(hit);
    }
    Ok(regions)
}

/// Lets `hit` be where its box is `drawn` by the transforms around it.
fn put_where_drawn(engine: &Engine, kept: &KeptGeometry, hit: &mut HitRegion, drawn: &DrawnHit) {
    hit.rect = interaction_rect(drawn.rect);
    hit.clip_rect = drawn.clipped_rect.map(interaction_rect);
    hit.visible = drawn.clipped_rect.is_some();
    let owner = kept.position_of(hit.owner.node().get()).and_then(|owner| kept.drawn_hit(owner));
    if hit.owner == hit.target {
        hit.owner_span = hit.clip_rect;
    } else if let Some(owner) = owner {
        hit.owner_span = owner.touched.map(interaction_rect);
    }
    hit.exact = engine.cell_pixel_metrics().map(|cell| {
        let [left, top, right, bottom] = drawn.pixels.map(i64::from);
        ExactArea {
            left: pixel_edge(left, cell.width()),
            top: pixel_edge(top, cell.height()),
            right: pixel_edge(right, cell.width()),
            bottom: pixel_edge(bottom, cell.height()),
        }
    });
}

fn interaction_rect(rect: sytui_engine::LayoutRect) -> InteractionRect {
    InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
}

/// A pixel in 256ths of a cell of `cell` pixels.
fn pixel_edge(pixel: i64, cell: u32) -> i64 {
    (pixel * 256).div_euclid(i64::from(cell.max(1)))
}

/// The visible part of the box at `index` in the cells of a pointer that reports pixels; `None`
/// where the box is drawn on its cells.
fn exact_area(
    layout: &LayoutResult,
    half_rows: Option<&HalfRows<'_>>,
    index: usize,
) -> Option<ExactArea> {
    let placements = &layout.placements;
    let part = |at: i32, size: u32, cell: u32| {
        (pixel_edge(at.into(), cell), pixel_edge(i64::from(at) + i64::from(size), cell))
    };
    let ((left, right), (top, bottom)) = if let Some(solved) = placements.exact_at(index) {
        let units = placements.units();
        let pixels = units.pixel_rect(solved.clipped_rect?);
        let (width, height) = units.cell_pixels();
        (part(pixels.x, pixels.width, width), part(pixels.y, pixels.height, height))
    } else {
        let half_rows = half_rows?;
        let placement = placements.at(index)?;
        let clip = placement.clipped_rect?;
        let height = half_rows.cell().height();
        let (top, bottom) = half_rows.visible_rows(index, &placement)?;
        (part(clip.x, clip.width, 1), (pixel_edge(top, height), pixel_edge(bottom, height)))
    };
    Some(ExactArea { left, top, right, bottom })
}

/// The cell size that converts pixel hit slop when the terminal reported none (the 8x16 cell route).
const REFERENCE_CELL: (u32, u32) = (8, 16);

/// The hit area of `hit`, whose node asks for `pixels`: the whole cells covering that many,
/// clipped to the visible rectangle of the region of its parent, which can be out of view itself.
fn hit_slop_area(
    engine: &Engine,
    kept: &KeptGeometry,
    hit: &HitRegion,
    pixels: u32,
) -> BindingResult<InteractionRect> {
    let slop_error =
        |error| BindingError::invalid_input(format!("native hit slop failed: {error}"));
    let (cell_width, cell_height) =
        engine.cell_pixel_metrics().map_or(REFERENCE_CELL, |cell| (cell.width(), cell.height()));
    let node = engine.node_ref(hit.target).map_err(|error| {
        BindingError::invalid_input(format!("native hit target style failed: {error}"))
    })?;
    let parent = node.parent_id().map(NodeId::get);
    let drawn = parent
        .and_then(|parent| kept.drawn_hit(kept.position_of(parent)?))
        .and_then(|parent| parent.clipped_rect);
    let bounds = match parent.and_then(|parent| kept.region_of(parent)) {
        Some(_) if let Some(shown) = drawn => interaction_rect(shown),
        Some(parent) => {
            let clip_rect = parent.clip_rect.as_ref().map(native_interaction_rect);
            let rect = native_interaction_rect(&parent.rect);
            HitRegion { clip_rect, ..HitRegion::new(hit.target, hit.target, rect) }
                .visible_bounds()
                .map_err(slop_error)?
        }
        None => hit.rect,
    };
    let (columns, rows) = (pixels.div_ceil(cell_width), pixels.div_ceil(cell_height));
    hit.hit_slop_area(columns, rows, bounds).map_err(slop_error)
}

/// The minimum hit size in pixels a node asks for.
fn hit_slop_pixels(node: &NodeSnapshotRef<'_>) -> Option<u32> {
    match node.properties().get("hitSlop") {
        Some(PropertyValue::Integer(pixels)) => u32::try_from(*pixels).ok(),
        _ => None,
    }
    .filter(|pixels| *pixels > 0)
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
    hit.paint_order = region.paint_order.cast_unsigned();
    hit.visible = region.visible;
    let node = facts.target(target)?;
    let slop_pixels = node.slop_pixels;
    hit.disabled = node.disabled;
    hit.pointer_events = facts.pointer_events(target).ok_or_else(|| {
        BindingError::invalid_input("native hit target pointer-events style is unsupported")
    })?;
    hit.modal_backdrop = region.backdrop;
    hit.actionable = facts.within_actionable(target, owner);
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
    /// The node's own `pointer-events` style; unset inherits the parent's.
    pointer_events: Option<OwnPointerEvents>,
    /// Whether the node's own `visibility` hides it; unset inherits the parent's.
    hidden: Option<bool>,
    disabled: bool,
    slop_pixels: Option<u32>,
}

impl NodeFacts {
    fn of(node: &NodeSnapshotRef<'_>) -> Self {
        let word = |name: &str| match node.styles().get(name) {
            Some(PropertyValue::Text(value)) => Some(value.as_str()),
            _ => None,
        };
        let pointer_events = word("pointerEvents").or_else(|| word("pointer-events"));
        Self {
            generation: node.handle().generation().get(),
            parent: node.parent_id().map(NodeId::get),
            actionable: node.callback_token().is_some()
                || property_bool(node.properties(), "actionable"),
            pointer_events: pointer_events.map(|value| match value {
                "auto" => Some(PointerEvents::Auto),
                "none" => Some(PointerEvents::None),
                _ => None,
            }),
            hidden: word("visibility").map(|value| value == "hidden"),
            disabled: property_bool(node.styles(), "disabled")
                || property_bool(node.properties(), "disabled"),
            slop_pixels: hit_slop_pixels(node),
        }
    }
}

/// The facts of the nodes around the regions, and whether each is actionable, remembered per node so the regions of one subtree share one walk up
/// the tree.
struct HitNodeFacts {
    nodes: IdMap<u64, NodeFacts>,
    actionable: IdMap<u64, bool>,
}

impl HitNodeFacts {
    /// The facts of `targets` and everything around them.
    fn around(engine: &Engine, targets: impl Iterator<Item = u64>) -> Self {
        let mut nodes = IdMap::default();
        for target in targets {
            let mut next = NodeId::new(target).ok();
            while let Some(id) = next.filter(|id| !nodes.contains_key(&id.get()))
                && let Some(node) = engine.scene_node(id)
            {
                nodes.insert(id.get(), NodeFacts::of(&node));
                next = node.parent_id();
            }
        }
        count_visits(VisitStage::HitRegions, nodes.len());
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
