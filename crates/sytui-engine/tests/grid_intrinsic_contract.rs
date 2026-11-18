use std::{cell::Cell, error::Error};

use sytui_engine::{
    GridIntrinsicCache, GridIntrinsicConstraints, GridIntrinsicContribution,
    GridIntrinsicErrorKind, GridIntrinsicItem, GridIntrinsicLimits, GridIntrinsicPlanner,
    GridTrack, LayoutSize, StyleLength,
};

fn contribution(min_width: u32, max_width: u32) -> GridIntrinsicContribution {
    GridIntrinsicContribution::new(
        LayoutSize { width: min_width, height: 1 },
        LayoutSize { width: max_width, height: 1 },
    )
}

fn edges(plan: &sytui_engine::GridPlan) -> Vec<(u32, u32, u32)> {
    plan.tracks().iter().map(|track| (track.start, track.end, track.size)).collect()
}

#[test]
fn auto_and_minmax_tracks_use_min_and_max_content() -> Result<(), Box<dyn Error>> {
    let tracks = [
        GridTrack::auto(),
        GridTrack::minmax(StyleLength::auto(), StyleLength::cells(8)),
        GridTrack::fr(1),
    ];
    let contributions =
        [contribution(2, 5), contribution(3, 8), GridIntrinsicContribution::default()];
    let plan =
        GridIntrinsicPlanner::new().plan_with_contributions(&tracks, 20, 1, &contributions)?;

    assert_eq!(edges(&plan), vec![(0, 5, 5), (6, 14, 8), (15, 20, 5)]);

    let constrained = GridIntrinsicPlanner::new().plan_with_contributions(
        &[GridTrack::auto()],
        7,
        0,
        &[contribution(3, 10)],
    )?;
    assert_eq!(edges(&constrained), vec![(0, 7, 7)]);

    let authored_minmax = GridIntrinsicPlanner::new().plan_with_contributions(
        &[GridTrack::minmax(StyleLength::auto(), StyleLength::cells(8))],
        20,
        0,
        &[contribution(3, 10)],
    )?;
    assert_eq!(edges(&authored_minmax), vec![(0, 8, 8)]);
    Ok(())
}

#[test]
fn cache_keys_content_profile_generation_and_constraints() -> Result<(), Box<dyn Error>> {
    let mut cache = GridIntrinsicCache::new();
    let item = GridIntrinsicItem::new(1, 1, 0, 0);
    let sibling = GridIntrinsicItem::new(2, 1, 0, 0);
    let constraints = GridIntrinsicConstraints::new(12, 4);
    let calls = Cell::new(0_usize);
    let mut measure = |_: &GridIntrinsicItem, _: GridIntrinsicConstraints| {
        calls.set(calls.get().saturating_add(1));
        Ok(contribution(1, 3))
    };

    cache.get_or_measure(item, constraints, &mut measure)?;
    cache.get_or_measure(item, constraints, &mut measure)?;
    assert_eq!(calls.get(), 1);
    assert_eq!(cache.stats().hits, 1);

    cache.get_or_measure(sibling, constraints, &mut measure)?;
    assert_eq!(cache.stats().entries, 2);
    cache.get_or_measure(GridIntrinsicItem::new(1, 1, 1, 0), constraints, &mut measure)?;
    assert_eq!(cache.stats().entries, 2);
    assert!(cache.stats().invalidations > 0);
    assert!(cache.get_for(sibling, constraints).is_some());
    Ok(())
}

#[test]
fn resize_uses_a_new_two_dimensional_constraint_key() -> Result<(), Box<dyn Error>> {
    let item = GridIntrinsicItem::new(1, 1, 0, 7);
    let mut planner = GridIntrinsicPlanner::new();
    let mut measure = |_: &GridIntrinsicItem, _: GridIntrinsicConstraints| Ok(contribution(2, 4));
    planner.plan(&[GridTrack::auto()], 10, 0, &[item], &mut measure)?;
    let first = planner.cache_stats();
    planner.plan(&[GridTrack::auto()], 14, 0, &[item], &mut measure)?;
    let second = planner.cache_stats();

    assert!(second.misses > first.misses);
    assert!(second.entries > 0);
    Ok(())
}

