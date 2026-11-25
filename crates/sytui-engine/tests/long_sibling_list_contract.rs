#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! An edit inside one child of a long sibling list solves like a full solve of the edited tree.

use sytui_engine::{
    LayoutAdapter, LayoutAxis, LayoutCache, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutRequest, LayoutSize, LayoutViewport,
};

const WIDTH: u32 = 12;
const CHILDREN: usize = 40;

fn list(heights: &[u32]) -> LayoutNode {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(WIDTH);
    root.height = LayoutLength::fixed(6);
    root.direction = LayoutAxis::Column;
    root.overflow_y = Some(LayoutOverflow::Scroll);
    root.set_children(heights.iter().enumerate().map(|(index, height)| {
        let mut child = LayoutNode::new(u64::try_from(index + 2).expect("child id"));
        child.width = LayoutLength::fixed(WIDTH);
        child.intrinsic = Some(LayoutSize { width: WIDTH, height: *height });
        child
    }));
    root
}

fn request(root: LayoutNode) -> LayoutRequest {
    LayoutRequest::new(LayoutViewport { columns: WIDTH, rows: 6 }, root)
}

/// `root` with child `index` replaced by a copy measured `height` tall; the others stay shared.
fn edited(root: &LayoutNode, index: usize, height: u32, revision: u64) -> LayoutNode {
    let mut next = root.clone();
    let child = next.child_mut(index);
    child.intrinsic = Some(LayoutSize { width: WIDTH, height });
    child.content_revision = revision;
    next
}

#[test]
fn edits_inside_a_long_list_match_a_full_solve() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let mut root = list(&[1; CHILDREN]);
    adapter.solve_incremental(&request(root.clone()), &mut cache, &[]).expect("initial solve");
    // Grows below the viewport, grows above it, keeps its size, shrinks back, and edits the
    // same child twice in a row.
    for (step, (index, height)) in
        [(30, 3), (3, 2), (3, 2), (30, 1), (20, 4), (20, 5), (0, 2), (39, 7)]
            .into_iter()
            .enumerate()
    {
        root = edited(&root, index, height, u64::try_from(step + 1).expect("revision"));
        let id = u64::try_from(index + 2).expect("child id");
        let request = request(root.clone());
        let incremental =
            adapter.solve_incremental(&request, &mut cache, &[id]).expect("incremental solve");
        let full = adapter.solve(&request).expect("full solve");
        assert_eq!(incremental.placements, full.placements, "step {step}");
        assert_eq!(incremental.geometry_hash(), full.geometry_hash(), "step {step}");
    }
    assert!(cache.stats().reused_nodes > 0, "unchanged children are reused");
}

#[test]
fn removing_and_adding_children_matches_a_full_solve() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let root = list(&[1; CHILDREN]);
    adapter.solve_incremental(&request(root.clone()), &mut cache, &[]).expect("initial solve");
    for count in [CHILDREN - 3, CHILDREN, CHILDREN + 2] {
        let mut next = list(&vec![1; count]);
        next.children = root.children.iter().take(count).cloned().collect();
        next.children.extend(list(&vec![1; count]).children.into_iter().skip(root.children.len()));
        let request = request(next);
        let incremental =
            adapter.solve_incremental(&request, &mut cache, &[1]).expect("incremental solve");
        let full = adapter.solve(&request).expect("full solve");
        assert_eq!(incremental.placements, full.placements, "{count} children");
    }
}
