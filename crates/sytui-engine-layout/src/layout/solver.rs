//! Incremental mirror of the retained layout tree inside the external CSS layout runtime.
//!
//! The runtime tree is kept across solves. Each solve walks the request once,
//! compares every node's lowered runtime style and leaf measurement context with
//! the mirrored ones, and only touches nodes that differ; the runtime's own
//! per-node cache then recomputes just the dirtied paths. Text and intrinsic
//! leaves are measured through [`IntrinsicMeasurementCache`] so measurement keeps
//! the injected entry, weight, visit and depth budgets.

use std::rc::Rc;

use taffy::prelude::{
    AlignContent, AlignItems, AvailableSpace, Dimension, Display, GridPlacement, JustifyContent,
    LengthPercentage, LengthPercentageAuto, MaxTrackSizingFunction, MinTrackSizingFunction, NodeId,
    Position, Rect, Size, Style, TaffyTree, TrackSizingFunction,
};
use taffy::style::Overflow;
use taffy::{Baselines, compute_leaf_layout, style_helpers::TaffyGridLine};

use super::helpers::{IdMap, IdSet};
use super::inline::{InlineContent, segments};
use super::limits::LayoutError;
use super::measurement::IntrinsicMeasurementCache;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutJustify, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutPosition, LayoutSize, LayoutViewport, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::style::{
    LayoutAspectRatio, LayoutContentSize, LayoutDisplay, LayoutGridBound, LayoutGridLine,
    LayoutGridTrack, LayoutText,
};
use super::units::LayoutUnits;

mod convert;
mod inline;
mod lower;
mod measure;
mod refine;
mod solved;
mod stack;
pub(crate) use convert::PARTS;
use convert::float;
pub(crate) use inline::InlineKid;
use lower::lower_style;
use measure::Measure;
use refine::Refine;
pub(crate) use refine::share;
pub(crate) use solved::Origin;
#[cfg(test)]
pub(crate) use stack::STACKS_OFF;
use stack::{Attach, Stack};

/// Measurement context of one childless runtime node.
#[derive(Clone, Debug, PartialEq)]
struct Leaf {
    id: u64,
    generation: u64,
    depth: usize,
    content_revision: u64,
    profile: u64,
    intrinsic: Option<LayoutSize>,
    baseline: Option<u32>,
    text: Option<LayoutText>,
    /// The inline-level children of a block that share lines, measured as one paragraph.
    inline: Option<Rc<InlineContent>>,
}

impl Leaf {
    /// A leaf of no request node that measures `size`.
    fn sized(size: LayoutSize) -> Self {
        Self {
            id: 0,
            generation: 0,
            depth: 0,
            content_revision: 0,
            profile: 0,
            intrinsic: Some(size),
            baseline: None,
            text: None,
            inline: None,
        }
    }
}

#[derive(Clone, Debug)]
struct Entry {
    node: NodeId,
    generation: u64,
    style: Style,
    leaf: Option<Leaf>,
    kids: Vec<NodeId>,
    epoch: u64,
    /// The shared request node this entry mirrors; the same allocation under the same parent
    /// context and depth needs no re-lowering, nor do the entries below it.
    source: Option<Rc<LayoutNode>>,
    parent: ParentContext,
    depth: usize,
    /// Nodes mirrored at or below this one.
    subtree: usize,
    /// The viewport-rooted nodes below this one, in the order a walk of it meets them.
    overlays: Vec<NodeId>,
    /// See [`LayoutTree::reaches_out`].
    reaches_out: bool,
    /// Whether the runtime has the style of [`LayoutTree::compute_filling`] instead of `style`.
    filled: bool,
    /// What the last walk of this node learned of its children, when it has many.
    kid_cache: Option<KidCache>,
    /// The solved children of this node, when it is a long plain column.
    stack: Option<Box<Stack>>,
}

