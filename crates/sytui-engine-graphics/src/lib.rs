//! RGBA surfaces, pixel geometry, cross-plane clip, graphics budget and frame plan.

mod cross_plane_clip;
mod graphics_budget;
mod graphics_frame;
mod pixel_geometry;
mod rgba_surface;

#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_core::*;
use sytui_engine_core::{EngineError, EngineResult};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_layout::*;
use sytui_engine_layout::{
    InteractionRect, LayoutPlacement, LayoutRect, LayoutResult, LayoutScroll, LayoutSize,
    LayoutViewport, MAX_LAYOUT_TOTAL_NODES, PixelDimensions,
};
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_paint::*;
use sytui_engine_paint::{
    CornerRadii, CustomPaintFallback, MAX_PAINT_CLIP_DEPTH, MAX_PAINT_CLIPS, MAX_PAINT_NODES,
    MAX_PAINT_RESOURCES, MAX_RGBA_SURFACE_DIMENSION, MAX_RGBA_SURFACE_MEMORY_BYTES,
    MAX_RGBA_SURFACE_PIXELS, PaintClip, PaintClipChain, PaintClipShape, PaintError, PaintErrorKind,
    PaintIR, PaintNode, PaintPoint, PaintRect, PaintResourceKind, PaintResourceRef, PaintTransform,
    PaintTraversalEvent, RGBA_BYTES_PER_PIXEL, RasterPromotionError, RasterPromotionErrorKind,
    RasterPromotionPlan, RasterPromotionProfile,
};
use sytui_engine_text::CellSpan;
#[cfg(test)]
#[expect(
    clippy::wildcard_imports,
    reason = "unit tests address the sibling engine surface through crate::"
)]
use sytui_engine_text::*;

pub use cross_plane_clip::{
    CrossPlaneClipChain, CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask,
    CrossPlaneClipResult, CrossPlaneClipVisibility, CrossPlaneDamage, CrossPlaneDamageKind,
    CrossPlaneDamagePlan, CrossPlaneDamagePlanner, CrossPlaneLogicalVisibility,
    CrossPlaneVisibility, CrossPlaneVisibilityBinding, MAX_CROSS_PLANE_CLIPS,
    MAX_CROSS_PLANE_DAMAGE_NODES, MAX_CROSS_PLANE_DAMAGE_REGIONS, MAX_CROSS_PLANE_MASK_BYTES,
    MAX_CROSS_PLANE_MASK_DEPTH, MAX_CROSS_PLANE_MASK_PIXELS, MAX_CROSS_PLANE_MASK_WORK_PIXELS,
    ResolvedCrossPlaneClip, RoundedClipMask, RoundedClipVisibility, cross_plane_damage,
    damage_bounds, damage_regions, plan_cross_plane_damage, resolve_clip_chain,
    resolve_clip_chain_with_mask, resolve_cross_plane_clip, resolve_cross_plane_clip_with_mask,
};
pub use graphics_budget::{
    GraphicsBudget, GraphicsBudgetArithmetic, GraphicsBudgetError, GraphicsBudgetErrorKind,
    GraphicsBudgetLimit, GraphicsFrameLimits, MAX_GRAPHICS_DAMAGE_REGIONS,
    MAX_GRAPHICS_DECODED_BYTES, MAX_GRAPHICS_ENCODED_BYTES, MAX_GRAPHICS_HEIGHT,
    MAX_GRAPHICS_IN_FLIGHT_UPLOADS, MAX_GRAPHICS_INFLIGHT_UPLOADS, MAX_GRAPHICS_PIXELS,
    MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES, MAX_GRAPHICS_SURFACES, MAX_GRAPHICS_WIDTH,
};
pub use graphics_frame::{
    GraphicsDeferral, GraphicsFrameCrop, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, GraphicsFramePlanErrorKind, GraphicsFrameResource,
    MAX_GRAPHICS_FRAME_BYTES, MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, MAX_GRAPHICS_FRAME_PLACEMENTS,
    MAX_GRAPHICS_FRAME_RESOURCES, MAX_GRAPHICS_FRAME_SURFACES, NoGraphicsDeferral,
};
pub use pixel_geometry::{
    MAX_NATIVE_TEXT_ALIGNMENT_EDGES, MAX_PIXEL_GEOMETRY_PLACEMENTS,
    NATIVE_TEXT_ALIGNMENT_TOLERANCE_PIXELS, PixelAlignmentCapture, PixelAlignmentEvidence,
    PixelBounds, PixelCaptureEdge, PixelCaptureProvenance, PixelClipVisibility, PixelEdgeBox,
    PixelEdgeSide, PixelEdgeTarget, PixelGeometry, PixelGeometryConfidence, PixelGeometryError,
    PixelGeometryErrorKind, PixelGeometryEvidence, PixelGeometryEvidenceSource,
    PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness, PixelPlacement,
    PixelRect, map_layout_to_pixels,
};
pub use rgba_surface::{
    MAX_RGBA_SURFACE_BYTES, OffscreenRgbaSurface, OffscreenSurface, OffscreenSurfaceError,
    OffscreenSurfaceView, OffscreenSurfaceViewMut, RgbaSurface, RgbaSurfaceArithmetic,
    RgbaSurfaceAxis, RgbaSurfaceError, RgbaSurfaceErrorKind, RgbaSurfaceLayout, RgbaSurfaceLimit,
    RgbaSurfaceLimits, RgbaSurfaceRect, RgbaSurfaceView, RgbaSurfaceViewMut,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use cross_plane_clip::{cell_span_fits, intersect_interaction_rects, intersect_layout_rects};
pub use graphics_frame::CellInterior;
