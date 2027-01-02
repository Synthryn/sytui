//! Reuse of the previous solve's placements for subtrees that did not change, moved or not.

use std::mem::discriminant;
use std::ops::Range;
use std::sync::Arc;

use super::context::SolveContext;
use super::helpers::{intersect, is_visible, shown_rect};
use super::inline::{Level, level};
use super::limits::LayoutError;
use super::model::{
    LayoutLength, LayoutNode, LayoutPlacement, LayoutPosition, LayoutPositionInsets, LayoutRect,
};
use super::paths::ChildPairs;
use super::solver::Origin;
use super::style::LayoutDisplay;
use super::types::{ContainingBlock, Fraction, NodeBox, NodeGeometry, NodePlacement};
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

/// Whether the borders, padding and scrollbars of a box leave its content no room on an axis. The
/// box is as large as they are then, whatever it was given, and a share in it is of what it was
/// given.
const fn is_all_edges(NodeGeometry { rect, content_rect, .. }: &NodeGeometry) -> bool {
    content_rect.width == 0 && rect.width > 0 || content_rect.height == 0 && rect.height > 0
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

/// A clip before the shift of a copied subtree and after it. One that lies around the subtree
/// stays; one a box inside it makes moves with that box.
#[derive(Clone, Copy, Eq, PartialEq)]
struct ClipMove {
    was: Option<LayoutRect>,
    now: Option<LayoutRect>,
}

impl ClipMove {
    const fn fixed(clip: Option<LayoutRect>) -> Self {
        Self { was: clip, now: clip }
    }
}

/// What the children of a copied box take from it.
#[derive(Clone, Copy)]
struct CopyFrame {
    clip: ClipMove,
    /// The clip of their containing block when that is inside the copied subtree.
    block: Option<ClipMove>,
    hidden: bool,
}

/// The placements of a subtree in the previous solve, read front to back as its nodes are walked.
struct MovedSubtree<'a> {
    previous: &'a LayoutSnapshot,
    placements: std::slice::Iter<'a, LayoutPlacement>,
    shift: (i64, i64),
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

/// Whether the sizes of two states of a box, and of what is in it, are known from the same things:
/// told, a share of what is around it, stretched, or taken from the content. How large they are
/// told to be does not count.
fn sizes_alike(one: &LayoutNode, other: &LayoutNode) -> bool {
    let layout = |node: &LayoutNode| {
        let LayoutNode { display, shrink_to_fit, direction, wrap, position, .. } = *node;
        (display, shrink_to_fit, direction, wrap, position)
    };
    let alignment = |node: &LayoutNode| {
        let LayoutNode { align, align_self, justify_items, justify_self, margin_auto, .. } = *node;
        (align, align_self, justify_items, justify_self, margin_auto)
    };
    let lengths = |node: &LayoutNode| {
        [node.width, node.height, node.flex_basis].map(|size| discriminant(&size))
    };
    let insets = |node: &LayoutNode| {
        let LayoutPositionInsets { top, right, bottom, left } = node.inset;
        [top, right, bottom, left].map(|side| discriminant(&side))
    };
    let weights = |node: &LayoutNode| [node.flex_grow > 0, node.flex_shrink > 0];
    // A box that can be no smaller than it can be large is as tall as both say.
    let exact = |node: &LayoutNode| node.min_height.is_some() && node.min_height == node.max_height;
    layout(one) == layout(other)
        && alignment(one) == alignment(other)
        && lengths(one) == lengths(other)
        && insets(one) == insets(other)
        && weights(one) == weights(other)
        && exact(one) == exact(other)
        && one.percent_bounds == other.percent_bounds
        && one.content_sizes == other.content_sizes
        && one.aspect_ratio.is_some() == other.aspect_ratio.is_some()
        && one.cell_fallback == other.cell_fallback
        && one.calc.len() == other.calc.len()
        && one.calc.iter().zip(&other.calc).all(|(one, other)| one.property == other.property)
}

impl<'previous> SolveContext<'_, 'previous> {
    /// What the children of `node` were in the previous solve, looked up once for a node with
    /// enough children that matching each by position beats finding each by its place; `None` for
    /// any other node.
    pub(crate) fn prior_children(&self, node: &LayoutNode) -> Option<ChildPairs<'previous>> {
        let previous = self.previous.filter(|_| self.allow_reuse && node.children.len() >= 16)?;
        let prior = previous.places.node(&previous.request.root, (node.id, node.generation))?;
        Some(ChildPairs::of(prior, node))
    }
}

impl SolveContext<'_, '_> {
    /// Whether `node`, or a box around it, sizes what is in it in another way than in the previous
    /// solve. A box of the same size can then hold its own children elsewhere: whether a percentage
    /// in it has a height to refer to depends on how the boxes around it got theirs.
    pub(crate) fn reframes(&self, node: &LayoutNode, owner_id: Option<u64>) -> bool {
        if self.around.reframed {
            return true;
        }
        let key = (node.id, node.generation);
        let Some(previous) = self.previous else { return false };
        let stood = previous.places.range(node.id);
        let stood = stood.and_then(|range| previous.result.placements.get(range.start));
        if stood.is_none_or(|stood| stood.owner_id != owner_id) {
            return true;
        }
        if previous.fingerprints.get(&key) == self.subtree_fingerprints.get(&key) {
            return false;
        }
        previous
            .places
            .node(&previous.request.root, key)
            .is_none_or(|prior| !sizes_alike(prior, node))
    }

