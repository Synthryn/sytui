#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::{cell::Cell, error::Error};

use sytui_engine::{
    GridAutoFlow, GridNamedAreas, GridPlacementErrorKind, GridPlacementItem, GridPlacementLimits,
    GridPlacementLine, GridPlacementPlanner, GridPlanner, GridTrack, LayoutRect,
    MAX_GRID_PLACEMENT_TRACKS,
};

fn tracks(
    rows: usize,
    columns: usize,
    row_gap: u32,
    column_gap: u32,
) -> (sytui_engine::GridPlan, sytui_engine::GridPlan) {
    let row_count = u32::try_from(rows).expect("bounded row count");
    let column_count = u32::try_from(columns).expect("bounded column count");
    let row_gap_count = u32::try_from(rows.saturating_sub(1)).expect("bounded row gap count");
    let column_gap_count =
        u32::try_from(columns.saturating_sub(1)).expect("bounded column gap count");
    let rows = GridPlanner::new()
        .plan(
            &vec![GridTrack::fixed(1); rows],
            row_count + row_gap.saturating_mul(row_gap_count),
            row_gap,
        )
        .expect("rows");
    let columns = GridPlanner::new()
        .plan(
            &vec![GridTrack::fixed(2); columns],
            column_count * 2 + column_gap.saturating_mul(column_gap_count),
            column_gap,
        )
        .expect("columns");
    (rows, columns)
}

fn line(value: u32) -> GridPlacementLine {
    GridPlacementLine::line(value)
}

fn span(value: u32) -> GridPlacementLine {
    GridPlacementLine::span(value)
}

#[test]
fn explicit_lines_spans_and_track_gaps_produce_ordinary_rectangles() -> Result<(), Box<dyn Error>> {
    let (rows, columns) = tracks(3, 3, 1, 1);
    let items = [
        GridPlacementItem::lines(2, line(1), line(3), line(1), span(2)),
        GridPlacementItem::lines(1, line(3), line(4), line(3), line(4)),
    ];
    let plan = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &items,
        GridAutoFlow::Row,
    )?;
    let _ = GridPlacementPlanner::new().plan(&rows, &columns, &[], GridAutoFlow::Row, None)?;

    // The late explicit item is reserved before the earlier spanning item.
    assert_eq!(plan.boxes()[0].id, 2);
    assert_eq!(plan.boxes()[0].rect, LayoutRect { x: 0, y: 0, width: 5, height: 3 });
    assert_eq!(plan.boxes()[1].rect, LayoutRect { x: 6, y: 4, width: 2, height: 1 });
    assert_eq!(plan.boxes()[0].interaction_rect().width, 5);
    Ok(())
}

#[test]
fn row_and_column_flow_are_source_ordered_and_dense_reuses_holes() -> Result<(), Box<dyn Error>> {
    let (rows, columns) = tracks(2, 3, 0, 0);
    let items = [
        GridPlacementItem::lines(9, line(1), line(2), line(2), line(3)),
        GridPlacementItem::new(1).with_columns(span(2), GridPlacementLine::Auto),
        GridPlacementItem::new(2),
    ];
    let sparse = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &items,
        GridAutoFlow::Row,
    )?;
    assert_eq!(sparse.boxes()[1].rect, LayoutRect { x: 0, y: 1, width: 4, height: 1 });
    assert_eq!(sparse.boxes()[2].rect, LayoutRect { x: 4, y: 1, width: 2, height: 1 });

    let dense = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &items,
        GridAutoFlow::RowDense,
    )?;
    assert_eq!(dense.boxes()[1].rect, LayoutRect { x: 0, y: 1, width: 4, height: 1 });
    assert_eq!(dense.boxes()[2].rect, LayoutRect { x: 0, y: 0, width: 2, height: 1 });

    let column = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &[GridPlacementItem::new(3), GridPlacementItem::new(4)],
        GridAutoFlow::Column,
    )?;
    assert_eq!(column.boxes()[1].rect, LayoutRect { x: 0, y: 1, width: 2, height: 1 });
    Ok(())
}

