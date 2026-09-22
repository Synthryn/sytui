//! Bounded lowering of paint stacking metadata to Kitty placement order.
//!
//! Kitty exposes one signed `z` value for an image placement.  It can order
//! complete image placements, but it cannot reproduce a native-text node that
//! is interleaved by graphics in the same footprint.  This module keeps the
//! source order from the paint analysis, emits signed z values, and reports
//! those text nodes for raster promotion instead of reordering them silently.
//! Profile-aware lowering additionally preserves the distinction between
//! default, intentional transparency, and authored cell backgrounds.
use std::{
    cmp::Ordering,
    collections::{BTreeSet, HashSet},
    fmt,
};

include!("stacking_model.rs");
include!("stacking_lowering.rs");

#[cfg(test)]
#[path = "stacking_model/tests.rs"]
mod tests;
