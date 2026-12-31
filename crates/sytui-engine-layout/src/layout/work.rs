//! Layout work counters and the cache that retains one solve for reuse.

use std::rc::Rc;
use std::sync::Arc;

use super::context::ScratchSlot;
use super::helpers::{IdMap, IdSet};
use super::limits::LayoutError;
use super::model::{
    LayoutNode, LayoutPlacement, LayoutRect, LayoutRequest, LayoutResult, LayoutViewport,
    LayoutVisibleChildAnchor,
};
use super::overlay::{matches_presentation, presentation_result};
use super::paths::node_at_path;
use super::solver::LayoutTree;
use super::types::{ContainingBlock, Fractions, SolveWork};
use super::units::LayoutUnits;

/// The previous mapping of a retained tree and the nodes that changed since it was made.
#[derive(Clone, Copy, Debug)]
pub struct MappingBase<'a> {
    /// Root of the previously mapped tree.
    pub root: &'a LayoutNode,
    /// Identifiers of nodes changed since that mapping.
    pub dirty: &'a [u64],
}

/// Cumulative work counters for native layout solves.
///
/// The counters are intentionally expressed in admitted layout nodes rather
/// than allocations or runtime-specific objects. This keeps incremental work
/// observable without exposing the implementation used to store a retained
/// result.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct LayoutWorkStats {
    /// Number of solve requests accepted by a cache.
    pub solves: usize,
    /// Number of requests that recomputed every admitted retained placement.
    pub full_solves: usize,
    /// Number of requests that reused at least one retained subtree.
    pub partial_solves: usize,
    /// Number of requests returned directly without traversing placements.
    pub no_op_solves: usize,
    /// Number of placements visited while computing geometry.
    pub visited_nodes: usize,
    /// Number of placements emitted by a fresh geometry computation.
    pub solved_nodes: usize,
    /// Number of placements copied from the previous retained result.
    pub reused_nodes: usize,
    /// Number of layout nodes visited while admitting and validating solve requests.
    pub validated_nodes: usize,
    /// Number of layout nodes copied into retained request snapshots.
    pub snapshot_nodes: usize,
    /// Number of placement entries copied for cached or returned results.
    pub result_copy_nodes: usize,
    /// Number of layout nodes lowered from the retained engine tree.
    pub mapped_nodes: usize,
}

impl LayoutWorkStats {
    pub(crate) fn record(&mut self, work: SolveWork) {
        self.solves = self.solves.saturating_add(1);
        self.visited_nodes = self.visited_nodes.saturating_add(work.visited_nodes);
        self.solved_nodes = self.solved_nodes.saturating_add(work.solved_nodes);
        self.reused_nodes = self.reused_nodes.saturating_add(work.reused_nodes);
        self.validated_nodes = self.validated_nodes.saturating_add(work.validated_nodes);
        self.snapshot_nodes = self.snapshot_nodes.saturating_add(work.snapshot_nodes);
        self.result_copy_nodes = self.result_copy_nodes.saturating_add(work.result_copy_nodes);
        if work.reused_nodes == 0 {
            self.full_solves = self.full_solves.saturating_add(1);
        } else {
            self.partial_solves = self.partial_solves.saturating_add(1);
        }
    }
}

/// Retained result state used by the incremental layout entry point.
///
/// The cache owns the previous request and result so an engine can update it
/// atomically with its retained tree. A failed solve leaves both untouched.
#[derive(Clone, Debug, Default)]
pub struct LayoutCache {
    pub(crate) snapshot: Option<LayoutSnapshot>,
    /// A result nothing may be reused from: the next solve only reads where its scroll
    /// containers stood, and drops it.
    pub(crate) outdated: Option<LayoutSnapshot>,
    /// How far the boxes drawn away from where layout puts them are moved, by node.
    pub(crate) shifts: IdMap<u64, LayoutShift>,
    /// The retained result was solved with other shifts.
    pub(crate) shifts_changed: bool,
    pub(crate) tree: Option<Rc<LayoutTree>>,
    pub(crate) scratch: ScratchSlot,
    pub(crate) stats: LayoutWorkStats,
}

