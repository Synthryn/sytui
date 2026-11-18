use std::error::Error;

use sytui_engine::{
    GridErrorKind, GridLimits, GridPlanner, GridTrack, LayoutLength, MAX_GRID_REPEAT,
    MAX_GRID_TRACKS, StyleLength, plan_grid,
};

fn edges(plan: &sytui_engine::GridPlan) -> Vec<(u32, u32, u32)> {
    plan.tracks().iter().map(|track| (track.start, track.end, track.size)).collect()
}

#[test]
fn fixed_percent_fraction_and_gap_share_one_edge_plan() -> Result<(), Box<dyn Error>> {
    let tracks = [GridTrack::fixed(4), GridTrack::percent(2_500), GridTrack::fr(1)];
    let plan = plan_grid(&tracks, 20, 1)?;

    assert_eq!(edges(&plan), vec![(0, 4, 4), (5, 10, 5), (11, 20, 9)]);
    assert_eq!(plan.available(), 20);
    assert_eq!(plan.gap(), 1);
    assert_eq!(plan.extent(), 20);
    Ok(())
}

#[test]
fn half_up_edges_conserve_the_available_extent() -> Result<(), Box<dyn Error>> {
    let tracks = [GridTrack::fr(1), GridTrack::fr(1), GridTrack::fr(1)];
    let plan = GridPlanner::new().solve(10, &tracks, 0)?;

    assert_eq!(edges(&plan), vec![(0, 3, 3), (3, 7, 4), (7, 10, 3)]);
    assert_eq!(plan.tracks().last().map(|track| track.end), Some(10));
    for pair in plan.tracks().windows(2) {
        assert_eq!(pair[1].start - pair[0].end, 0);
    }

    let two = GridPlanner::new().solve(1, &[GridTrack::fr(1), GridTrack::fr(1)], 0)?;
    assert_eq!(edges(&two), vec![(0, 1, 1), (1, 1, 0)]);

    let odd = GridPlanner::new().solve(5, &[GridTrack::fr(1), GridTrack::fr(1)], 0)?;
    assert_eq!(edges(&odd), vec![(0, 3, 3), (3, 5, 2)]);
    Ok(())
}

#[test]
fn minmax_and_bounded_repeat_are_deterministic() -> Result<(), Box<dyn Error>> {
    let bounded = GridTrack::minmax(StyleLength::cells(4), StyleLength::cells(8));
    let plan = plan_grid(&[bounded], 20, 0)?;
    assert_eq!(edges(&plan), vec![(0, 8, 8)]);

    let repeated = GridTrack::repeat_many(2, [GridTrack::fixed(2), GridTrack::fr(1)]);
    let first = plan_grid(std::slice::from_ref(&repeated), 10, 1)?;
    let second = plan_grid(&[repeated], 10, 1)?;
    assert_eq!(first, second);
    assert_eq!(first.tracks().len(), 4);
    assert_eq!(first.extent(), 10);
    Ok(())
}

#[test]
fn invalid_and_excessive_definitions_fail_before_sizing() {
    let reversed =
        plan_grid(&[GridTrack::minmax(StyleLength::cells(9), StyleLength::cells(8))], 20, 0)
            .expect_err("reversed minmax should be rejected");
    assert_eq!(reversed.kind(), GridErrorKind::InvalidInput);
    assert_eq!(reversed.message(), "grid minmax minimum exceeds maximum");

    let zero_flex =
        plan_grid(&[GridTrack::flex(0, 1)], 20, 0).expect_err("zero grid flex should be rejected");
    assert_eq!(zero_flex.kind(), GridErrorKind::InvalidInput);

    let invalid_unit = plan_grid(&[GridTrack::size(StyleLength::pixel_logical(1))], 20, 0)
        .expect_err("pixel units need a pixel metric context");
    assert_eq!(invalid_unit.kind(), GridErrorKind::UnsupportedUnit);

    let too_many = plan_grid(&[GridTrack::repeat(MAX_GRID_REPEAT + 1, GridTrack::fixed(1))], 20, 0)
        .expect_err("repeat count should be bounded");
    assert_eq!(too_many.kind(), GridErrorKind::LimitExceeded);

    let excessive = plan_grid(
        &[GridTrack::repeat_many(2, (0..MAX_GRID_TRACKS).map(|_| GridTrack::fixed(1)))],
        20,
        0,
    )
    .expect_err("expanded repeat should be bounded");
    assert_eq!(excessive.kind(), GridErrorKind::LimitExceeded);
}

#[test]
fn planner_limits_and_nested_repeats_are_checked() {
    let invalid_limits = GridLimits::new(0, 1, 0, 1).expect_err("zero track limit should fail");
    assert_eq!(invalid_limits.kind(), GridErrorKind::LimitExceeded);

    let limits = GridLimits::new(4, 2, 1, 8).expect("small limits");
    let planner = GridPlanner::with_limits(limits);
    let direct_dimension = planner
        .plan(&[GridTrack::fixed(9)], 8, 0)
        .expect_err("fixed tracks should use the active dimension bound");
    assert_eq!(direct_dimension.kind(), GridErrorKind::LimitExceeded);
    assert_eq!(direct_dimension.message(), "grid fixed track exceeds maximum 8");

    let nested_dimension = planner
        .plan(&[GridTrack::minmax(StyleLength::cells(1), StyleLength::cells(9))], 8, 0)
        .expect_err("nested fixed bounds should use the active dimension bound");
    assert_eq!(nested_dimension.kind(), GridErrorKind::LimitExceeded);
    assert_eq!(nested_dimension.message(), "grid fixed track exceeds maximum 8");

    let error = planner
        .plan(&[GridTrack::fixed(1)], 9, 0)
        .expect_err("available size should use injected bound");
    assert_eq!(error.kind(), GridErrorKind::LimitExceeded);

    let nested =
        GridTrack::repeat(2, GridTrack::repeat(2, GridTrack::repeat(2, GridTrack::fixed(1))));
    let error =
        planner.plan(&[nested], 8, 0).expect_err("nested repeat should use injected depth bound");
    assert_eq!(error.kind(), GridErrorKind::LimitExceeded);
}

#[test]
fn all_supported_modes_preserve_order_across_bounded_inputs() -> Result<(), Box<dyn Error>> {
    for available in 1..=64 {
        let tracks = [
            GridTrack::fixed(1),
            GridTrack::percent(1_250),
            GridTrack::auto(),
            GridTrack::fr(1),
            GridTrack::minmax(LayoutLength::fixed(0), LayoutLength::fixed(4)),
        ];
        let first = plan_grid(&tracks, available, 1)?;
        let second = plan_grid(&tracks, available, 1)?;
        assert_eq!(first, second);
        for track in first.tracks() {
            assert!(track.start <= track.end);
            assert_eq!(track.end - track.start, track.size);
        }
        for pair in first.tracks().windows(2) {
            assert!(pair[1].start >= pair[0].end);
        }
    }
    Ok(())
}
