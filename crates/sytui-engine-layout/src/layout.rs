mod adapter;
mod context;
mod flow;
mod geometry;
mod helpers;
mod inline;
mod limits;
mod measurement;
mod model;
mod overlay;
mod overlay_model;
mod overlay_placement;
mod parts;
mod paths;
mod pixel_dimensions;
mod placements;
mod reuse;
mod scroll_style;
mod scrolling;
mod solver;
mod style;
mod text_flow;
mod types;
mod units;
mod used;
mod work;

pub use adapter::LayoutAdapter;
pub(crate) use helpers::intersect;
pub use inline::{
    InlineFragment, LayoutInlineFlow, LayoutTextAlign, holds_right_to_left, mirrored_mark,
    right_to_left_parts, turned_row,
};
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
pub use overlay_placement::{
    LayoutOverlayAlign, LayoutOverlayInset, LayoutOverlayRule, LayoutOverlaySide,
};
pub use pixel_dimensions::PixelDimensions;
pub(crate) use placements::Region;
pub use placements::{
    LayoutPlacements, LayoutTransform, LocalClip, LocalFrame, LocalPlacement, MovedClip, MovedClips,
};
pub use scroll_style::{
    LayoutScrollMargin, LayoutScrollPadding, LayoutScrollSnap, LayoutScrollStyle, LayoutSnapAlign,
};
pub use scrolling::LayoutScrollAsk;
pub use style::MAX_LAYOUT_GRID_TRACKS;
pub use style::{
    LayoutAspectRatio, LayoutAutoMargin, LayoutCalc, LayoutCalcLength, LayoutCalcProperty,
    LayoutContentSize, LayoutContentSizes, LayoutDisplay, LayoutGrid, LayoutGridArea,
    LayoutGridAreas, LayoutGridBound, LayoutGridFlow, LayoutGridLine, LayoutGridNamedArea,
    LayoutGridRepeat, LayoutGridTemplate, LayoutGridTrack, LayoutMargin, LayoutOverflowWrap,
    LayoutPercentBounds, LayoutText, LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap,
    LayoutWhiteSpace, LayoutWordBreak, LineMeasure, TextMeasure,
};
pub use text_flow::paint_text;
pub use units::LayoutUnits;
pub use used::{LayoutUsedBox, LayoutUsedLength};
pub use work::MappingBase;
pub use work::{LayoutCache, LayoutShift, LayoutWorkStats};

pub use model::MAX_LAYOUT_TOTAL_NODES;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod page_tests;

#[cfg(test)]
mod stack_tests;

#[cfg(test)]
mod scroll_tests;
