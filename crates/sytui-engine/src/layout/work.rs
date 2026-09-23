use std::collections::BTreeMap;
use std::sync::Arc;

use super::model::{
    LayoutNode, LayoutPlacement, LayoutRect, LayoutRequest, LayoutResult, LayoutViewport,
};
use super::types::{NodeBox, SolveWork};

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
            .map(|snapshot| snapshot.result.clone())
    }

    /// Remove the retained result while retaining cumulative counters.
    pub fn clear(&mut self) {
        self.snapshot = None;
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
            .map(|snapshot| snapshot.result.clone())?;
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
        let result = self
            .snapshot
            .as_ref()
            .filter(|snapshot| snapshot.request == *request)
            .map(|snapshot| snapshot.result.clone())?;
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.no_op_solves = self.stats.no_op_solves.saturating_add(1);
        self.stats.validated_nodes = self.stats.validated_nodes.saturating_add(validated_nodes);
        self.stats.result_copy_nodes =
            self.stats.result_copy_nodes.saturating_add(result.placements.len());
        Some(result)
    }

    pub(crate) fn record_mapped_nodes(&mut self, mapped_nodes: usize) {
        self.stats.mapped_nodes = self.stats.mapped_nodes.saturating_add(mapped_nodes);
    }

    /// Use applied rows as the next incremental request baseline.
    pub(crate) fn reconcile_scroll_rows(&mut self, placements: &[LayoutPlacement]) {
        let Some(snapshot) = self.snapshot.as_mut() else { return };
        let LayoutSnapshot { request, node_paths, .. } = snapshot;
        for placement in placements {
            if placement.is_overlay || !placement.scroll_axes.rows {
                continue;
            }
            let Some(path) = node_paths.get(&(placement.id, placement.generation)) else {
                continue;
            };
            let Some(node) = node_at_path_mut(&mut request.root, path) else { continue };
            node.scroll.rows = placement.scroll_offset.rows;
        }
    }
}

fn node_at_path_mut<'node>(
    root: &'node mut LayoutNode,
    path: &[usize],
) -> Option<&'node mut LayoutNode> {
    path.iter().try_fold(root, |node, index| node.children.get_mut(*index))
}

#[derive(Clone, Debug)]
pub(crate) struct LayoutSnapshot {
    pub(crate) request: LayoutRequest,
    pub(crate) result: LayoutResult,
    pub(crate) fingerprints: BTreeMap<(u64, u64), u64>,
    pub(crate) node_paths: Arc<BTreeMap<(u64, u64), Vec<usize>>>,
    pub(crate) placement_ranges: Arc<BTreeMap<u64, (usize, usize)>>,
    pub(crate) inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    pub(crate) containing_blocks: BTreeMap<u64, Option<NodeBox>>,
}
