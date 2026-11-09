use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use super::context::ScratchSlot;
use super::model::{
    LayoutRect, LayoutRequest, LayoutResult, LayoutViewport, LayoutVisibleChildAnchor,
};
use super::overlay::{matches_presentation, presentation_result};
use super::solver::LayoutTree;
use super::types::{NodeBox, SolveWork};
use crate::layout_mapping::MappingBase;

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
    pub(crate) tree: Option<LayoutTree>,
    pub(crate) scratch: ScratchSlot,
    pub(crate) stats: LayoutWorkStats,
}

impl LayoutCache {
    /// Construct an empty retained layout cache.
    pub fn new() -> Self {
        Self::default()
    }

    /// Return cumulative work counters since creation or reset.
    pub const fn stats(&self) -> LayoutWorkStats {
        self.stats
    }

    /// Return whether one prior layout result is available for reuse.
    pub const fn has_result(&self) -> bool {
        self.snapshot.is_some()
    }

    pub(crate) fn result_for_columns(&self, columns: u16) -> Option<LayoutResult> {
        self.snapshot
            .as_ref()
            .filter(|snapshot| snapshot.result.viewport.columns == u32::from(columns))
            .map(|snapshot| {
                presentation_result(snapshot.result.clone(), &snapshot.request.overlays)
            })
    }

    /// Remove the retained result while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.snapshot = None;
        self.tree = None;
    }

    pub(crate) fn no_op_result_for_viewport(
        &mut self,
        viewport: LayoutViewport,
    ) -> Option<LayoutResult> {
        let result = self
            .snapshot
            .as_ref()
            .filter(|snapshot| {
                snapshot.request.viewport == viewport && snapshot.request.overlays.is_empty()
            })
            .map(|snapshot| {
                presentation_result(snapshot.result.clone(), &snapshot.request.overlays)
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
        let result = self.snapshot.as_ref().filter(|snapshot| snapshot.request == *request).map(
            |snapshot| presentation_result(snapshot.result.clone(), &snapshot.request.overlays),
        )?;
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        self.stats.validated_nodes = self.stats.validated_nodes.saturating_add(validated_nodes);
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    /// The previous mapping, when it was made for `viewport`, for incremental re-mapping.
    pub(crate) fn mapping_base<'a>(
        &'a self,
        viewport: LayoutViewport,
        dirty: &'a [u64],
    ) -> Option<MappingBase<'a>> {
        self.snapshot
            .as_ref()
            .filter(|snapshot| snapshot.request.viewport == viewport)
            .map(|snapshot| MappingBase { root: &snapshot.request.root, dirty })
    }

    pub(crate) fn record_mapped_nodes(&mut self, mapped_nodes: usize) {
        self.stats.mapped_nodes = self.stats.mapped_nodes.saturating_add(mapped_nodes);
    }

    pub(crate) fn visible_scroll_anchors_for_result(
        &self,
        result: &LayoutResult,
    ) -> Option<&[LayoutVisibleChildAnchor]> {
        let snapshot = self.snapshot.as_ref()?;
        matches_presentation(&snapshot.result, result, &snapshot.request.overlays)
            .then_some(snapshot.visible_scroll_anchors.as_slice())
    }
}

#[derive(Clone, Debug)]
pub(crate) struct LayoutSnapshot {
    pub(crate) request: LayoutRequest,
    pub(crate) result: LayoutResult,
    pub(crate) fingerprints: HashMap<(u64, u64), u64>,
    pub(crate) node_paths: Arc<BTreeMap<(u64, u64), Vec<usize>>>,
    pub(crate) placement_ranges: Arc<BTreeMap<u64, (usize, usize)>>,
    pub(crate) visible_scroll_anchors: Vec<LayoutVisibleChildAnchor>,
    pub(crate) inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    pub(crate) containing_blocks: BTreeMap<u64, Option<NodeBox>>,
}
