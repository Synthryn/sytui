//! Overlay projection: retained overlay roots, translation and presentation of solved results.

use std::collections::{BTreeMap, BTreeSet};

use super::context::SolveContext;
use super::helpers::{
    clip_for_axes, intersect, is_visible, overflow_axes, padding_clip_rect, scrollbar_gutters,
};
use super::limits::LayoutError;
use super::model::{
    LayoutNode, LayoutPlacement, LayoutRect, LayoutRequest, LayoutResult, LayoutScroll,
    LayoutScrollAxes, LayoutSize,
};
use super::overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
use super::overlay_placement::placed_origins;
use super::types::{NodeBox, NodePlacement};

struct RetainedOwner<'node> {
    node: &'node LayoutNode,
    placement: usize,
}

impl SolveContext<'_, '_> {
    pub(crate) fn place_overlay_root(
        &mut self,
        node: &LayoutNode,
        owner_id: u64,
    ) -> Result<(), LayoutError> {
        let solved = self.tree.solved(node.id)?;
        let node_box =
            NodeBox { x: solved.x, y: solved.y, width: solved.width, height: solved.height };
        self.place_or_reuse(
            node,
            node_box,
            NodePlacement {
                owner_id: Some(owner_id),
                inherited_clip: Some(LayoutRect {
                    x: 0,
                    y: 0,
                    width: self.viewport.columns,
                    height: self.viewport.rows,
                }),
                containing_block: None,
            },
        )
    }

    pub(crate) fn place_overlays(
        &mut self,
        overlays: &[LayoutOverlay],
        viewport_clip: Option<LayoutRect>,
        root: &LayoutNode,
    ) -> Result<(), LayoutError> {
        let mut owners = BTreeMap::new();
        let mut origins = BTreeMap::new();
        if overlays.iter().any(|overlay| overlay.retained_root_id().is_some()) {
            index_nodes(root, &mut owners);
            for (index, placement) in self.placements.iter().enumerate() {
                if let Some(owner) = owners.get_mut(&placement.id) {
                    owner.placement = index;
                }
            }
        }
        let placed = placed_origins(
            overlays,
            |id| owners.get(&id).and_then(|owner| self.placements.get(owner.placement)),
            viewport_clip.unwrap_or_default(),
        )?;
        for overlay in overlays {
            let owner = owners
                .get(&overlay.owner_id)
                .and_then(|owner| self.placements.get(owner.placement))
                .or_else(|| {
                    self.placements
                        .iter()
                        .find(|placement| placement.id == overlay.owner_id && !placement.is_overlay)
                })
                .ok_or_else(|| {
                    LayoutError::invalid(format!(
                        "overlay owner {} does not exist",
                        overlay.owner_id
                    ))
                })?;
            let placement = match overlay.geometry {
                LayoutOverlayGeometry::Retained { root_id, .. }
                | LayoutOverlayGeometry::Placed { root_id, .. } => {
                    let (x, y) = match overlay.geometry {
                        LayoutOverlayGeometry::Retained { x, y, .. } => (x, y),
                        _ => placed.get(&root_id).copied().ok_or_else(|| {
                            LayoutError::invalid("placed overlay root has no origin")
                        })?,
                    };
                    if origins.insert(root_id, (x, y)).is_some_and(|origin| origin != (x, y)) {
                        return Err(LayoutError::invalid(
                            "retained overlay root has conflicting projection origins",
                        ));
                    }
                    let root = owners.get(&root_id).filter(|entry| entry.node.overlay).ok_or_else(
                        || LayoutError::invalid("retained overlay root must be an overlay node"),
                    )?;
                    project_retained(
                        overlay,
                        owner,
                        root,
                        (x, y),
                        &owners,
                        &self.placements,
                        viewport_clip,
                    )?
                }
                LayoutOverlayGeometry::Rectangle { rect, clip_to_owner } => {
                    let owner_clip = if clip_to_owner {
                        owner.clipped_rect.and_then(|rect| intersect(viewport_clip, rect))
                    } else {
                        viewport_clip
                    };
                    let clipped_rect = intersect(owner_clip, rect);
                    LayoutPlacement {
                        id: overlay.id,
                        generation: 1,
                        owner_id: Some(overlay.owner_id),
                        rect,
                        content_rect: rect,
                        clipped_rect,
                        inherited_clip: owner_clip,
                        scroll_extent: LayoutSize { width: rect.width, height: rect.height },
                        scroll_offset: LayoutScroll::default(),
                        scroll_axes: LayoutScrollAxes::default(),
                        visible: is_visible(clipped_rect),
                        is_overlay: true,
                        cell_fallback: false,
                        text_lead: None,
                        paint_lift: 0,
                        column_shift: 0,
                        row_shift: 0,
                        z_index: overlay.z_index,
                        source_order: self.placements.len(),
                    }
                }
            };
            self.placements.push(placement);
        }
        Ok(())
    }
}

