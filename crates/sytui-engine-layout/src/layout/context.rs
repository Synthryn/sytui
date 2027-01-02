//! Solve context: per-node scratch maps, reuse inputs and style fingerprints for one solve.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use super::helpers::{
    IdMap, IdSet, fingerprint_bool, fingerprint_hashed, fingerprint_i32, fingerprint_insets,
    fingerprint_layout_align, fingerprint_layout_axis, fingerprint_layout_justify,
    fingerprint_layout_length, fingerprint_layout_overflow, fingerprint_layout_position,
    fingerprint_option_layout_align, fingerprint_option_layout_overflow, fingerprint_option_u32,
    fingerprint_position_insets, fingerprint_u64,
};
use super::limits::LayoutError;
use super::limits::LayoutLimits;
use super::measurement::IntrinsicMeasurementCache;
use super::model::{
    LayoutCondition, LayoutInset, LayoutInsets, LayoutLength, LayoutNode, LayoutPlacement,
    LayoutPosition, LayoutPositionInsets, LayoutScrollAxes, LayoutViewport, MAX_FLEX_WEIGHT,
    MAX_PERCENT_BASIS_POINTS,
};
use super::overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
use super::paths::ChildPairs;
use super::placements::Fragments;
use super::solver::{LayoutTree, Origin};
use super::style::{LayoutGridBound, LayoutGridLine, MAX_LAYOUT_GRID_TRACKS};
use super::types::{ContainingBlock, Fractions, Inherited, NodeBox, SolveWork};
use super::units::LayoutUnits;
use super::work::LayoutSnapshot;

fn fingerprint_style_fields(hash: &mut u64, node: &LayoutNode) {
    fingerprint_i32(hash, node.margin.top);
    fingerprint_i32(hash, node.margin.right);
    fingerprint_i32(hash, node.margin.bottom);
    fingerprint_i32(hash, node.margin.left);
    fingerprint_hashed(hash, &node.margin_auto);
    fingerprint_hashed(hash, &node.display);
    fingerprint_hashed(hash, &node.aspect_ratio);
    fingerprint_bool(hash, node.content_box);
    fingerprint_i32(hash, node.order);
    fingerprint_hashed(hash, &node.grid);
    fingerprint_hashed(hash, &node.grid_area);
    fingerprint_layout_align(hash, node.justify_items);
    fingerprint_option_layout_align(hash, node.justify_self);
    fingerprint_hashed(hash, &node.text);
    fingerprint_hashed(hash, &node.inline_flow);
}

/// Per-node maps a solve fills for every node; retained so a steady-state solve reuses their
/// buckets instead of allocating them again.
#[derive(Debug, Default)]
pub(crate) struct SolveScratch {
    pub(crate) fingerprints: IdMap<(u64, u64), u64>,
    pub(crate) counts: IdMap<(u64, u64), usize>,
    pub(crate) sticky: IdSet<(u64, u64)>,
    pub(crate) dirty: IdMap<(u64, u64), bool>,
    pub(crate) seen: IdSet<u64>,
    pub(crate) admitted: IdSet<u64>,
    /// The allocation of a placement array no result holds any longer.
    pub(crate) placements: Vec<LayoutPlacement>,
}

/// Holds the retained [`SolveScratch`] of a cache.
///
/// Cloning a cache (the engine's atomic apply clones its state per batch) moves the buffers to
/// the clone: the original is about to be replaced, and the clone is the cache that solves next.
#[derive(Default)]
pub(crate) struct ScratchSlot(Cell<SolveScratch>);

impl std::fmt::Debug for ScratchSlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ScratchSlot")
    }
}

impl ScratchSlot {
    pub(crate) fn take(&self) -> SolveScratch {
        self.0.take()
    }

    pub(crate) fn put(&self, scratch: SolveScratch) {
        self.0.set(scratch);
    }
}

impl Clone for ScratchSlot {
    fn clone(&self) -> Self {
        Self(Cell::new(self.0.take()))
    }
}