#[test]
fn ordinary_pass_keeps_all_auto_before_span_and_minor_axis_items() -> Result<(), Box<dyn Error>> {
    let (rows, columns) = tracks(2, 3, 0, 0);
    let row_items = [
        GridPlacementItem::new(1),
        GridPlacementItem::new(2).with_columns(span(2), GridPlacementLine::Auto),
        GridPlacementItem::new(3).with_columns(line(1), line(2)),
    ];
    let row_plan = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &row_items,
        GridAutoFlow::Row,
    )?;
    assert_eq!(row_plan.boxes()[0].rect, LayoutRect { x: 0, y: 0, width: 2, height: 1 });
    assert_eq!(row_plan.boxes()[1].rect, LayoutRect { x: 2, y: 0, width: 4, height: 1 });
    assert_eq!(row_plan.boxes()[2].rect, LayoutRect { x: 0, y: 1, width: 2, height: 1 });

    let column_items = [
        GridPlacementItem::new(4),
        GridPlacementItem::new(5).with_rows(span(2), GridPlacementLine::Auto),
        GridPlacementItem::new(6).with_rows(line(1), line(2)),
    ];
    let column_plan = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &column_items,
        GridAutoFlow::Column,
    )?;
    assert_eq!(column_plan.boxes()[0].rect, LayoutRect { x: 0, y: 0, width: 2, height: 1 });
    assert_eq!(column_plan.boxes()[1].rect, LayoutRect { x: 2, y: 0, width: 2, height: 2 });
    assert_eq!(column_plan.boxes()[2].rect, LayoutRect { x: 4, y: 0, width: 2, height: 1 });
    Ok(())
}

#[test]
fn sparse_fixed_major_tracks_keep_independent_cursors_in_row_and_column_flow()
-> Result<(), Box<dyn Error>> {
    let (rows, columns) = tracks(2, 3, 0, 0);
    let row_items = [
        GridPlacementItem::new(10).with_rows(line(2), line(3)),
        GridPlacementItem::new(11).with_rows(line(1), line(2)),
        GridPlacementItem::new(12).with_rows(line(2), line(3)),
    ];
    let row_plan = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &row_items,
        GridAutoFlow::Row,
    )?;
    assert_eq!(row_plan.boxes()[0].rect, LayoutRect { x: 0, y: 1, width: 2, height: 1 });
    assert_eq!(row_plan.boxes()[1].rect, LayoutRect { x: 0, y: 0, width: 2, height: 1 });
    assert_eq!(row_plan.boxes()[2].rect, LayoutRect { x: 2, y: 1, width: 2, height: 1 });

    let column_items = [
        GridPlacementItem::new(20).with_columns(line(3), line(4)),
        GridPlacementItem::new(21).with_columns(line(2), line(3)),
        GridPlacementItem::new(22).with_columns(line(3), line(4)),
    ];
    let column_plan = GridPlacementPlanner::new().plan_without_areas(
        &rows,
        &columns,
        &column_items,
        GridAutoFlow::Column,
    )?;
    assert_eq!(column_plan.boxes()[0].rect, LayoutRect { x: 4, y: 0, width: 2, height: 1 });
    assert_eq!(column_plan.boxes()[1].rect, LayoutRect { x: 2, y: 0, width: 2, height: 1 });
    assert_eq!(column_plan.boxes()[2].rect, LayoutRect { x: 4, y: 1, width: 2, height: 1 });
    Ok(())
}

#[test]
fn named_areas_are_rectangular_and_empty_cells_are_allowed() -> Result<(), Box<dyn Error>> {
    let areas = GridNamedAreas::new([["header", "header", "."], ["side", ".", "main"]])?;
    let (rows, columns) = tracks(2, 3, 0, 0);
    let plan = GridPlacementPlanner::new().plan(
        &rows,
        &columns,
        &[GridPlacementItem::area(7, "main")],
        GridAutoFlow::Row,
        &areas,
    )?;
    assert_eq!(plan.boxes()[0].rect, LayoutRect { x: 4, y: 1, width: 2, height: 1 });
    assert_eq!(areas.area("header").map(sytui_engine::GridNamedArea::column_span), Some(2));

    assert_eq!(
        GridNamedAreas::new([["a", "."], [".", "a"]])
            .expect_err("diagonal area is not rectangular")
            .kind(),
        GridPlacementErrorKind::InvalidInput
    );
    assert!(GridNamedAreas::new(vec![vec!["a"], vec!["a", "b"]]).is_err());
    assert!(
        GridPlacementPlanner::new()
            .plan(
                &rows,
                &columns,
                &[GridPlacementItem::area(8, "missing")],
                GridAutoFlow::Row,
                &areas
            )
            .is_err()
    );
    Ok(())
}

