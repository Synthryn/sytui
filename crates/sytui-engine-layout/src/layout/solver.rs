//! Incremental mirror of the retained layout tree inside the external CSS layout runtime.
//!
//! The runtime tree is kept across solves. Each solve walks the request once,
//! compares every node's lowered runtime style and leaf measurement context with
//! the mirrored ones, and only touches nodes that differ; the runtime's own
//! per-node cache then recomputes just the dirtied paths. Text and intrinsic
//! leaves are measured through [`IntrinsicMeasurementCache`] so measurement keeps
//! the injected entry, weight, visit and depth budgets.

use std::rc::Rc;

use taffy::geometry::Point;
use taffy::prelude::{
    AlignContent, AlignItems, AvailableSpace, Dimension, Display, GridPlacement, JustifyContent,
    Layout, LengthPercentage, LengthPercentageAuto, MaxTrackSizingFunction, MinTrackSizingFunction,
    NodeId, Position, Rect, Size, Style, TaffyTree, TrackSizingFunction,
};
use taffy::style::Overflow;
use taffy::{Baselines, compute_leaf_layout, style_helpers::TaffyGridLine};

use super::helpers::IdMap;
use super::limits::LayoutError;
use super::measurement::{IntrinsicMeasurementCache, IntrinsicMeasurementKey};
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutJustify, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutSize, LayoutViewport, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::style::{
    LayoutAspectRatio, LayoutDisplay, LayoutGridBound, LayoutGridLine, LayoutGridTrack,
    LayoutInline, LayoutText,
};
use super::text_flow;

mod convert;
mod lower;
use convert::{cells, columns, float};
use lower::lower_style;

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
    inline: Option<LayoutInline>,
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
    /// What the last walk of this node learned of its children, when it has many.
    kid_cache: Option<KidCache>,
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
}

/// The children of a node as one walk mirrored them.
struct SyncedKids {
    /// The runtime nodes of the children in flow.
    kids: Vec<NodeId>,
    /// The kids the node's entry held before, when a [`KidCache`] was used and so took them out.
    prior_kids: Option<Vec<NodeId>>,
    kid_cache: Option<KidCache>,
}

/// Children a parent needs before it keeps a [`KidCache`].
const KID_CACHE_MIN_CHILDREN: usize = 16;

/// What a node's style depends on in its parent.
#[derive(Clone, Copy, Debug, PartialEq)]
struct ParentContext {
    flex: bool,
    axis: LayoutAxis,
    scrolls_main: bool,
    align: LayoutAlign,
}

const FRAME: ParentContext = ParentContext {
    flex: false,
    axis: LayoutAxis::Column,
    scrolls_main: false,
    align: LayoutAlign::Stretch,
};

/// Integer border box of one node relative to its runtime parent.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SolvedBox {
    pub(crate) x: i64,
    pub(crate) y: i64,
    pub(crate) width: i64,
    pub(crate) height: i64,
    pub(crate) margin: [i64; 4],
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
    /// The node the last solve computed from; rounding accumulates from its location.
    solved_root: NodeId,
}

fn parent_context(node: &LayoutNode) -> ParentContext {
    let (horizontal, vertical) = super::helpers::overflow_axes(node);
    ParentContext {
        flex: node.display == LayoutDisplay::Flex,
        axis: node.direction,
        scrolls_main: match node.direction {
            LayoutAxis::Row => horizontal,
            LayoutAxis::Column => vertical,
        }
        .contains(),
        align: node.align,
    }
}

/// Whether a node has measured first-line baseline evidence. Items without it
/// align to the cross start instead of synthesizing a baseline from their bottom
/// edge, which has no meaning for terminal cells.
///
/// ponytail: the recursive scan is O(depth) per baseline-aligned item; cache the
/// answer on the mirrored entry if deep baseline trees become hot.
pub(super) fn baseline_evidence(node: &LayoutNode) -> bool {
    if node.baseline.is_some() {
        return true;
    }
    if node.wrap || node.children.is_empty() {
        return false;
    }
    let is_row = node.direction == LayoutAxis::Row;
    let simple = |align: LayoutAlign| {
        matches!(align, LayoutAlign::Start | LayoutAlign::Stretch | LayoutAlign::Baseline)
    };
    if node.reverse || node.justify != LayoutJustify::Start || (is_row && !simple(node.align)) {
        return false;
    }
    let mut flow = node.children.iter().filter(|child| child.is_in_flow());
    if is_row {
        let children: Vec<&LayoutNode> = flow.map(|child| &**child).collect();
        children.iter().all(|child| simple(child.align_self.unwrap_or(node.align)))
            && children.iter().any(|child| baseline_evidence(child))
    } else {
        flow.next().is_some_and(|child| baseline_evidence(child))
    }
}

