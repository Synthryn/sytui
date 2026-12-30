//! Conversion of layout and hit-test results to native geometry records.

use std::{
    collections::{BTreeMap, BTreeSet},
    hash::BuildHasherDefault,
};

use sytui_engine::{
    HalfRows, LayoutOverlay, LayoutPlacement, LayoutRect, LayoutResult, LayoutScrollMargin,
    LayoutScrollPadding, LayoutVisibleChildAnchor,
};

use crate::error::{BindingError, BindingResult};

use super::super::id_map::{IdMap, IdSet};
use super::super::{
    ChunkedList, NativeGeometryAxes, NativeGeometryHitRegion, NativeGeometryPixelBox,
    NativeGeometryPlacement, NativeGeometryRect, NativeGeometryScroll, NativeGeometrySides,
    NativeGeometrySize, NativeGeometryTarget, NativeGeometryVisibleChildAnchor,
    NativeGeometryWitness, NativeId, NativeInteractionGeometry, NativePointerEvents, TargetBinding,
};

impl NativeInteractionGeometry {
    pub(crate) fn from_layout(
        drawn: (&LayoutResult, Option<&HalfRows>),
        scroll_anchors: &[LayoutVisibleChildAnchor],
        transaction: u64,
        session_generation: u64,
        scene_revision: u64,
        root_epoch: u64,
        overlay_context: (&BTreeSet<u64>, &[LayoutOverlay]),
    ) -> BindingResult<Self> {
        let layout = drawn.0;
        let (backdrop_ids, overlays) = overlay_context;
        let reported = &layout.placements;
        let projected = projected_retained_placements(reported, overlays)?;
        let mut visible_anchors =
            visible_scroll_anchors_by_owner(reported, scroll_anchors, &projected)?;
        let modal_scopes = derive_modal_scopes(reported, backdrop_ids)?;
        let presented = presented_at(reported, overlays).collect::<IdMap<_, _>>();
        let placements = reported
            .iter()
            .enumerate()
            .map(|(index, placement)| {
                let shown = projected.get(&placement.id).unwrap_or(placement);
                let native = native_geometry_placement(
                    shown,
                    backdrop_ids,
                    &modal_scopes,
                    reported,
                    visible_anchors.remove(&(placement.id, placement.generation)),
                )?;
                let index = presented.get(&placement.id).copied().unwrap_or(index);
                let pixel_box = native_pixel_box(drawn, index, shown.rect);
                Ok(NativeGeometryPlacement { pixel_box, ..native })
            })
            .collect::<BindingResult<Vec<_>>>()?;
        Ok(Self {
            geometry_hash: layout.geometry_hash().to_string(),
            witness: NativeGeometryWitness {
                transaction: transaction.to_string(),
                session_generation: session_generation.to_string(),
                scene_revision: scene_revision.to_string(),
                root_epoch: root_epoch.to_string(),
                columns: layout.viewport.columns,
                rows: layout.viewport.rows,
            },
            active_conditions: layout.active_conditions.clone(),
            placements: placements.into(),
            hit_regions: ChunkedList::default(),
            packed: None,
        })
    }

    /// `paint_levels` holds the engine's resolved paint level of each placement, in
    /// placement order; a missing level ranks as in-flow content.
    pub(crate) fn bind_targets(
        &self,
        bindings: &[TargetBinding],
        paint_levels: &[i32],
    ) -> BindingResult<Self> {
        if bindings.is_empty() {
            return Ok(self.clone());
        }
        let source = self.placements.to_vec();
        let index_by_native = placement_index_by_native(&source);
        let by_native = live_target_bindings(bindings, &source, &index_by_native)?;
        let placements = bound_placements(&source, &by_native)?;
        let hit_regions = bound_hit_regions(&source, paint_levels, &by_native, &index_by_native);
        Ok(Self {
            geometry_hash: self.geometry_hash.clone(),
            witness: self.witness.clone(),
            active_conditions: self.active_conditions.clone(),
            placements: placements.into(),
            hit_regions: hit_regions.into(),
            packed: None,
        })
    }

    /// The header of this snapshot under `witness`, with no entries: the stand-in for a
    /// snapshot that is shared with an earlier commit instead of rebuilt.
    pub(crate) fn without_entries(&self, witness: NativeGeometryWitness) -> Self {
        Self {
            geometry_hash: self.geometry_hash.clone(),
            witness,
            active_conditions: self.active_conditions.clone(),
            placements: ChunkedList::default(),
            hit_regions: ChunkedList::default(),
            packed: None,
        }
    }

