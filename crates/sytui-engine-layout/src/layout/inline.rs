//! Inline formatting: the text and inline elements of one block flow as one run of words.
//!
//! A block container keeps no runtime box per inline child. Each run of consecutive inline-level
//! children is one [`InlineContent`]: its text is collapsed and broken as one paragraph, and every
//! child gets a rectangle per line it is on ([`InlineFragment`]). An inline-block, flex or grid
//! box, or a picture, is solved on its own and takes part as one unbreakable piece.

use std::sync::Arc;

use super::model::{LayoutNode, LayoutSize};
use super::style::{LayoutDisplay, LayoutTextPolicy};

mod content;
mod fragments;
mod lines;
mod placing;
#[cfg(test)]
mod share_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod update_tests;
mod visual;
#[cfg(test)]
mod visual_tests;

pub(crate) use content::{Atom, InlineContent};
pub(crate) use fragments::InlinePlaced;
pub(crate) use placing::{LineFrame, LinePlans};
pub use visual::{holds_right_to_left, mirrored_mark, right_to_left_parts, turned_row};

/// The side of the block each line of inline content is at, whatever the direction of the block.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum LayoutTextAlign {
    /// Lines begin at the left edge.
    #[default]
    Start,
    /// Lines are centred.
    Center,
    /// Lines end at the right edge.
    End,
}

/// How a block container lays out the lines of its inline content.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct LayoutInlineFlow {
    /// The block's own flow policy: `truncate`, `line-clamp` and `text-wrap` act on its lines, and
    /// its `white-space` decides between two children.
    pub policy: LayoutTextPolicy,
    /// `text-align`.
    pub align: LayoutTextAlign,
    /// Whether a cut line ends in `...` instead of an ellipsis.
    pub ascii: bool,
}

/// A part of an inline box or text leaf that is on one line, relative to the node's rectangle,
/// which spans all of its parts.
///
/// Parts follow the text. A right-to-left line has several parts of a node where other text is
/// between them, or where words of both directions meet in it.
///
/// A block that ends a line of boxes with an ellipsis has one part,
/// which is the ellipsis.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct InlineFragment {
    /// Columns from the left edge of the node's rectangle.
    pub x: u32,
    /// Rows from the top edge of the node's rectangle.
    pub y: u32,
    /// Columns covered, with the node's own padding and border on its first and last part.
    pub width: u32,
    /// Rows covered.
    pub height: u32,
    /// Columns from the left edge of this part to its text.
    pub inset: u32,
    /// Where the text starts right of that column, in 64ths of a cell (negative: before it).
    pub lead: i32,
    /// How far right of its left and right column edge the part begins and ends, in 64ths of a cell
    /// (negative: left of it): text measured in pixels ends inside a cell.
    pub edges: (i32, i32),
    /// The text a leaf shows on this line, with tabs drawn in cells as the blanks they stand for;
    /// empty for a box.
    pub text: Arc<str>,
    /// Whether that text runs against the direction of its element: a left-to-right phrase in a
    /// right-to-left one, or the reverse.
    pub turned: bool,
}

/// How a child takes part in its block container.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Level {
    /// A box of its own on its own rows.
    Block,
    /// Not in flow: absent, positioned against another box, or a display fallback.
    OutOfFlow,
    /// Text that breaks between its words.
    Text,
    /// An inline element, which breaks where its content does.
    Span,
    /// One unbreakable box on a line.
    Atomic,
}

impl Level {
    pub(crate) const fn is_inline(self) -> bool {
        matches!(self, Self::Text | Self::Span | Self::Atomic)
    }
}

/// How `child` takes part in a block container.
///
/// Text that cuts itself (`truncate`, `line-clamp`) is a block: only a block has a width to cut at.
/// An inline box with a border above or below its text is atomic, because a row of cells cannot
/// hold the border and the line next to it. An inline box around a block is a block itself.
pub(crate) fn level(child: &LayoutNode) -> Level {
    if !child.is_in_flow() {
        return Level::OutOfFlow;
    }
    if child.display != LayoutDisplay::Inline {
        return if child.shrink_to_fit { Level::Atomic } else { Level::Block };
    }
    let framed = child.border.top > 0 || child.border.bottom > 0;
    if let Some(text) = child.text.as_ref().filter(|_| child.children.is_empty()) {
        return match text.policy {
            // Text of the block itself takes these from it, and the block cuts its lines.
            policy if policy.cuts() && !policy.inline => Level::Block,
            _ if framed => Level::Atomic,
            _ => Level::Text,
        };
    }
    if framed
        || (child.children.is_empty()
            && child.intrinsic.is_some_and(|size| size != LayoutSize::default()))
    {
        return Level::Atomic;
    }
    let mut inside = Level::Span;
    for child in &child.children {
        match level(child) {
            Level::Block => return Level::Block,
            // What is placed against a box needs one that is whole.
            Level::OutOfFlow if child.display != LayoutDisplay::None => inside = Level::Atomic,
            _ => {}
        }
    }
    inside
}

/// The children of a block container as they stack: single boxes, and groups of inline-level
/// children that share lines.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Segment {
    Child(usize),
    Group(Vec<usize>),
}

/// The segments of `node`, or `None` when each child is a box of its own: `node` is no block
/// container, or no child needs lines shared with another. Text alone in a block that adds
/// nothing to it is such a child, which wraps in the block's width by itself; not in a
/// right-to-left block, whose lines order their words.
pub(crate) fn segments(node: &LayoutNode) -> Option<Vec<Segment>> {
    // The children of an inline box are part of its block container's lines; one that ended up a
    // block or atomic box itself lays them out like a block.
    if !matches!(node.display, LayoutDisplay::Block | LayoutDisplay::Inline)
        || !node.children.iter().any(|child| level(child).is_inline())
    {
        return None;
    }
    let mut segments = Vec::new();
    let mut group = Vec::new();
    let mut shared = false;
    let mut close = |group: &mut Vec<usize>, segments: &mut Vec<Segment>| {
        let lone = match group.as_slice() {
            [] => return,
            [only] => (!node.rtl && is_lone_text(&node.children[*only])).then_some(*only),
            _ => None,
        };
        shared |= lone.is_none();
        let group = std::mem::take(group);
        segments.push(lone.map_or(Segment::Group(group), Segment::Child));
    };
    for (index, child) in node.children.iter().enumerate() {
        match level(child) {
            Level::Block => {
                close(&mut group, &mut segments);
                segments.push(Segment::Child(index));
            }
            Level::OutOfFlow => segments.push(Segment::Child(index)),
            Level::Text | Level::Span | Level::Atomic => group.push(index),
        }
    }
    close(&mut group, &mut segments);
    shared.then_some(segments)
}

fn is_lone_text(child: &LayoutNode) -> bool {
    level(child) == Level::Text && child.text.as_ref().is_some_and(|text| text.policy.inline)
}
