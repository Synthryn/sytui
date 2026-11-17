//! Paint IR, custom paint and surfaces, raster promotion, cell-lowering geometry and icons.

mod cell_lowering;
mod custom_paint;
mod custom_surface;
pub mod icons;
mod paint;
mod raster_promotion;
mod rgba_limits;

use sytui_engine_core::{RichStyleMeasure, vector_bytes};
use sytui_engine_css::style_css;
use sytui_engine_layout::{
    MAX_LAYOUT_DEPTH, MAX_LAYOUT_DIMENSION, MAX_LAYOUT_NODES, MAX_LAYOUT_TOTAL_NODES,
};
use sytui_engine_text::{
    DecodedImage, MAX_UNICODE_CLUSTERS, MAX_UNICODE_INPUT_BYTES, TextSelection, UnicodeCluster,
    UnicodeClusterKind, UnicodeProfile, try_segment_utf8, unicode_profile,
};

pub use custom_paint::{
    CURRENT_CUSTOM_PAINT_REVISION, CUSTOM_PAINT_CONTRACT_ID, CustomPaintAuthority,
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintError, CustomPaintErrorKind,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintId, CustomPaintNode,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration,
    CustomPaintRegistry, CustomPaintSemanticRole, CustomPaintSemantics, CustomPaintUsage,
    MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES, MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES,
    MAX_CUSTOM_PAINT_LIST_TEXT_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_REGISTRATIONS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES,
};
pub use custom_surface::{
    CustomSurfaceCellInput, CustomSurfaceCellOutput, CustomSurfaceError, CustomSurfaceErrorKind,
    CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect, CustomSurfaceRenderInput,
    CustomSurfaceRenderOutput, CustomSurfaceRunInput, CustomSurfaceRunOutput, CustomSurfaceSpan,
    CustomSurfaceStyle, MAX_CUSTOM_SURFACE_CELLS, MAX_CUSTOM_SURFACE_DIMENSION,
    MAX_CUSTOM_SURFACE_METADATA_BYTES, MAX_CUSTOM_SURFACE_OUTPUT_SPANS, MAX_CUSTOM_SURFACE_RUNS,
    MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES, MAX_CUSTOM_SURFACE_TEXT_BYTES,
    MAX_CUSTOM_SURFACE_TEXT_UNITS, render_custom_surface,
};
pub use paint::{
    BorderEdge, BorderLineStyle, CellSurface, Clip, ClipChain, ClipChainNode, ClipCoordinateSpace,
    ClipId, ClipShape, ClipSpace, CornerRadii, Gradient, GradientShape, GradientStop, Image,
    MAX_GRADIENT_POSITION, MAX_PAINT_CLIP_DEPTH, MAX_PAINT_CLIPS, MAX_PAINT_CONTEXTS,
    MAX_PAINT_DEBUG_BYTES, MAX_PAINT_DEPTH, MAX_PAINT_DIMENSION, MAX_PAINT_GRADIENT_STOPS,
    MAX_PAINT_NODES, MAX_PAINT_PROMOTION_REASONS, MAX_PAINT_RESOURCES, MAX_PAINT_TEXT_BYTES,
    MAX_PAINT_TEXT_LIST_BYTES, MAX_PAINT_TEXT_LIST_RANGES, MAX_PAINT_TEXT_METADATA_BYTES,
    MAX_PAINT_TEXT_RANGES, MAX_PAINT_TRANSFORM_COMPONENT, MAX_PATH_COMMANDS, MAX_PATH_COORDINATE,
    NativeTextAnchor, NativeTextMetadata, NativeTextPolicy, NativeTextPreference, NativeTextSource,
    NativeTextSourceRange, Opacity, OpacityGroup, PAINT_TRANSFORM_IDENTITY, PATH_UNITS, PaintClip,
    PaintClipChain, PaintClipChainBuilder, PaintClipChainNode, PaintClipEntry, PaintClipId,
    PaintClipKind, PaintClipNode, PaintClipShape, PaintClipSpace, PaintColor, PaintContext,
    PaintContextEntry, PaintContextId, PaintContextItem, PaintCoordinateSpace, PaintError,
    PaintErrorKind, PaintEventIter, PaintIR, PaintIr, PaintLimits, PaintList, PaintNode,
    PaintNodeIter, PaintNodeKind, PaintOrder, PaintOrderEntry, PaintOrderError,
    PaintOrderErrorKind, PaintOrderKey, PaintPoint, PaintPromotionMetadata, PaintPromotionReason,
    PaintRect, PaintResourceId, PaintResourceKind, PaintResourceRef, PaintResourceTable,
    PaintShadow, PaintStack, PaintStacking, PaintStackingContext, PaintStackingContextKind,
    PaintStackingScope, PaintTextRange, PaintTransform, PaintTraversalEvent, PaletteColor, Path,
    PathCap, PathCommand, PathFill, PathFillRule, PathJoin, PathStroke, PromotionMetadata,
    PromotionReason, RasterPromotionMetadata, RasterPromotionReason, Rect, ResourceRef,
    RoundedRect, SemanticTextMetadata, Shadow, SourceRange, StackingContextKind, StackingMetadata,
    StackingScope, TextPromotionMetadata, TextPromotionReason, TextRenderingPolicy, TextSource,
    TextSourceRange, Transform, canvas_path,
};
pub use raster_promotion::{
    MAX_RASTER_PROMOTION_BYTES, MAX_RASTER_PROMOTION_COMPARISONS, MAX_RASTER_PROMOTION_CONTEXTS,
    MAX_RASTER_PROMOTION_PIXELS, MAX_RASTER_PROMOTION_REASONS, MAX_RASTER_PROMOTION_TEXT,
    MAX_RASTER_PROMOTION_TEXT_BYTES, MAX_RASTER_PROMOTION_WORK, PromotionPlan, PromotionPlanner,
    PromotionProfile, RasterPromotionCapability, RasterPromotionContext, RasterPromotionError,
    RasterPromotionErrorKind, RasterPromotionFallback, RasterPromotionFallbackReason,
    RasterPromotionLimits, RasterPromotionModalMarker, RasterPromotionPlan, RasterPromotionPlanner,
    RasterPromotionProfile, RasterPromotionSearchMatch, RasterPromotionSelection,
    RasterPromotionSupport, RasterPromotionText, plan_raster_promotions,
    plan_raster_promotions_with_modal_marker, plan_raster_promotions_with_profile,
};
pub use rgba_limits::{
    MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES, MAX_RGBA_SURFACE_PIXELS,
    RGBA_BYTES_PER_PIXEL,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use icons::{is_known, names, path};
pub use paint::style_color;
pub use paint::{arcs_clear_of, corner_squares};
