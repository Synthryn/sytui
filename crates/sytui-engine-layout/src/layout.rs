//! Bounded layout adapter used by the retained engine.
//!
//! The adapter keeps the input and output model SyTUI-native: retained nodes
//! carry whole-cell lengths, the CSS solver sits behind [`LayoutAdapter`] as a
//! mirrored tree that is updated incrementally, and results leave as integer
//! cell rectangles. Opaque runtime handles never cross this boundary, injected
//! limits are enforced before the runtime sees a request, and retained-style
//! lowering stays in a separate module.

mod adapter;
mod context;
mod flow;
mod geometry;
mod helpers;
mod limits;
mod measurement;
mod model;
mod overlay;
mod overlay_model;
mod paths;
mod pixel_dimensions;
mod placements;
mod reuse;
mod solver;
mod style;
mod text_flow;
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
    LayoutLength, LayoutNode, LayoutOverflow, LayoutPlacement, LayoutPosition,
    LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutResult, LayoutScroll, LayoutScrollAxes,
    LayoutScrollIntent, LayoutSize, LayoutViewport, LayoutVisibleChildAnchor, MAX_LAYOUT_DEPTH,
    MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
pub use overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
pub use pixel_dimensions::PixelDimensions;
pub use placements::LayoutPlacements;
pub use style::MAX_LAYOUT_GRID_TRACKS;
pub use style::{
    LayoutAspectRatio, LayoutAutoMargin, LayoutDisplay, LayoutGrid, LayoutGridArea,
    LayoutGridBound, LayoutGridFlow, LayoutGridLine, LayoutGridTrack, LayoutInline, LayoutMargin,
    LayoutOverflowWrap, LayoutPercentBounds, LayoutText, LayoutTextPolicy, LayoutTextTransform,
    LayoutTextWrap, LayoutWhiteSpace, LayoutWordBreak, LineMeasure, TextMeasure,
};
pub use text_flow::{paint_text, single_line_advance};
pub use work::MappingBase;
pub use work::{LayoutCache, LayoutWorkStats};

pub use model::MAX_LAYOUT_NODE_CAPACITY;
pub use model::MAX_LAYOUT_TOTAL_NODES;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod stack_tests;
