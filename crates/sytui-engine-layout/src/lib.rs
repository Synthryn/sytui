//! Layout model and solver, container queries, responsive variants, focus and scroll feel.
#![deny(missing_docs)]

mod container_query;
mod focus;
mod interaction_rect;
mod layout;
mod responsive_variant;
mod scroll_feel;

use sytui_engine_core::{EngineError, EngineResult};
use sytui_engine_text::{
    MAX_LINE_COLUMNS, UnicodeProfile, default_unicode_profile, hard_bound, segment_utf8, wrap_text,
};

pub use container_query::{
    ContainerIdentity, ContainerQuery, ContainerQueryAxis, ContainerQueryContainer,
    ContainerQueryDependency, ContainerQueryDependencyKind, ContainerQueryDiagnostic,
    ContainerQueryError, ContainerQueryErrorKind, ContainerQueryEvaluation, ContainerQueryLimits,
    ContainerQueryMeasurement, ContainerQueryPredicate, ContainerQueryResult,
    ContainerQueryRuntime, ContainerQueryState, ContainerQueryTarget,
    MAX_CONTAINER_QUERY_CONTAINERS, MAX_CONTAINER_QUERY_NAME_BYTES, MAX_CONTAINER_QUERY_PASSES,
    MAX_CONTAINER_QUERY_PREDICATES, MAX_CONTAINER_QUERY_QUERIES,
};
pub use focus::{
    FocusCandidate, FocusDirection, FocusGeometry, FocusGeometryError, FocusGeometryErrorKind,
    FocusQuery, FocusScrollAdjustment, FocusScrollDelta, FocusTarget, MAX_FOCUS_DEPTH,
    MAX_FOCUS_TARGETS,
};
pub use interaction_rect::{InteractionRect, MAX_HIT_REGIONS};
pub use layout::{
    IntrinsicMeasurementCache, IntrinsicMeasurementLimits, IntrinsicMeasurementStats,
    LayoutAdapter, LayoutAlign, LayoutAspectRatio, LayoutAutoMargin, LayoutAxis, LayoutCache,
    LayoutCondition, LayoutDisplay, LayoutError, LayoutErrorKind, LayoutGrid, LayoutGridArea,
    LayoutGridBound, LayoutGridFlow, LayoutGridLine, LayoutGridTrack, LayoutInset, LayoutInsets,
    LayoutJustify, LayoutLength, LayoutLimits, LayoutMargin, LayoutNode, LayoutOverflow,
    LayoutOverflowWrap, LayoutOverlay, LayoutOverlayGeometry, LayoutPercentBounds, LayoutPlacement,
    LayoutPlacements, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest,
    LayoutResult, LayoutScroll, LayoutScrollAxes, LayoutScrollIntent, LayoutSize, LayoutText,
    LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutViewport,
    LayoutVisibleChildAnchor, LayoutWhiteSpace, LayoutWordBreak, LayoutWorkStats, LineMeasure,
    MAX_INTRINSIC_DEPTH, MAX_INTRINSIC_ENTRIES, MAX_INTRINSIC_VISITS, MAX_INTRINSIC_WEIGHT,
    MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES, PERCENT_BASIS_POINTS_PER_HUNDRED,
    PixelDimensions, TextMeasure,
};
pub use responsive_variant::{
    ContainerVariant, MAX_RESPONSIVE_VARIANT_NAME_BYTES, MAX_RESPONSIVE_VARIANTS, ResponsiveRange,
    ResponsiveVariant, ResponsiveVariantContext, ResponsiveVariantError,
    ResponsiveVariantErrorKind, ResponsiveVariantEvaluation, ResponsiveVariantProgram,
    compile_responsive_variants,
};
pub use scroll_feel::{
    DEFAULT_NOTCH_ROWS, GLIDE_FRAME_MICROS, MAX_SCROLL_COMMANDS, MIN_GLIDE_ROWS, NOTCH_GAP_MICROS,
    ScrollCommand, ScrollFeel, ScrollFeelConfig, ScrollIntent, ScrollRevealMove, ScrollRowRequest,
    ease_out_cubic, glide_duration_micros,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use focus::{
    GeometryFailure, GeometryLookup, geometry_eligible, validate_owners, validate_placement,
    validate_target,
};
pub use layout::{
    LayoutInline, MAX_LAYOUT_GRID_TRACKS, MAX_LAYOUT_NODE_CAPACITY, MAX_LAYOUT_TOTAL_NODES,
    MappingBase, paint_text, single_line_advance,
};
