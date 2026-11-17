//! Shared visibility for the cell and graphics lowering paths.
//!
//! A [`PaintClipChain`] already owns clip admission and nested intersection.
//! This module keeps the result of applying that chain to one paint bounds and
//! exposes the same visible rectangle to every lowerer. Empty visibility is
//! represented by `None`; callers can therefore check visibility before
//! allocating a resource or a placement. Rounded chains additionally expose a
//! bounded exact mask for raster lowering while retaining the rectangular
//! result for shared logical geometry.

// Keep these imports available to the private implementation modules without
// widening the facade or duplicating their domain prelude.
pub(super) use crate::{
    CellSpan, InteractionRect, LayoutPlacement, LayoutRect, LayoutResult, PaintClipChain,
    PaintClipShape, PaintIR, PaintNode, PaintPoint, PaintRect, PaintTransform, PaintTraversalEvent,
};
pub(super) use sytui_protocol::ClipRect;

mod api;
mod chain;
mod damage;
mod damage_nodes;
mod damage_plan;
mod damage_planner;
mod error;
mod geometry;
mod logical;
mod mask;
mod mask_build;
mod result;
mod rounded;
mod visibility;

#[cfg(test)]
mod tests;

pub use api::{
    cross_plane_damage, damage_bounds, damage_regions, resolve_clip_chain,
    resolve_clip_chain_with_mask, resolve_cross_plane_clip, resolve_cross_plane_clip_with_mask,
};
pub use chain::CrossPlaneClipChain;
pub use damage::CrossPlaneDamage;
pub use damage_plan::CrossPlaneDamageKind;
pub use damage_plan::CrossPlaneDamagePlan;
pub use damage_planner::{CrossPlaneDamagePlanner, plan_cross_plane_damage};
pub use error::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, MAX_CROSS_PLANE_CLIPS,
    MAX_CROSS_PLANE_DAMAGE_NODES, MAX_CROSS_PLANE_DAMAGE_REGIONS, MAX_CROSS_PLANE_MASK_BYTES,
    MAX_CROSS_PLANE_MASK_DEPTH, MAX_CROSS_PLANE_MASK_PIXELS, MAX_CROSS_PLANE_MASK_WORK_PIXELS,
};
pub use logical::{CrossPlaneLogicalVisibility, CrossPlaneVisibilityBinding};
pub use mask::CrossPlaneClipMask;
pub use result::{CrossPlaneClipResult, CrossPlaneVisibility, ResolvedCrossPlaneClip};
pub use visibility::{CrossPlaneClipVisibility, RoundedClipMask, RoundedClipVisibility};

// These helpers are part of the existing crate-internal lowering seam. Keep
// their paths stable while their implementations live in focused modules.
pub use api::cell_span_fits;
pub use api::intersect_interaction_rects;
pub use api::intersect_layout_rects;
pub(crate) use api::{intersect_paint_rects, resolve_rect_visibility_with_metadata};

// Tests exercise this snapshot directly; it remains private to the engine.
#[cfg(test)]
pub(crate) use damage_nodes::collect_custom_damage;
#[cfg(test)]
pub(crate) use damage_planner::CustomDamageSnapshot;
