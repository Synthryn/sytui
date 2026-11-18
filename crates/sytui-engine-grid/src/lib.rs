//! Grid track, placement and intrinsic planners for the retained UI engine
#![deny(missing_docs)]

mod grid;
mod grid_intrinsic;
mod grid_placement;

use sytui_engine_layout::{
    InteractionRect, LayoutLength, LayoutRect, LayoutSize, MAX_LAYOUT_DIMENSION,
    PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use sytui_engine_style::{
    MAX_STYLE_UNIT_FLEX_WEIGHT, MAX_STYLE_UNIT_PERCENT_BASIS_POINTS, StyleLength, StyleUnitError,
    StyleUnitErrorKind,
};

pub use grid::{
    GridError, GridErrorKind, GridLimits, GridPlan, GridPlanner, GridTrack, GridTrackBox,
    MAX_GRID_NESTING, MAX_GRID_REPEAT, MAX_GRID_TRACKS, plan_grid, plan_grid_tracks,
};
pub use grid_intrinsic::{
    GridIntrinsicCache, GridIntrinsicCacheKey, GridIntrinsicCacheStats, GridIntrinsicConstraints,
    GridIntrinsicContribution, GridIntrinsicError, GridIntrinsicErrorKind, GridIntrinsicIdentity,
    GridIntrinsicItem, GridIntrinsicLimits, GridIntrinsicMeasurer, GridIntrinsicPlanner,
    GridIntrinsicSolveStats, MAX_GRID_INTRINSIC_ENTRIES, MAX_GRID_INTRINSIC_ITEMS,
    MAX_GRID_INTRINSIC_ITERATIONS, plan_grid_intrinsic, plan_grid_intrinsic_with_contributions,
};
pub use grid_placement::{
    GridAutoFlow, GridNamedArea, GridNamedAreas, GridNamedAreasInput, GridPlacementBox,
    GridPlacementError, GridPlacementErrorKind, GridPlacementItem, GridPlacementLimits,
    GridPlacementLine, GridPlacementPlan, GridPlacementPlanner, GridPlacementSpec,
    MAX_GRID_IMPLICIT_TRACKS, MAX_GRID_NAMED_AREAS, MAX_GRID_PLACEMENT_ITEMS,
    MAX_GRID_PLACEMENT_SPAN, MAX_GRID_PLACEMENT_TRACKS, plan_grid_placement,
};