    pub(crate) fn witness_matches(
        &self,
        transaction: u64,
        session_generation: u64,
        scene_revision: u64,
        root_epoch: u64,
        columns: u16,
        rows: u32,
    ) -> bool {
        self.witness.transaction == transaction.to_string()
            && self.witness.session_generation == session_generation.to_string()
            && self.witness.scene_revision == scene_revision.to_string()
            && self.witness.root_epoch == root_epoch.to_string()
            && self.witness.columns == u32::from(columns)
            && self.witness.rows == rows
    }

    /// True when every placement and hit-region key is unique, so a host that
    /// received this snapshot in full can apply keyed deltas against it.
    pub(crate) fn is_delta_baseline(&self) -> bool {
        let mut placements =
            IdSet::with_capacity_and_hasher(self.placements.len(), BuildHasherDefault::default());
        let mut hit_regions = std::collections::HashSet::with_capacity(self.hit_regions.len());
        self.packed.is_none()
            && self
                .placements
                .iter()
                .all(|placement| placements.insert(placement.native_node.get()))
            && self.hit_regions.iter().all(|region| {
                hit_regions
                    .insert((region.target.native_node.get(), region.owner.native_node.get()))
            })
    }
}

/// The nodes that overlays present elsewhere than layout put them, each with the position of the
/// placement it is presented at. The placements of overlays are the last ones, in their order.
pub(crate) fn presented_at(
    placements: &[LayoutPlacement],
    overlays: &[LayoutOverlay],
) -> impl Iterator<Item = (u64, usize)> {
    (placements.len().saturating_sub(overlays.len())..)
        .zip(overlays)
        .filter(|(_, overlay)| overlay.retained_root_id().is_some())
        .map(|(index, overlay)| (overlay.owner_id, index))
}

fn projected_retained_placements(
    layout_placements: &[LayoutPlacement],
    overlays: &[LayoutOverlay],
) -> BindingResult<BTreeMap<u64, LayoutPlacement>> {
    if !overlays.iter().any(|overlay| overlay.retained_root_id().is_some()) {
        return Ok(BTreeMap::new());
    }
    let retained = layout_placements
        .iter()
        .filter(|placement| !placement.is_overlay)
        .map(|placement| (placement.id, placement))
        .collect::<BTreeMap<_, _>>();
    let mut projected = BTreeMap::new();
    for (placement, overlay) in layout_placements
        .iter()
        .skip(layout_placements.len().saturating_sub(overlays.len()))
        .zip(overlays)
    {
        if overlay.retained_root_id().is_none() {
            continue;
        }
        let owner = retained.get(&overlay.owner_id).copied().ok_or_else(|| {
            BindingError::invalid_input("retained geometry projection owner is missing")
        })?;
        if placement.id != overlay.id
            || !placement.is_overlay
            || placement.owner_id != Some(owner.id)
            || placement.generation != owner.generation
        {
            return Err(BindingError::invalid_input(
                "retained geometry projection identity is stale",
            ));
        }
        projected.insert(
            owner.id,
            LayoutPlacement {
                id: owner.id,
                owner_id: owner.owner_id,
                is_overlay: false,
                source_order: owner.source_order,
                ..*placement
            },
        );
    }
    Ok(projected)
}