fn space_code(space: AvailableSpace) -> u64 {
    match space {
        AvailableSpace::Definite(value) => u64::from(value.to_bits()),
        AvailableSpace::MinContent => 1 << 40,
        AvailableSpace::MaxContent => 2 << 40,
    }
}

fn known_code(value: Option<f32>) -> u64 {
    value.map_or(1 << 40, |value| u64::from(value.to_bits()))
}

fn shape_code(leaf: &Leaf) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    let mut mix = |value: u64| super::helpers::fingerprint_u64(&mut hash, value);
    match leaf.intrinsic {
        Some(size) => {
            mix(1);
            mix(u64::from(size.width));
            mix(u64::from(size.height));
        }
        None => mix(0),
    }
    if let Some(text) = &leaf.text {
        mix(2);
        mix(u64::try_from(text.content.len()).unwrap_or(u64::MAX));
        mix(super::helpers::policy_code(&text.policy));
        mix(u64::from(text.size));
        mix(text.measure.as_ref().map_or(0, |measure| measure.0.key()));
    }
    if let Some(inline) = leaf.inline {
        mix(3);
        mix(u64::from(inline.columns));
        mix(u64::from(inline.height));
    }
    hash
}

struct Measure<'cache> {
    cache: &'cache mut IntrinsicMeasurementCache,
    visits: usize,
    error: Option<LayoutError>,
}

impl Measure<'_> {
    fn content_size(
        &mut self,
        leaf: &Leaf,
        known: Size<Option<f32>>,
        available: Size<AvailableSpace>,
    ) -> LayoutSize {
        let key = IntrinsicMeasurementKey::leaf(
            leaf.id,
            leaf.generation,
            leaf.content_revision,
            leaf.profile,
            shape_code(leaf),
            [known_code(known.width), known_code(known.height)],
            [space_code(available.width), space_code(available.height)],
        );
        if let Some(size) = self.cache.get(&key) {
            return size;
        }
        let size = if let Some(text) = &leaf.text {
            let width = known.width.map(columns).or(match available.width {
                AvailableSpace::Definite(value) => Some(columns(value)),
                AvailableSpace::MinContent => Some(0),
                AvailableSpace::MaxContent => None,
            });
            // A display size lays text out as if each cell were `size` cells; proportional text
            // is measured in layout cells already and only its rows are `size` tall.
            let size = text.size.max(1);
            let scale = if text.measure.is_some() { 1 } else { size };
            // A run of a longer line is one unbroken line however narrow its box rounds to.
            let columns = width
                .filter(|_| leaf.inline.is_none())
                .map_or(usize::MAX, |width| width / scale as usize);
            let (width, height) =
                text_flow::measure(&text.content, &text.policy, columns, text.measure.as_ref());
            let cells = |value: usize, scale: u32| {
                u32::try_from(value).unwrap_or(u32::MAX).saturating_mul(scale)
            };
            LayoutSize { width: cells(width, scale), height: cells(height, size) }
        } else {
            leaf.intrinsic.unwrap_or_default()
        };
        let size = match leaf.inline {
            Some(inline) if size.height == inline.height => {
                LayoutSize { width: inline.columns, ..size }
            }
            _ => size,
        };
        self.cache.insert(&key, size, 1);
        size
    }

    fn leaf(
        &mut self,
        leaf: Option<&Leaf>,
        known: Size<Option<f32>>,
        available: Size<AvailableSpace>,
    ) -> Size<f32> {
        let Some(leaf) = leaf else { return Size::ZERO };
        if let (Some(width), Some(height)) = (known.width, known.height) {
            return Size { width, height };
        }
        self.visits = self.visits.saturating_add(1);
        self.cache.record_visit();
        let limits = self.cache.limits();
        if leaf.depth >= limits.max_depth {
            self.error.get_or_insert_with(|| {
                LayoutError::limit("intrinsic measurement depth", leaf.depth + 1, limits.max_depth)
            });
            return Size::ZERO;
        }
        if self.visits > limits.max_visits {
            self.error.get_or_insert_with(|| {
                LayoutError::limit("intrinsic measurement visits", self.visits, limits.max_visits)
            });
            return Size::ZERO;
        }
        let size = self.content_size(leaf, known, available);
        Size {
            width: known.width.unwrap_or_else(|| float(size.width)),
            height: known.height.unwrap_or_else(|| float(size.height)),
        }
    }
}

/// The runtime's own rounding: halves go up, so a negative half rounds toward zero.
fn nearest(value: f32) -> f32 {
    (value + 0.5).floor()
}

