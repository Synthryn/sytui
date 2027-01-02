#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    LayoutAdapter, LayoutAxis, LayoutCache, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutRequest, LayoutSize, LayoutViewport,
};

const BLOCKS: u32 = 30;
const NODES_PER_BLOCK: usize = 3;

#[derive(Clone, Copy, PartialEq)]
enum Block {
    /// A given height that does not shrink, around empty lines.
    Rigid,
    /// The same with a clip of its own.
    Clipping,
    /// As high as its lines of content.
    Filled,
}

fn document(last_height: u32, kind: Block) -> LayoutRequest {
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
        block.direction = LayoutAxis::Column;
        let height = if index == BLOCKS - 1 { last_height } else { 2 };
        if kind != Block::Filled {
            block.height = LayoutLength::fixed(height);
            block.flex_shrink = 0;
        }
        if kind == Block::Clipping {
            block.overflow_y = Some(LayoutOverflow::Hidden);
        }
        block.set_children((1..=2).map(|line| {
            let mut leaf = LayoutNode::new(id + line);
            if kind == Block::Filled {
                // The first line holds the rows the block has beyond one a line.
                let rows = if line == 1 { height - 1 } else { 1 };
                leaf.intrinsic = Some(LayoutSize { width: 20, height: rows });
            } else {
                leaf.width = LayoutLength::fixed(20);
                leaf.height = LayoutLength::fixed(1);
            }
            leaf
        }));
        block
    }));
    LayoutRequest::new(LayoutViewport { columns: 20, rows: 4 }, root)
}

/// Solves `document(2)`, grows its last block by a row, and returns the partial result, the
/// full result and the placements the partial solve copied from the first.
fn grown(kind: Block) -> (sytui_engine::LayoutResult, sytui_engine::LayoutResult, usize) {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    adapter.solve_incremental(&document(2, kind), &mut cache, &[]).expect("initial solve");
    let before = cache.stats().reused_nodes;
    let changed = document(3, kind);
    let last_block = 2 + u64::from(BLOCKS - 1) * 3;
    // Growth by content changes the line that holds it, not the block.
    let grew = if kind == Block::Filled { last_block + 1 } else { last_block };
    let partial = adapter.solve_incremental(&changed, &mut cache, &[grew]).expect("partial solve");
    let full = adapter.solve(&changed).expect("full solve");
    (partial, full, cache.stats().reused_nodes - before)
}

#[test]
fn followed_growth_copies_the_shifted_blocks_with_the_geometry_of_a_full_solve() {
    for kind in [Block::Rigid, Block::Filled] {
        let (partial, full, reused) = grown(kind);
        assert_eq!(partial, full);
        assert_eq!(partial.placements.all()[0].scroll_offset.rows, BLOCKS * 2 + 1 - 4);
        let copied = usize::try_from(BLOCKS - 1).expect("block count") * NODES_PER_BLOCK;
        assert!(reused >= copied, "reused {reused} of {copied} shifted placements");
    }
}

#[test]
fn a_block_with_a_clip_of_its_own_is_placed_anew_with_the_geometry_of_a_full_solve() {
    let (partial, full, _) = grown(Block::Clipping);
    assert_eq!(partial, full);
}