fn visible_scroll_anchors_by_owner(
    layout_placements: &[LayoutPlacement],
    anchors: &[LayoutVisibleChildAnchor],
    projected: &BTreeMap<u64, LayoutPlacement>,
) -> BindingResult<BTreeMap<(u64, u64), NativeGeometryVisibleChildAnchor>> {
    if anchors.is_empty() {
        return Ok(BTreeMap::new());
    }
    if anchors.len() > layout_placements.len() {
        return Err(BindingError::invalid_input(
            "native visible scroll anchor count exceeds retained placements",
        ));
    }
    let placements_by_id = layout_placements
        .iter()
        .filter(|placement| !placement.is_overlay)
        .map(|placement| (placement.id, projected.get(&placement.id).unwrap_or(placement)))
        .collect::<BTreeMap<_, _>>();
    let mut visible_anchors = BTreeMap::new();
    for anchor in anchors {
        let owner = placements_by_id
            .get(&anchor.owner_id)
            .copied()
            .filter(|placement| placement.generation == anchor.owner_generation)
            .ok_or_else(|| {
                BindingError::invalid_input("native visible scroll anchor owner is stale")
            })?;
        let child = placements_by_id
            .get(&anchor.child_id)
            .copied()
            .filter(|placement| placement.generation == anchor.child_generation)
            .ok_or_else(|| {
                BindingError::invalid_input("native visible scroll anchor child is stale")
            })?;
        if !owner.scroll_axes.rows
            || child.owner_id != Some(owner.id)
            || !child.visible
            || child.rect.height == 0
            || anchor.intra_child_row >= child.rect.height
            || anchor.viewport_row >= owner.content_rect.height
        {
            return Err(BindingError::invalid_input(
                "native visible scroll anchor does not match committed geometry",
            ));
        }
        let visible_anchor = NativeGeometryVisibleChildAnchor {
            child: NativeGeometryTarget {
                node: NativeId(child.id),
                generation: NativeId(child.generation),
                native_node: NativeId(child.id),
            },
            intra_child_row: anchor.intra_child_row,
            viewport_row: anchor.viewport_row,
        };
        if visible_anchors.insert((owner.id, owner.generation), visible_anchor).is_some() {
            return Err(BindingError::invalid_input(
                "native scroll owner has duplicate visible child anchors",
            ));
        }
    }
    Ok(visible_anchors)
}

/// The position of each placement by its native node; a repeated node keeps its last position.
fn placement_index_by_native(placements: &[NativeGeometryPlacement]) -> IdMap<u64, usize> {
    let mut index =
        IdMap::with_capacity_and_hasher(placements.len(), BuildHasherDefault::default());
    for (position, placement) in placements.iter().enumerate() {
        index.insert(placement.native_node.get(), position);
    }
    index
}

/// The bindings whose node this geometry places, by native node.
///
/// The host derives bindings from the last frame it was shown, so they can
/// name a node this frame does not hold, or an older generation of one it
/// does. Such a binding has nothing to bind and is left out.
fn live_target_bindings<'a>(
    bindings: &'a [TargetBinding],
    placements: &[NativeGeometryPlacement],
    index_by_native: &IdMap<u64, usize>,
) -> BindingResult<IdMap<u64, &'a TargetBinding>> {
    let mut seen = IdSet::with_capacity_and_hasher(bindings.len(), BuildHasherDefault::default());
    let mut live = IdMap::with_capacity_and_hasher(bindings.len(), BuildHasherDefault::default());
    for binding in bindings {
        if !seen.insert(binding.native_node) {
            return Err(BindingError::invalid_input(
                "native target bindings contain duplicate native nodes",
            ));
        }
        let Some(position) = index_by_native.get(&binding.native_node) else { continue };
        if placements[*position].generation.get() == binding.generation {
            live.insert(binding.native_node, binding);
        }
    }
    Ok(live)
}

fn bound_placements(
    source: &[NativeGeometryPlacement],
    by_native: &IdMap<u64, &TargetBinding>,
) -> BindingResult<Vec<NativeGeometryPlacement>> {
    let mut public_nodes =
        IdSet::with_capacity_and_hasher(source.len(), BuildHasherDefault::default());
    source
        .iter()
        .map(|placement| {
            let public_node = by_native
                .get(&placement.native_node.get())
                .map_or(placement.node, |binding| NativeId(binding.public_node));
            if !public_nodes.insert(public_node.get()) {
                return Err(BindingError::invalid_input(
                    "native target bindings produce duplicate public nodes",
                ));
            }
            let owner = placement.owner.map(|owner| {
                let native_owner = placement.native_owner.unwrap_or(owner);
                by_native
                    .get(&native_owner.get())
                    .map_or(owner, |binding| NativeId(binding.public_node))
            });
            Ok(NativeGeometryPlacement {
                node: public_node,
                owner,
                modal_scope: placement
                    .modal_scope
                    .map(|scope| bound_geometry_target(scope, by_native)),
                visible_child_anchor: placement.visible_child_anchor.map(|anchor| {
                    NativeGeometryVisibleChildAnchor {
                        child: bound_geometry_target(anchor.child, by_native),
                        ..anchor
                    }
                }),
                ..*placement
            })
        })
        .collect()
}

