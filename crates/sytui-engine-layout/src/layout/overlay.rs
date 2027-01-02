//! Overlay projection: retained overlay roots, translation and presentation of solved results.

use super::helpers::IdMap;
use super::work::LayoutShift;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use super::context::SolveContext;
use super::helpers::{
    clip_for_axes, intersect, is_visible, overflow_axes, padding_clip_rect, scrollbar_gutters,
};
use super::limits::LayoutError;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutInsets, LayoutJustify, LayoutNode, LayoutPlacement,
    LayoutPosition, LayoutRect, LayoutRequest, LayoutResult, LayoutScroll, LayoutScrollAxes,
    LayoutSize,
};
use super::overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
use super::overlay_placement::placed_origins;
use super::scroll_style::LayoutScrollStyle;
use super::style::LayoutDisplay;
use super::types::{NodeBox, NodePlacement};

/// Where a box out of flow would sit in its parent if it had no insets (CSS Positioned Layout,
/// static position): alone in a flex container or its grid area, below what precedes it in a block.
#[derive(Clone, Copy)]
pub(crate) struct StaticPosition<'node> {
    pub(crate) parent: &'node LayoutNode,
    pub(crate) content: NodeBox,
    /// The bottom edge of the box that precedes it in flow.
    pub(crate) below: Option<i64>,
}

impl<'a> StaticPosition<'a> {
    /// Where the flow of `parent` puts its child at `index`, given the boxes before it.
    pub(super) fn after(
        parent: &'a LayoutNode,
        index: usize,
        boxes: &[Option<NodeBox>],
        content: NodeBox,
    ) -> Self {
        let below = parent.children[..index].iter().zip(boxes).rev().find_map(|(child, at)| {
            let at = (*at).filter(|_| child.is_in_flow())?;
            Some(at.y + at.height + i64::from(child.margin.bottom))
        });
        Self { parent, content, below }
    }

    /// The position `by` cells further right and down.
    pub(super) fn moved(self, by: (i64, i64)) -> Self {
        let content =
            NodeBox { x: self.content.x + by.0, y: self.content.y + by.1, ..self.content };
        Self { content, below: self.below.map(|below| below + by.1), ..self }
    }
}

impl StaticPosition<'_> {
    fn x(self, node: &LayoutNode, width: i64) -> i64 {
        let parent = self.parent;
        let mut place = match parent.display {
            LayoutDisplay::Flex if parent.direction == LayoutAxis::Row => {
                Place::of_line(parent.justify, parent.reverse)
            }
            LayoutDisplay::Flex => Place::of(node.align_self.unwrap_or(parent.align)),
            LayoutDisplay::Grid => Place::of(node.justify_self.unwrap_or(parent.justify_items)),
            LayoutDisplay::Block | LayoutDisplay::Inline | LayoutDisplay::None => Place::Start,
        };
        if parent.rtl {
            place = place.flipped();
        }
        let sides = (i64::from(node.margin.left), i64::from(node.margin.right));
        place.start((self.content.x, self.content.width), width, sides)
    }

    fn y(self, node: &LayoutNode, height: i64) -> i64 {
        let parent = self.parent;
        let sides = (i64::from(node.margin.top), i64::from(node.margin.bottom));
        let place = match parent.display {
            LayoutDisplay::Flex if parent.direction == LayoutAxis::Column => {
                Place::of_line(parent.justify, parent.reverse)
            }
            LayoutDisplay::Flex | LayoutDisplay::Grid => {
                Place::of(node.align_self.unwrap_or(parent.align))
            }
            LayoutDisplay::Block | LayoutDisplay::Inline | LayoutDisplay::None => {
                return self.below.unwrap_or(self.content.y) + sides.0;
            }
        };
        place.start((self.content.y, self.content.height), height, sides)
    }
}

/// Where a lone item stands in its line.
#[derive(Clone, Copy)]
enum Place {
    Start,
    Center,
    End,
}

impl Place {
    const fn of(align: LayoutAlign) -> Self {
        match align {
            LayoutAlign::Center | LayoutAlign::SafeCenter => Self::Center,
            LayoutAlign::End | LayoutAlign::SafeEnd => Self::End,
            _ => Self::Start,
        }
    }