#[test]
fn item_mapping_is_positional_and_requires_every_expanded_track() {
    let item = GridIntrinsicItem::new(1, 1, 0, 0);
    let mut planner = GridIntrinsicPlanner::new();
    let mut measure = |_: &GridIntrinsicItem, _: GridIntrinsicConstraints| Ok(contribution(1, 2));

    let fewer = planner.plan(&[GridTrack::auto(), GridTrack::auto()], 10, 0, &[item], &mut measure);
    assert_eq!(
        fewer.expect_err("fewer items must be rejected").kind(),
        GridIntrinsicErrorKind::InvalidInput
    );

    let extra = planner.plan(
        &[GridTrack::auto()],
        10,
        0,
        &[item, GridIntrinsicItem::new(2, 1, 0, 0)],
        &mut measure,
    );
    assert_eq!(
        extra.expect_err("extra items must be rejected").kind(),
        GridIntrinsicErrorKind::InvalidInput
    );
}

#[test]
fn measurement_hook_is_skipped_for_non_intrinsic_tracks() -> Result<(), Box<dyn Error>> {
    let calls = Cell::new(0_usize);
    let mut measure = |_: &GridIntrinsicItem, _: GridIntrinsicConstraints| {
        calls.set(calls.get().saturating_add(1));
        Ok(contribution(1, 2))
    };
    let item = GridIntrinsicItem::new(1, 1, 0, 0);
    let mut planner = GridIntrinsicPlanner::new();
    planner.plan(&[GridTrack::fixed(4)], 10, 0, &[item], &mut measure)?;
    assert_eq!(calls.get(), 0);
    assert_eq!(planner.cache_stats().entries, 0);
    Ok(())
}

#[test]
fn cache_insertion_validates_key_and_contribution() -> Result<(), Box<dyn Error>> {
    let mut cache = GridIntrinsicCache::new();
    let constraints = GridIntrinsicConstraints::new(10, 2);
    let invalid_item = GridIntrinsicItem::new(0, 1, 0, 0);
    assert!(cache.insert_for(invalid_item, constraints, contribution(1, 2)).is_err());
    assert!(
        cache
            .insert_for(GridIntrinsicItem::new(1, 1, 0, 0), constraints, contribution(3, 2),)
            .is_err()
    );

    let item = GridIntrinsicItem::new(1, 1, 0, 0);
    cache.insert_for(item, constraints, contribution(1, 2))?;
    assert!(cache.get_for(item, constraints).is_some());
    assert!(cache.get_for(GridIntrinsicItem::new(0, 1, 0, 0), constraints).is_none());
    Ok(())
}

#[test]
fn bounded_measurement_converges_and_rejects_oscillation() -> Result<(), Box<dyn Error>> {
    let item = GridIntrinsicItem::new(1, 1, 0, 0);
    let mut planner = GridIntrinsicPlanner::new();
    let mut stable = |_: &GridIntrinsicItem, _: GridIntrinsicConstraints| Ok(contribution(2, 4));
    planner.plan(&[GridTrack::auto()], 10, 0, &[item], &mut stable)?;
    assert_eq!(planner.solve_stats().iterations, 2);

    let limits = GridIntrinsicLimits::new(1, 16, 2, 32)?;
    let mut bounded = GridIntrinsicPlanner::with_limits(limits);
    let mut oscillating = |_: &GridIntrinsicItem, constraints: GridIntrinsicConstraints| {
        let width = if constraints.width.is_multiple_of(2) { 1 } else { 2 };
        Ok(contribution(width, width))
    };
    let error = bounded
        .plan(&[GridTrack::auto()], 8, 0, &[item], &mut oscillating)
        .expect_err("oscillating content must hit the iteration bound");
    assert_eq!(error.kind(), GridIntrinsicErrorKind::NonConvergent);
    Ok(())
}

#[test]
fn mixed_tracks_are_deterministic_and_edge_conserving() -> Result<(), Box<dyn Error>> {
    let tracks = [GridTrack::fixed(2), GridTrack::auto(), GridTrack::fr(1)];
    let items = [
        GridIntrinsicItem::new(1, 1, 0, 0),
        GridIntrinsicItem::new(2, 1, 0, 0),
        GridIntrinsicItem::new(3, 1, 0, 0),
    ];
    let mut planner = GridIntrinsicPlanner::new();
    let mut measure = |item: &GridIntrinsicItem, _: GridIntrinsicConstraints| {
        Ok(if item.id == 2 { contribution(2, 5) } else { GridIntrinsicContribution::default() })
    };
    for available in 1..=32 {
        let first = planner.plan(&tracks, available, 1, &items, &mut measure)?;
        let second = planner.plan(&tracks, available, 1, &items, &mut measure)?;
        assert_eq!(first, second);
        if available >= 9 {
            assert_eq!(first.extent(), available);
        }
        for track in first.tracks() {
            assert_eq!(track.end - track.start, track.size);
        }
    }
    Ok(())
}
