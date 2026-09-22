//! Bounded, deterministic placement of items in resolved grid tracks.
//!
//! Track sizing is intentionally kept in [`crate::GridPlanner`] and
//! [`crate::GridIntrinsicPlanner`].  This module consumes their integer edge
//! boxes, reserves definite items, and then performs the small auto-placement
//! scan needed by the retained engine.  It does not parse CSS, resolve
//! context-dependent units, or own layout/container-query semantics.

mod model;
mod placement;
#[cfg(test)]
mod tests;
mod tracks;
mod validation;

pub use model::{
    GridAutoFlow, GridItem, GridLine, GridNamedArea, GridNamedAreas, GridNamedAreasInput,
    GridPlacement, GridPlacementBox, GridPlacementError, GridPlacementErrorKind, GridPlacementItem,
    GridPlacementLimits, GridPlacementLine, GridPlacementPlan, GridPlacementPlanner,
    GridPlacementSpec, GridPlacementValue, MAX_GRID_IMPLICIT_TRACKS, MAX_GRID_NAMED_AREAS,
    MAX_GRID_PLACEMENT_ITEMS, MAX_GRID_PLACEMENT_SPAN, MAX_GRID_PLACEMENT_TRACKS,
};
pub use placement::{plan_grid_placement, plan_grid_placements};