/// Prior-solve state a solve may reuse from.
#[derive(Clone, Copy)]
pub(crate) struct ReuseInputs<'previous> {
    pub(crate) previous: Option<&'previous LayoutSnapshot>,
    /// Where scroll containers stood when there is no `previous`; see [`super::LayoutCache`].
    pub(crate) outdated: Option<&'previous LayoutSnapshot>,
    pub(crate) dirty_ids: &'previous BTreeSet<u64>,
    pub(crate) scroll_intents: &'previous BTreeMap<(u64, u64), LayoutScrollAxes>,
    pub(crate) allow_reuse: bool,
    /// Whether nodes of the previous solve's tree only came and went and no scroll intent is
    /// pending, so the subtrees it left unchanged can be skipped.
    pub(crate) skipping: bool,
    /// The ids and generations of those that went.
    pub(crate) departed: &'previous [(u64, u64)],
}

/// What is around the node being placed.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Around {
    /// Whether an ancestor is not displayed: the runtime tree does not keep the layouts there, and
    /// every box is empty.
    pub(crate) hidden: bool,
    /// Whether a box around the node sizes what is in it in another way than in the previous
    /// solve; see [`SolveContext::reframes`].
    pub(crate) reframed: bool,
    /// Whether the box the node is laid out in may give it another width to fit in than in the
    /// previous solve; see [`SolveContext::rerooms`].
    pub(crate) reroomed: bool,
    /// Where the runtime tree has the box the node is laid out in, exactly; `None` where the
    /// node has to ask for its own place.
    pub(crate) origin: Option<Origin>,
}

pub(crate) struct SolveContext<'cache, 'previous> {
    /// The limits, with dimensions in `units`.
    pub(crate) limits: LayoutLimits,
    /// What every length and box of the solve is in.
    pub(crate) units: LayoutUnits,
    pub(crate) viewport: LayoutViewport,
    pub(crate) measurement_cache: &'cache mut IntrinsicMeasurementCache,
    pub(crate) tree: &'cache mut LayoutTree,
    pub(crate) previous: Option<&'previous LayoutSnapshot>,
    /// The last solve, reusable or not and maybe in other units: where scroll containers stood.
    pub(crate) stood: Option<&'previous LayoutSnapshot>,
    pub(crate) dirty_ids: &'previous BTreeSet<u64>,
    pub(crate) scroll_intents: &'previous BTreeMap<(u64, u64), LayoutScrollAxes>,
    pub(crate) allow_reuse: bool,
    pub(crate) measurement_visits: usize,
    /// Content boxes of the scroll containers enclosing the node being placed, innermost last.
    pub(crate) scrollports: Vec<NodeBox>,
    /// Whether the innermost of them scrolls sideways, by hand or from a script.
    pub(crate) scrolls_columns: bool,
    /// Columns and rows the scroll containers around the node being placed have moved it by.
    pub(crate) scrolled: (i64, i64),
    /// How far the scroll containers inside the absolute containing block of the node's children
    /// move them; `None` without such a container. Absolute children stay where they are.
    pub(crate) past_block: Option<(i64, i64)>,
    pub(crate) around: Around,
    /// Absolute boxes with a scroll container between them and their containing block.
    pub(crate) unscrolled: IdSet<u64>,
    pub(crate) subtree_fingerprints: IdMap<(u64, u64), u64>,
    pub(crate) subtree_counts: IdMap<(u64, u64), usize>,
    pub(crate) subtree_dirty: IdMap<(u64, u64), bool>,
    /// Nodes with a sticky box at or below them, as the retained maps carry them.
    pub(crate) subtree_sticky: IdSet<(u64, u64)>,
    /// Whether subtrees the previous solve already admitted, validated and mirrored are skipped:
    /// the maps above start as copies of the previous solve's without the nodes that went, only
    /// changed nodes update them, and a node missing from `subtree_dirty` sits in such a subtree and is unchanged.
    pub(crate) skipping: bool,
    /// The nodes of the previous solve that are gone from a skipping one, by id and generation.
    pub(crate) departed: &'previous [(u64, u64)],
    pub(crate) inherited_clips: IdMap<u64, Inherited>,
    pub(crate) containing_blocks: IdMap<u64, Option<ContainingBlock>>,
    pub(crate) seen: IdSet<u64>,
    pub(crate) node_count: usize,
    pub(crate) placements: Vec<LayoutPlacement>,
    /// The parts of the inline nodes: those placed so far, and in a skipping solve those of the
    /// previous result until their node is placed anew.
    pub(crate) fragments: Fragments,
    /// The exact sizes of the boxes that take no whole number of cells, kept like the parts above.
    pub(crate) fractions: Fractions,
    pub(crate) work: SolveWork,
    /// The previous solve's node at this child's position under its parent, set just before the
    /// child is placed so reuse can confirm an unchanged subtree by identity.
    pub(crate) prior_node: Option<&'previous LayoutNode>,
}

