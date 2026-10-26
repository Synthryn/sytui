use std::collections::{BTreeMap, BTreeSet};

use super::context::SolveContext;
use super::helpers::{clip_for_axes, intersect, is_visible, overflow_axes, scrollbar_gutters};
use super::limits::LayoutError;
use super::model::{
    LayoutNode, LayoutOverlay, LayoutPlacement, LayoutRect, LayoutResult, LayoutScroll,
    LayoutScrollAxes, LayoutSize,
};

struct RetainedOwner<'node> {
    node: &'node LayoutNode,
    placement: usize,
}

impl SolveContext<'_, '_> {
    pub(crate) fn place_overlays(
        &mut self,
        overlays: &[LayoutOverlay],
        viewport_clip: Option<LayoutRect>,
        root: &LayoutNode,
    ) -> Result<(), LayoutError> {
        let mut owners = BTreeMap::new();
        if overlays.iter().any(|overlay| overlay.retained_root_id.is_some()) {
            index_nodes(root, &mut owners);
            for (index, placement) in self.placements.iter().enumerate() {
                if let Some(owner) = owners.get_mut(&placement.id) {
                    owner.placement = index;
                }
            }
        }
        for overlay in overlays {
            let rect = LayoutRect {
                x: overlay.x,
                y: overlay.y,
                width: overlay.width,
                height: overlay.height,
            };
            let owner = owners
                .get(&overlay.owner_id)
                .and_then(|owner| self.placements.get(owner.placement))
                .or_else(|| {
                    self.placements
                        .iter()
                        .find(|placement| placement.id == overlay.owner_id && !placement.is_overlay)
                })
                .ok_or_else(|| {
                    LayoutError::invalid_owned(format!(
                        "overlay owner {} does not exist",
                        overlay.owner_id
                    ))
                })?;
            let source_order = self.placements.len();
            let placement = if let Some(root_id) = overlay.retained_root_id {
                project_retained(
                    overlay,
                    root_id,
                    *owner,
                    &owners,
                    &self.placements,
                    viewport_clip,
                    source_order,
                )?
            } else {
                let owner_clip = if overlay.clip_to_owner {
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
                    scroll_extent: LayoutSize { width: rect.width, height: rect.height },
                    scroll_offset: LayoutScroll::default(),
                    scroll_axes: LayoutScrollAxes::default(),
                    visible: is_visible(clipped_rect),
                    is_overlay: true,
                    z_index: overlay.z_index,
                    source_order,
                }
            };
            self.placements.push(placement);
        }
        Ok(())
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
    root_id: u64,
    owner: LayoutPlacement,
    owners: &BTreeMap<u64, RetainedOwner<'_>>,
    placements: &[LayoutPlacement],
    viewport_clip: Option<LayoutRect>,
    source_order: usize,
) -> Result<LayoutPlacement, LayoutError> {
    if overlay.clip_to_owner
        || overlay.width != owner.rect.width
        || overlay.height != owner.rect.height
    {
        return Err(LayoutError::invalid(
            "retained overlays preserve owner dimensions and use retained ancestor clipping",
        ));
    }
    if !owners.get(&root_id).is_some_and(|entry| entry.node.overlay) {
        return Err(LayoutError::invalid("retained overlay root must be an overlay node"));
    }
    let dx = i64::from(overlay.x) - i64::from(owner.rect.x);
    let dy = i64::from(overlay.y) - i64::from(owner.rect.y);
    let rect = translated(owner.rect, dx, dy)?;
    let mut clip = viewport_clip;
    let mut ancestor = owner;
    // Rebuild clipping inside the overlay root, not from the naturally viewport-clipped result.
    while ancestor.id != root_id {
        let parent_id = ancestor.owner_id.ok_or_else(|| {
            LayoutError::invalid("retained overlay owner is not a descendant of its root")
        })?;
        let parent = owners
            .get(&parent_id)
            .ok_or_else(|| LayoutError::invalid("retained overlay ancestor is missing"))?;
        ancestor = *placements.get(parent.placement).ok_or_else(|| {
            LayoutError::invalid("retained overlay ancestor placement is missing")
        })?;
        clip = clip_for_axes(
            clip,
            translated(ancestor.content_rect, dx, dy)?,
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
        visible: is_visible(clipped_rect),
        is_overlay: true,
        z_index: overlay.z_index,
        source_order,
        ..owner
    })
}

fn translated(rect: LayoutRect, dx: i64, dy: i64) -> Result<LayoutRect, LayoutError> {
    Ok(LayoutRect {
        x: i32::try_from(i64::from(rect.x) + dx).map_err(|_| LayoutError::overflow())?,
        y: i32::try_from(i64::from(rect.y) + dy).map_err(|_| LayoutError::overflow())?,
        ..rect
    })
}

// Cache natural placements intact; suppress their paint and hit visibility only in published results.
pub(super) fn presentation_result(
    mut result: LayoutResult,
    overlays: &[LayoutOverlay],
) -> LayoutResult {
    let owners = projected_owners(overlays);
    if !owners.is_empty() {
        for placement in &mut result.placements {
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
    natural.placements.iter().zip(&presented.placements).all(|(source, actual)| {
        let mut expected = *source;
        suppress_source(&mut expected, &owners);
        expected == *actual
    })
}

fn projected_owners(overlays: &[LayoutOverlay]) -> BTreeSet<u64> {
    overlays
        .iter()
        .filter(|overlay| overlay.retained_root_id.is_some())
        .map(|overlay| overlay.owner_id)
        .collect()
}

fn suppress_source(placement: &mut LayoutPlacement, owners: &BTreeSet<u64>) {
    if !placement.is_overlay && owners.contains(&placement.id) {
        placement.visible = false;
        placement.clipped_rect = None;
    }
}