impl LayoutTree {
    pub(crate) fn new() -> Result<Self, LayoutError> {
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
            solved_root: frame,
        })
    }

    /// Mirror `root` (and its overlay roots) into the runtime tree.
    pub(crate) fn sync(
        &mut self,
        root: &LayoutNode,
        viewport: LayoutViewport,
        skipping: bool,
    ) -> Result<(), LayoutError> {
        self.full_walk = !skipping;
        let mut root_node = self.walk(root, viewport)?.0;
        let mut visited = self.walk_visited;
        if visited != self.entries.len() && !self.full_walk {
            // Entries lie outside the walk: nodes left the tree. An unchanged subtree the walk
            // skipped keeps its entries' epochs, so a full walk must mark every live entry
            // before the stale ones are swept.
            self.full_walk = true;
            root_node = self.walk(root, viewport)?.0;
            visited = self.walk_visited;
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
        if visited != self.entries.len() {
            self.sweep()?;
        }
        Ok(())
    }

    /// One mirroring walk of `root`; reports the runtime node and the entries it reached.
    fn walk(
        &mut self,
        root: &LayoutNode,
        viewport: LayoutViewport,
    ) -> Result<(NodeId, usize), LayoutError> {
        self.epoch = self.epoch.wrapping_add(1);
        self.overlays.clear();
        let mut visited = 0_usize;
        let node = self.sync_node(root, None, FRAME, 0, Some(viewport), &mut visited)?;
        self.walk_visited = visited;
        Ok((node, visited))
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
            if let Some(entry) = self.entries.remove(&id) {
                Self::runtime(self.tree.remove(entry.node))?;
            }
        }
        Ok(())
    }

    fn runtime<T>(result: Result<T, taffy::TaffyError>) -> Result<T, LayoutError> {
        result.map_err(|error| LayoutError::invalid_owned(format!("layout runtime error: {error}")))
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
            let before = *visited;
            let id = self.sync_node(child, Some(child), own, depth + 1, None, visited)?;
            if child.is_viewport_rooted() {
                self.overlays.push(id);
                plain = false;
            } else if !child.cell_fallback {
                kids.push(id);
            } else {
                plain = false;
            }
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
        let kid_cache = if plain && self.overlays.len() == overlays_before {
            match cache {
                Some(cache) => Some(cache),
                None => Some(KidCache { context: own, sources: node.children.clone(), subtrees }),
            }
        } else {
            None
        };
        Ok(SyncedKids { kids, prior_kids, kid_cache })
    }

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
            return Ok(entry.node);
        }
        let overlays_before = self.overlays.len();
        let own = parent_context(node);
        let SyncedKids { kids, prior_kids, kid_cache } =
            self.sync_children(node, own, depth, overlays_before, visited)?;
        let style = lower_style(node, parent, root);
        let leaf = kids.is_empty().then(|| Leaf {
            id: node.id,
            generation: node.generation,
            depth,
            content_revision: node.content_revision,
            profile: node.measurement_profile,
            intrinsic: node.intrinsic,
            baseline: node.baseline,
            text: node.text.clone(),
            inline: node.inline,
        });
        let epoch = self.epoch;
        if let Some(entry) =
            self.entries.get(&node.id).filter(|entry| entry.generation != node.generation)
        {
            let replaced = entry.node;
            self.entries.remove(&node.id);
            Self::runtime(self.tree.remove(replaced))?;
        }
        if let Some(entry) = self.entries.get_mut(&node.id) {
            entry.epoch = epoch;
            entry.parent = parent;
            entry.depth = depth;
            entry.source = shared.cloned();
            entry.subtree = *visited - walked_before;
            entry.overlays.clear();
            entry.overlays.extend_from_slice(&self.overlays[overlays_before..]);
            entry.kid_cache = kid_cache;
            if entry.style != style {
                Self::runtime(self.tree.set_style(entry.node, style.clone()))?;
                entry.style = style;
            }
            if entry.leaf != leaf {
                Self::runtime(self.tree.set_node_context(entry.node, leaf.clone()))?;
                entry.leaf = leaf;
            }
            // The kids a cache run took out of the entry are the ones to compare.
            let unchanged = prior_kids.as_ref().unwrap_or(&entry.kids) == &kids;
            if !unchanged {
                Self::runtime(self.tree.set_children(entry.node, &kids))?;
            }
            entry.kids = kids;
            return Ok(entry.node);
        }
        let created = match &leaf {
            Some(context) => {
                Self::runtime(self.tree.new_leaf_with_context(style.clone(), context.clone()))?
            }
            None => Self::runtime(self.tree.new_with_children(style.clone(), &kids))?,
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
                kid_cache,
            },
        );
        Ok(created)
    }

    fn run(
        &mut self,
        root: NodeId,
        available: Size<AvailableSpace>,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        self.solved_root = root;
        let mut measure = Measure { cache, visits: 0, error: None };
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
        ))?;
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
        let Some(entry) = self.entries.get(&id) else {
            return Err(LayoutError::invalid("layout node is not mirrored"));
        };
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

    /// The node a node's location is relative to: its runtime parent, or for an absolutely
    /// positioned node its containing block, the nearest ancestor that is not static.
    fn location_parent(&self, node: NodeId) -> Result<Option<NodeId>, LayoutError> {
        let absolute = Self::runtime(self.tree.style(node))?.position == Position::Absolute;
        let mut ancestor = self.tree.parent(node);
        while let Some(current) = ancestor {
            if !absolute || Self::runtime(self.tree.style(current))?.position != Position::Static {
                return Ok(Some(current));
            }
            ancestor = self.tree.parent(current);
        }
        Ok(None)
    }

    /// Unrounded position of `node`'s border box measured from the origin of the last solve.
    fn cumulative(&self, node: NodeId) -> Result<Point<f32>, LayoutError> {
        let mut total = Point::ZERO;
        let mut current = Some(node);
        while let Some(at) = current {
            let location = self.tree.unrounded_layout(at).location;
            total.x += location.x;
            total.y += location.y;
            current = if at == self.solved_root { None } else { self.location_parent(at)? };
        }
        Ok(total)
    }

    /// `node`'s location relative to its location parent after cumulative rounding, so cells
    /// never gain or lose a fraction across siblings.
    fn rounded_location(&self, node: NodeId) -> Result<Point<f32>, LayoutError> {
        let parent = match self.location_parent(node)? {
            Some(parent) if node != self.solved_root => self.cumulative(parent)?,
            _ => Point::ZERO,
        };
        let own = self.tree.unrounded_layout(node).location;
        Ok(Point {
            x: nearest(parent.x + own.x) - nearest(parent.x),
            y: nearest(parent.y + own.y) - nearest(parent.y),
        })
    }

    /// Solved border box of a mirrored node relative to its runtime parent.
    pub(crate) fn solved(&self, id: u64) -> Result<SolvedBox, LayoutError> {
        let node = self.entry(id)?.node;
        let parent = match self.location_parent(node)? {
            Some(parent) if node != self.solved_root => self.cumulative(parent)?,
            _ => Point::ZERO,
        };
        self.solved_from(node, parent, true)
    }

    /// Where a mirrored node's border box sits from the origin of the last solve: the parent
    /// location every in-flow child of it is measured from.
    pub(crate) fn origin(&self, id: u64) -> Result<Point<f32>, LayoutError> {
        self.cumulative(self.entry(id)?.node)
    }

    /// Solved box of a child that is located by its runtime parent (not absolutely positioned),
    /// given the parent's [`Self::origin`], which siblings share instead of each walking up.
    pub(crate) fn solved_below(
        &self,
        id: u64,
        origin: Point<f32>,
    ) -> Result<SolvedBox, LayoutError> {
        let node = self.entry(id)?.node;
        self.solved_from(node, if node == self.solved_root { Point::ZERO } else { origin }, false)
    }

    fn entry(&self, id: u64) -> Result<&Entry, LayoutError> {
        self.entries.get(&id).ok_or_else(|| LayoutError::invalid("layout node is not mirrored"))
    }

    /// `maybe_absolute` is false for a node known not to be absolutely positioned.
    fn solved_from(
        &self,
        node: NodeId,
        parent: Point<f32>,
        maybe_absolute: bool,
    ) -> Result<SolvedBox, LayoutError> {
        let layout: &Layout = self.tree.unrounded_layout(node);
        let (x, y) = (parent.x + layout.location.x, parent.y + layout.location.y);
        let mut location =
            Point { x: nearest(x) - nearest(parent.x), y: nearest(y) - nearest(parent.y) };
        // The runtime places an absolute node against its containing block's border box, which
        // is the parent's only when the parent is positioned.
        if maybe_absolute && Self::runtime(self.tree.style(node))?.position == Position::Absolute {
            let mut ancestor = self.tree.parent(node);
            while let Some(current) = ancestor {
                if Self::runtime(self.tree.style(current))?.position != Position::Static {
                    break;
                }
                let offset = self.rounded_location(current)?;
                location.x -= offset.x;
                location.y -= offset.y;
                ancestor = self.tree.parent(current);
            }
        }
        Ok(SolvedBox {
            x: cells(location.x),
            y: cells(location.y),
            width: cells(nearest(x + layout.size.width) - nearest(x)),
            height: cells(nearest(y + layout.size.height) - nearest(y)),
            margin: [
                cells(layout.margin.top),
                cells(layout.margin.right),
                cells(layout.margin.bottom),
                cells(layout.margin.left),
            ],
        })
    }
}