/// The children a long, plain parent mirrored on its last walk: every child in flow and in
/// source order, none viewport-rooted or a display fallback, with no overlay below any. An edit
/// inside one child then recognises the others by identity, with no entry lookup each.
#[derive(Clone, Debug)]
struct KidCache {
    /// What the children's styles depend on in this node.
    context: ParentContext,
    sources: Vec<Rc<LayoutNode>>,
    /// Nodes mirrored at or below each child.
    subtrees: Vec<usize>,
    /// Whether a child or the parent's style keeps the children from being stacked.
    stack_blocked: bool,
    /// Whether one of the children is or holds a box that is placed against one around the parent's
    /// children. It moves with more than the child it is in, so the children are not stacked.
    reaches_out: bool,
}

impl KidCache {
    const fn keeps_from_stacking(&self) -> bool {
        self.stack_blocked || self.reaches_out
    }
}

/// The children of a node as one walk mirrored them.
struct SyncedKids {
    /// The runtime nodes of the children in flow.
    kids: Vec<NodeId>,
    /// The kids the node's entry held before, when a [`KidCache`] was used and so took them out.
    prior_kids: Option<Vec<NodeId>>,
    /// The indices of the children this walk mirrored again, when a [`KidCache`] recognised the
    /// others.
    resynced: Option<Vec<usize>>,
    kid_cache: Option<KidCache>,
}

/// Children a parent needs before it keeps a [`KidCache`].
const KID_CACHE_MIN_CHILDREN: usize = 16;

/// What a node's style depends on in its parent.
#[derive(Clone, Copy, Debug, PartialEq)]
struct ParentContext {
    flex: bool,
    block: bool,
    axis: LayoutAxis,
    /// Whether it is a flex column a person can scroll.
    scrolling_column: bool,
    align: LayoutAlign,
}

const FRAME: ParentContext = ParentContext {
    flex: false,
    block: false,
    axis: LayoutAxis::Column,
    scrolling_column: false,
    align: LayoutAlign::Stretch,
};

/// Integer border box of one node relative to its runtime parent.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SolvedBox {
    pub(crate) x: i64,
    pub(crate) y: i64,
    pub(crate) width: i64,
    pub(crate) height: i64,
    /// How far the cell grid put the box below (positive) or above its exact offset in its parent, in
    /// [`PARTS`] of a row.
    pub(crate) row_error: i64,
    /// Whether `row_error` is the half row a centred box is left with.
    pub(crate) half_row: bool,
    /// How far right of its exact place rounding put the box, in [`PARTS`] of a column; zero unless
    /// that is the half column a centred box is left with.
    pub(crate) column_error: i64,
    pub(crate) margin: [i64; 4],
    /// How far the content reaches past the top, right, bottom and left edge of the box.
    pub(crate) reach: [i64; 4],
}

#[derive(Clone, Debug)]
pub(crate) struct LayoutTree {
    tree: TaffyTree<Leaf>,
    frame: NodeId,
    frame_style: Style,
    frame_kids: Vec<NodeId>,
    entries: IdMap<u64, Entry>,
    epoch: u64,
    overlays: Vec<NodeId>,
    /// Whether the next walk visits every node, so the entries it reaches are all current.
    full_walk: bool,
    /// Entries the last walk reached.
    walk_visited: usize,
    /// Nodes whose size depends on the solve itself; see [`refine`].
    refined: IdMap<u64, Refine>,
    /// The node the last solve computed from; rounding accumulates from its location.
    solved_root: NodeId,
    /// Where each child of a stacked column is: its column and index.
    slots: IdMap<u64, (u64, u32)>,
    /// The columns that hold a stack.
    stacked: IdSet<u64>,
    /// Columns this walk mirrored whole, to take a stack from after the solve.
    candidates: Vec<u64>,
    /// The column whose stack failed the last check.
    culprit: Option<u64>,
    /// Whether the walk met an absolute box whose containing block is around the node it is at.
    reaches_out: bool,
    /// Display fallback subtrees the walk is inside; they are solved apart and never stacked.
    no_stack: usize,
    /// The groups of inline-level children of each block container that has any.
    inline: IdMap<u64, Vec<InlineKid>>,
    /// Those with an atomic box in a group.
    atom_holders: IdSet<u64>,
    /// The boxes on lines, by their runtime nodes.
    on_line: IdMap<u64, u64>,
    /// What the lengths and measured texts of the tree are in.
    units: LayoutUnits,
}