    /// Whether what is in `node` may have another width to fit in than in the previous solve, as in a
    /// grid, whose areas are not known here. A box as wide as its content can then have the size it
    /// had, and still hold lines that break elsewhere.
    pub(crate) fn rerooms(
        &self,
        node: &LayoutNode,
        geometry: &NodeGeometry,
        fraction: Option<Fraction>,
    ) -> bool {
        let Some(previous) = self.previous.filter(|_| self.allow_reuse) else { return false };
        let exact = |fraction: Option<Fraction>| fraction.map(|([width, _], _)| width);
        let stood = previous.places.range(node.id);
        let stood = stood.and_then(|range| previous.result.placements.get(range.start));
        node.display == LayoutDisplay::Grid
            || stood.is_none_or(|stood| stood.content_rect.width != geometry.content_rect.width)
            || exact(previous.fractions.get(&node.id).copied()) != exact(fraction)
    }

    /// What the cells of the box of `node` do not tell of it; see [`Fractions`]. Two exact sizes
    /// can round to the same cells and still break the text in the box differently, and the same
    /// boxes round to other cells when the one they are in starts at another part of a cell.
    pub(crate) fn fraction_of(&self, node: &LayoutNode) -> Option<Fraction> {
        if self.around.hidden {
            return None;
        }
        let layout = self.tree.layout_by_id(node.id).ok()?;
        let in_flow = !node.cell_fallback
            && !node.is_viewport_rooted()
            && node.position != LayoutPosition::Absolute;
        let origin = match self.around.origin {
            _ if node.children.is_empty() => Origin::default(),
            Some(around) if in_flow => around.of(layout),
            _ => self.tree.origin(node.id).ok()?,
        };
        let size = [layout.size.width, layout.size.height];
        let past = origin.fraction();
        (past != [0, 0] || size.iter().any(|cells| cells.fract() != 0.0))
            .then(|| (size.map(f32::to_bits), past))
    }

