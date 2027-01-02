//! Reuse of the previous solve's placements for subtrees that did not change, moved or not.

use std::mem::discriminant;
use std::ops::Range;
use std::sync::Arc;

use super::context::SolveContext;
use super::limits::LayoutError;
use super::model::{LayoutNode, LayoutPosition, LayoutPositionInsets};
use super::paths::ChildPairs;
use super::placements::LayoutPlacements;
use super::placements::clip::Clip;
use super::placements::frames::{
    Frame, FrameKind, Frames, VIEWPORT, drawn_between, narrow, number, of_tree, place, unscrolled,
};
use super::placements::items::{Item, moved_rect};
use super::solver::Origin;
use super::types::{
    Absolute, ContainingBlock, NodeBox, NodeGeometry, NodePlacement, Rooted, Stands,
};
use super::work::LayoutSnapshot;

fn shift_from(old: &Item, geometry: &NodeGeometry) -> (i64, i64) {
    (
        i64::from(geometry.rect.x) - i64::from(old.rect.x),
        i64::from(geometry.rect.y) - i64::from(old.rect.y),
    )
}

/// Whether `old`, moved by `shift`, is the box `geometry` describes.
fn same_box(old: &Item, geometry: &NodeGeometry, shift: (i64, i64)) -> bool {
    geometry.rect.width == old.rect.width
        && geometry.rect.height == old.rect.height
        && moved_rect(old.content_rect, shift).is_ok_and(|moved| moved == geometry.content_rect)
}

/// Whether the edges of a box leave no room in it along an axis. It is then larger than the room it
/// was given, and a share of its size refers to that room, which the box does not tell.
fn is_squeezed(geometry: &NodeGeometry) -> bool {
    let (rect, content) = (geometry.rect, geometry.content_rect);
    content.width == 0 && rect.width > 0 || content.height == 0 && rect.height > 0
}

/// The frame and the clip that the box at `index` was placed in.
fn placed_in(placements: &LayoutPlacements, index: usize) -> Option<(u32, Clip)> {
    let item = placements.items().get(index)?;
    let own = placements
        .frames()
        .get(place(item.frame))
        .filter(|frame| frame.kind == FrameKind::Drawn && place(frame.opener) == index);
    Some(own.map_or((item.frame, item.clip), |frame| (frame.parent, frame.clip)))
}