fn parent_context(node: &LayoutNode) -> ParentContext {
    ParentContext {
        flex: node.display == LayoutDisplay::Flex,
        block: matches!(node.display, LayoutDisplay::Block | LayoutDisplay::Inline),
        axis: node.direction,
        scrolling_column: node.display == LayoutDisplay::Flex
            && node.direction == LayoutAxis::Column
            && super::helpers::authored_overflow(node).1 == LayoutOverflow::Scroll,
        align: node.align,
    }
}

impl LayoutTree {
    pub(crate) fn new(units: LayoutUnits) -> Result<Self, LayoutError> {
        let mut tree = TaffyTree::new();
        // Rounding a whole tree after every solve costs more than the solve; `solved` rounds the
        // nodes a caller reads, with the arithmetic the runtime would have applied.
        tree.disable_rounding();
        let frame = Self::runtime(tree.new_leaf(Style::default()))?;
        Ok(Self {
            tree,
            frame,
            frame_style: Style::default(),
            frame_kids: Vec::new(),
            entries: IdMap::default(),
            epoch: 0,
            overlays: Vec::new(),
            full_walk: true,
            walk_visited: 0,
            refined: IdMap::default(),
            solved_root: frame,
            slots: IdMap::default(),
            stacked: IdSet::default(),
            candidates: Vec::new(),
            culprit: None,
            reaches_out: false,
            no_stack: 0,
            inline: IdMap::default(),
            atom_holders: IdSet::default(),
            on_line: IdMap::default(),
            units,
        })
    }

    /// The entries, and whether the last walk visited each of them.
    #[cfg(test)]
    pub(crate) fn mirrored(&self) -> (usize, bool) {
        (self.entries.len(), self.full_walk)
    }

    /// The place, size, overflow and margins of the box of `id`, before any rounding.
    #[cfg(test)]
    pub(crate) fn exact_box(&self, id: u64) -> Option<[f32; 12]> {
        let layout = self.layout_of(self.entries.get(&id)?.node);
        let (at, size, reach) = (layout.location, layout.size, layout.scrollable_overflow_rect);
        let margin = layout.margin;
        Some([
            [at.x, at.y, size.width, size.height],
            [reach.left(), reach.top(), reach.right(), reach.bottom()],
            [margin.left, margin.top, margin.right, margin.bottom],
        ])
        .map(|parts| std::array::from_fn(|index| parts[index / 4][index % 4]))
    }

    /// What the tree is solved in.
    pub(crate) const fn units(&self) -> LayoutUnits {
        self.units
    }

