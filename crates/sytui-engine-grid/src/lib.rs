//! Grid track, placement and intrinsic planners for the retained UI engine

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
    GridBox, GridError, GridErrorKind, GridLimits, GridPlan, GridPlanner, GridTrack, GridTrackBox,
    GridTrackDefinition, GridTrackPlan, GridTrackPlanner, MAX_GRID_NESTING, MAX_GRID_REPEAT,
    MAX_GRID_TRACKS, plan_grid, plan_grid_tracks,
};
pub use grid_intrinsic::{
    GridContentContribution, GridIntrinsicCache, GridIntrinsicCacheKey, GridIntrinsicCacheStats,
    GridIntrinsicConstraints, GridIntrinsicContribution, GridIntrinsicError,
    GridIntrinsicErrorKind, GridIntrinsicIdentity, GridIntrinsicItem, GridIntrinsicKey,
    GridIntrinsicLimits, GridIntrinsicMeasure, GridIntrinsicMeasurement, GridIntrinsicMeasurer,
    GridIntrinsicPlan, GridIntrinsicPlanner, GridIntrinsicSolveStats, GridTrackContribution,
    MAX_GRID_INTRINSIC_ENTRIES, MAX_GRID_INTRINSIC_ITEMS, MAX_GRID_INTRINSIC_ITERATIONS,
    plan_grid_intrinsic, plan_grid_intrinsic_with_contributions,
};
pub use grid_placement::{
    GridAutoFlow, GridItem, GridLine, GridNamedArea, GridNamedAreas, GridNamedAreasInput,
    GridPlacement, GridPlacementBox, GridPlacementError, GridPlacementErrorKind, GridPlacementItem,
    GridPlacementLimits, GridPlacementLine, GridPlacementPlan, GridPlacementPlanner,
    GridPlacementSpec, GridPlacementValue, MAX_GRID_IMPLICIT_TRACKS, MAX_GRID_NAMED_AREAS,
    MAX_GRID_PLACEMENT_ITEMS, MAX_GRID_PLACEMENT_SPAN, MAX_GRID_PLACEMENT_TRACKS,
    plan_grid_placement, plan_grid_placements,
};