fn bound_hit_regions(
    placements: &[NativeGeometryPlacement],
    paint_levels: &[i32],
    by_native: &IdMap<u64, &TargetBinding>,
    index_by_native: &IdMap<u64, usize>,
) -> Vec<NativeGeometryHitRegion> {
    let modal_group_order: IdMap<u64, u32> = placements
        .iter()
        .filter_map(|placement| {
            placement.modal_scope.map(|scope| (scope.native_node.get(), placement.source_order))
        })
        .fold(IdMap::default(), |mut groups, (scope, source_order)| {
            groups
                .entry(scope)
                .and_modify(|current| *current = (*current).min(source_order))
                .or_insert(source_order);
            groups
        });
    // The overlay layer, modal group and backdrop outrank the CSS stacking level, which with
    // the source order is the order the painter stacks the boxes in.
    // shortcut: a stacking context's own text ranks with its box, under its negative
    // z-index children; upgrade when a region can rank its text apart from its box.
    let mut paint_sequence = (0..placements.len()).collect::<Vec<_>>();
    paint_sequence.sort_by_key(|index| {
        let placement = &placements[*index];
        let group = placement
            .modal_scope
            .and_then(|scope| modal_group_order.get(&scope.native_node.get()).copied())
            .unwrap_or(placement.source_order);
        (
            placement.z_index,
            if placement.z_index == 2 { group } else { 0 },
            !placement.backdrop,
            paint_levels.get(*index).copied().unwrap_or(0),
            placement.source_order,
        )
    });
    // A repeated native node ranks at its last position.
    let mut paint_order = vec![0_u32; placements.len()];
    let mut order_by_native =
        IdMap::with_capacity_and_hasher(placements.len(), BuildHasherDefault::default());
    for (order, index) in paint_sequence.into_iter().enumerate() {
        if let Ok(order) = u32::try_from(order) {
            order_by_native.insert(placements[index].native_node.get(), order);
        }
    }
    for (slot, placement) in paint_order.iter_mut().zip(placements) {
        *slot = order_by_native.get(&placement.native_node.get()).copied().unwrap_or(0);
    }
    placements
        .iter()
        .zip(paint_order)
        .filter_map(|(placement, paint_order)| {
            let target_native =
                if placement.is_overlay { placement.native_owner? } else { placement.native_node };
            let target_placement = placements.get(*index_by_native.get(&target_native.get())?)?;
            let target_binding = by_native.get(&target_native.get()).copied()?;
            let owner_native = placement.native_owner.unwrap_or(placement.native_node);
            let owner_placement =
                index_by_native.get(&owner_native.get()).and_then(|index| placements.get(*index));
            let owner_binding = by_native.get(&owner_native.get()).copied();
            let target = NativeGeometryTarget {
                node: NativeId(target_binding.public_node),
                generation: target_placement.generation,
                native_node: target_native,
            };
            let owner = owner_binding.map_or(target, |owner_binding| NativeGeometryTarget {
                node: NativeId(owner_binding.public_node),
                generation: owner_placement.map_or(placement.generation, |owner| owner.generation),
                native_node: owner_native,
            });
            Some(NativeGeometryHitRegion {
                target,
                owner,
                rect: placement.hit_rect(),
                clip_rect: placement.clipped_rect,
                owner_span: owner_placement.and_then(|owner| owner.clipped_rect),
                // Layout placements already include every scroll translation; applying this
                // one's offset again would move the region twice.
                scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
                parts: None,
                visible: placement.visible,
                paint_order,
                backdrop: placement.backdrop,
                modal_scope: placement
                    .modal_scope
                    .or(target_placement.modal_scope)
                    .map(|scope| bound_geometry_target(scope, by_native)),
                pointer_events: NativePointerEvents::Auto,
                disabled: false,
                rounded_mask: None,
            })
        })
        .collect()
}

