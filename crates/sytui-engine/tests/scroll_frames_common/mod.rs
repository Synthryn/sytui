//! Random pages and their positions worked out a second way.
//!
//! [`page`] makes a page from a seed and changes it step by step. [`expected`] works out where
//! everything on it belongs from a layout in which nothing is scrolled: it moves each box by the
//! offsets of the scroll boxes around it, one by one, and narrows its clip by each of them.
//! [`seen`] reads what the product reports, and is the only part that knows how it stores it.

mod area;
pub(crate) mod cells;
pub(crate) mod expected;
pub(crate) mod overlays;
pub(crate) mod page;
pub(crate) mod random;
pub(crate) mod seen;
pub(crate) mod tree;
