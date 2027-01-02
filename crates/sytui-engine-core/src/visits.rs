//! Nodes each whole-tree stage of a commit visited, so a test can assert that work follows the
//! change and not the size of the tree.

use std::cell::Cell;

/// A commit stage that can walk every node.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VisitStage {
    /// Looking through the cell fallbacks after a batch.
    Invariants,
    /// Reading hover, focus and attribute evidence for style conditions.
    Evidence,
    /// Looking for the measured widths of style containers.
    Containers,
    /// Assembling hit regions and what a pointer may hit.
    HitRegions,
    /// Ranking what a layout stacks apart when it places other nodes than the one before.
    Names,
    /// Comparing and naming what a host is told of the boxes and hit regions.
    Told,
    /// The scene, focus and semantic snapshot of a commit.
    Observables,
    /// The callback routes of a commit.
    Routes,
    /// Choosing what a frame paints and laying out its text.
    Paint,
    /// Holding the region of a whole stretch of boxes against the view. There is a stretch for
    /// every [`SHARED_BLOCK`](crate::SHARED_BLOCK) boxes, so these do follow the size of the tree.
    Stretches,
}

/// Nodes visited per [`VisitStage`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StageVisits {
    /// Of [`VisitStage::Invariants`].
    pub invariants: usize,
    /// Of [`VisitStage::Evidence`].
    pub evidence: usize,
    /// Of [`VisitStage::Containers`].
    pub containers: usize,
    /// Of [`VisitStage::HitRegions`].
    pub hit_regions: usize,
    /// Of [`VisitStage::Names`].
    pub names: usize,
    /// Of [`VisitStage::Told`].
    pub told: usize,
    /// Of [`VisitStage::Observables`].
    pub observables: usize,
    /// Of [`VisitStage::Routes`].
    pub routes: usize,
    /// Of [`VisitStage::Paint`].
    pub paint: usize,
    /// Of [`VisitStage::Stretches`]; not of nodes.
    pub stretches: usize,
}

std::thread_local! {
    static VISITS: Cell<StageVisits> = const { Cell::new(StageVisits {
        invariants: 0,
        evidence: 0,
        containers: 0,
        hit_regions: 0,
        names: 0,
        told: 0,
        observables: 0,
        routes: 0,
        paint: 0,
        stretches: 0,
    }) };
}

/// Count `nodes` visited by `stage` on this thread.
pub fn count_visits(stage: VisitStage, nodes: usize) {
    VISITS.with(|visits| {
        let mut next = visits.get();
        let count = match stage {
            VisitStage::Invariants => &mut next.invariants,
            VisitStage::Evidence => &mut next.evidence,
            VisitStage::Containers => &mut next.containers,
            VisitStage::HitRegions => &mut next.hit_regions,
            VisitStage::Names => &mut next.names,
            VisitStage::Told => &mut next.told,
            VisitStage::Observables => &mut next.observables,
            VisitStage::Routes => &mut next.routes,
            VisitStage::Paint => &mut next.paint,
            VisitStage::Stretches => &mut next.stretches,
        };
        *count = count.saturating_add(nodes);
        visits.set(next);
    });
}

/// The visits of this thread since the last call, which starts the next count at zero.
#[must_use]
pub fn take_visits() -> StageVisits {
    VISITS.with(Cell::take)
}

/// Run `check` without counting its visits: a debug check may rebuild what a commit reused.
pub fn uncounted<T>(check: impl FnOnce() -> T) -> T {
    let before = VISITS.with(Cell::get);
    let result = check();
    VISITS.with(|visits| visits.set(before));
    result
}
