#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A scrolled container moves every box of an unchanged subtree alike; the partial solve copies
//! such a subtree shifted instead of placing its nodes anew, with the geometry a full solve gives.

use sytui_engine::{
    LayoutAdapter, LayoutAxis, LayoutCache, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutRequest, LayoutViewport,
};

const BLOCKS: u32 = 30;
const NODES_PER_BLOCK: usize = 3;

/// A followed four-row scroll owner of `BLOCKS` two-row blocks of two one-row lines each; the last
/// block is `last_height` rows tall. `clipping` gives every block an overflow clip of its own.
fn document(last_height: u32, clipping: bool) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(4);
    root.direction = LayoutAxis::Column;
    root.overflow_y = Some(LayoutOverflow::Scroll);
    root.follow_end = true;
    // Opened at its end: a request past the end holds the last row.
    root.scroll.rows = 1_000;
    root.set_children((0..BLOCKS).map(|index| {
        let id = 2 + u64::from(index) * 3;
        let mut block = LayoutNode::new(id);
        block.width = LayoutLength::fixed(20);
        block.height = LayoutLength::fixed(if index == BLOCKS - 1 { last_height } else { 2 });
        block.direction = LayoutAxis::Column;
        if clipping {
            block.overflow_y = Some(LayoutOverflow::Hidden);
        }
        block.set_children((1..=2).map(|line| {
            let mut leaf = LayoutNode::new(id + line);
            leaf.width = LayoutLength::fixed(20);
            leaf.height = LayoutLength::fixed(1);
            leaf
        }));
        block
    }));
    LayoutRequest::new(LayoutViewport { columns: 20, rows: 4 }, root)
}

/// Solves `document(2)`, grows its last block by a row, and returns the partial result, the
/// full result and the placements the partial solve copied from the first.
fn grown(clipping: bool) -> (sytui_engine::LayoutResult, sytui_engine::LayoutResult, usize) {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    adapter.solve_incremental(&document(2, clipping), &mut cache, &[]).expect("initial solve");
    let before = cache.stats().reused_nodes;
    let changed = document(3, clipping);
    let last_block = 2 + u64::from(BLOCKS - 1) * 3;
    let partial =
        adapter.solve_incremental(&changed, &mut cache, &[last_block]).expect("partial solve");
    let full = adapter.solve(&changed).expect("full solve");
    (partial, full, cache.stats().reused_nodes - before)
}

#[test]
fn followed_growth_copies_the_shifted_blocks_with_the_geometry_of_a_full_solve() {
    let (partial, full, reused) = grown(false);
    assert_eq!(partial, full);
    assert_eq!(partial.placements[0].scroll_offset.rows, BLOCKS * 2 + 1 - 4);
    // Every block above the grown one is copied whole, though every box of it moved a row.
    let copied = usize::try_from(BLOCKS - 1).expect("block count") * NODES_PER_BLOCK;
    assert!(reused >= copied, "reused {reused} of {copied} shifted placements");
}

#[test]
fn a_block_with_a_clip_of_its_own_is_placed_anew_with_the_geometry_of_a_full_solve() {
    let (partial, full, _) = grown(true);
    assert_eq!(partial, full);
}
