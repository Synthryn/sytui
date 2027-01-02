//! Layout model and solver, responsive ranges, focus and scroll feel.
#![deny(missing_docs)]

mod focus;
mod interaction_rect;
mod layout;
mod responsive_variant;
mod scroll_feel;

use sytui_engine_core::{EngineError, EngineResult};
use sytui_engine_text::{
    MAX_LINE_COLUMNS, UnicodeCluster, UnicodeClusterKind, break_segments, default_unicode_profile,
    is_line_break, segment_utf8, wrap_text,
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
    LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutCondition, LayoutContentSize,
    LayoutContentSizes, LayoutDisplay, LayoutError, LayoutErrorKind, LayoutGrid, LayoutGridArea,
    LayoutGridAreas, LayoutGridBound, LayoutGridFlow, LayoutGridLine, LayoutGridNamedArea,
    LayoutGridRepeat, LayoutGridTemplate, LayoutGridTrack, LayoutInset, LayoutInsets,
    LayoutJustify, LayoutLength, LayoutLimits, LayoutMargin, LayoutNode, LayoutOverflow,
    LayoutOverflowWrap, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayGeometry,
    LayoutOverlayInset, LayoutOverlayRule, LayoutOverlaySide, LayoutPercentBounds, LayoutPlacement,
    LayoutPlacements, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest,
    LayoutResult, LayoutScroll, LayoutScrollAsk, LayoutScrollAxes, LayoutScrollIntent, LayoutSize,
    LayoutText, LayoutTextPolicy, LayoutTextTransform, LayoutTextWrap, LayoutUsedBox,
    LayoutUsedLength, LayoutViewport, LayoutVisibleChildAnchor, LayoutWhiteSpace, LayoutWordBreak,
    LayoutWorkStats, LineMeasure, LocalClip, LocalFrame, LocalPlacement, MAX_INTRINSIC_DEPTH,
    MAX_INTRINSIC_ENTRIES, MAX_INTRINSIC_VISITS, MAX_INTRINSIC_WEIGHT, MAX_LAYOUT_DEPTH,
    MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES, PERCENT_BASIS_POINTS_PER_HUNDRED, PixelDimensions,
    TextMeasure,
};
pub use responsive_variant::{MAX_RESPONSIVE_VARIANT_NAME_BYTES, ResponsiveRange};
pub use scroll_feel::{
    DEFAULT_NOTCH_ROWS, GLIDE_FRAME_MICROS, MAX_SCROLL_COMMANDS, MIN_GLIDE_ROWS, NOTCH_GAP_MICROS,
    ScrollAxis, ScrollCommand, ScrollFeel, ScrollFeelConfig, ScrollIntent, ScrollOffsetRequest,
    ScrollRevealMove, ease_out_cubic, glide_duration_micros,
};

pub use layout::{
    DrawnBox, DrawnRegion, InlineFragment, LayoutInlineFlow, LayoutScrollMargin,
    LayoutScrollPadding, LayoutScrollSnap, LayoutScrollStyle, LayoutShift, LayoutSnapAlign,
    LayoutTextAlign, LayoutTransform, LayoutUnits, MAX_LAYOUT_GRID_TRACKS, MAX_LAYOUT_TOTAL_NODES,
    MappingBase, MovedClip, MovedClips, holds_right_to_left, mirrored_mark, paint_text,
    right_to_left_parts, turned_row,
};