#[test]
fn named_area_row_at_the_limit_is_accepted_for_unknown_size_iterators() {
    struct CountingRow {
        yielded: usize,
        total: usize,
    }

    impl Iterator for CountingRow {
        type Item = &'static str;

        fn next(&mut self) -> Option<Self::Item> {
            if self.yielded == self.total {
                return None;
            }
            self.yielded += 1;
            Some("cell")
        }

        fn size_hint(&self) -> (usize, Option<usize>) {
            (0, None)
        }
    }

    let mut row = CountingRow { yielded: 0, total: MAX_GRID_PLACEMENT_TRACKS };
    let areas = GridNamedAreas::new([&mut row]).expect("exact-limit row");
    assert_eq!(row.yielded, MAX_GRID_PLACEMENT_TRACKS);
    assert_eq!(areas.rows()[0].len(), MAX_GRID_PLACEMENT_TRACKS);
}

#[test]
fn named_area_rows_probe_one_excess_cell_without_retaining_it() {
    struct CountingRow {
        yielded: usize,
        total: usize,
    }

    impl Iterator for CountingRow {
        type Item = &'static str;

        fn next(&mut self) -> Option<Self::Item> {
            if self.yielded == self.total {
                return None;
            }
            self.yielded += 1;
            Some("cell")
        }

        fn size_hint(&self) -> (usize, Option<usize>) {
            (0, None)
        }
    }

    let mut row = CountingRow { yielded: 0, total: MAX_GRID_PLACEMENT_TRACKS + 1 };
    let error = GridNamedAreas::new([&mut row]).expect_err("excess cell");
    assert_eq!(error.kind(), GridPlacementErrorKind::LimitExceeded);
    assert_eq!(row.yielded, MAX_GRID_PLACEMENT_TRACKS + 1);
}

#[test]
fn named_area_row_probe_stays_bounded_for_infinite_unknown_size_iterators() {
    let yielded = Cell::new(0);
    let mut row = std::iter::from_fn(|| {
        yielded.set(yielded.get() + 1);
        Some("cell")
    });
    let error = GridNamedAreas::new([&mut row]).expect_err("infinite row");
    assert_eq!(error.kind(), GridPlacementErrorKind::LimitExceeded);
    assert_eq!(yielded.get(), MAX_GRID_PLACEMENT_TRACKS + 1);
}

#[test]
fn spans_lines_overlaps_and_implicit_tracks_are_bounded_before_output() {
    let (rows, columns) = tracks(1, 1, 1, 1);
    let planner = GridPlacementPlanner::new();
    let error = planner
        .plan_without_areas(
            &rows,
            &columns,
            &[
                GridPlacementItem::lines(1, line(1), line(2), line(1), line(2)),
                GridPlacementItem::lines(2, line(1), line(2), line(1), line(2)),
            ],
            GridAutoFlow::Row,
        )
        .expect_err("overlap");
    assert_eq!(error.kind(), GridPlacementErrorKind::InvalidInput);

    let error = planner
        .plan_without_areas(
            &rows,
            &columns,
            &[GridPlacementItem::lines(1, line(0), line(2), line(1), line(2))],
            GridAutoFlow::Row,
        )
        .expect_err("line zero");
    assert_eq!(error.kind(), GridPlacementErrorKind::InvalidInput);

    let no_implicit = GridPlacementPlanner::with_limits(
        GridPlacementLimits::new(4, 0, 32).expect("zero implicit tracks is a valid bound"),
    );
    let error = no_implicit
        .plan_without_areas(
            &rows,
            &columns,
            &[GridPlacementItem::new(1), GridPlacementItem::new(2)],
            GridAutoFlow::Row,
        )
        .expect_err("second item needs an implicit row");
    assert_eq!(error.kind(), GridPlacementErrorKind::LimitExceeded);

    let repeated = planner
        .plan_without_areas(
            &rows,
            &columns,
            &[GridPlacementItem::new(1), GridPlacementItem::new(2)],
            GridAutoFlow::Row,
        )
        .expect("bounded implicit row");
    let again = planner
        .plan_without_areas(
            &rows,
            &columns,
            &[GridPlacementItem::new(1), GridPlacementItem::new(2)],
            GridAutoFlow::Row,
        )
        .expect("repeat bounded implicit row");
    assert_eq!(repeated.implicit_tracks(), 1);
    assert_eq!(repeated, again);
    assert_eq!(repeated.geometry_hash(), again.geometry_hash());
}
