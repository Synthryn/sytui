use std::collections::{BTreeMap, BTreeSet};

use sytui_engine::{
    LayoutOverlay, LayoutPlacement, LayoutRect, LayoutResult, LayoutVisibleChildAnchor,
};

use crate::error::{BindingError, BindingResult};

use super::super::{
    NativeGeometryHitRegion, NativeGeometryPlacement, NativeGeometryRect, NativeGeometryScroll,
    NativeGeometrySize, NativeGeometryTarget, NativeGeometryVisibleChildAnchor,
    NativeGeometryWitness, NativeInteractionGeometry, TargetBinding,
};

impl NativeInteractionGeometry {
    pub(crate) fn from_layout(
        layout: &LayoutResult,
        scroll_anchors: &[LayoutVisibleChildAnchor],
        transaction: u64,
        session_generation: u64,
        scene_revision: u64,
        root_epoch: u64,
        overlay_context: (&BTreeSet<u64>, &[LayoutOverlay]),
    ) -> BindingResult<Self> {
        let (backdrop_ids, overlays) = overlay_context;
        let projected = projected_retained_placements(layout, overlays)?;
        let mut visible_anchors =
            visible_scroll_anchors_by_owner(layout, scroll_anchors, &projected)?;
        let modal_scopes = derive_modal_scopes(&layout.placements, backdrop_ids)?;
        let placements = layout
            .placements
            .iter()
            .map(|placement| {
                native_geometry_placement(
                    projected.get(&placement.id).unwrap_or(placement),
                    backdrop_ids,
                    &modal_scopes,
                    &layout.placements,
                    visible_anchors.remove(&(placement.id, placement.generation)),
                )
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
            placements,
            hit_regions: Vec::new(),
            delta: false,
            removed_placements: Vec::new(),
            removed_hit_regions: Vec::new(),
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
        let placements_by_native = placements_by_native(&self.placements)?;
        let by_native = live_target_bindings(bindings, &placements_by_native)?;
        let placements = bound_placements(&self.placements, &by_native)?;
        let hit_regions =
            bound_hit_regions(&self.placements, paint_levels, &by_native, &placements_by_native);
        Ok(Self {
            geometry_hash: self.geometry_hash.clone(),
            witness: self.witness.clone(),
            active_conditions: self.active_conditions.clone(),
            placements,
            hit_regions,
            delta: false,
            removed_placements: Vec::new(),
            removed_hit_regions: Vec::new(),
        })
    }

    /// The header of this snapshot under `witness`, with no entries: the stand-in for a
    /// snapshot that is shared with an earlier commit instead of rebuilt.
    pub(crate) fn without_entries(&self, witness: NativeGeometryWitness) -> Self {
        Self {
            geometry_hash: self.geometry_hash.clone(),
            witness,
            active_conditions: self.active_conditions.clone(),
            placements: Vec::new(),
            hit_regions: Vec::new(),
            delta: false,
            removed_placements: Vec::new(),
            removed_hit_regions: Vec::new(),
        }
    }

    pub(crate) fn witness_matches(
        &self,
        transaction: u64,
        session_generation: u64,
        scene_revision: u64,
        root_epoch: u64,
        columns: u16,
        rows: u16,
    ) -> bool {
        self.witness.transaction == transaction.to_string()
            && self.witness.session_generation == session_generation.to_string()
            && self.witness.scene_revision == scene_revision.to_string()
            && self.witness.root_epoch == root_epoch.to_string()
            && self.witness.columns == u32::from(columns)
            && self.witness.rows == u32::from(rows)
    }

    /// True when every placement and hit-region key is unique, so a host that
    /// received this snapshot in full can apply keyed deltas against it.
    pub(crate) fn is_delta_baseline(&self) -> bool {
        let mut placements = std::collections::HashSet::with_capacity(self.placements.len());
        let mut hit_regions = std::collections::HashSet::with_capacity(self.hit_regions.len());
        !self.delta
            && self.placements.iter().all(|placement| placements.insert(&placement.native_node))
            && self.hit_regions.iter().all(|region| {
                hit_regions.insert((&region.target.native_node, &region.owner.native_node))
            })
    }

    /// Reduces this full snapshot to the entries that differ from `baseline`,
    /// the geometry the host last received. Returns `None` (send a full
    /// snapshot) when either side repeats a key, because a keyed delta could
    /// then not reproduce the snapshot.
    pub(crate) fn delta_from(&self, baseline: &Self) -> Option<Self> {
        if self.delta || baseline.delta {
            return None;
        }
        let (placements, removed_placements) =
            keyed_delta(&baseline.placements, &self.placements, |placement| {
                placement.native_node.clone()
            })?;
        let (hit_regions, removed_hit_regions) =
            keyed_delta(&baseline.hit_regions, &self.hit_regions, hit_region_key)?;
        Some(Self {
            geometry_hash: self.geometry_hash.clone(),
            witness: self.witness.clone(),
            active_conditions: self.active_conditions.clone(),
            placements,
            hit_regions,
            delta: true,
            removed_placements,
            removed_hit_regions,
        })
    }
}

fn projected_retained_placements(
    layout: &LayoutResult,
    overlays: &[LayoutOverlay],
) -> BindingResult<BTreeMap<u64, LayoutPlacement>> {
    if !overlays.iter().any(|overlay| overlay.retained_root_id().is_some()) {
        return Ok(BTreeMap::new());
    }
    let retained = layout
        .placements
        .iter()
        .filter(|placement| !placement.is_overlay)
        .map(|placement| (placement.id, placement))
        .collect::<BTreeMap<_, _>>();
    let mut projected = BTreeMap::new();
    for (placement, overlay) in layout
        .placements
        .iter()
        .skip(layout.placements.len().saturating_sub(overlays.len()))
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
    layout: &LayoutResult,
    anchors: &[LayoutVisibleChildAnchor],
    projected: &BTreeMap<u64, LayoutPlacement>,
) -> BindingResult<BTreeMap<(u64, u64), NativeGeometryVisibleChildAnchor>> {
    if anchors.is_empty() {
        return Ok(BTreeMap::new());
    }
    if anchors.len() > layout.placements.len() {
        return Err(BindingError::invalid_input(
            "native visible scroll anchor count exceeds retained placements",
        ));
    }
    let placements_by_id = layout
        .placements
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
                node: child.id.to_string(),
                generation: child.generation.to_string(),
                native_node: child.id.to_string(),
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

fn placements_by_native(
    placements: &[NativeGeometryPlacement],
) -> BindingResult<BTreeMap<u64, &NativeGeometryPlacement>> {
    placements
        .iter()
        .map(|placement| {
            placement
                .native_node
                .parse::<u64>()
                .map(|native_node| (native_node, placement))
                .map_err(|_| {
                    BindingError::internal("native geometry node is not an unsigned 64-bit integer")
                })
        })
        .collect::<BindingResult<BTreeMap<_, _>>>()
}

/// The bindings whose node this geometry places, by native node.
///
/// The host derives bindings from the last frame it was shown, so they can
/// name a node this frame no longer holds, or an older generation of one it
/// does. Such a binding has nothing to bind and is left out.
fn live_target_bindings<'a>(
    bindings: &'a [TargetBinding],
    placements_by_native: &BTreeMap<u64, &NativeGeometryPlacement>,
) -> BindingResult<BTreeMap<u64, &'a TargetBinding>> {
    let mut seen = BTreeSet::new();
    let mut live = BTreeMap::new();
    for binding in bindings {
        if !seen.insert(binding.native_node) {
            return Err(BindingError::invalid_input(
                "native target bindings contain duplicate native nodes",
            ));
        }
        let Some(placement) = placements_by_native.get(&binding.native_node) else { continue };
        let generation = placement.generation.parse::<u64>().map_err(|_| {
            BindingError::internal("native geometry generation is not an unsigned 64-bit integer")
        })?;
        if generation == binding.generation {
            live.insert(binding.native_node, binding);
        }
    }
    Ok(live)
}

fn bound_placements(
    source: &[NativeGeometryPlacement],
    by_native: &BTreeMap<u64, &TargetBinding>,
) -> BindingResult<Vec<NativeGeometryPlacement>> {
    let mut public_nodes = BTreeSet::new();
    source
        .iter()
        .map(|placement| {
            let native_node = placement.native_node.parse::<u64>().map_err(|_| {
                BindingError::internal("native geometry node is not an unsigned 64-bit integer")
            })?;
            let binding = by_native.get(&native_node).copied();
            let public_node = binding
                .map_or_else(|| placement.node.clone(), |binding| binding.public_node.to_string());
            if !public_nodes.insert(public_node.clone()) {
                return Err(BindingError::invalid_input(
                    "native target bindings produce duplicate public nodes",
                ));
            }
            let owner = placement.owner.as_ref().map(|owner| {
                let native_owner =
                    placement.native_owner.as_deref().unwrap_or(owner).parse::<u64>().ok();
                native_owner
                    .and_then(|native_owner| by_native.get(&native_owner).copied())
                    .map_or_else(|| owner.clone(), |binding| binding.public_node.to_string())
            });
            Ok(NativeGeometryPlacement {
                node: public_node,
                generation: placement.generation.clone(),
                owner,
                native_node: placement.native_node.clone(),
                native_owner: placement.native_owner.clone(),
                rect: placement.rect.clone(),
                content_rect: placement.content_rect.clone(),
                clipped_rect: placement.clipped_rect.clone(),
                scroll_extent: placement.scroll_extent.clone(),
                scroll_offset: placement.scroll_offset.clone(),
                visible: placement.visible,
                is_overlay: placement.is_overlay,
                z_index: placement.z_index,
                source_order: placement.source_order,
                backdrop: placement.backdrop,
                modal_scope: placement
                    .modal_scope
                    .as_ref()
                    .map(|scope| bound_geometry_target(scope, by_native)),
                visible_child_anchor: placement.visible_child_anchor.as_ref().map(|anchor| {
                    NativeGeometryVisibleChildAnchor {
                        child: bound_geometry_target(&anchor.child, by_native),
                        intra_child_row: anchor.intra_child_row,
                        viewport_row: anchor.viewport_row,
                    }
                }),
            })
        })
        .collect()
}

fn bound_hit_regions(
    placements: &[NativeGeometryPlacement],
    paint_levels: &[i32],
    by_native: &BTreeMap<u64, &TargetBinding>,
    placements_by_native: &BTreeMap<u64, &NativeGeometryPlacement>,
) -> Vec<NativeGeometryHitRegion> {
    let mut paint_order = placements.iter().enumerate().collect::<Vec<_>>();
    let modal_group_order: BTreeMap<String, u32> = placements
        .iter()
        .filter_map(|placement| {
            placement
                .modal_scope
                .as_ref()
                .map(|scope| (scope.native_node.clone(), placement.source_order))
        })
        .fold(BTreeMap::new(), |mut groups, (scope, source_order)| {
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
    paint_order.sort_by_key(|(index, placement)| {
        let group = placement
            .modal_scope
            .as_ref()
            .and_then(|scope| modal_group_order.get(&scope.native_node).copied())
            .unwrap_or(placement.source_order);
        (
            placement.z_index,
            if placement.z_index == 2 { group } else { 0 },
            !placement.backdrop,
            paint_levels.get(*index).copied().unwrap_or(0),
            placement.source_order,
        )
    });
    let paint_order = paint_order
        .into_iter()
        .enumerate()
        .filter_map(|(index, (_, placement))| {
            u32::try_from(index).ok().map(|order| (placement.native_node.clone(), order))
        })
        .collect::<BTreeMap<_, _>>();
    placements
        .iter()
        .filter_map(|placement| {
            let native_node = placement.native_node.parse::<u64>().ok()?;
            let target_native = if placement.is_overlay {
                placement.native_owner.as_deref()?.parse::<u64>().ok()?
            } else {
                native_node
            };
            let target_placement = placements_by_native.get(&target_native).copied()?;
            let target_binding = by_native.get(&target_native).copied()?;
            let owner_native = placement
                .native_owner
                .as_deref()
                .unwrap_or(placement.native_node.as_str())
                .parse::<u64>()
                .ok()?;
            let owner_placement = placements_by_native.get(&owner_native).copied();
            let owner_binding = by_native.get(&owner_native).copied();
            let target = NativeGeometryTarget {
                node: target_binding.public_node.to_string(),
                generation: target_placement.generation.clone(),
                native_node: target_native.to_string(),
            };
            let owner = owner_binding
                .map(|owner_binding| NativeGeometryTarget {
                    node: owner_binding.public_node.to_string(),
                    generation: owner_placement.map_or_else(
                        || placement.generation.clone(),
                        |owner| owner.generation.clone(),
                    ),
                    native_node: owner_native.to_string(),
                })
                .map_or_else(|| target.clone(), |owner| owner);
            Some(NativeGeometryHitRegion {
                target,
                owner,
                rect: placement.rect.clone(),
                clip_rect: placement.clipped_rect.clone(),
                owner_span: owner_placement.and_then(|owner| owner.clipped_rect.clone()),
                // Layout placements already contain every ancestor scroll
                // translation. Reapplying this placement's own offset at the
                // hit-test boundary would move the region twice (and would
                // also move a scroll container's own hit box).
                scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
                visible: placement.visible,
                paint_order: paint_order.get(&placement.native_node).copied().unwrap_or(0),
                backdrop: placement.backdrop,
                modal_scope: placement
                    .modal_scope
                    .as_ref()
                    .or(target_placement.modal_scope.as_ref())
                    .map(|scope| bound_geometry_target(scope, by_native)),
                pointer_events: String::from("auto"),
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
    let modal_scope = modal_scopes
        .get(&placement.id)
        .map(|scope_id| modal_scope_target(*scope_id, placements))
        .transpose()?;
    Ok(NativeGeometryPlacement {
        node: placement.id.to_string(),
        generation: placement.generation.to_string(),
        owner: placement.owner_id.map(|owner| owner.to_string()),
        native_node: placement.id.to_string(),
        native_owner: placement.owner_id.map(|owner| owner.to_string()),
        rect: native_geometry_rect(placement.rect),
        content_rect: native_geometry_rect(placement.content_rect),
        clipped_rect: placement.clipped_rect.map(native_geometry_rect),
        scroll_extent: NativeGeometrySize {
            width: placement.scroll_extent.width,
            height: placement.scroll_extent.height,
        },
        scroll_offset: NativeGeometryScroll {
            columns: placement.scroll_offset.columns,
            rows: placement.scroll_offset.rows,
        },
        visible: placement.visible,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        source_order: u32::try_from(placement.source_order).map_err(|_| {
            BindingError::internal("native layout source order exceeds Node-API range")
        })?,
        backdrop: backdrop_ids.contains(&placement.id),
        modal_scope,
        visible_child_anchor,
    })
}

fn derive_modal_scopes(
    placements: &[LayoutPlacement],
    backdrop_ids: &BTreeSet<u64>,
) -> BindingResult<BTreeMap<u64, u64>> {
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
    for placement in placements.iter().filter(|placement| {
        placement.is_overlay && placement.z_index == 2 && placement.owner_id.is_some()
    }) {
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
        node: scope.id.to_string(),
        generation: scope.generation.to_string(),
        native_node: scope.id.to_string(),
    })
}

fn bound_geometry_target(
    target: &NativeGeometryTarget,
    by_native: &BTreeMap<u64, &TargetBinding>,
) -> NativeGeometryTarget {
    let public_node = target
        .native_node
        .parse::<u64>()
        .ok()
        .and_then(|native_node| by_native.get(&native_node).copied())
        .map_or_else(|| target.node.clone(), |binding| binding.public_node.to_string());
    NativeGeometryTarget {
        node: public_node,
        generation: target.generation.clone(),
        native_node: target.native_node.clone(),
    }
}

fn native_geometry_rect(rect: LayoutRect) -> NativeGeometryRect {
    NativeGeometryRect { column: rect.x, row: rect.y, width: rect.width, height: rect.height }
}

fn hit_region_key(region: &NativeGeometryHitRegion) -> String {
    format!("{}/{}", region.target.native_node, region.owner.native_node)
}

/// Entries of `current` that differ from `baseline`, and the keys `baseline`
/// holds that `current` dropped. `None` when either side repeats a key, or when
/// applying the delta (drop removed keys, replace changed ones in place, append
/// new ones) would not reproduce the order of `current`.
fn keyed_delta<T: Clone + PartialEq>(
    baseline: &[T],
    current: &[T],
    key: impl Fn(&T) -> String,
) -> Option<(Vec<T>, Vec<String>)> {
    let mut previous = std::collections::HashMap::with_capacity(baseline.len());
    for (position, item) in baseline.iter().enumerate() {
        if previous.insert(key(item), (position, item)).is_some() {
            return None;
        }
    }
    let mut kept = std::collections::HashSet::with_capacity(current.len());
    let mut changed = Vec::new();
    let mut last_survivor: Option<usize> = None;
    let mut appended = false;
    for item in current {
        let item_key = key(item);
        match previous.get(&item_key) {
            Some((position, old)) => {
                // Survivors keep their baseline order and precede every new key.
                if appended || last_survivor.is_some_and(|last| last >= *position) {
                    return None;
                }
                last_survivor = Some(*position);
                if *old != item {
                    changed.push(item.clone());
                }
            }
            None => {
                appended = true;
                changed.push(item.clone());
            }
        }
        if !kept.insert(item_key) {
            return None;
        }
    }
    let mut removed: Vec<String> =
        previous.into_keys().filter(|item_key| !kept.contains(item_key)).collect();
    removed.sort_unstable();
    Some((changed, removed))
}

#[cfg(test)]
mod delta_tests {
    use super::keyed_delta;

    type OwnedDelta = (Vec<(String, u8)>, Vec<String>);

    fn delta(baseline: &[(&str, u8)], current: &[(&str, u8)]) -> Option<OwnedDelta> {
        let own = |items: &[(&str, u8)]| -> Vec<(String, u8)> {
            items.iter().map(|(key, value)| ((*key).to_owned(), *value)).collect()
        };
        keyed_delta(&own(baseline), &own(current), |(key, _)| key.clone())
    }

    #[test]
    fn keeps_only_changed_new_and_removed_entries() {
        let (changed, removed) =
            delta(&[("a", 1), ("b", 2), ("c", 3)], &[("a", 1), ("c", 9), ("d", 4)]).expect("delta");
        assert_eq!(changed, [("c".to_owned(), 9), ("d".to_owned(), 4)]);
        assert_eq!(removed, ["b"]);
    }

    #[test]
    fn falls_back_to_a_snapshot_when_a_delta_cannot_reproduce_the_order_or_keys() {
        // Reordered survivors, an entry inserted before a survivor, and repeated keys.
        assert!(delta(&[("a", 1), ("b", 2)], &[("b", 2), ("a", 1)]).is_none());
        assert!(delta(&[("a", 1)], &[("n", 0), ("a", 1)]).is_none());
        assert!(delta(&[("a", 1), ("a", 2)], &[("a", 1)]).is_none());
        assert!(delta(&[("a", 1)], &[("a", 1), ("a", 1)]).is_none());
    }
}