fn native_geometry_placement(
    placement: &LayoutPlacement,
    backdrop_ids: &BTreeSet<u64>,
    modal_scopes: &BTreeMap<u64, u64>,
    placements: &[LayoutPlacement],
    visible_child_anchor: Option<NativeGeometryVisibleChildAnchor>,
) -> BindingResult<NativeGeometryPlacement> {
    let modal_scope = if modal_scopes.is_empty() {
        None
    } else {
        modal_scopes
            .get(&placement.id)
            .map(|scope_id| modal_scope_target(*scope_id, placements))
            .transpose()?
    };
    Ok(NativeGeometryPlacement {
        node: NativeId(placement.id),
        generation: NativeId(placement.generation),
        owner: placement.owner_id.map(NativeId),
        native_node: NativeId(placement.id),
        native_owner: placement.owner_id.map(NativeId),
        rect: native_geometry_rect(placement.rect),
        content_rect: native_geometry_rect(placement.content_rect),
        clipped_rect: placement.clipped_rect.map(native_geometry_rect),
        scroll_extent: native_scroll_extent(placement),
        scroll_offset: native_scroll_offset(placement),
        visible: placement.visible,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        source_order: u32::try_from(placement.source_order).map_err(|_| {
            BindingError::internal("native layout source order exceeds Node-API range")
        })?,
        backdrop: !backdrop_ids.is_empty() && backdrop_ids.contains(&placement.id),
        modal_scope,
        visible_child_anchor,
        scroll_margin: native_scroll_margin(placement),
        scroll_padding: native_scroll_padding(placement),
        scroll_locked: native_scroll_locked(placement),
        pixel_box: None,
    })
}

/// Where the placement at `index` of `layout` is drawn, told from its box in cells, `cells`; `None`
/// where it is drawn on them.
pub(super) fn native_pixel_box(
    (layout, half_rows): (&LayoutResult, Option<&HalfRows>),
    index: usize,
    cells: LayoutRect,
) -> Option<NativeGeometryPixelBox> {
    let Some((units, placements)) = layout.placements.exact() else {
        let half_rows = half_rows?;
        let (cell_width, cell_height) = (half_rows.cell().width(), half_rows.cell().height());
        return Some(NativeGeometryPixelBox {
            left: 0,
            top: half_rows.below(index)?,
            width: cells.width.saturating_mul(cell_width),
            height: cells.height.saturating_mul(cell_height),
            cell_width,
            cell_height,
        });
    };
    let pixels = units.pixel_rect(placements.get(index)?.rect);
    let (cell_width, cell_height) = units.cell_pixels();
    let from = |at: i32, cell: i32, size: u32| {
        at.saturating_sub(cell.saturating_mul(i32::try_from(size).unwrap_or(i32::MAX)))
    };
    Some(NativeGeometryPixelBox {
        left: from(pixels.x, cells.x, cell_width),
        top: from(pixels.y, cells.y, cell_height),
        width: pixels.width,
        height: pixels.height,
        cell_width,
        cell_height,
    })
}

pub(super) fn native_scroll_margin(placement: &LayoutPlacement) -> Option<NativeGeometrySides> {
    let margin = placement.scroll_style.margin;
    (margin != LayoutScrollMargin::default()).then(|| NativeGeometrySides {
        top: margin.top.into(),
        right: margin.right.into(),
        bottom: margin.bottom.into(),
        left: margin.left.into(),
    })
}

pub(super) fn native_scroll_padding(placement: &LayoutPlacement) -> Option<NativeGeometrySides> {
    let padding = placement.scroll_style.padding;
    (padding != LayoutScrollPadding::default()).then(|| NativeGeometrySides {
        top: padding.top.into(),
        right: padding.right.into(),
        bottom: padding.bottom.into(),
        left: padding.left.into(),
    })
}

pub(super) const fn native_scroll_locked(
    placement: &LayoutPlacement,
) -> Option<NativeGeometryAxes> {
    let (axes, user) = (placement.scroll_axes, placement.user_scroll_axes);
    let (extent, port) = (placement.scroll_extent, placement.content_rect);
    let locked = NativeGeometryAxes {
        columns: axes.columns && !user.columns && extent.width > port.width,
        rows: axes.rows && !user.rows && extent.height > port.height,
    };
    if locked.columns || locked.rows { Some(locked) } else { None }
}