    /// Mirror `root` (and its overlay roots) into the runtime tree. A skipping walk passes the
    /// subtrees it knows, and the nodes of `departed` left the tree since.
    pub(crate) fn sync(
        &mut self,
        root: &LayoutNode,
        viewport: LayoutViewport,
        skipping: bool,
        departed: &[(u64, u64)],
    ) -> Result<(), LayoutError> {
        self.full_walk = !skipping;
        self.candidates.clear();
        self.release_unchecked_stacks()?;
        self.culprit = None;
        let mut root_node = self.walk(root, viewport)?;
        for (id, _) in departed.iter().filter(|_| skipping) {
            self.forget(*id)?;
        }
        if self.walk_visited != self.entries.len() && !self.full_walk {
            // Entries lie outside the walk: other nodes left the tree. An unchanged subtree the walk
            // skipped keeps its entries' epochs, so a full walk must mark every live entry
            // before the stale ones are swept.
            self.full_walk = true;
            root_node = self.walk(root, viewport)?;
        }
        let mut kids = Vec::with_capacity(1 + self.overlays.len());
        kids.push(root_node);
        kids.extend(self.overlays.iter().copied());
        let frame_style = Style {
            display: Display::Block,
            position: Position::Relative,
            size: Size {
                width: Dimension::length(float(viewport.columns)),
                height: Dimension::length(float(viewport.rows)),
            },
            ..Style::default()
        };
        if self.frame_style != frame_style {
            Self::runtime(self.tree.set_style(self.frame, frame_style.clone()))?;
            self.frame_style = frame_style;
        }
        if self.frame_kids != kids {
            Self::runtime(self.tree.set_children(self.frame, &kids))?;
            self.frame_kids = kids;
        }
        if self.walk_visited != self.entries.len() {
            self.sweep()?;
        }
        Ok(())
    }

    /// One mirroring walk of `root`; records the entries it reached in `walk_visited`.
    fn walk(&mut self, root: &LayoutNode, viewport: LayoutViewport) -> Result<NodeId, LayoutError> {
        self.epoch = self.epoch.wrapping_add(1);
        self.overlays.clear();
        self.reaches_out = false;
        let mut visited = 0_usize;
        let node = self.sync_node(root, None, FRAME, 0, Some(viewport), &mut visited)?;
        self.walk_visited = visited;
        Ok(node)
    }

