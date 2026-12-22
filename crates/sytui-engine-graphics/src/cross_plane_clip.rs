// Shared imports for the submodules, which take them through `super`.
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

pub use api::{damage_bounds, damage_regions};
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
pub use result::CrossPlaneClipResult;
pub use visibility::CrossPlaneClipVisibility;

pub use api::{cell_span_fits, intersect_interaction_rects, intersect_layout_rects};

#[cfg(test)]
pub(crate) use damage_nodes::collect_custom_damage;
#[cfg(test)]
pub(crate) use damage_planner::CustomDamageSnapshot;