fn derive_modal_scopes(
    placements: &[LayoutPlacement],
    backdrop_ids: &BTreeSet<u64>,
) -> BindingResult<BTreeMap<u64, u64>> {
    // Without a backdrop or a modal-layer overlay no placement has a modal scope, and the
    // identity index below is the one pass over every placement that would prove it.
    if backdrop_ids.is_empty()
        && !placements.iter().any(|placement| {
            placement.is_overlay && placement.z_index == 2 && placement.owner_id.is_some()
        })
    {
        return Ok(BTreeMap::new());
    }
    let by_id =
        placements.iter().map(|placement| (placement.id, placement)).collect::<BTreeMap<_, _>>();
    let mut modal_roots = BTreeSet::new();
    for backdrop_id in backdrop_ids {
        let backdrop = by_id.get(backdrop_id).copied().ok_or_else(|| {
            BindingError::invalid_input("native backdrop does not name a layout placement")
        })?;
        if !backdrop.is_overlay || backdrop.z_index != 2 {
            continue;
        }
        let owner = backdrop.owner_id.ok_or_else(|| {
            BindingError::invalid_input("native modal backdrop has no retained owner")
        })?;
        let owner_placement = by_id
            .get(&owner)
            .copied()
            .ok_or_else(|| BindingError::invalid_input("native modal backdrop owner is missing"))?;
        if owner_placement.is_overlay {
            return Err(BindingError::invalid_input(
                "native modal backdrop owner must be a retained placement",
            ));
        }
        let scope = owner_placement.owner_id.ok_or_else(|| {
            BindingError::invalid_input("native modal backdrop is not owned by a modal root")
        })?;
        let scope_placement = by_id.get(&scope).copied().ok_or_else(|| {
            BindingError::invalid_input("native modal backdrop scope root is missing")
        })?;
        if scope_placement.is_overlay {
            return Err(BindingError::invalid_input(
                "native modal backdrop scope root must be retained",
            ));
        }
        if !modal_roots.insert(scope) {
            return Err(BindingError::invalid_input(
                "native modal scope has multiple explicit backdrops",
            ));
        }
    }
    let mut derived = modal_roots.iter().map(|root| (*root, *root)).collect::<BTreeMap<_, _>>();
    for placement in
        placements.iter().filter(|placement| placement.is_overlay && placement.z_index == 2)
    {
        let Some(owner) = placement.owner_id else {
            continue;
        };
        let root = nearest_modal_root(owner, &by_id, &modal_roots).ok_or_else(|| {
            BindingError::invalid_input("native modal overlay has no explicit backdrop owner")
        })?;
        derived.insert(placement.id, root);
    }
    Ok(derived)
}

fn nearest_modal_root(
    owner: u64,
    placements: &BTreeMap<u64, &LayoutPlacement>,
    roots: &BTreeSet<u64>,
) -> Option<u64> {
    let mut current = Some(owner);
    let mut seen = BTreeSet::new();
    while let Some(node_id) = current {
        if !seen.insert(node_id) {
            return None;
        }
        if roots.contains(&node_id) {
            return Some(node_id);
        }
        current = placements.get(&node_id).and_then(|placement| placement.owner_id);
    }
    None
}

fn modal_scope_target(
    scope_id: u64,
    placements: &[LayoutPlacement],
) -> BindingResult<NativeGeometryTarget> {
    let scope = placements
        .iter()
        .find(|placement| placement.id == scope_id && !placement.is_overlay)
        .ok_or_else(|| {
            BindingError::invalid_input(format!(
                "native modal scope {scope_id} does not name a retained placement"
            ))
        })?;
    Ok(NativeGeometryTarget {
        node: NativeId(scope.id),
        generation: NativeId(scope.generation),
        native_node: NativeId(scope.id),
    })
}

fn bound_geometry_target(
    target: NativeGeometryTarget,
    by_native: &IdMap<u64, &TargetBinding>,
) -> NativeGeometryTarget {
    NativeGeometryTarget {
        node: by_native
            .get(&target.native_node.get())
            .map_or(target.node, |binding| NativeId(binding.public_node)),
        ..target
    }
}

pub(super) const fn native_geometry_rect(rect: LayoutRect) -> NativeGeometryRect {
    NativeGeometryRect { column: rect.x, row: rect.y, width: rect.width, height: rect.height }
}

pub(super) const fn native_scroll_extent(placement: &LayoutPlacement) -> NativeGeometrySize {
    NativeGeometrySize {
        width: placement.scroll_extent.width,
        height: placement.scroll_extent.height,
    }
}

pub(super) const fn native_scroll_offset(placement: &LayoutPlacement) -> NativeGeometryScroll {
    NativeGeometryScroll {
        columns: placement.scroll_offset.columns,
        rows: placement.scroll_offset.rows,
    }
}
