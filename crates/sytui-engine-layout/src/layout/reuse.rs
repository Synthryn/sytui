//! Reuse of the previous solve's placements for subtrees that did not change, moved or not.

use std::rc::Rc;
use std::sync::Arc;

use super::context::SolveContext;
use super::helpers::{intersect, is_visible, shown_rect};
use super::limits::LayoutError;
use super::model::{LayoutNode, LayoutPlacement, LayoutRect};
use super::paths::node_at_path;
use super::types::{ContainingBlock, NodeBox, NodeGeometry, NodePlacement};
use super::work::LayoutSnapshot;

/// `rect` moved by `shift`, or `None` when it leaves the coordinate range.
fn translated(rect: LayoutRect, shift: (i64, i64)) -> Option<LayoutRect> {
    Some(LayoutRect {
        x: i32::try_from(i64::from(rect.x) + shift.0).ok()?,
        y: i32::try_from(i64::from(rect.y) + shift.1).ok()?,
        ..rect
    })
}

pub(super) const fn translated_box(node_box: NodeBox, shift: (i64, i64)) -> NodeBox {
    NodeBox { x: node_box.x + shift.0, y: node_box.y + shift.1, ..node_box }
}

fn shift_from(old: &LayoutPlacement, geometry: &NodeGeometry) -> (i64, i64) {
    (
        i64::from(geometry.rect.x) - i64::from(old.rect.x),
        i64::from(geometry.rect.y) - i64::from(old.rect.y),
    )
}

/// Whether `old`, moved by `shift`, is the box `geometry` describes. A moved box is clipped
/// anew as it is copied, so only an unmoved one has to match the clip.
fn same_box(old: &LayoutPlacement, geometry: &NodeGeometry, shift: (i64, i64)) -> bool {
    if shift == (0, 0) {
        old.rect == geometry.rect
            && old.content_rect == geometry.content_rect
            && old.clipped_rect == geometry.clipped_rect
            && old.visible == is_visible(geometry.clipped_rect)
    } else {
        geometry.rect.width == old.rect.width
            && geometry.rect.height == old.rect.height
            && translated(old.content_rect, shift) == Some(geometry.content_rect)
    }
}

fn same_block(
    previous: Option<&Option<ContainingBlock>>,
    current: Option<ContainingBlock>,
    shift: (i64, i64),
) -> bool {
    previous.is_some_and(|block| {
        block.map(|(block, clip)| (translated_box(block, shift), clip)) == current
    })
}

impl<'previous> SolveContext<'_, 'previous> {
    /// The previous solve's children of `node`, looked up once for a node with enough children
    /// that matching each by position beats finding each by its path; empty for any other node.
    // Behind an `Option`, the optimizer compares an index with the length before it looks whether
    // there are children. The result is right, but memcheck reports a branch on uninitialised memory.
    pub(crate) fn prior_children(&self, node: &LayoutNode) -> &'previous [std::rc::Rc<LayoutNode>] {
        self.previous
            .filter(|_| self.allow_reuse && node.children.len() >= 16)
            .and_then(|previous| {
                let path = previous.node_paths.get(&(node.id, node.generation))?;
                node_at_path(&previous.request.root, path)
            })
            .map_or(&[], |prior| prior.children.as_slice())
    }
}

impl SolveContext<'_, '_> {
    /// Whether `node` lays out its children in another way than in the previous solve. A child of
    /// the same size can then hold its own children elsewhere: whether a percentage in it has a
    /// width to refer to depends on how the parent sized it.
    pub(crate) fn reframes(&self, node: &LayoutNode) -> bool {
        let key = (node.id, node.generation);
        let Some(previous) = self.previous else { return false };
        if previous.fingerprints.get(&key) == self.subtree_fingerprints.get(&key) {
            return false;
        }
        let frame = |node: &LayoutNode| {
            (node.display, node.shrink_to_fit, node.direction, node.wrap, node.align)
        };
        previous
            .node_paths
            .get(&key)
            .and_then(|path| node_at_path(&previous.request.root, path))
            .is_none_or(|prior| frame(prior) != frame(node))
    }

    /// The exact size of the box of `id` when it is no whole number of cells, as bits. Two such
    /// sizes can round to the same cells and still break the text in the box differently.
    pub(crate) fn fraction_of(&self, id: u64) -> Option<[u32; 2]> {
        let size = self.tree.layout_by_id(id).ok().filter(|_| !self.around.hidden)?.size;
        (size.width.fract() != 0.0 || size.height.fract() != 0.0)
            .then(|| [size.width.to_bits(), size.height.to_bits()])
    }

