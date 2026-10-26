//! Exact, bounded layout adapter used by the retained engine.
//!
//! The foundational dependency review rejected a general-purpose layout
//! runtime for this boundary. Such runtimes commonly use floating-point
//! values, allocate according to an implicit global tree, and expose their
//! own node handles. Those properties do not satisfy SyTUI's injected limits,
//! deterministic cell rounding, or opaque runtime handles.
//!
//! This module is the deliberately small owned adapter selected in its place.
//! It keeps the input and output model SyTUI-native, performs the contract
//! with checked rational arithmetic, and keeps retained-style lowering in a
//! separate module.

mod adapter;
mod context;
mod flow;
mod geometry;
mod helpers;
mod intrinsic;
mod limits;
mod measurement;
mod model;
mod overlay;
mod paths;
mod rat;
mod reuse;
mod tracks;
mod types;
mod work;

pub use adapter::LayoutAdapter;
pub use limits::{
    IntrinsicMeasurementLimits, IntrinsicMeasurementStats, LayoutError, LayoutErrorKind,
    LayoutLimits, MAX_INTRINSIC_DEPTH, MAX_INTRINSIC_ENTRIES, MAX_INTRINSIC_VISITS,
    MAX_INTRINSIC_WEIGHT,
};
pub use measurement::IntrinsicMeasurementCache;
pub use model::{
    LayoutAlign, LayoutAxis, LayoutCondition, LayoutInset, LayoutInsets, LayoutJustify,
    LayoutLength, LayoutNode, LayoutOverflow, LayoutOverlay, LayoutOverlayGeometry,
    LayoutPlacement, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutResult,
    LayoutScroll, LayoutScrollAxes, LayoutScrollIntent, LayoutSize, LayoutViewport,
    LayoutVisibleChildAnchor, MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES,
    PERCENT_BASIS_POINTS_PER_HUNDRED,
};
pub use work::{LayoutCache, LayoutWorkStats};

pub(crate) use model::{MAX_LAYOUT_NODE_CAPACITY, MAX_LAYOUT_TOTAL_NODES};

#[cfg(test)]
mod tests;