    const fn of_line(justify: LayoutJustify, reverse: bool) -> Self {
        let place = match justify {
            LayoutJustify::Center
            | LayoutJustify::SafeCenter
            | LayoutJustify::SpaceAround
            | LayoutJustify::SpaceEvenly => Self::Center,
            LayoutJustify::End | LayoutJustify::SafeEnd => Self::End,
            LayoutJustify::Stretch | LayoutJustify::Start | LayoutJustify::SpaceBetween => {
                Self::Start
            }
        };
        if reverse { place.flipped() } else { place }
    }

    const fn flipped(self) -> Self {
        match self {
            Self::Start => Self::End,
            Self::Center => Self::Center,
            Self::End => Self::Start,
        }
    }

    fn start(self, (from, room): (i64, i64), size: i64, (before, after): (i64, i64)) -> i64 {
        let free = room - size - before - after;
        from + before
            + match self {
                Self::Start => 0,
                Self::Center => free.div_euclid(2),
                Self::End => free,
            }
    }
}

struct RetainedOwner<'node> {
    node: &'node LayoutNode,
    placement: usize,
}

impl SolveContext<'_, '_> {
    /// Place a box laid out in the viewport. `flow` says where its parent would put it.
    pub(crate) fn place_overlay_root(
        &mut self,
        node: &LayoutNode,
        owner_id: u64,
        flow: StaticPosition<'_>,
    ) -> Result<(), LayoutError> {
        let solved = self.tree.solved(node.id)?;
        let mut node_box =
            NodeBox { x: solved.x, y: solved.y, width: solved.width, height: solved.height };
        // An overlay root is placed by its host; a fixed box without insets on an axis stays
        // where it would have been in flow.
        if !node.overlay {
            let free = |inset| matches!(inset, LayoutInset::Unset | LayoutInset::Auto);
            if free(node.inset.left) && free(node.inset.right) {
                node_box.x = flow.x(node, node_box.width);
            }
            if free(node.inset.top) && free(node.inset.bottom) {
                node_box.y = flow.y(node, node_box.height);
            }
        }
        // The scrolling around it does not move it.
        let scrolled = std::mem::take(&mut self.scrolled);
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
        )?;
        self.scrolled = scrolled;
        Ok(())
    }

    /// The copy `to` of the node `from` shows the lines `from` shares, under its own id.
    fn share_fragments(&mut self, from: u64, to: u64) {
        match self.fragments.get(&from).map(Arc::clone) {
            Some(parts) => {
                Arc::make_mut(&mut self.fragments).insert(to, parts);
            }
            None if self.fragments.contains_key(&to) => {
                Arc::make_mut(&mut self.fragments).remove(&to);
            }
            None => {}
        }
    }

    pub(crate) fn place_overlays(
        &mut self,
        overlays: &[LayoutOverlay],
        viewport_clip: Option<LayoutRect>,
        root: &LayoutNode,
        shifts: &IdMap<u64, LayoutShift>,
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
            (viewport_clip.unwrap_or_default(), self.units),
            shifts,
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
                        LayoutOverlayGeometry::Retained { x, y, .. } => self.units.point((x, y)),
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
                    let copy = project_retained(
                        overlay,
                        owner,
                        root,
                        (x, y),
                        &owners,
                        &self.placements,
                        viewport_clip,
                    )?;
                    self.share_fragments(overlay.owner_id, overlay.id);
                    copy
                }
                LayoutOverlayGeometry::Rectangle { rect, clip_to_owner } => {
                    let rect = self.units.rect(rect);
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
                        user_scroll_axes: LayoutScrollAxes::default(),
                        scroll_style: LayoutScrollStyle::default(),
                        padding: LayoutInsets::default(),
                        visible: is_visible(clipped_rect),
                        is_overlay: true,
                        cell_fallback: false,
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
    // The box whose clip is being looked for.
    let mut inside = owners
        .get(&overlay.owner_id)
        .ok_or_else(|| LayoutError::invalid("retained overlay owner is missing"))?
        .node;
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
        // A box clips what it is the containing block of.
        let holds = match inside.position {
            _ if inside.is_viewport_rooted() => false,
            LayoutPosition::Absolute => {
                parent.node.position != LayoutPosition::Static
                    || parent.node.is_viewport_rooted()
                    || parent.node.display == LayoutDisplay::None
            }
            _ => true,
        };
        if !holds {
            continue;
        }
        inside = parent.node;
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