/// How far a box is drawn from where layout puts it, and whether it then shows.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LayoutShift {
    /// Columns to the right.
    pub columns: i32,
    /// Rows down.
    pub rows: i32,
    /// Whether any of the moved box is inside its clip.
    pub visible: bool,
}

impl LayoutCache {
    /// Retain where boxes are drawn after layout, for the overlays placed against them; true
    /// when that differs from what the retained result was solved with.
    pub fn set_shifts(&mut self, shifts: impl Iterator<Item = (u64, Option<LayoutShift>)>) -> bool {
        let mut next = IdMap::default();
        for (node, shift) in shifts {
            match shift {
                Some(shift) => next.insert(node, shift),
                None => next.remove(&node),
            };
        }
        let changed = next != self.shifts;
        self.shifts = next;
        self.shifts_changed |= changed;
        changed
    }

    /// The node of the retained request that a placement of `id` came from.
    pub fn node(&self, id: u64, generation: u64) -> Option<&LayoutNode> {
        let snapshot = self.snapshot.as_ref()?;
        node_at_path(&snapshot.request.root, snapshot.node_paths.get(&(id, generation))?)
    }

    /// Construct an empty retained layout cache.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Columns of the retained runtime tree that keep a stack of solved children.
    #[cfg(test)]
    pub(crate) fn stacked_columns(&self) -> usize {
        self.tree.as_ref().map_or(0, |tree| tree.stacked_columns())
    }

    /// Return cumulative work counters since creation or reset.
    pub const fn stats(&self) -> LayoutWorkStats {
        self.stats
    }

    /// Set the previous layout result aside so the next solve rebuilds it. Its scroll containers
    /// stay where they stood.
    pub fn clear_snapshot(&mut self) {
        if let Some(snapshot) = self.snapshot.take() {
            self.outdated = Some(snapshot);
        }
    }

    /// Prepare for a solve in `units`: of a result in other units, only the scroll positions are
    /// of use.
    pub(crate) fn enter_units(&mut self, units: LayoutUnits) {
        if self.tree.as_ref().is_some_and(|tree| tree.units() != units) {
            self.clear_snapshot();
            self.tree = None;
        }
    }

    /// Keep the scroll containers of the next solve where those of `other` stood; nothing else of
    /// it is reused.
    pub fn stand_as_in(&mut self, mut other: Self) {
        other.clear_snapshot();
        self.clear_snapshot();
        self.outdated = other.outdated.or_else(|| self.outdated.take());
    }

    /// Move the retained result, tree and scratch buffers out to the returned cache, leaving
    /// this one empty with the same cumulative counters.
    #[must_use]
    pub fn take_retained(&mut self) -> Self {
        let rest = Self { stats: self.stats, ..Self::default() };
        std::mem::replace(self, rest)
    }

    /// Return whether one prior layout result is available for reuse.
    pub const fn has_result(&self) -> bool {
        self.snapshot.is_some()
    }

    /// Return the retained result when its viewport has this column count.
    pub fn result_for_columns(&self, columns: u16) -> Option<LayoutResult> {
        self.snapshot
            .as_ref()
            .filter(|snapshot| snapshot.shown().viewport.columns == u32::from(columns))
            .map(|snapshot| {
                presentation_result(snapshot.shown().clone(), &snapshot.request.overlays)
            })
    }

