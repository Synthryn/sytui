//! RGBA surfaces, pixel geometry, cross-plane clip, graphics budget and frame plan.
#![deny(missing_docs)]

mod cross_plane_clip;
mod graphics_budget;
mod graphics_frame;
mod pixel_geometry;
mod rgba_surface;
mod shared_pixels;

#[cfg(test)]
use sytui_engine_core::*;
use sytui_engine_core::{EngineError, EngineResult, VisitStage, count_visits};
#[cfg(test)]
use sytui_engine_layout::*;
use sytui_engine_layout::{
    InteractionRect, LayoutPlacement, LayoutRect, LayoutResult, LayoutScroll, LayoutSize,
    LayoutUnits, LayoutViewport, MAX_LAYOUT_TOTAL_NODES, PixelDimensions,
};
#[cfg(test)]
use sytui_engine_paint::*;
use sytui_engine_paint::{
    CornerRadii, CornerRadius, CustomPaintFallback, MAX_PAINT_CLIP_DEPTH, MAX_PAINT_CLIPS,
    MAX_PAINT_NODES, MAX_PAINT_RESOURCES, MAX_RGBA_SURFACE_DIMENSION,
    MAX_RGBA_SURFACE_MEMORY_BYTES, MAX_RGBA_SURFACE_PIXELS, PaintClip, PaintClipChain,
    PaintClipShape, PaintError, PaintErrorKind, PaintIR, PaintNode, PaintPoint, PaintRect,
    PaintResourceKind, PaintResourceRef, PaintTransform, PaintTraversalEvent, RGBA_BYTES_PER_PIXEL,
    RasterPromotionError, RasterPromotionErrorKind, RasterPromotionPlan, RasterPromotionProfile,
};
use sytui_engine_text::CellSpan;
#[cfg(test)]
use sytui_engine_text::*;

pub use cross_plane_clip::{
    CrossPlaneClipChain, CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask,
    CrossPlaneClipResult, CrossPlaneClipVisibility, CrossPlaneDamage, CrossPlaneDamageKind,
    CrossPlaneDamagePlan, CrossPlaneDamagePlanner, CrossPlaneLogicalVisibility,
    CrossPlaneVisibilityBinding, MAX_CROSS_PLANE_CLIPS, MAX_CROSS_PLANE_DAMAGE_NODES,
    MAX_CROSS_PLANE_DAMAGE_REGIONS, MAX_CROSS_PLANE_MASK_BYTES, MAX_CROSS_PLANE_MASK_DEPTH,
    MAX_CROSS_PLANE_MASK_PIXELS, MAX_CROSS_PLANE_MASK_WORK_PIXELS, damage_bounds, damage_regions,
    plan_cross_plane_damage,
};
pub use graphics_budget::{
    GraphicsBudget, GraphicsBudgetArithmetic, GraphicsBudgetError, GraphicsBudgetErrorKind,
    GraphicsBudgetLimit, MAX_GRAPHICS_DAMAGE_REGIONS, MAX_GRAPHICS_DECODED_BYTES,
    MAX_GRAPHICS_ENCODED_BYTES, MAX_GRAPHICS_HEIGHT, MAX_GRAPHICS_IN_FLIGHT_UPLOADS,
    MAX_GRAPHICS_PIXELS, MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES, MAX_GRAPHICS_SURFACES,
    MAX_GRAPHICS_WIDTH,
};
pub use graphics_frame::{
    GraphicsDeferral, GraphicsFrameCrop, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, GraphicsFramePlanErrorKind, GraphicsFrameResource,
    MAX_GRAPHICS_FRAME_DAMAGE_REGIONS, NoGraphicsDeferral,
};
pub use pixel_geometry::{
    MAX_PIXEL_GEOMETRY_PLACEMENTS, PixelBounds, PixelGeometry, PixelGeometryConfidence,
    PixelGeometryError, PixelGeometryErrorKind, PixelGeometryEvidence, PixelGeometryEvidenceSource,
    PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness, PixelPlacement,
    PixelRect, map_layout_to_pixels,
};
pub use rgba_surface::{
    MAX_RGBA_SURFACE_BYTES, RgbaSurface, RgbaSurfaceArithmetic, RgbaSurfaceAxis, RgbaSurfaceError,
    RgbaSurfaceErrorKind, RgbaSurfaceLayout, RgbaSurfaceLimit, RgbaSurfaceLimits, RgbaSurfaceRect,
    RgbaSurfaceView, RgbaSurfaceViewMut,
};

// For sibling crates only; `sytui-engine` does not re-export these.
pub use cross_plane_clip::{cell_span_fits, intersect_interaction_rects, intersect_layout_rects};
pub use graphics_frame::{CellInterior, PictureCaret};
pub use shared_pixels::SharedPixels;