/// The first frame of the tree that a box at `index` or after it opened.
fn opened_from(frames: &Frames, index: u32) -> usize {
    // The viewport comes first and is opened by no box.
    let (mut low, mut high) = (1, of_tree(frames).max(1));
    while low < high {
        let middle = low.midpoint(high);
        if frames.get(middle).is_some_and(|frame| frame.opener < index) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    low
}

/// Neighbouring boxes of the previous result, and what makes them boxes of this one: those in the
/// frame around them move by `shift`, and what scrolls inside them stays as it is.
struct Copied {
    from: Range<u32>,
    shift: (i64, i64),
    /// The position the first of them has now.
    to: u32,
    /// The frame around them, before and now.
    outer: (u32, u32),
    /// The same for the frame of the containing block around them, when a box refers to it.
    block: Option<(u32, u32)>,
    /// The frames they opened, and the number the first of them has now.
    opened: Range<u32>,
    first_opened: u32,
    /// Those of them whose boxes move too, ascending: a box that sticks is kept where the flow
    /// around it has it.
    carried: Vec<u32>,
}

impl Copied {
    const fn index(&self, index: u32) -> u32 {
        index - self.from.start + self.to
    }

    fn frame(&self, frame: u32) -> u32 {
        if self.opened.contains(&frame) {
            return frame - self.opened.start + self.first_opened;
        }
        if frame == self.outer.0 {
            return self.outer.1;
        }
        self.block.filter(|block| block.0 == frame).map_or(frame, |block| block.1)
    }

    /// How far what is kept in `frame` moves.
    fn shift_in(&self, frame: u32) -> (i64, i64) {
        let moves = frame == self.outer.0 || self.carried.binary_search(&frame).is_ok();
        if moves { self.shift } else { (0, 0) }
    }

    /// Whether the boxes are the same in every field.
    fn keeps_items(&self) -> bool {
        self.shift == (0, 0)
            && self.outer.0 == self.outer.1
            && self.block.is_none_or(|(was, now)| was == now)
            && (self.opened.is_empty() || self.opened.start == self.first_opened)
    }

    fn item(&self, old: &Item) -> Result<Item, LayoutError> {
        Ok(Item {
            frame: self.frame(old.frame),
            port: if old.port == VIEWPORT { VIEWPORT } else { self.frame(old.port) },
            ..old.moved(self.shift_in(old.frame))?
        })
    }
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
        let stood = stood.and_then(|range| previous.result.placements.items().get(range.start));
        if stood.is_none_or(|stood| stood.owner_id != owner_id) {
            return true;
        }
        if previous.fingerprints.get(&key) == self.fingerprint(key).as_ref() {
            return false;
        }
        previous
            .places
            .node(&previous.request.root, key)
            .is_none_or(|prior| !sizes_alike(prior, node))
    }

    /// What the cells of the box of `node` do not tell of it; see
    /// [`Fractions`](super::types::Fractions). Two exact sizes can round to the same cells and
    /// still break the text in the box differently, and the same boxes round to other cells when
    /// the one they are in starts at another part of a cell.
    pub(crate) fn fraction_of(&self, node: &LayoutNode) -> Option<[u32; 4]> {
        if self.around.hidden {
            return None;
        }
        let layout = self.tree.layout_by_id(node.id).ok()?;
        let in_flow = !node.cell_fallback
            && !node.is_viewport_rooted()
            && node.position != LayoutPosition::Absolute;
        let Origin { x, y } = match self.around.origin {
            Some(around) if in_flow => {
                Origin { x: around.x + layout.location.x, y: around.y + layout.location.y }
            }
            _ => self.tree.origin(node.id).ok()?,
        };
        let size = layout.size;
        let exact = [size.width, size.height, x - x.floor(), y - y.floor()];
        exact.iter().any(|cells| cells.fract() != 0.0).then(|| exact.map(f32::to_bits))
    }

    /// Whether one of the boxes at `from` of the previous result has an edge inside a cell along an
    /// axis that `shift` moves it on. The place of such an edge is a sum that is rounded at every
    /// step, and can come out on the other side of half a cell elsewhere.
    fn rounds_anew(previous: &LayoutSnapshot, from: &Range<u32>, shift: (i64, i64)) -> bool {
        let inside = |bits: u32| f32::from_bits(bits).fract() != 0.0;
        shift != (0, 0)
            && !previous.fractions.is_empty()
            && previous.result.placements.items().range(place(from.start)..place(from.end)).any(
                |item| {
                    previous.fractions.get(&item.id).is_some_and(|[width, height, x, y]| {
                        shift.0 != 0 && (inside(*width) || inside(*x))
                            || shift.1 != 0 && (inside(*height) || inside(*y))
                    })
                },
            )
    }

    /// How the boxes at `from` of the previous result are boxes of this one after they move by
    /// `shift`; `None` when one of them has to be placed anew.
    fn copied(
        &self,
        previous: &LayoutSnapshot,
        from: Range<u32>,
        shift: (i64, i64),
        placement: &NodePlacement,
    ) -> Option<Copied> {
        let old_frames = &**previous.result.placements.frames();
        let outer = (placed_in(&previous.result.placements, place(from.start))?.0, placement.frame);
        let stood = (unscrolled(old_frames, outer.0), unscrolled(&self.frames, outer.1));
        // A box rounds where the page has it, and the scroll box around it can have moved too.
        let moved = (stood.1.0 - stood.0.0 + shift.0, stood.1.1 - stood.0.1 + shift.1);
        if Self::rounds_anew(previous, &from, moved) {
            return None;
        }
        // Whether what stands in the frame `to` is drawn elsewhere with what is around these boxes.
        let drawn = |was: u32, now: u32| {
            drawn_between(old_frames, outer.0, was) == drawn_between(&self.frames, outer.1, now)
        };
        // What the first box itself refers to is settled by the caller.
        let inside = from.start + 1..from.end;
        let same_start = stood.0 == stood.1;
        let mut block = None;
        let mut reaching = previous
            .apart
            .absolute_in(&inside)
            .iter()
            .filter(|held| held.block.owner < from.start)
            .peekable();
        if let Some(Absolute { block: was, .. }) = reaching.peek() {
            // It stands in the containing block around these boxes, where the way to them put it.
            let now = placement.block?;
            if shift != (0, 0)
                || (was.content, was.clip) != (now.content, now.clip)
                || (was.frame == outer.0) != (now.frame == outer.1)
                || (was.frame == VIEWPORT) != (now.frame == VIEWPORT)
                || unscrolled(old_frames, was.frame) != unscrolled(&self.frames, now.frame)
                || !same_start
                || !drawn(was.frame, now.frame)
            {
                return None;
            }
            block = Some((was.frame, now.frame));
        }
        let rooted = previous.apart.rooted_in(&inside);
        if !rooted.is_empty() {
            let in_place = rooted.iter().any(|held| held.stands == Stands::InFlow);
            if rooted.iter().any(|held| held.follows_scroll)
                || in_place && (shift != (0, 0) || !same_start)
                || (outer.0 == VIEWPORT) != (outer.1 == VIEWPORT)
                || outer.0 == VIEWPORT && shift != (0, 0)
                || !drawn(VIEWPORT, VIEWPORT)
                || rooted
                    .iter()
                    .any(|held| held.stands == Stands::Solved && !self.stands(previous, *held))
            {
                return None;
            }
        }
        // The first box may be one that sticks, whose frame the caller has opened anew.
        let mut opened = opened_from(old_frames, from.start)..opened_from(old_frames, from.end);
        if opened.contains(&place(outer.0)) {
            opened.start = place(outer.0) + 1;
        }
        let mut carried = Vec::new();
        if shift != (0, 0) {
            for (at, frame) in opened.clone().zip(old_frames.range(opened.clone())) {
                let at = number(at).ok()?;
                let moves = frame.parent == outer.0 || carried.binary_search(&frame.parent).is_ok();
                // A scroll container takes its content along, which is kept as it is.
                if moves && frame.port().is_none() {
                    carried.push(at);
                }
            }
        }
        Some(Copied {
            shift,
            carried,
            to: number(self.items.len()).ok()?,
            outer,
            block,
            opened: number(opened.start).ok()?..number(opened.end).ok()?,
            first_opened: number(self.frames.len()).ok()?,
            from,
        })
    }

    /// Whether a box laid out in the viewport is still where the previous solve had it, which is
    /// not told by what is around it in the tree.
    fn stands(&self, previous: &LayoutSnapshot, held: Rooted) -> bool {
        let Some(item) = previous.result.placements.items().get(place(held.index)) else {
            return false;
        };
        let at = (i64::from(item.rect.x), i64::from(item.rect.y));
        self.tree.solved(item.id).is_ok_and(|now| (now.x, now.y) == at)
    }

    /// Append the boxes of `copied`, which the previous solve placed.
    fn append_copied(
        &mut self,
        previous: &LayoutSnapshot,
        copied: &Copied,
        placement: &NodePlacement,
    ) -> Result<(), LayoutError> {
        let placements = &previous.result.placements;
        let (items, frames) = (placements.items(), placements.frames());
        let range = place(copied.from.start)..place(copied.from.end);
        if copied.keeps_items() {
            self.items.extend_from(items, range.clone());
        } else {
            for old in items.range(range.clone()) {
                self.items.push(copied.item(old)?);
            }
        }
        let opened = place(copied.opened.start)..place(copied.opened.end);
        if copied.keeps_items() && copied.from.start == copied.to {
            self.frames.extend_from(frames, opened);
        } else {
            for old in frames.range(opened) {
                let mut frame = old.moved(narrow(copied.shift_in(old.parent))?)?;
                if let FrameKind::Escaped { from } = &mut frame.kind {
                    *from = copied.frame(*from);
                }
                self.frames.push(Frame {
                    parent: copied.frame(old.parent),
                    opener: copied.index(old.opener),
                    ..frame
                });
            }
        }
        for held in previous.apart.absolute_in(&copied.from) {
            let owner = held.block.owner;
            let block = if owner >= copied.from.start {
                let shift = copied.shift_in(held.block.frame);
                ContainingBlock {
                    owner: copied.index(owner),
                    frame: copied.frame(held.block.frame),
                    content: held.block.content.moved(shift),
                    clip: held.block.clip.moved(shift),
                }
            } else {
                placement.block.unwrap_or(held.block)
            };
            self.apart.absolute.push(Absolute { index: copied.index(held.index), block });
        }
        for held in previous.apart.rooted_in(&copied.from) {
            self.apart.rooted.push(Rooted { index: copied.index(held.index), ..*held });
        }
        // A skipping solve began with the parts of every node.
        let known = placements.all_fragments();
        if !self.skipping && !known.is_empty() {
            let kept = items
                .range(range.clone())
                .filter_map(|old| Some((old.id, Arc::clone(known.get(&old.id)?))));
            Arc::make_mut(&mut self.fragments).extend(kept);
        }
        if !self.skipping && !previous.fractions.is_empty() {
            let kept = items
                .range(range)
                .filter_map(|old| Some((old.id, *previous.fractions.get(&old.id)?)));
            Arc::make_mut(&mut self.fractions).extend(kept);
        }
        Ok(())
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
        if previous.result.placements.all_fragments().contains_key(&node.id) {
            return Ok(false);
        }
        if self.tree.holds_apart(node)
            || self.child_dirty(node)
            || !self.is_unchanged(previous, prior, node)
        {
            return Ok(false);
        }
        let key = (node.id, node.generation);
        let geometry = self.node_geometry(node, node_box)?;
        let Some(Range { start, end }) = previous.places.range(node.id) else {
            return Ok(false);
        };
        let expected_count = self.count(key).unwrap_or(0);
        let Some(old) = previous.result.placements.items().get(start) else { return Ok(false) };
        let shift = shift_from(old, &geometry);
        if end.saturating_sub(start) != expected_count
            || old.id != node.id
            || old.scrolls_columns != self.scrolls_columns
            || old.owner_id != placement.owner_id
            || !same_box(old, &geometry, shift)
            || end > start + 1 && is_squeezed(&geometry)
            || placed_in(&previous.result.placements, start)
                .is_none_or(|(_, clip)| clip.moved(shift) != placement.clip)
            || previous.fractions.get(&node.id).copied() != self.fraction_of(node)
        {
            return Ok(false);
        }
        let Some(copied) = self.copied(previous, number(start)?..number(end)?, shift, &placement)
        else {
            return Ok(false);
        };
        self.append_copied(previous, &copied, &placement)?;
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(expected_count);
        Ok(true)
    }

    /// Whether `node` is as the previous solve had it: the very allocation it placed there, or an
    /// equal one with the same below it.
    fn is_unchanged(
        &self,
        previous: &LayoutSnapshot,
        prior: Option<&LayoutNode>,
        node: &LayoutNode,
    ) -> bool {
        if prior.is_some_and(|prior| std::ptr::eq(prior, node)) {
            return true;
        }
        let key = (node.id, node.generation);
        let held = previous.places.node(&previous.request.root, key);
        held.is_some_and(|held| std::ptr::eq(held, node) || held == node)
            && self.fingerprint(key).is_some_and(|fingerprint| {
                previous.fingerprints.get(&key).copied() == Some(fingerprint)
            })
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
    /// What the children are placed in.
    pub(crate) placement: NodePlacement,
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
        let parts = previous.result.placements.all_fragments();
        let clean = |index: usize| {
            prior.previous(index).zip(children.get(index)).is_some_and(|(prior, child)| {
                std::ptr::eq(prior, &raw const **child)
                    // Each box that sticks has a frame around it, and one out of flow another
                    // place than the flow's.
                    && matches!(child.position, LayoutPosition::Static | LayoutPosition::Relative)
                    && !child.is_viewport_rooted()
                    && !child.cell_fallback
                    && !parts.contains_key(&child.id)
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
        let geometry = self.node_geometry(first, planned)?;
        let range_of = |node: &LayoutNode| previous.places.range(node.id);
        let to = match (children.get(end), end.checked_sub(1).and_then(|last| children.get(last))) {
            (Some(_), Some(last)) => range_of(last).map(|range| range.end),
            _ => range_of(run.node).map(|range| range.end),
        };
        let (Some(Range { start: from, .. }), Some(to)) = (range_of(first), to) else {
            return Ok(0);
        };
        let Some(old) = previous.result.placements.items().get(from) else { return Ok(0) };
        let shift = shift_from(old, &geometry);
        if old.id != first.id
            || old.scrolls_columns != self.scrolls_columns
            || old.owner_id != Some(run.node.id)
            || !same_box(old, &geometry, shift)
            || placed_in(&previous.result.placements, from)
                .is_none_or(|(_, clip)| clip.moved(shift) != run.placement.clip)
        {
            return Ok(0);
        }
        let range = number(from)?..number(to)?;
        let Some(copied) = self.copied(previous, range, shift, &run.placement) else {
            return Ok(0);
        };
        self.append_copied(previous, &copied, &run.placement)?;
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(to - from);
        #[cfg(test)]
        RUNS_REUSED.with(|runs| runs.set(runs.get() + 1));
        Ok(end - start)
    }
}
