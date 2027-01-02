#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{Engine, LayoutViewport};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

type Styles<'a> = &'a [(&'a str, &'a str)];

/// A root with `root_styles` holding one four-by-one child with `child_styles`; returns the
/// child's `(x, y, width, height)` on a 20x8 viewport.
fn solve(root_styles: Styles<'_>, child_styles: Styles<'_>) -> (i32, i32, u32, u32) {
    place(root_styles, child_styles, 2, true)
}

/// The root's own rectangle with `root_styles` and no explicit size.
fn solve_root(root_styles: Styles<'_>) -> (i32, i32, u32, u32) {
    place(root_styles, &[], 1, false)
}

fn place(
    root_styles: Styles<'_>,
    child_styles: Styles<'_>,
    id: u64,
    size_root: bool,
) -> (i32, i32, u32, u32) {
    let (root, child) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: child, parent: root },
        style(child, "width", PropertyValue::Integer(4)),
        style(child, "height", PropertyValue::Integer(1)),
    ];
    if size_root {
        mutations.push(style(root, "width", PropertyValue::Integer(20)));
        mutations.push(style(root, "height", PropertyValue::Integer(8)));
    }
    mutations.extend(root_styles.iter().map(|(name, value)| style(root, name, text(value))));
    mutations.extend(child_styles.iter().map(|(name, value)| style(child, name, text(value))));
    mutations.push(Mutation::Append { parent: root, child });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 8 }).expect("layout");
    let rect = layout.placements.all().iter().find(|p| p.id == id).expect("child").rect;
    (rect.x, rect.y, rect.width, rect.height)
}

const GRID: Styles<'static> = &[("display", "grid")];

#[test]
fn grid_without_columns_places_items_in_the_stretched_auto_column() {
    let grid = |extra: Styles<'_>, child: Styles<'_>| {
        let mut styles = GRID.to_vec();
        styles.extend_from_slice(extra);
        solve(&styles, child)
    };
    assert_eq!(grid(&[], &[]), (0, 0, 4, 1));
    assert_eq!(grid(&[("justify-items", "center")], &[]).0, 8, "justify-items-center");
    assert_eq!(grid(&[("justify-items", "end")], &[]).0, 16, "justify-items-end");
    assert_eq!(grid(&[], &[("justify-self", "center")]).0, 8, "justify-self-center");
    assert_eq!(grid(&[], &[("justify-self", "end")]).0, 16, "justify-self-end");
    let placed = grid(&[("align-items", "center"), ("justify-items", "center")], &[]);
    assert_eq!((placed.0, placed.1), (8, 3), "place-items-center");
    // An authored `justify-content: start` keeps the auto column at its content size.
    assert_eq!(
        grid(&[("justify-content", "start"), ("justify-items", "center")], &[]).0,
        0,
        "justify-start packs the column"
    );
}

#[test]
fn grid_with_one_column_places_items_the_same_way() {
    let one = |extra: Styles<'_>, child: Styles<'_>| {
        let mut styles = GRID.to_vec();
        styles.push(("grid-template-columns", "1fr"));
        styles.extend_from_slice(extra);
        solve(&styles, child)
    };
    assert_eq!(one(&[("justify-items", "center")], &[]).0, 8);
    assert_eq!(one(&[("justify-items", "end")], &[]).0, 16);
    assert_eq!(one(&[], &[("justify-self", "center")]).0, 8);
}

#[test]
fn a_ch_track_is_that_many_cells_wide() {
    for (track, end) in [("10ch", 6), ("minmax(12ch,12ch)", 8)] {
        let styles = [
            GRID,
            &[
                ("grid-template-columns", track),
                ("justify-content", "start"),
                ("justify-items", "end"),
            ],
        ]
        .concat();
        assert_eq!(solve(&styles, &[]).0, end, "{track}");
    }
}

#[test]
fn line_height_units_are_one_row() {
    let height = |value: &str| solve(&[], &[("height", value)]).3;
    assert_eq!(height("sum(16,0,0,0,0,0)"), 1, "h-lh");
    assert_eq!(height("sum(32,0,0,0,0,0)"), 2, "h-[2lh]");
    let min = solve(&[], &[("height", "sum(16,0,0,0,0,0)"), ("min-height", "sum(48,0,0,0,0,0)")]);
    assert_eq!(min.3, 3, "min-h-[3lh]");
}

#[test]
fn root_percentages_resolve_against_the_viewport() {
    // The mounted root view sits in an unsized root: its percentages still resolve against the
    // viewport (the CSS initial containing block).
    let view = |styles: Styles<'_>| place(&[], styles, 2, false);
    assert_eq!(view(&[("width", "sum(0,50,0,0,0,0)")]).2, 10, "w-[50%]");
    assert_eq!(view(&[("width", "sum(0,100,0,0,0,-4)")]).2, 16, "w-[calc(100%-4ch)]");
    assert_eq!(view(&[("width", "sum(0,50,0,0,0,2)")]).2, 12, "w-[calc(50%+2ch)]");
    assert_eq!(view(&[("height", "sum(0,50,0,0,0,0)")]).3, 4, "h-[50%]");
    assert_eq!(view(&[("height", "sum(-32,100,0,0,0,0)")]).3, 6, "h-[calc(100%-2lh)]");
    assert_eq!(solve_root(&[("width", "sum(0,100,0,0,0,-4)")]).2, 16, "the root itself");
}