    /// Remove the retained result while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.snapshot = None;
        self.outdated = None;
        self.tree = None;
    }

    /// Return the retained result and count a no-op solve when neither the viewport nor the units
    /// it is solved in changed.
    pub fn no_op_result_for_viewport(
        &mut self,
        viewport: LayoutViewport,
        units: LayoutUnits,
    ) -> Option<LayoutResult> {
        let result = self
            .snapshot
            .as_ref()
            .filter(|snapshot| {
                snapshot.request.viewport == viewport
                    && snapshot.request.units == units
                    && snapshot.request.overlays.is_empty()
            })
            .map(|snapshot| {
                presentation_result(snapshot.shown().clone(), &snapshot.request.overlays)
            })?;
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    pub(crate) fn no_op_result_for_request(
        &mut self,
        request: &LayoutRequest,
        validated_nodes: usize,
    ) -> Option<LayoutResult> {
        let fresh = !self.shifts_changed;
        let result =
            self.snapshot.as_ref().filter(|s| fresh && s.request == *request).map(|snapshot| {
                presentation_result(snapshot.shown().clone(), &snapshot.request.overlays)
            })?;
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        self.stats.validated_nodes = self.stats.validated_nodes.saturating_add(validated_nodes);
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    /// The retained result when a request with dirty ids solves to the retained geometry.
    ///
    /// A leaf whose text changed without changing its measured size maps to a request that
    /// differs from the retained one only in its text and in `content_revision`, a
    /// measurement-cache key that content-derived measurements cannot disagree with. Text that
    /// fits its retained box whole is laid out the same whatever its words, so the solved
    /// geometry is a pure function of the rest and neither validation nor a solve can change
    /// the result. Invalid
    /// dirty ids (zero, repeated, absent) decline so the full path reports them.
    pub(crate) fn unchanged_result_for_dirty(
        &mut self,
        request: &LayoutRequest,
        dirty_ids: &[u64],
    ) -> Option<LayoutResult> {
        let snapshot = self.snapshot.as_mut().filter(|snapshot| {
            !self.shifts_changed
                && snapshot.request.viewport == request.viewport
                && snapshot.request.units == request.units
                && snapshot.request.conditions == request.conditions
                && snapshot.request.overlays == request.overlays
                && same_layout(&snapshot.request.root, &request.root)
        })?;
        let mut seen = std::collections::BTreeSet::new();
        let valid = dirty_ids
            .iter()
            .all(|id| *id != 0 && snapshot.placement_ranges.contains_key(id) && seen.insert(*id));
        if !valid || !dirty_text_fits(snapshot, &request.root, dirty_ids) {
            return None;
        }
        // Later incremental mappings reuse this root; a stale `content_revision` would key
        // measurements of the old text to the new one. Fingerprints stay: they only fail closed.
        snapshot.request.root.clone_from(&request.root);
        let result = presentation_result(snapshot.shown().clone(), &snapshot.request.overlays);
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        // Every placement, the dirty leaves' included, is the retained one: nothing was solved.
        self.stats.reused_nodes = self.stats.reused_nodes.saturating_add(result.placements.len());
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    /// The previous mapping, when it was made for `viewport` in `units`, for incremental
    /// re-mapping.
    pub fn mapping_base<'a>(
        &'a self,
        (viewport, units): (LayoutViewport, LayoutUnits),
        dirty: &'a [u64],
    ) -> Option<MappingBase<'a>> {
        self.snapshot
            .as_ref()
            .filter(|snapshot| {
                snapshot.request.viewport == viewport && snapshot.request.units == units
            })
            .map(|snapshot| MappingBase { root: &snapshot.request.root, dirty })
    }

    /// Add mapped nodes to the cumulative counters.
    pub fn record_mapped_nodes(&mut self, mapped_nodes: usize) {
        self.stats.mapped_nodes = self.stats.mapped_nodes.saturating_add(mapped_nodes);
    }

    /// Return the scroll anchors recorded for a result, if it is the retained one.
    pub fn visible_scroll_anchors_for_result(
        &self,
        result: &LayoutResult,
    ) -> Option<&[LayoutVisibleChildAnchor]> {
        let snapshot = self.snapshot.as_ref()?;
        let anchors = snapshot
            .cells
            .as_ref()
            .map_or(&snapshot.visible_scroll_anchors, |cells| &cells.anchors);
        matches_presentation(snapshot.shown(), result, &snapshot.request.overlays)
            .then_some(anchors.as_slice())
    }

    /// Return the scroll anchors of the retained solve as read off `placements`: the same
    /// boxes in the same order, moved after layout.
    ///
    /// # Errors
    ///
    /// Returns an error when `placements` do not belong to the retained solve.
    pub fn visible_scroll_anchors_for_moved(
        &self,
        placements: &[LayoutPlacement],
    ) -> Result<Vec<LayoutVisibleChildAnchor>, LayoutError> {
        let Some(snapshot) = self.snapshot.as_ref() else { return Ok(Vec::new()) };
        super::flow::committed_scroll_anchors(
            &snapshot.request.root,
            placements,
            &snapshot.placement_ranges,
            &snapshot.node_paths,
            &snapshot.request.overlays,
        )
    }
}