    /// Append `previous_placements`, a reused subtree's placements, moved by `shift`. A scrolled
    /// container moves every box of an unchanged subtree alike, and each placement then differs
    /// from its earlier self by the shift and the clip it meets. `false`, with nothing appended,
    /// when a descendant has a clip of its own (its clip would not move by the shift alone), is
    /// placed in the viewport (it does not move with its parent), or has no containing block
    /// recorded.
    fn copy_translated(
        &mut self,
        previous: &LayoutSnapshot,
        previous_placements: &[LayoutPlacement],
        clip: Option<LayoutRect>,
        shift: (i64, i64),
    ) -> bool {
        let movable = previous_placements.iter().all(|old| {
            !old.is_overlay
                && old.inherited_clip == clip
                && translated(old.rect, shift).is_some()
                && translated(old.content_rect, shift).is_some()
        });
        if !movable {
            return false;
        }
        let first = self.placements.len();
        for old in previous_placements {
            let (Some(rect), Some(content_rect)) =
                (translated(old.rect, shift), translated(old.content_rect, shift))
            else {
                continue;
            };
            let clipped_rect = intersect(clip, shown_rect(rect, content_rect));
            let mut copied = *old;
            copied.rect = rect;
            copied.content_rect = content_rect;
            copied.clipped_rect = clipped_rect;
            copied.visible = is_visible(clipped_rect);
            copied.source_order = self.placements.len();
            let rooted = |block: &Option<ContainingBlock>| {
                block.is_none() && !old.cell_fallback && self.placements.len() > first
            };
            let recorded = previous.containing_blocks.get(&old.id).copied();
            let Some(block) = recorded.filter(|block| !rooted(block)) else {
                // The subtree is placed anew, which rewrites what was added.
                self.placements.truncate(first);
                return false;
            };
            self.placements.push(copied);
            let moved = block.map(|(block, clip)| (translated_box(block, shift), clip));
            self.containing_blocks.insert(old.id, moved);
        }
        true
    }

    /// Append a reused run of placements at its new position and source order; `false`, with
    /// nothing appended, when it has to be placed anew.
    fn append_reused(
        &mut self,
        previous: &LayoutSnapshot,
        previous_placements: &[LayoutPlacement],
        clip: Option<LayoutRect>,
        shift: (i64, i64),
    ) -> bool {
        if !previous.unscrolled.is_empty()
            && previous_placements.iter().any(|old| previous.unscrolled.contains(&old.id))
        {
            return false;
        }
        if shift != (0, 0) {
            if !self.copy_translated(previous, previous_placements, clip, shift) {
                return false;
            }
        } else if previous_placements
            .first()
            .is_some_and(|first| first.source_order == self.placements.len())
        {
            // The run keeps its position in the result, so every source order is already right.
            self.placements.extend_from_slice(previous_placements);
        } else {
            for old in previous_placements {
                let mut copied = *old;
                copied.source_order = self.placements.len();
                self.placements.push(copied);
            }
        }
        // A skipping solve began with the parts of every node.
        let known = previous.result.placements.all_fragments();
        if !self.skipping && !known.is_empty() {
            let kept = previous_placements
                .iter()
                .filter_map(|old| Some((old.id, Arc::clone(known.get(&old.id)?))));
            Arc::make_mut(&mut self.fragments).extend(kept);
        }
        if !self.skipping && !previous.fractions.is_empty() {
            let kept = previous_placements
                .iter()
                .filter_map(|old| Some((old.id, *previous.fractions.get(&old.id)?)));
            Arc::make_mut(&mut self.fractions).extend(kept);
        }
        true
    }