    /// Append the placements of `nodes`, neighbours the previous solve placed as
    /// `previous_placements`, moved by `shift`. A scrolled container moves every box of an
    /// unchanged subtree alike: each differs from its earlier self by the shift and by what the
    /// clips around and inside the subtree leave of it. `false`, with nothing appended, when that
    /// does not tell where a box is now, as for one placed in the viewport.
    fn copy_translated<'node>(
        &mut self,
        previous: &LayoutSnapshot,
        previous_placements: &[LayoutPlacement],
        nodes: impl Iterator<Item = &'node LayoutNode>,
        clip: Option<LayoutRect>,
        shift: (i64, i64),
    ) -> bool {
        let first = self.placements.len();
        let mut moved = MovedSubtree { previous, placements: previous_placements.iter(), shift };
        let frame = CopyFrame { clip: ClipMove::fixed(clip), block: None, hidden: false };
        let mut roots = nodes;
        let copied = roots.all(|node| self.copy_moved(&mut moved, node, frame).is_some())
            && moved.placements.len() == 0;
        if !copied {
            // The subtree is placed anew, which rewrites what was added.
            self.placements.truncate(first);
        }
        copied
    }

    /// Append `node` and what is in it; `None` where its new place is not known.
    fn copy_moved(
        &mut self,
        moved: &mut MovedSubtree<'_>,
        node: &LayoutNode,
        frame: CopyFrame,
    ) -> Option<()> {
        let old = moved.placements.next()?;
        if old.id != node.id || old.is_overlay || node.is_viewport_rooted() {
            return None;
        }
        let block = *moved.previous.containing_blocks.get(&node.id)?;
        let block_clip = match block {
            Some((_, clip)) => {
                let around = frame.block.unwrap_or(ClipMove::fixed(clip));
                Some(around).filter(|around| around.was == clip)?
            }
            None => frame.clip,
        };
        let absolute = node.position == LayoutPosition::Absolute;
        let clip = if absolute { block_clip } else { frame.clip };
        if old.inherited_clip != clip.was {
            return None;
        }
        let rect = translated(old.rect, moved.shift)?;
        let content_rect = translated(old.content_rect, moved.shift)?;
        let clipped_rect = intersect(clip.now, shown_rect(rect, content_rect));
        let source_order = self.placements.len();
        self.placements.push(LayoutPlacement {
            rect,
            content_rect,
            clipped_rect,
            inherited_clip: clip.now,
            visible: is_visible(clipped_rect),
            source_order,
            ..*old
        });
        if clip.was != clip.now {
            let (_, scrolls_columns) = *moved.previous.inherited_clips.get(&node.id)?;
            self.inherited_clips.insert(node.id, (clip.now, scrolls_columns));
        }
        let block = block.map(|(block, _)| (translated_box(block, moved.shift), block_clip.now));
        self.containing_blocks.insert(node.id, block);
        if node.children.is_empty() {
            return Some(());
        }

        let hidden = node.display == LayoutDisplay::None || frame.hidden && block.is_some();
        let inside = ClipMove {
            was: node.child_clip(old.content_rect, clip.was.filter(|_| !hidden)),
            now: node.child_clip(content_rect, clip.now.filter(|_| !hidden)),
        };
        let holds_absolute = hidden || node.position != LayoutPosition::Static || block.is_none();
        let mut below = CopyFrame {
            clip: inside,
            block: if holds_absolute { Some(inside) } else { frame.block },
            hidden,
        };
        // An inline element clips nothing and is no containing block: its parts are on the lines
        // of the block around it.
        if (holds_absolute || inside != clip)
            && matches!(level(node), Level::Text | Level::Span)
            && moved.previous.result.placements.fragments(node.id).is_some()
        {
            below = CopyFrame { clip, ..frame };
        }
        // No line has a place for an element that is not displayed: it does not move with them.
        if node.children.iter().any(|child| child.display == LayoutDisplay::None)
            && matches!(level(node), Level::Text | Level::Span)
        {
            return None;
        }
        // A box that a cut line dropped has no clip either, which a clip out of view hides.
        let may_drop =
            !hidden && below.clip.was.is_none() && !self.tree.inline_groups(node.id).is_empty();
        for child in &node.children {
            if may_drop && level(child) == Level::Atomic {
                return None;
            }
            self.copy_moved(moved, child, below)?;
        }
        Some(())
    }

    /// Append the placements of `nodes`, which the previous solve placed, at their new position and
    /// source order; `false`, with nothing appended, when they have to be placed anew.
    fn append_reused<'node>(
        &mut self,
        previous: &LayoutSnapshot,
        previous_placements: &[LayoutPlacement],
        nodes: impl Iterator<Item = &'node LayoutNode>,
        clip: Option<LayoutRect>,
        shift: (i64, i64),
    ) -> bool {
        if !previous.unscrolled.is_empty()
            && previous_placements.iter().any(|old| previous.unscrolled.contains(&old.id))
        {
            return false;
        }
        if shift != (0, 0) {
            if !self.copy_translated(previous, previous_placements, nodes, clip, shift) {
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
        if self.tree.holds_apart(node) {
            return Ok(false);
        }
        let key = (node.id, node.generation);
        if self.subtree_dirty.get(&key).copied().unwrap_or(!self.skipping) {
            return Ok(false);
        }
        // The very allocation the previous solve placed at this position: unchanged by identity,
        // with the fingerprint it had.
        if !prior.is_some_and(|prior| std::ptr::eq(prior, node)) {
            let Some(previous_node) = previous.places.node(&previous.request.root, key) else {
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
        let fits = self.around.reroomed && node.width == LayoutLength::Auto;
        if !node.children.is_empty() && (fits || is_all_edges(&geometry)) {
            return Ok(false);
        }
        let Some(Range { start, end }) = previous.places.range(node.id) else {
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
            || previous.fractions.get(&node.id).copied() != self.fraction_of(node)
            || previous.inherited_clips.get(&node.id).copied()
                != Some((placement.inherited_clip, self.scrolls_columns))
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
        let (nodes, clip) = (std::iter::once(node), placement.inherited_clip);
        if !self.append_reused(previous, previous_placements, nodes, clip, shift) {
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
    /// What the children of `node` were in the previous solve.
    pub(crate) prior: Option<&'a ChildPairs<'a>>,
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
        let (Some(changed), Some(previous), Some(prior)) = (run.changed, self.previous, run.prior)
        else {
            return Ok(0);
        };
        let children = &run.node.children;
        let clean = |index: usize| {
            prior.previous(index).zip(children.get(index)).is_some_and(|(prior, child)| {
                std::ptr::eq(prior, &raw const **child)
                    && previous.result.placements.fragments(child.id).is_none()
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
        let range_of = |node: &LayoutNode| previous.places.range(node.id);
        let to = match children.get(end) {
            Some(next) => range_of(next).map(|range| range.start),
            None => range_of(run.node).map(|range| range.end),
        };
        let (Some(Range { start: from, .. }), Some(to)) = (range_of(first), to) else {
            return Ok(0);
        };
        let Some(old) = previous.result.placements.get(from).copied() else { return Ok(0) };
        let shift = shift_from(&old, &geometry);
        if old.id != first.id
            || old.owner_id != Some(run.node.id)
            || !same_box(&old, &geometry, shift)
            || !same_block(previous.containing_blocks.get(&first.id), Some(run.block), shift)
            || previous.inherited_clips.get(&first.id).copied()
                != Some((run.clip, self.scrolls_columns))
        {
            return Ok(0);
        }
        let Some(slice) = previous.result.placements.get(from..to) else { return Ok(0) };
        let nodes = children[start..end].iter().map(|child| &**child);
        if !self.append_reused(previous, slice, nodes, run.clip, shift) {
            return Ok(0);
        }
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(to - from);
        #[cfg(test)]
        RUNS_REUSED.with(|runs| runs.set(runs.get() + 1));
        Ok(end - start)
    }
}