/// `known` without what it holds of the nodes of `departed`; shared when that is nothing.
fn without<T: Clone>(known: &Arc<IdMap<u64, T>>, departed: &[(u64, u64)]) -> Arc<IdMap<u64, T>> {
    let mut kept = Arc::clone(known);
    for (id, _) in departed.iter().filter(|(id, _)| known.contains_key(id)) {
        Arc::make_mut(&mut kept).remove(id);
    }
    kept
}

impl<'cache, 'previous> SolveContext<'cache, 'previous> {
    /// The context of a solve in `units`; `limits` and `viewport` are in cells.
    pub(crate) fn new(
        (limits, units): (LayoutLimits, LayoutUnits),
        measurement_cache: &'cache mut IntrinsicMeasurementCache,
        tree: &'cache mut LayoutTree,
        viewport: LayoutViewport,
        reuse: ReuseInputs<'previous>,
        scratch: &mut SolveScratch,
    ) -> Result<Self, LayoutError> {
        if viewport.columns > limits.max_dimension {
            return Err(LayoutError::limit(
                "viewport columns",
                usize::try_from(viewport.columns).unwrap_or(usize::MAX),
                usize::try_from(limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        if viewport.rows > limits.max_dimension {
            return Err(LayoutError::limit(
                "viewport rows",
                usize::try_from(viewport.rows).unwrap_or(usize::MAX),
                usize::try_from(limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        let mut reserved = std::mem::take(&mut scratch.placements);
        reserved.clear();
        reserved.reserve(reuse.previous.map_or(0, |previous| previous.result.placements.len()));
        let mut fingerprints = std::mem::take(&mut scratch.fingerprints);
        let mut counts = std::mem::take(&mut scratch.counts);
        let mut sticky = std::mem::take(&mut scratch.sticky);
        let mut dirty = std::mem::take(&mut scratch.dirty);
        let mut seen = std::mem::take(&mut scratch.seen);
        let skipping = reuse.skipping && reuse.allow_reuse;
        if let Some(previous) = reuse.previous.filter(|_| skipping) {
            fingerprints.clone_from(&previous.fingerprints);
            counts.clone_from(&previous.counts);
            sticky.clone_from(&previous.sticky);
            for key in reuse.departed {
                fingerprints.remove(key);
                counts.remove(key);
                sticky.remove(key);
            }
        } else {
            fingerprints.clear();
            counts.clear();
            sticky.clear();
        }
        dirty.clear();
        seen.clear();
        Ok(Self {
            limits: LayoutLimits {
                max_dimension: limits
                    .max_dimension
                    .saturating_mul(units.columns.max(units.rows))
                    .min(i32::MAX.unsigned_abs()),
                ..limits
            },
            units,
            viewport: units.viewport(viewport),
            measurement_cache,
            tree,
            previous: reuse.previous,
            stood: reuse.previous.or(reuse.outdated),
            dirty_ids: reuse.dirty_ids,
            scroll_intents: reuse.scroll_intents,
            allow_reuse: reuse.allow_reuse,
            measurement_visits: 0,
            subtree_fingerprints: fingerprints,
            subtree_counts: counts,
            subtree_dirty: dirty,
            subtree_sticky: sticky,
            skipping,
            departed: reuse.departed,
            inherited_clips: IdMap::default(),
            // A skipping solve only records the nodes it places anew; any other fills the map.
            containing_blocks: IdMap::with_capacity_and_hasher(
                reuse
                    .previous
                    .filter(|_| !skipping)
                    .map_or(0, |previous| previous.result.placements.len()),
                std::hash::BuildHasherDefault::default(),
            ),
            seen,
            node_count: 0,
            placements: reserved,
            fragments: reuse
                .previous
                .filter(|_| skipping)
                .map_or_else(Fragments::default, |previous| {
                    without(previous.result.placements.all_fragments(), reuse.departed)
                }),
            fractions: reuse
                .previous
                .filter(|_| skipping)
                .map_or_else(Fractions::default, |previous| {
                    without(&previous.fractions, reuse.departed)
                }),
            work: SolveWork::default(),
            prior_node: None,
            scrollports: Vec::new(),
            scrolls_columns: false,
            scrolled: (0, 0),
            past_block: None,
            around: Around::default(),
            unscrolled: IdSet::default(),
        })
    }

    /// Admit `node` and its subtree, recording each node's fingerprint, count and dirtiness;
    /// reports whether a sticky box sits at or below `node`.
    pub(crate) fn validate_node(
        &mut self,
        node: &LayoutNode,
        previous: Option<&LayoutNode>,
        depth: usize,
    ) -> Result<bool, LayoutError> {
        if let Some(admitted) = self.admitted_subtree(node, previous) {
            return admitted;
        }
        if depth >= self.limits.max_depth {
            return Err(LayoutError::limit("layout depth", depth + 1, self.limits.max_depth));
        }
        if node.id == 0 {
            return Err(LayoutError::invalid("layout node IDs must be non-zero"));
        }
        if node.generation == 0 {
            return Err(LayoutError::invalid("layout node generations must be non-zero"));
        }
        if !self.seen.insert(node.id) {
            return Err(LayoutError::invalid(format!("layout node ID {} is duplicated", node.id)));
        }
        self.node_count = self.node_count.checked_add(1).ok_or_else(LayoutError::overflow)?;
        if self.node_count > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout node count",
                self.node_count,
                self.limits.max_nodes,
            ));
        }
        self.work.validated_nodes = self.work.validated_nodes.saturating_add(1);
        // The same allocation as the retained leaf was validated and fingerprinted before.
        let retained_fingerprint = previous
            .filter(|previous| node.children.is_empty() && std::ptr::eq(*previous, node))
            .and(self.previous)
            .and_then(|snapshot| snapshot.fingerprints.get(&(node.id, node.generation)).copied());
        if retained_fingerprint.is_none() {
            self.validate_fields(node)?;
        }
        let mut sticky_below = false;
        let pairs = previous.map(|previous| ChildPairs::of(previous, node));
        for (index, child) in node.children.iter().enumerate() {
            let previous_child = pairs.as_ref().and_then(|pairs| pairs.previous(index));
            sticky_below |= self.validate_node(child, previous_child, depth + 1)?;
        }
        let fingerprint = match retained_fingerprint {
            Some(fingerprint) => fingerprint,
            None => self.subtree_fingerprint(node)?,
        };
        let key = (node.id, node.generation);
        let child_count = node.children.iter().try_fold(0_usize, |count, child| {
            let child_key = (child.id, child.generation);
            let child_count = self
                .subtree_counts
                .get(&child_key)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout subtree count is missing"))?;
            count.checked_add(child_count).ok_or_else(LayoutError::overflow)
        })?;
        let subtree_count = child_count.checked_add(1).ok_or_else(LayoutError::overflow)?;
        // A sticky box and its ancestors depend on their scrollports, not only on their own
        // fingerprints, so they are never copied from the previous solve.
        sticky_below |= node.position == LayoutPosition::Sticky;
        let subtree_dirty = self.dirty_ids.contains(&node.id)
            || sticky_below
            || node.children.iter().any(|child| self.child_dirty(child));
        self.subtree_fingerprints.insert(key, fingerprint);
        self.subtree_counts.insert(key, subtree_count);
        self.subtree_dirty.insert(key, subtree_dirty);
        if sticky_below {
            self.subtree_sticky.insert(key);
        } else {
            self.subtree_sticky.remove(&key);
        }
        Ok(sticky_below)
    }

    /// Whether a node's subtree must be placed anew: it changed, or it was not admitted this
    /// solve. A node missing from the map while skipping sits in an unchanged subtree.
    pub(crate) fn child_dirty(&self, child: &LayoutNode) -> bool {
        self.subtree_dirty.get(&(child.id, child.generation)).copied().unwrap_or(!self.skipping)
    }

    /// The admission of a subtree that is the very allocation the previous solve admitted: its
    /// nodes, fingerprints and counts are already in the maps, and it cannot have changed.
    fn admitted_subtree(
        &mut self,
        node: &LayoutNode,
        previous: Option<&LayoutNode>,
    ) -> Option<Result<bool, LayoutError>> {
        let key = (node.id, node.generation);
        if !self.skipping
            || !previous.is_some_and(|previous| std::ptr::eq(previous, node))
            || self.subtree_sticky.contains(&key)
            || !self.subtree_fingerprints.contains_key(&key)
        {
            return None;
        }
        let count = self.subtree_counts.get(&key).copied()?;
        self.work.validated_nodes = self.work.validated_nodes.saturating_add(1);
        self.node_count = match self.node_count.checked_add(count) {
            Some(total) if total <= self.limits.max_nodes => total,
            Some(total) => {
                return Some(Err(LayoutError::limit(
                    "layout node count",
                    total,
                    self.limits.max_nodes,
                )));
            }
            None => return Some(Err(LayoutError::overflow())),
        };
        self.subtree_dirty.insert(key, false);
        Some(Ok(false))
    }

    fn validate_fields(&self, node: &LayoutNode) -> Result<(), LayoutError> {
        self.validate_length(node.width)?;
        self.validate_length(node.height)?;
        self.validate_length(node.flex_basis)?;
        self.validate_position_insets(node.inset)?;
        if matches!(node.flex_basis, LayoutLength::Flex { .. }) {
            return Err(LayoutError::invalid(
                "explicit flex basis cannot carry grow or shrink weights",
            ));
        }
        Self::validate_flex_weight(node.flex_grow, "flex grow weight")?;
        Self::validate_flex_weight(node.flex_shrink, "flex shrink weight")?;
        self.validate_bounds(node.min_width, node.max_width, "width")?;
        self.validate_bounds(node.min_height, node.max_height, "height")?;
        for percent in [
            node.percent_bounds.min_width,
            node.percent_bounds.max_width,
            node.percent_bounds.min_height,
            node.percent_bounds.max_height,
        ]
        .into_iter()
        .flatten()
        {
            if percent > MAX_PERCENT_BASIS_POINTS {
                return Err(LayoutError::invalid("layout bound percentage exceeds 1000%"));
            }
        }
        self.validate_style_fields(node)?;
        self.validate_insets(node.padding)?;
        self.validate_insets(node.border)?;
        self.validate_dimension(node.gap, "layout gap")?;
        self.validate_dimension(node.row_gap, "row gap")?;
        self.validate_dimension(node.column_gap, "column gap")?;
        self.validate_dimension(node.scrollbar_width, "scrollbar width")?;
        self.validate_dimension(node.scroll.columns, "horizontal scroll offset")?;
        self.validate_dimension(node.scroll.rows, "vertical scroll offset")?;
        if let Some(intrinsic) = node.intrinsic {
            self.validate_dimension(intrinsic.width, "intrinsic width")?;
            self.validate_dimension(intrinsic.height, "intrinsic height")?;
        }
        if let Some(baseline) = node.baseline {
            self.validate_dimension(baseline, "baseline metric")?;
        }
        Ok(())
    }

    fn subtree_fingerprint(&self, node: &LayoutNode) -> Result<u64, LayoutError> {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_u64(&mut hash, node.id);
        fingerprint_u64(&mut hash, node.generation);
        fingerprint_u64(&mut hash, node.content_revision);
        fingerprint_u64(&mut hash, node.measurement_profile);
        fingerprint_layout_axis(&mut hash, node.direction);
        fingerprint_layout_position(&mut hash, node.position);
        fingerprint_position_insets(&mut hash, node.inset);
        fingerprint_bool(&mut hash, node.reverse);
        fingerprint_bool(&mut hash, node.rtl);
        fingerprint_bool(&mut hash, node.wrap);
        fingerprint_bool(&mut hash, node.wrap_reverse);
        fingerprint_layout_length(&mut hash, node.width);
        fingerprint_layout_length(&mut hash, node.height);
        fingerprint_layout_length(&mut hash, node.flex_basis);
        fingerprint_u64(&mut hash, u64::from(node.flex_grow));
        fingerprint_u64(&mut hash, u64::from(node.flex_shrink));
        fingerprint_option_u32(&mut hash, node.min_width);
        fingerprint_option_u32(&mut hash, node.max_width);
        fingerprint_option_u32(&mut hash, node.min_height);
        fingerprint_option_u32(&mut hash, node.max_height);
        fingerprint_option_u32(&mut hash, node.percent_bounds.min_width);
        fingerprint_option_u32(&mut hash, node.percent_bounds.max_width);
        fingerprint_option_u32(&mut hash, node.percent_bounds.min_height);
        fingerprint_option_u32(&mut hash, node.percent_bounds.max_height);
        fingerprint_hashed(&mut hash, &node.content_sizes);
        fingerprint_hashed(&mut hash, &node.calc);
        fingerprint_style_fields(&mut hash, node);
        fingerprint_insets(&mut hash, node.padding);
        fingerprint_insets(&mut hash, node.border);
        fingerprint_u64(&mut hash, u64::from(node.gap));
        fingerprint_u64(&mut hash, u64::from(node.row_gap));
        fingerprint_u64(&mut hash, u64::from(node.column_gap));
        fingerprint_layout_justify(&mut hash, node.justify);
        fingerprint_layout_align(&mut hash, node.align);
        fingerprint_layout_align(&mut hash, node.align_content);
        fingerprint_option_layout_align(&mut hash, node.align_self);
        fingerprint_bool(&mut hash, node.shrink_to_fit);
        fingerprint_bool(&mut hash, node.overlay);
        fingerprint_bool(&mut hash, node.cell_fallback);
        fingerprint_layout_overflow(&mut hash, node.overflow);
        fingerprint_option_layout_overflow(&mut hash, node.overflow_x);
        fingerprint_option_layout_overflow(&mut hash, node.overflow_y);
        fingerprint_u64(&mut hash, u64::from(node.scrollbar_width));
        fingerprint_u64(&mut hash, u64::from(node.scroll.columns));
        fingerprint_u64(&mut hash, u64::from(node.scroll.rows));
        fingerprint_hashed(&mut hash, &node.scroll_style);
        match node.intrinsic {
            Some(size) => {
                fingerprint_u64(&mut hash, 1);
                fingerprint_u64(&mut hash, u64::from(size.width));
                fingerprint_u64(&mut hash, u64::from(size.height));
            }
            None => fingerprint_u64(&mut hash, 0),
        }
        fingerprint_option_u32(&mut hash, node.baseline);
        fingerprint_u64(
            &mut hash,
            u64::try_from(node.children.len()).map_err(|_| LayoutError::overflow())?,
        );
        for child in &node.children {
            let child_fingerprint = self
                .subtree_fingerprints
                .get(&(child.id, child.generation))
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout subtree fingerprint is missing"))?;
            fingerprint_u64(&mut hash, child_fingerprint);
        }
        Ok(hash)
    }

    pub(crate) fn validate_conditions(
        &self,
        conditions: &[LayoutCondition],
    ) -> Result<(), LayoutError> {
        let mut names = BTreeSet::new();
        for condition in conditions {
            if condition.name.is_empty() || condition.name.len() > 64 {
                return Err(LayoutError::invalid(
                    "layout condition names must contain 1..=64 bytes",
                ));
            }
            if !names.insert(condition.name.as_str()) {
                return Err(LayoutError::invalid(format!(
                    "layout condition {:?} is duplicated",
                    condition.name
                )));
            }
            self.validate_optional_bound(condition.min_columns, "condition minimum columns")?;
            self.validate_optional_bound(condition.max_columns, "condition maximum columns")?;
            self.validate_optional_bound(condition.min_rows, "condition minimum rows")?;
            self.validate_optional_bound(condition.max_rows, "condition maximum rows")?;
            if let (Some(minimum), Some(maximum)) = (condition.min_columns, condition.max_columns)
                && minimum > maximum
            {
                return Err(LayoutError::invalid(
                    "condition minimum columns cannot exceed maximum columns",
                ));
            }
            if let (Some(minimum), Some(maximum)) = (condition.min_rows, condition.max_rows)
                && minimum > maximum
            {
                return Err(LayoutError::invalid(
                    "condition minimum rows cannot exceed maximum rows",
                ));
            }
        }
        Ok(())
    }

    fn validate_optional_bound(&self, value: Option<u32>, label: &str) -> Result<(), LayoutError> {
        if let Some(value) = value {
            self.validate_dimension(value, label)?;
        }
        Ok(())
    }

    /// Whether `id` is a node of this request. Skipped subtrees are not walked, but the nodes of
    /// the previous solve that did not go are the request's nodes.
    fn has_node(&self, id: u64) -> bool {
        self.seen.contains(&id)
            || (self.skipping
                && self.previous.is_some_and(|previous| previous.places.contains(id))
                && !self.departed.iter().any(|(departed, _)| *departed == id))
    }

    pub(crate) fn validate_overlays(&self, overlays: &[LayoutOverlay]) -> Result<(), LayoutError> {
        if overlays.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout overlay count",
                overlays.len(),
                self.limits.max_nodes,
            ));
        }
        let mut overlay_ids = BTreeSet::new();
        for overlay in overlays {
            if overlay.id == 0 || self.has_node(overlay.id) {
                return Err(LayoutError::invalid(format!(
                    "overlay ID {} must be non-zero and distinct from nodes",
                    overlay.id
                )));
            }
            if !overlay_ids.insert(overlay.id) {
                return Err(LayoutError::invalid(format!(
                    "overlay ID {} is duplicated",
                    overlay.id
                )));
            }
            if !self.has_node(overlay.owner_id) {
                return Err(LayoutError::invalid(format!(
                    "overlay owner {} does not exist",
                    overlay.owner_id
                )));
            }
            if let LayoutOverlayGeometry::Rectangle { rect, .. } = overlay.geometry {
                self.validate_dimension(rect.width, "overlay width")?;
                self.validate_dimension(rect.height, "overlay height")?;
            }
        }
        Ok(())
    }

    fn validate_length(&self, length: LayoutLength) -> Result<(), LayoutError> {
        match length {
            LayoutLength::Fixed(value) => self.validate_dimension(value, "fixed layout length"),
            LayoutLength::Percent(value) if value <= MAX_PERCENT_BASIS_POINTS => Ok(()),
            LayoutLength::Percent(_) => {
                Err(LayoutError::invalid("layout percentage exceeds 1000%"))
            }
            LayoutLength::Auto => Ok(()),
            LayoutLength::Flex { grow, shrink }
                if grow <= MAX_FLEX_WEIGHT && shrink <= MAX_FLEX_WEIGHT =>
            {
                Ok(())
            }
            LayoutLength::Flex { .. } => Err(LayoutError::invalid("flex weight exceeds the bound")),
        }
    }

    fn validate_flex_weight(value: u32, label: &str) -> Result<(), LayoutError> {
        if value > MAX_FLEX_WEIGHT {
            return Err(LayoutError::invalid(format!(
                "{label} exceeds the bound of {MAX_FLEX_WEIGHT}"
            )));
        }
        Ok(())
    }

    fn validate_bounds(
        &self,
        minimum: Option<u32>,
        maximum: Option<u32>,
        axis: &str,
    ) -> Result<(), LayoutError> {
        if let Some(value) = minimum {
            self.validate_dimension(value, "minimum dimension")?;
        }
        if let Some(value) = maximum {
            self.validate_dimension(value, "maximum dimension")?;
        }
        if let (Some(minimum), Some(maximum)) = (minimum, maximum)
            && minimum > maximum
        {
            return Err(LayoutError::invalid(format!(
                "minimum {axis} cannot exceed maximum {axis}"
            )));
        }
        Ok(())
    }

    fn validate_style_fields(&self, node: &LayoutNode) -> Result<(), LayoutError> {
        let maximum = i64::from(self.limits.max_dimension);
        for value in [node.margin.top, node.margin.right, node.margin.bottom, node.margin.left] {
            let magnitude = i64::from(value).abs();
            if magnitude > maximum {
                return Err(LayoutError::limit(
                    "layout margin",
                    usize::try_from(magnitude).unwrap_or(usize::MAX),
                    usize::try_from(maximum).unwrap_or(usize::MAX),
                ));
            }
        }
        for (label, tracks) in [
            ("grid columns", &node.grid.columns.tracks),
            ("grid rows", &node.grid.rows.tracks),
            ("grid auto columns", &node.grid.auto_columns),
            ("grid auto rows", &node.grid.auto_rows),
        ] {
            if tracks.len() > MAX_LAYOUT_GRID_TRACKS {
                return Err(LayoutError::limit(label, tracks.len(), MAX_LAYOUT_GRID_TRACKS));
            }
            for track in tracks {
                for bound in [track.min, track.max] {
                    match bound {
                        LayoutGridBound::Fixed(value) | LayoutGridBound::FitContent(value) => {
                            self.validate_dimension(value, label)?;
                        }
                        LayoutGridBound::Percent(value)
                        | LayoutGridBound::FitContentPercent(value)
                            if value > MAX_PERCENT_BASIS_POINTS =>
                        {
                            return Err(LayoutError::invalid(
                                "grid track percentage exceeds 1000%",
                            ));
                        }
                        LayoutGridBound::Fr(value) if value > MAX_FLEX_WEIGHT => {
                            return Err(LayoutError::invalid(
                                "grid track fraction exceeds the flex weight limit",
                            ));
                        }
                        _ => {}
                    }
                }
            }
        }
        let area = &node.grid_area;
        for line in [&area.column_start, &area.column_end, &area.row_start, &area.row_end] {
            let limit = i64::try_from(MAX_LAYOUT_GRID_TRACKS).unwrap_or(i64::MAX);
            let magnitude = match *line {
                LayoutGridLine::Auto => 0,
                LayoutGridLine::Line(value) | LayoutGridLine::Named(_, value) => {
                    i64::from(value).abs()
                }
                LayoutGridLine::Span(value) | LayoutGridLine::NamedSpan(_, value) => {
                    i64::from(value)
                }
            };
            if magnitude > limit
                || matches!(line, LayoutGridLine::Line(0) | LayoutGridLine::Span(0))
            {
                return Err(LayoutError::invalid("grid line or span is outside 1..=256"));
            }
        }
        Ok(())
    }

    fn validate_insets(&self, insets: LayoutInsets) -> Result<(), LayoutError> {
        for value in [insets.top, insets.right, insets.bottom, insets.left] {
            self.validate_dimension(value, "layout inset")?;
        }
        Ok(())
    }

    fn validate_position_insets(&self, insets: LayoutPositionInsets) -> Result<(), LayoutError> {
        for value in [insets.top, insets.right, insets.bottom, insets.left] {
            match value {
                LayoutInset::Fixed(value) => self.validate_dimension(value, "position inset")?,
                LayoutInset::Percent(value) if value.unsigned_abs() <= MAX_PERCENT_BASIS_POINTS => {
                }
                LayoutInset::Percent(_) => {
                    return Err(LayoutError::invalid("position inset percentage exceeds 1000%"));
                }
                LayoutInset::Signed(value) => {
                    self.validate_dimension(value.unsigned_abs(), "position inset")?;
                }
                LayoutInset::Auto | LayoutInset::Unset => {}
            }
        }
        Ok(())
    }

    fn validate_dimension(&self, value: u32, label: &str) -> Result<(), LayoutError> {
        if value > self.limits.max_dimension {
            return Err(LayoutError::limit(
                label,
                usize::try_from(value).unwrap_or(usize::MAX),
                usize::try_from(self.limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        Ok(())
    }
}
