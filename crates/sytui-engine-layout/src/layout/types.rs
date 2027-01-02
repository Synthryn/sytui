use std::sync::Arc;

use super::helpers::{IdMap, IdSet};

use super::model::{LayoutRect, LayoutResult, LayoutScroll, LayoutSize};

#[expect(
    clippy::struct_field_names,
    reason = "Internal counters intentionally share the admitted node unit."
)]
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct SolveWork {
    pub(crate) visited_nodes: usize,
    pub(crate) solved_nodes: usize,
    pub(crate) reused_nodes: usize,
    pub(crate) validated_nodes: usize,
    pub(crate) snapshot_nodes: usize,
    pub(crate) result_copy_nodes: usize,
}

/// What of an exact box its cells do not tell: the bits of its width and height, and for a node with
/// children how far its left and top edge are past a whole number of cells.
pub(crate) type Fraction = ([u32; 2], [i64; 2]);

/// The [`Fraction`] of each node that has one.
pub(crate) type Fractions = Arc<IdMap<u64, Fraction>>;

/// What a node takes from the boxes around it: the clip, and whether the nearest scroll container
/// scrolls sideways.
pub(crate) type Inherited = (Option<LayoutRect>, bool);

pub(crate) struct SolveOutput {
    pub(crate) result: LayoutResult,
    pub(crate) work: SolveWork,
    pub(crate) fingerprints: IdMap<(u64, u64), u64>,
    pub(crate) counts: IdMap<(u64, u64), usize>,
    pub(crate) sticky: IdSet<(u64, u64)>,
    pub(crate) unscrolled: IdSet<u64>,
    pub(crate) fractions: Fractions,
    pub(crate) inherited_clips: IdMap<u64, Inherited>,
    pub(crate) containing_blocks: IdMap<u64, Option<ContainingBlock>>,
}

/// Integer border box in absolute cell coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct NodeBox {
    pub(crate) x: i64,
    pub(crate) y: i64,
    pub(crate) width: i64,
    pub(crate) height: i64,
}

#[derive(Clone, Copy)]
pub(crate) struct NodeGeometry {
    pub(crate) rect: LayoutRect,
    pub(crate) content_rect: LayoutRect,
    pub(crate) clipped_rect: Option<LayoutRect>,
    pub(crate) content: NodeBox,
}

/// What an absolute child is placed in: the box of the nearest positioned ancestor (or the root's
/// content) and the clip that applies there.
pub(crate) type ContainingBlock = (NodeBox, Option<LayoutRect>);

#[derive(Clone, Copy)]
pub(crate) struct NodePlacement {
    pub(crate) owner_id: Option<u64>,
    pub(crate) inherited_clip: Option<LayoutRect>,
    pub(crate) containing_block: Option<ContainingBlock>,
}

/// Extent of everything a container's children occupy, relative to its content origin.
#[derive(Clone, Copy)]
pub(crate) struct ScrollBounds {
    pub(crate) min_x: i64,
    pub(crate) max_x: i64,
    pub(crate) min_y: i64,
    pub(crate) max_y: i64,
}

#[derive(Clone, Copy)]
pub(crate) struct ScrollGeometry {
    pub(crate) viewport: LayoutSize,
    pub(crate) extent: LayoutSize,
    pub(crate) offset: LayoutScroll,
    pub(crate) leading_x: i64,
    pub(crate) leading_y: i64,
}