    fn sweep(&mut self) -> Result<(), LayoutError> {
        let epoch = self.epoch;
        let stale: Vec<u64> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.epoch != epoch)
            .map(|(id, _)| *id)
            .collect();
        for id in stale {
            self.forget(id)?;
        }
        Ok(())
    }

    /// Drop all that mirrors the node `id`, which left the tree.
    fn forget(&mut self, id: u64) -> Result<(), LayoutError> {
        self.refined.remove(&id);
        self.forget_inline(id)?;
        if let Some(mut entry) = self.entries.remove(&id) {
            self.forget_stack(id, &mut entry)?;
            Self::runtime(self.tree.remove(entry.node))?;
        }
        Ok(())
    }

    fn runtime<T>(result: Result<T, taffy::TaffyError>) -> Result<T, LayoutError> {
        result.map_err(|error| LayoutError::invalid(format!("layout runtime error: {error}")))
    }

    /// Mirror the children of `node`, recognising by identity those unchanged since its last walk.
    fn sync_children(
        &mut self,
        node: &LayoutNode,
        own: ParentContext,
        depth: usize,
        overlays_before: usize,
        visited: &mut usize,
    ) -> Result<SyncedKids, LayoutError> {
        if let Some(segments) = segments(node) {
            return self.sync_segments(node, segments, own, depth, visited);
        }
        self.forget_inline(node.id)?;
        let mut order: Vec<&Rc<LayoutNode>> = node.children.iter().collect();
        let sorted = order.iter().any(|child| child.order != 0);
        if sorted {
            order.sort_by_key(|child| child.order);
        }
        // The children recognised by identity from the last walk, with the child ids it left.
        let (mut cache, prior_kids) = match self.entries.get_mut(&node.id) {
            Some(entry)
                if !sorted
                    && !self.full_walk
                    && entry.generation == node.generation
                    && entry.depth == depth
                    && entry.kid_cache.as_ref().is_some_and(|cache| {
                        cache.context == own
                            && cache.sources.len() == order.len()
                            && entry.kids.len() == order.len()
                    }) =>
            {
                (entry.kid_cache.take(), Some(std::mem::take(&mut entry.kids)))
            }
            _ => (None, None),
        };
        let keeps_cache = !sorted && order.len() >= KID_CACHE_MIN_CHILDREN;
        let mut subtrees =
            Vec::with_capacity(if keeps_cache && cache.is_none() { order.len() } else { 0 });
        let mut plain = keeps_cache;
        let mut resynced = cache.as_ref().map(|_| Vec::new());
        let mut kids = Vec::with_capacity(order.len());
        for (index, child) in order.into_iter().enumerate() {
            if let (Some(cache), Some(prior)) = (cache.as_ref(), prior_kids.as_ref())
                && let (Some(source), Some(subtree), Some(kid)) =
                    (cache.sources.get(index), cache.subtrees.get(index), prior.get(index))
                && Rc::ptr_eq(source, child)
            {
                *visited += *subtree;
                kids.push(*kid);
                continue;
            }
            if let Some(resynced) = resynced.as_mut() {
                resynced.push(index);
            }
            let before = *visited;
            let kid = self.sync_child(child, own, depth, visited)?;
            plain &= kid.is_some();
            kids.extend(kid);
            if let Some(cache) = cache.as_mut() {
                if let (Some(source), Some(subtree)) =
                    (cache.sources.get_mut(index), cache.subtrees.get_mut(index))
                {
                    source.clone_from(child);
                    *subtree = *visited - before;
                }
            } else if keeps_cache {
                subtrees.push(*visited - before);
            }
        }
        if let Some(cache) = cache.as_mut() {
            // The children recognised by identity were not asked.
            cache.reaches_out |= self.reaches_out;
            self.reaches_out = cache.reaches_out;
        }
        let kid_cache = if plain && self.overlays.len() == overlays_before {
            match cache {
                Some(cache) => Some(cache),
                None => Some(KidCache {
                    context: own,
                    sources: node.children.clone(),
                    subtrees,
                    stack_blocked: false,
                    reaches_out: self.reaches_out,
                }),
            }
        } else {
            None
        };
        Ok(SyncedKids { kids, prior_kids, resynced, kid_cache })
    }

    /// Mirror one child and what is below it; returns its runtime node unless it is laid out
    /// outside `node`, in the viewport or as a display fallback. A fallback fills the box it stands
    /// for, whatever its position, and takes no room in the viewport.
    fn sync_child(
        &mut self,
        child: &Rc<LayoutNode>,
        own: ParentContext,
        depth: usize,
        visited: &mut usize,
    ) -> Result<Option<NodeId>, LayoutError> {
        if child.cell_fallback {
            self.sync_apart(child, own, depth, visited)?;
            return Ok(None);
        }
        let id = self.sync_node(child, Some(child), own, depth + 1, None, visited)?;
        if child.is_viewport_rooted() {
            self.overlays.push(id);
            return Ok(None);
        }
        Ok(Some(id))
    }

    /// Whether a box in `node` is placed against one around `node`, or in the viewport: it can move
    /// while `node` and all that is in its flow stay where they are.
    pub(crate) fn holds_apart(&self, node: &LayoutNode) -> bool {
        self.entries.get(&node.id).is_some_and(|entry| {
            !entry.overlays.is_empty()
                || entry.reaches_out && node.position == LayoutPosition::Static
        })
    }

    /// Mirror a child that is solved as a root of its own: no column in it is stacked, and it holds
    /// every absolute box in it.
    fn sync_apart(
        &mut self,
        child: &Rc<LayoutNode>,
        own: ParentContext,
        depth: usize,
        visited: &mut usize,
    ) -> Result<NodeId, LayoutError> {
        let around = self.reaches_out;
        self.no_stack += 1;
        let synced = self.sync_node(child, Some(child), own, depth + 1, None, visited);
        self.no_stack -= 1;
        self.reaches_out = around;
        synced
    }

    #[expect(clippy::too_many_lines, reason = "one walk step mirrors a node whole")]
    fn sync_node(
        &mut self,
        node: &LayoutNode,
        shared: Option<&Rc<LayoutNode>>,
        parent: ParentContext,
        depth: usize,
        root: Option<LayoutViewport>,
        visited: &mut usize,
    ) -> Result<NodeId, LayoutError> {
        let walked_before = *visited;
        *visited += 1;
        if let Some(shared) = shared
            && let Some(entry) = self.entries.get_mut(&node.id).filter(|entry| {
                entry.parent == parent
                    && entry.depth == depth
                    && entry.source.as_ref().is_some_and(|source| Rc::ptr_eq(source, shared))
                    && (node.children.is_empty() || !self.full_walk)
            })
        {
            entry.epoch = self.epoch;
            *visited += entry.subtree.saturating_sub(1);
            self.overlays.extend_from_slice(&entry.overlays);
            self.reaches_out |= entry.reaches_out;
            return Ok(entry.node);
        }
        let overlays_before = self.overlays.len();
        let own = parent_context(node);
        let around = std::mem::take(&mut self.reaches_out);
        let SyncedKids { kids, prior_kids, resynced, kid_cache } =
            self.sync_children(node, own, depth, overlays_before, visited)?;
        let reaches_out = match node.position {
            _ if node.overlay => false,
            LayoutPosition::Static => self.reaches_out,
            position => position == LayoutPosition::Absolute,
        };
        self.reaches_out = around || reaches_out;
        let style = lower_style(node, parent, root);
        // A node that leaves refinement still has its solved size in the runtime style. One that is
        // refined in another way can have the style it had, and has to be solved anew.
        let refine = Refine::of(node);
        let refines_anew = self.refined.get(&node.id) != refine.as_ref();
        match refine {
            Some(refine) => self.refined.insert(node.id, refine),
            None => self.refined.remove(&node.id),
        };
        let leaf = kids.is_empty().then(|| Leaf {
            id: node.id,
            generation: node.generation,
            depth,
            content_revision: node.content_revision,
            profile: node.measurement_profile,
            intrinsic: node.intrinsic,
            baseline: node.baseline,
            text: node.text.clone(),
            inline: None,
        });
        let epoch = self.epoch;
        if let Some(entry) =
            self.entries.get(&node.id).filter(|entry| entry.generation != node.generation)
        {
            let replaced = entry.node;
            if let Some(mut old) = self.entries.remove(&node.id) {
                self.forget_stack(node.id, &mut old)?;
            }
            Self::runtime(self.tree.remove(replaced))?;
        }
        let blocked = kid_cache.as_ref().map(KidCache::keeps_from_stacking);
        let attach = if self.entries.contains_key(&node.id) {
            // The kids a cache run took out of the entry are the ones the stack compares.
            if let (Some(prior), Some(entry)) = (prior_kids, self.entries.get_mut(&node.id)) {
                entry.kids = prior;
            }
            self.attach_stack(node, &style, &kids, resynced.as_deref(), blocked)?
        } else {
            self.note_candidate(node.id, blocked);
            Attach::Full { forced: false }
        };
        if let Some(entry) = self.entries.get_mut(&node.id) {
            entry.epoch = epoch;
            entry.parent = parent;
            entry.depth = depth;
            entry.source = shared.cloned();
            entry.subtree = *visited - walked_before;
            entry.overlays.clear();
            entry.overlays.extend_from_slice(&self.overlays[overlays_before..]);
            entry.reaches_out = reaches_out;
            entry.kid_cache = kid_cache;
            let emptied = entry.filled && !node.cell_fallback;
            if refines_anew || emptied || entry.style != style {
                entry.filled = false;
                Self::runtime(self.tree.set_style(entry.node, style.clone()))?;
                entry.style = style;
            }
            if entry.leaf != leaf {
                Self::runtime(self.tree.set_node_context(entry.node, leaf.clone()))?;
                entry.leaf = leaf;
            }
            if let Attach::Full { forced } = attach
                && (forced || entry.kids != kids)
            {
                Self::runtime(self.tree.set_children(entry.node, &kids))?;
            }
            entry.kids = kids;
            return Ok(entry.node);
        }
        let created = if let Some(context) = &leaf {
            Self::runtime(self.tree.new_leaf_with_context(style.clone(), context.clone()))?
        } else {
            // The runtime would leave a child of another node listed there too.
            for kid in &kids {
                if let Some(held) = self.tree.parent(*kid) {
                    Self::runtime(self.tree.remove_child(held, *kid))?;
                }
            }
            Self::runtime(self.tree.new_with_children(style.clone(), &kids))?
        };
        self.entries.insert(
            node.id,
            Entry {
                node: created,
                generation: node.generation,
                style,
                leaf,
                kids,
                epoch,
                source: shared.cloned(),
                parent,
                depth,
                subtree: *visited - walked_before,
                overlays: self.overlays[overlays_before..].to_vec(),
                reaches_out,
                kid_cache,
                stack: None,
                filled: false,
            },
        );
        Ok(created)
    }

    fn solve_runtime(
        &mut self,
        root: NodeId,
        available: Size<AvailableSpace>,
        measure: &mut Measure<'_>,
    ) -> Result<(), LayoutError> {
        Self::runtime(self.tree.compute_layout_with_measure(
            root,
            available,
            |inputs, _, context: Option<&mut Leaf>, style| {
                let baseline = context.as_ref().and_then(|leaf| leaf.baseline);
                let mut output = compute_leaf_layout(
                    inputs,
                    style,
                    |_, _| 0.0,
                    |known, available| measure.leaf(context.as_deref(), known, available),
                );
                if let Some(baseline) = baseline {
                    output.baselines = Baselines::from_first(Some(float(baseline)));
                }
                output
            },
        ))
    }

    fn run(
        &mut self,
        root: NodeId,
        available: Size<AvailableSpace>,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        self.solved_root = root;
        let mut measure = Measure { cache, units: self.units, visits: 0, error: None };
        self.solve_with_atoms(root, available, &mut measure)?;
        if root == self.frame && measure.error.is_none() && !self.finish_stacks() {
            // A stack no longer equals the full solve: solve again with every child attached.
            let culprit = self.culprit.take();
            self.release_stacks(culprit)?;
            self.solve_with_atoms(root, available, &mut measure)?;
            self.finish_stacks();
        }
        match measure.error {
            Some(error) => Err(error),
            None => Ok(measure.visits),
        }
    }

    /// Solve the viewport frame, returning the measurement visits it needed.
    pub(crate) fn compute(
        &mut self,
        viewport: LayoutViewport,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        let available = Size {
            width: AvailableSpace::Definite(float(viewport.columns)),
            height: AvailableSpace::Definite(float(viewport.rows)),
        };
        let frame = self.frame;
        self.run(frame, available, cache)
    }

    /// Solve a subtree that fills exactly `width` by `height` cells (display fallbacks).
    pub(crate) fn compute_filling(
        &mut self,
        id: u64,
        width: u32,
        height: u32,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        let Some(entry) = self.entries.get_mut(&id) else {
            return Err(LayoutError::invalid("layout node is not mirrored"));
        };
        entry.filled = true;
        let node = entry.node;
        let mut style = entry.style.clone();
        style.position = Position::Relative;
        style.size = Size {
            width: Dimension::length(float(width)),
            height: Dimension::length(float(height)),
        };
        style.min_size = Size::auto();
        style.max_size = Size::auto();
        style.inset = Rect::auto();
        style.margin = Rect::zero();
        if Self::runtime(self.tree.style(node))? != &style {
            Self::runtime(self.tree.set_style(node, style))?;
        }
        let available = Size {
            width: AvailableSpace::Definite(float(width)),
            height: AvailableSpace::Definite(float(height)),
        };
        self.run(node, available, cache)
    }
}
