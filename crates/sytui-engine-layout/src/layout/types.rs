use std::ops::Range;
use std::sync::Arc;

use super::helpers::IdMap;
use super::model::{LayoutRect, LayoutScroll, LayoutSize, LayoutViewport};
use super::parts::NodeParts;
use super::placements::Fragments;
use super::placements::clip::Clip;
use super::placements::frames::Frames;
use super::placements::items::Items;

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

/// What of an exact box its cells do not tell: the bits of its width and height, and how far
/// its left and top edge are past a whole number of cells.
pub(crate) type Fraction = ([u32; 2], [i64; 2]);

/// The [`Fraction`] of each node that has one.
pub(crate) type Fractions = Arc<NodeParts<Fraction>>;

pub(crate) struct SolveOutput {
    pub(crate) items: Items,
    pub(crate) frames: Frames,
    pub(crate) fragments: Fragments,
    /// In units.
    pub(crate) viewport: LayoutViewport,
    pub(crate) apart: Apart,
    pub(crate) work: SolveWork,
    /// Of every node, or in a skipping solve of those that changed.
    pub(crate) fingerprints: IdMap<(u64, u64), u64>,
    pub(crate) counts: IdMap<(u64, u64), usize>,
    pub(crate) fractions: Fractions,
}

/// Integer border box in the coordinates of the frame it is in.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct NodeBox {
    pub(crate) x: i64,
    pub(crate) y: i64,
    pub(crate) width: i64,
    pub(crate) height: i64,
}

impl NodeBox {
    pub(crate) const fn moved(self, by: (i64, i64)) -> Self {
        Self { x: self.x + by.0, y: self.y + by.1, ..self }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct NodeGeometry {
    pub(crate) rect: LayoutRect,
    pub(crate) content_rect: LayoutRect,
    pub(crate) content: NodeBox,
}

/// What an absolute child is placed in: the content box of the nearest positioned ancestor, or of
/// the root.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct ContainingBlock {
    /// Position of that ancestor.
    pub(crate) owner: u32,
    pub(crate) frame: u32,
    pub(crate) content: NodeBox,
    /// The clip that applies there.
    pub(crate) clip: Clip,
}

#[derive(Clone, Copy)]
pub(crate) struct NodePlacement {
    pub(crate) owner_id: Option<u64>,
    pub(crate) frame: u32,
    pub(crate) clip: Clip,
    /// None for what is laid out in the viewport, whatever it is in.
    pub(crate) block: Option<ContainingBlock>,
}

/// The inside of a box, for the children in it.
#[derive(Clone, Copy)]
pub(crate) struct Room {
    pub(crate) frame: u32,
    pub(crate) clip: Clip,
    /// The border box.
    pub(crate) node_box: NodeBox,
    pub(crate) content: NodeBox,
}

/// The boxes that do not simply move with what they are in, by ascending position: what has to be
/// looked at before the boxes around them are copied to another place.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct Apart {
    pub(crate) absolute: Vec<Absolute>,
    pub(crate) rooted: Vec<Rooted>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Absolute {
    pub(crate) index: u32,
    pub(crate) block: ContainingBlock,
}

/// A box laid out in the viewport.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Rooted {
    pub(crate) index: u32,
    pub(crate) stands: Stands,
    /// Whether what it is or where depends on how far the boxes around it are scrolled, as it does
    /// for a place in the flow of a box that sticks.
    pub(crate) follows_scroll: bool,
}

/// What says where a box laid out in the viewport stands.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Stands {
    /// The runtime tree.
    Solved,
    /// The flow it is out of, along an axis it has no insets on.
    InFlow,
    /// Nothing: no line has a place for it.
    Nowhere,
}

impl Apart {
    /// The absolute boxes at `range`.
    pub(crate) fn absolute_in(&self, range: &Range<u32>) -> &[Absolute] {
        let at = |index: u32| self.absolute.partition_point(|held| held.index < index);
        &self.absolute[at(range.start)..at(range.end)]
    }

    pub(crate) fn rooted_in(&self, range: &Range<u32>) -> &[Rooted] {
        let at = |index: u32| self.rooted.partition_point(|held| held.index < index);
        &self.rooted[at(range.start)..at(range.end)]
    }

    /// Notes what is laid out in the viewport, which comes after it was placed with what is in it.
    pub(crate) fn note_rooted(&mut self, rooted: Rooted) {
        match self.rooted.binary_search_by_key(&rooted.index, |held| held.index) {
            Ok(at) => self.rooted[at] = rooted,
            Err(at) => self.rooted.insert(at, rooted),
        }
    }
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