    pub(crate) fn place_or_reuse(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<(), LayoutError> {
        if self.try_reuse(node, node_box, placement)? {
            return Ok(());
        }
        self.place_node(node, node_box, placement)
    }

    fn try_reuse(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<bool, LayoutError> {
        let prior = self.prior_node.take();
        if !self.allow_reuse || self.around.reframed {
            return Ok(false);
        }
        let Some(previous) = self.previous else {
            return Ok(false);
        };
        // Text that shared its lines until now has parts a box of its own does not.
        if previous.result.placements.fragments(node.id).is_some() {
            return Ok(false);
        }
        let key = (node.id, node.generation);
        if self.subtree_dirty.get(&key).copied().unwrap_or(!self.skipping) {
            return Ok(false);
        }
        // The very allocation the previous solve placed at this position: unchanged by identity,
        // with the fingerprint it had.
        if !prior.is_some_and(|prior| std::ptr::eq(prior, node)) {
            let Some(path) = previous.node_paths.get(&key) else {
                return Ok(false);
            };
            let Some(previous_node) = node_at_path(&previous.request.root, path) else {
                return Ok(false);
            };
            if !std::ptr::eq(previous_node, node) && previous_node != node {
                return Ok(false);
            }
            let Some(fingerprint) = self.subtree_fingerprints.get(&key).copied() else {
                return Ok(false);
            };
            if previous.fingerprints.get(&key).copied() != Some(fingerprint) {
                return Ok(false);
            }
        }
        let geometry = self.node_geometry(node, node_box, placement.inherited_clip)?;
        let Some((start, end)) = previous.placement_ranges.get(&node.id).copied() else {
            return Ok(false);
        };
        let expected_count = self.subtree_counts.get(&key).copied().unwrap_or(0);
        if end.saturating_sub(start) != expected_count {
            return Ok(false);
        }
        let Some(previous_placement) = previous.result.placements.get(start).copied() else {
            return Ok(false);
        };
        let shift = shift_from(&previous_placement, &geometry);
        if previous_placement.id != node.id
            || previous_placement.owner_id != placement.owner_id
            || !same_box(&previous_placement, &geometry, shift)
            || previous.fractions.get(&node.id).copied() != self.fraction_of(node.id)
            || previous.inherited_clips.get(&node.id).copied() != Some(placement.inherited_clip)
            || !same_block(
                previous.containing_blocks.get(&node.id),
                placement.containing_block,
                shift,
            )
        {
            return Ok(false);
        }
        let Some(previous_placements) = previous.result.placements.get(start..end) else {
            return Ok(false);
        };
        if !self.append_reused(previous, previous_placements, placement.inherited_clip, shift) {
            return Ok(false);
        }
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(expected_count);
        Ok(true)
    }
}

#[cfg(test)]
thread_local! {
    /// How many runs of a stacked column's children a test solve copied whole.
    pub(crate) static RUNS_REUSED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// The children of a stacked column the runtime solved no differently than last time, which
/// move together by the shift of the column.
pub(crate) struct Run<'a> {
    pub(crate) node: &'a LayoutNode,
    /// The previous solve's children of `node`.
    pub(crate) prior: &'a [Rc<LayoutNode>],
    pub(crate) plans: &'a [Option<NodeBox>],
    /// The children whose layout was solved anew; `None` is every child.
    pub(crate) changed: Option<&'a [usize]>,
    /// What scrolling moves the children by.
    pub(crate) shift: (i64, i64),
    pub(crate) clip: Option<LayoutRect>,
    pub(crate) block: ContainingBlock,
}

impl SolveContext<'_, '_> {
    /// Copy from the previous result the placements of the unchanged children from `start` on,
    /// and return how many children that covered. `0` leaves them to be placed one by one.
    ///
    /// The same identity, box and context checks as [`Self::try_reuse`], made once for the first
    /// child: the rest sit where the column's stack keeps them relative to it.
    pub(crate) fn reuse_run(&mut self, run: &Run<'_>, start: usize) -> Result<usize, LayoutError> {
        let (Some(changed), Some(previous)) = (run.changed, self.previous) else { return Ok(0) };
        let children = &run.node.children;
        let clean = |index: usize| {
            run.prior.get(index).zip(children.get(index)).is_some_and(|(prior, child)| {
                Rc::ptr_eq(prior, child) && previous.result.placements.fragments(child.id).is_none()
            }) && changed.binary_search(&index).is_err()
        };
        let mut end = start;
        while end < children.len() && clean(end) {
            end += 1;
        }
        let (Some(first), Some(planned)) =
            (children.get(start), run.plans.get(start).copied().flatten())
        else {
            return Ok(0);
        };
        if end == start {
            return Ok(0);
        }
        let placed = NodeBox { x: planned.x - run.shift.0, y: planned.y - run.shift.1, ..planned };
        let geometry = self.node_geometry(first, placed, run.clip)?;
        let ranges = &previous.placement_ranges;
        let to = match children.get(end) {
            Some(next) => ranges.get(&next.id).map(|range| range.0),
            None => ranges.get(&run.node.id).map(|range| range.1),
        };
        let (Some((from, _)), Some(to)) = (ranges.get(&first.id).copied(), to) else {
            return Ok(0);
        };
        let Some(old) = previous.result.placements.get(from).copied() else { return Ok(0) };
        let shift = shift_from(&old, &geometry);
        if old.id != first.id
            || old.owner_id != Some(run.node.id)
            || !same_box(&old, &geometry, shift)
            || !same_block(previous.containing_blocks.get(&first.id), Some(run.block), shift)
            || previous.inherited_clips.get(&first.id).copied() != Some(run.clip)
        {
            return Ok(0);
        }
        let Some(slice) = previous.result.placements.get(from..to) else { return Ok(0) };
        if !self.append_reused(previous, slice, run.clip, shift) {
            return Ok(0);
        }
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(to - from);
        #[cfg(test)]
        RUNS_REUSED.with(|runs| runs.set(runs.get() + 1));
        Ok(end - start)
    }
}