/// A result solved in units finer than a cell, as cells.
#[derive(Clone, Debug)]
pub(crate) struct CellView {
    pub(crate) result: LayoutResult,
    pub(crate) anchors: Vec<LayoutVisibleChildAnchor>,
}

#[derive(Clone, Debug)]
pub(crate) struct LayoutSnapshot {
    pub(crate) request: LayoutRequest,
    /// The result in the units of the request.
    pub(crate) result: LayoutResult,
    /// The same in cells, when those units are finer.
    pub(crate) cells: Option<CellView>,
    pub(crate) fingerprints: IdMap<(u64, u64), u64>,
    /// Admitted nodes under each node, itself included.
    pub(crate) counts: IdMap<(u64, u64), usize>,
    /// Nodes with a sticky box at or below them: their placement depends on a scrollport, so
    /// they are never copied from an earlier solve.
    pub(crate) sticky: IdSet<(u64, u64)>,
    /// Absolute boxes that do not move with a scroll container around them: a subtree that holds
    /// one is never copied from an earlier solve.
    pub(crate) unscrolled: IdSet<u64>,
    /// The exact sizes of the boxes that take no whole number of cells.
    pub(crate) fractions: Fractions,
    pub(crate) node_paths: Arc<IdMap<(u64, u64), Vec<usize>>>,
    pub(crate) placement_ranges: Arc<IdMap<u64, (usize, usize)>>,
    pub(crate) visible_scroll_anchors: Vec<LayoutVisibleChildAnchor>,
    pub(crate) inherited_clips: IdMap<u64, Option<LayoutRect>>,
    pub(crate) containing_blocks: IdMap<u64, Option<ContainingBlock>>,
}

impl LayoutSnapshot {
    /// The result as it is handed out.
    fn shown(&self) -> &LayoutResult {
        self.cells.as_ref().map_or(&self.result, |cells| &cells.result)
    }
}

/// Whether every dirty text leaf still fits its retained content box on one measured extent: its
/// intrinsic size, equal to the retained one, is inside the box, so no word wraps or clips.
fn dirty_text_fits(snapshot: &LayoutSnapshot, root: &LayoutNode, dirty_ids: &[u64]) -> bool {
    dirty_ids.iter().all(|id| {
        let Some((start, _)) = snapshot.placement_ranges.get(id).copied() else { return false };
        let Some(placement) = snapshot.result.placements.get(start) else { return false };
        // The words of a line move with any of them.
        if snapshot.result.placements.fragments(*id).is_some() {
            return false;
        }
        let Some(path) = snapshot.node_paths.get(&(placement.id, placement.generation)) else {
            return false;
        };
        match node_at_path(root, path) {
            Some(node) if node.text.is_some() => node.intrinsic.is_some_and(|size| {
                size.width <= placement.content_rect.width
                    && size.height <= placement.content_rect.height
            }),
            Some(_) => true,
            None => false,
        }
    })
}

/// Whether two layout trees differ at most in their text and `content_revision`. Shared subtrees
/// compare by pointer; only nodes on a changed path are copied (children by reference count) to compare
/// the remaining fields.
fn same_layout(left: &LayoutNode, right: &LayoutNode) -> bool {
    left.children.len() == right.children.len()
        && left
            .children
            .iter()
            .zip(&right.children)
            .all(|(a, b)| std::rc::Rc::ptr_eq(a, b) || same_layout(a, b))
        && {
            let shallow = |node: &LayoutNode| {
                let mut copy = node.clone();
                copy.children.clear();
                copy.content_revision = 0;
                if let Some(text) = copy.text.as_mut() {
                    text.content = Arc::from("");
                }
                copy
            };
            shallow(left) == shallow(right)
        }
}
