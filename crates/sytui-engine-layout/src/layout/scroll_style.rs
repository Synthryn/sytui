//! The styles that say how a box scrolls and how it is scrolled to.

use super::model::LayoutScrollAxes;

/// Cells on each side of a box that show with it when it is scrolled to (`scroll-margin`).
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutScrollMargin {
    /// Rows above.
    pub top: i16,
    /// Columns to the right.
    pub right: i16,
    /// Rows below.
    pub bottom: i16,
    /// Columns to the left.
    pub left: i16,
}

/// Cells at each edge of a scroll container that nothing is aligned into (`scroll-padding`).
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutScrollPadding {
    /// Rows at the top.
    pub top: u16,
    /// Columns at the right.
    pub right: u16,
    /// Rows at the bottom.
    pub bottom: u16,
    /// Columns at the left.
    pub left: u16,
}

/// Where a box comes to rest in the scroll container that snaps to it.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum LayoutSnapAlign {
    /// Start edges meet.
    Start,
    /// Centres meet.
    Center,
    /// End edges meet.
    End,
}

/// The scroll snapping of a container and of a box in one (`scroll-snap-type`,
/// `scroll-snap-align`).
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutScrollSnap {
    /// Axes on which this container comes to rest at the boxes in it.
    pub axes: LayoutScrollAxes,
    /// Whether it always does, however far the nearest box is.
    pub mandatory: bool,
    /// Where this box rests across columns.
    pub inline: Option<LayoutSnapAlign>,
    /// Where this box rests across rows.
    pub block: Option<LayoutSnapAlign>,
}

/// How a box scrolls and how it is scrolled to, beyond its `overflow`.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutScrollStyle {
    /// `scroll-margin`.
    pub margin: LayoutScrollMargin,
    /// `scroll-padding`.
    pub padding: LayoutScrollPadding,
    /// Axes whose scrolling is not handed to a container around this one
    /// (`overscroll-behavior: contain` and `none`).
    pub contain: LayoutScrollAxes,
    /// `overflow-anchor: none`.
    pub unanchored: bool,
    /// Scroll snapping.
    pub snap: LayoutScrollSnap,
}