impl LayoutRequest {
    /// Drop the placed overlays whose owner this request does not lay out, such as a run of a
    /// text that is laid out as one.
    pub fn drop_overlays_without_layout(&mut self) {
        let mut missing: BTreeSet<u64> = self
            .overlays
            .iter()
            .filter(|overlay| matches!(overlay.geometry, LayoutOverlayGeometry::Placed { .. }))
            .map(|overlay| overlay.owner_id)
            .collect();
        let mut stack = vec![&self.root];
        while let Some(node) = stack.pop() {
            if missing.is_empty() {
                return;
            }
            missing.remove(&node.id);
            stack.extend(node.children.iter().map(|child| &**child));
        }
        self.overlays.retain(|overlay| !missing.contains(&overlay.owner_id));
    }
}

fn index_nodes<'node>(node: &'node LayoutNode, owners: &mut BTreeMap<u64, RetainedOwner<'node>>) {
    owners.insert(node.id, RetainedOwner { node, placement: usize::MAX });
    for child in &node.children {
        index_nodes(child, owners);
    }
}

fn project_retained(
    overlay: &LayoutOverlay,
    owner: &LayoutPlacement,
    root: &RetainedOwner<'_>,
    origin: (i32, i32),
    owners: &BTreeMap<u64, RetainedOwner<'_>>,
    placements: &[LayoutPlacement],
    viewport_clip: Option<LayoutRect>,
) -> Result<LayoutPlacement, LayoutError> {
    let root_placement = placements
        .get(root.placement)
        .ok_or_else(|| LayoutError::invalid("retained overlay root placement is missing"))?;
    let dx = i64::from(origin.0) - i64::from(root_placement.rect.x);
    let dy = i64::from(origin.1) - i64::from(root_placement.rect.y);
    let rect = translated(owner.rect, dx, dy)?;
    let mut clip = viewport_clip;
    let mut ancestor = owner;
    // Rebuild clipping inside the overlay root, not from the naturally viewport-clipped result.
    while ancestor.id != root.node.id {
        let parent_id = ancestor.owner_id.ok_or_else(|| {
            LayoutError::invalid("retained overlay owner is not a descendant of its root")
        })?;
        let parent = owners
            .get(&parent_id)
            .ok_or_else(|| LayoutError::invalid("retained overlay ancestor is missing"))?;
        ancestor = placements.get(parent.placement).ok_or_else(|| {
            LayoutError::invalid("retained overlay ancestor placement is missing")
        })?;
        clip = clip_for_axes(
            clip,
            padding_clip_rect(translated(ancestor.content_rect, dx, dy)?, parent.node),
            overflow_axes(parent.node),
            scrollbar_gutters(parent.node) != (0, 0),
        );
    }
    let clipped_rect = intersect(clip, rect);
    Ok(LayoutPlacement {
        id: overlay.id,
        owner_id: Some(overlay.owner_id),
        rect,
        content_rect: translated(owner.content_rect, dx, dy)?,
        clipped_rect,
        inherited_clip: clip,
        visible: is_visible(clipped_rect),
        is_overlay: true,
        z_index: overlay.z_index,
        source_order: placements.len(),
        ..*owner
    })
}

fn translated(rect: LayoutRect, dx: i64, dy: i64) -> Result<LayoutRect, LayoutError> {
    Ok(LayoutRect {
        x: i32::try_from(i64::from(rect.x) + dx).map_err(|_| LayoutError::overflow())?,
        y: i32::try_from(i64::from(rect.y) + dy).map_err(|_| LayoutError::overflow())?,
        ..rect
    })
}

// Overlay sources are hidden only in published results, so the cached placements stay intact.
pub(super) fn presentation_result(
    mut result: LayoutResult,
    overlays: &[LayoutOverlay],
) -> LayoutResult {
    let owners = projected_owners(overlays);
    if !owners.is_empty() {
        for placement in result.placements.iter_mut() {
            suppress_source(placement, &owners);
        }
    }
    result
}

pub(super) fn matches_presentation(
    natural: &LayoutResult,
    presented: &LayoutResult,
    overlays: &[LayoutOverlay],
) -> bool {
    if natural.viewport != presented.viewport
        || natural.active_conditions != presented.active_conditions
        || natural.placements.len() != presented.placements.len()
    {
        return false;
    }
    let owners = projected_owners(overlays);
    if owners.is_empty() {
        // Nothing is suppressed, so the placements are compared as they are.
        return natural.placements == presented.placements;
    }
    natural.placements.iter().zip(&presented.placements).all(|(source, actual)| {
        let mut expected = *source;
        suppress_source(&mut expected, &owners);
        expected == *actual
    })
}

fn projected_owners(overlays: &[LayoutOverlay]) -> BTreeSet<u64> {
    overlays
        .iter()
        .filter(|overlay| overlay.retained_root_id().is_some())
        .map(|overlay| overlay.owner_id)
        .collect()
}

fn suppress_source(placement: &mut LayoutPlacement, owners: &BTreeSet<u64>) {
    if !placement.is_overlay && owners.contains(&placement.id) {
        placement.visible = false;
        placement.clipped_rect = None;
    }
}
