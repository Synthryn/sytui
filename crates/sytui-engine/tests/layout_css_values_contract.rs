//! CSS declarations solved to the boxes Chrome gives them, in cells of 8 by 16 pixels.
#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_program_paint_common;
use style_program_paint_common::{engine_for, handle, record, text};

use sytui_engine::LayoutViewport;
use sytui_protocol::Mutation;

type Css<'a> = &'a [(&'a str, &'a str)];
type Cells = (i32, i32, u32, u32);

/// A box: its parent's index in the list plus one (zero is the screen), declarations and text.
struct Node<'a>(usize, Css<'a>, &'a str);

/// The box of every node, in list order, on a screen of 120 by 44 cells.
fn solve(nodes: &[Node<'_>]) -> Vec<Cells> {
    let mut scene = vec![Mutation::CreateRoot { handle: handle(1) }];
    let mut packets = Vec::new();
    let mut attached = Vec::new();
    for (index, Node(parent, css, content)) in nodes.iter().enumerate() {
        let id = u64::try_from(index).expect("id") + 2;
        let parent = handle(u64::try_from(*parent).expect("parent") + 1);
        scene.push(Mutation::CreateView { handle: handle(id), parent });
        scene.push(Mutation::Append { parent, child: handle(id) });
        if !content.is_empty() {
            let child = handle(id + 100);
            scene.push(Mutation::CreateText {
                handle: child,
                parent: handle(id),
                text: text(content),
            });
            scene.push(Mutation::Append { parent: handle(id), child });
        }
        let program = u32::try_from(id).expect("program") + 1000;
        packets.push(record(program, &format!("node-{id}"), css));
        attached.push((id, [program]));
    }
    let attached: Vec<(u64, &[u32])> =
        attached.iter().map(|(id, programs)| (*id, programs.as_slice())).collect();
    let mut engine = engine_for(packets, scene, &attached, 120, 44);
    let layout = engine.layout(LayoutViewport { columns: 120, rows: 44 }).expect("layout");
    (0..nodes.len())
        .map(|index| {
            let id = u64::try_from(index).expect("id") + 2;
            let rect =
                layout.placements.all().iter().find(|entry| entry.id == id).expect("box").rect;
            (rect.x, rect.y, rect.width, rect.height)
        })
        .collect()
}

/// A 40 by 12 box with `css` and its children: their boxes.
fn inside(css: Css<'_>, children: &[(Css<'_>, &str)]) -> Vec<Cells> {
    let mut own = vec![("width", "320px"), ("height", "192px")];
    own.extend_from_slice(css);
    let mut nodes = vec![Node(0, &own, "")];
    nodes.extend(children.iter().map(|(css, content)| Node(1, css, content)));
    solve(&nodes).split_off(1)
}

const GRID: (&str, &str) = ("display", "grid");
const FLEX: (&str, &str) = ("display", "flex");
const ROW: (&str, &str) = ("height", "16px");

#[test]
fn auto_repeat_fits_as_many_tracks_as_the_container_holds() {
    let columns = |template, count| {
        let children = vec![(&[ROW] as Css<'_>, ""); count];
        inside(&[GRID, ("grid-template-columns", template)], &children)
            .into_iter()
            .map(|(x, y, width, _)| (x, y, width))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        columns("repeat(auto-fill, minmax(64px, 1fr))", 6),
        [(0, 0, 8), (8, 0, 8), (16, 0, 8), (24, 0, 8), (32, 0, 8), (0, 6, 8)]
    );
    assert_eq!(
        columns("repeat(auto-fit, minmax(64px, 1fr))", 4),
        [(0, 0, 10), (10, 0, 10), (20, 0, 10), (30, 0, 10)]
    );
    let rows = inside(
        &[GRID, ("grid-template-rows", "repeat(auto-fill, 32px)"), ("grid-auto-flow", "column")],
        &[(&[("width", "32px")] as Css<'_>, ""); 8],
    );
    assert_eq!(rows[5], (0, 10, 4, 2));
    assert_eq!(rows[6], (20, 0, 4, 2));
}

#[test]
fn named_areas_lines_and_negative_lines_place_items() {
    let areas = inside(
        &[
            GRID,
            ("grid-template-columns", "64px 1fr"),
            ("grid-template-rows", "32px 1fr"),
            ("grid-template-areas", "'hd hd' 'sb main'"),
        ],
        &[
            (&[("grid-area", "hd")], ""),
            (&[("grid-area", "sb")], ""),
            (&[("grid-area", "main")], ""),
        ],
    );
    assert_eq!(areas, [(0, 0, 40, 2), (0, 2, 8, 10), (8, 2, 32, 10)]);
    let lines = inside(
        &[GRID, ("grid-template-columns", "[side] 64px [main] 1fr")],
        &[(&[("grid-column", "main"), ROW], ""), (&[("grid-column", "side"), ROW], "")],
    );
    assert_eq!(lines, [(8, 0, 32, 1), (0, 6, 8, 1)]);
    let negative = inside(
        &[GRID, ("grid-template-columns", "repeat(4, minmax(0, 1fr))")],
        &[
            (&[("grid-column-end", "-1"), ROW], ""),
            (&[("grid-column-end", "-2"), ROW], ""),
            (&[("grid-column-start", "-3"), ROW], ""),
        ],
    );
    assert_eq!(negative, [(30, 0, 10, 1), (20, 4, 10, 1), (20, 8, 10, 1)]);
}

#[test]
fn the_names_of_areas_and_lines_keep_their_case_and_keywords_ignore_it() {
    let columns = |template, item: (&str, &str)| {
        inside(&[GRID, ("grid-template-columns", "64px 1fr"), template], &[(&[item, ROW], "")])[0]
    };
    let areas = ("grid-template-areas", "'main sideBar'");
    assert_eq!(columns(areas, ("grid-area", "sideBar")).0, 8);
    assert_eq!(columns(areas, ("grid-column", "SPAN 2")).2, 40);
    let lines = ("grid-template-columns", "[Side] 64px [Main] 1fr");
    assert_eq!(columns(lines, ("grid-column-start", "Main")).0, 8);
}

#[test]
fn an_area_row_that_names_nothing_still_counts() {
    // Line -1 is the end of the third column although no area reaches it.
    let boxes = inside(
        &[
            GRID,
            ("grid-template-areas", "'a b .'"),
            ("grid-auto-columns", "64px"),
            ("justify-content", "start"),
        ],
        &[(&[("grid-column-end", "-1"), ROW], "")],
    );
    assert_eq!(boxes, [(16, 0, 8, 1)]);
}

#[test]
fn a_fit_content_track_is_capped_at_its_limit() {
    let track = |content| {
        inside(
            &[GRID, ("grid-template-columns", "fit-content(64px) 1fr")],
            &[(&[], content), (&[ROW], "")],
        )[1]
    };
    assert_eq!(track("aaaa bbbb cccc"), (8, 0, 32, 1));
    assert_eq!(track("aaaa"), (4, 0, 36, 1));
}

#[test]
fn safe_alignment_centres_what_fits_and_starts_what_does_not() {
    let item =
        |css: Css<'_>, height| inside(css, &[(&[("width", "32px"), ("height", height)], "")])[0].1;
    let centre = [FLEX, ("align-items", "safe center")];
    assert_eq!(item(&centre, "32px"), 5);
    assert_eq!(item(&centre, "256px"), 0);
    assert_eq!(item(&[FLEX, ("align-items", "safe end")], "32px"), 10);
    assert_eq!(item(&[FLEX, ("align-items", "center")], "256px"), -2);
    let across = |place, width| {
        inside(
            &[FLEX, ("justify-content", place)],
            &[(&[("width", width), ("flex-shrink", "0"), ROW], "")],
        )[0]
        .0
    };
    assert_eq!(across("safe center", "160px"), 10);
    assert_eq!(across("safe center", "480px"), 0);
    assert_eq!(across("safe end", "160px"), 20);
    assert_eq!(across("safe end", "480px"), 0);
}

#[test]
fn a_box_without_text_has_its_baseline_at_its_bottom_edge() {
    let boxes = inside(
        &[FLEX, ("align-items", "baseline")],
        &[
            (&[("width", "32px"), ("height", "32px")], ""),
            (&[("width", "32px"), ("height", "64px")], ""),
            (&[("width", "32px"), ("padding-top", "16px")], "ccc"),
        ],
    );
    assert_eq!(boxes.iter().map(|cells| cells.1).collect::<Vec<_>>(), [2, 0, 2]);
}

#[test]
fn a_size_names_its_content() {
    let shrunk = solve(&[
        Node(0, &[FLEX, ("width", "min-content")], ""),
        Node(1, &[], "alpha beta"),
        Node(1, &[], "gamma"),
    ]);
    assert_eq!(shrunk, [(0, 0, 10, 2), (0, 0, 5, 2), (5, 0, 5, 2)]);
    let widths = |css: Css<'_>, content| inside(&[FLEX], &[(css, content)])[0].2;
    assert_eq!(widths(&[("min-width", "min-content"), ("width", "32px")], "aaaaaa bbbb"), 6);
    assert_eq!(widths(&[("max-width", "max-content"), ("width", "160px")], "cccc"), 4);
    assert_eq!(widths(&[("min-width", "fit-content"), ("width", "0px")], "dddd eeee"), 9);
    assert_eq!(widths(&[("width", "min-content")], "aaaaaa bbbb"), 6);
    assert_eq!(widths(&[("flex-basis", "min-content"), ("width", "160px")], "aaaaaa bbbb"), 6);
    // A content height does not stretch across the row, and bounds it at its width.
    let heights = |css: Css<'_>| inside(&[FLEX], &[(css, "aaaa bbbb")])[0].3;
    assert_eq!(heights(&[("height", "fit-content"), ("width", "32px")]), 2);
    assert_eq!(heights(&[("min-height", "min-content"), ("height", "0px"), ("width", "32px")]), 2);
    assert_eq!(
        heights(&[("max-height", "max-content"), ("height", "160px"), ("width", "32px")]),
        2
    );
}

#[test]
fn a_bound_named_after_the_content_holds_below_another() {
    let inner = [("display", "block"), ("width", "0px"), ("min-width", "fit-content")];
    for outer in [
        &[("width", "0px"), ("min-width", "fit-content")] as Css<'_>,
        &[("width", "calc(100% - 64px)")],
        &[("width", "0px"), ("min-width", "max-content")],
    ] {
        let boxes = solve(&[
            Node(0, &[("display", "block"), ("width", "320px")], ""),
            Node(1, &[&[("display", "block")], outer].concat(), ""),
            Node(2, &inner, "dddd eeee"),
        ]);
        assert_eq!(boxes[2].2, 9, "{outer:?}");
        assert!(boxes[1].2 >= 9, "{outer:?}");
    }
}

#[test]
fn a_fitted_bound_takes_the_room_its_box_has() {
    let text = "aaaa bbbb cccc dddd eeee ffff gggg";
    let bound = [("width", "0px"), ("min-width", "fit-content")];
    let columns = ("grid-template-columns", "repeat(2, minmax(0, 1fr))");
    assert_eq!(inside(&[GRID, columns], &[(&bound, text)])[0].2, 20);
    let absolute = [&bound[..], &[("position", "absolute"), ("left", "160px")]].concat();
    assert_eq!(inside(&[("position", "relative")], &[(&absolute, text)])[0], (20, 0, 20, 2));
}

#[test]
fn a_share_of_a_height_named_after_the_content_is_automatic() {
    for name in ["fit-content", "min-content", "max-content"] {
        let boxes = solve(&[
            Node(0, &[FLEX, ("flex-direction", "column"), ("height", "192px")], ""),
            Node(1, &[("display", "block"), ("height", name), ("width", "32px")], ""),
            Node(2, &[("height", "calc(100% - 16px)")], "aaaa bbbb"),
        ]);
        assert_eq!((boxes[1].3, boxes[2].3), (2, 2), "{name}");
    }
}

#[test]
fn units_of_one_axis_keep_their_length_on_the_other() {
    let sizes = |width, height| {
        let cells = solve(&[Node(0, &[("width", width), ("height", height)], "")])[0];
        (cells.2, cells.3)
    };
    assert_eq!(sizes("10vh", "10vw"), (9, 6));
    assert_eq!(sizes("4lh", "6ch"), (8, 3));
    assert_eq!(sizes("6ch", "4lh"), (6, 4));
    assert_eq!(sizes("10vmin", "10vmax"), (9, 6));
}

#[test]
fn a_grid_track_takes_a_share_of_the_smaller_or_the_larger_side_of_the_screen() {
    // The screen is 960 by 704 pixels: 25vmin is 176 of them and 10vmax is 96.
    let tracks = |property| {
        let children: [(Css<'_>, &str); 2] = [(&[], ""), (&[], "")];
        inside(&[GRID, (property, "25vmin 10vmax")], &children)
    };
    let columns = tracks("grid-template-columns");
    assert_eq!((columns[0].2, columns[1].0, columns[1].2), (22, 22, 12));
    let rows = tracks("grid-template-rows");
    assert_eq!((rows[0].3, rows[1].1, rows[1].3), (11, 11, 6));
    let repeated = inside(
        &[GRID, ("grid-template-columns", "repeat(auto-fill, 10vmax)")],
        &[(&[ROW], ""), (&[ROW], ""), (&[ROW], ""), (&[ROW], "")],
    );
    assert_eq!(repeated.iter().map(|cells| cells.0).collect::<Vec<_>>(), [0, 12, 24, 0]);
}

#[test]
fn a_percentage_height_refers_to_the_solved_line_and_row() {
    let nodes = [
        Node(0, &[FLEX, ("flex-direction", "column"), ("align-items", "flex-start")], ""),
        Node(1, &[FLEX, ("width", "320px")], ""),
        Node(2, &[("width", "50%"), ("height", "50%")], ""),
        Node(2, &[("width", "32px"), ("height", "32px")], ""),
    ];
    assert_eq!(solve(&nodes)[1..], [(0, 0, 40, 2), (0, 0, 20, 1), (20, 0, 4, 2)]);
    let grid = inside(
        &[GRID, ("grid-template-columns", "repeat(2, minmax(0, 1fr))")],
        &[
            (&[ROW, ("width", "50%")], ""),
            (&[ROW, ("width", "100%")], ""),
            (&[("height", "50%")], ""),
            (&[ROW, ("min-width", "32px"), ("max-width", "64px")], ""),
        ],
    );
    assert_eq!(grid, [(0, 0, 10, 1), (20, 0, 20, 1), (0, 6, 20, 3), (20, 6, 8, 1)]);
}

#[test]
fn a_percentage_height_beside_a_taller_sibling_needs_a_line_of_known_height() {
    let row = |parent: Css<'_>| {
        solve(&[
            Node(0, parent, ""),
            Node(1, &[FLEX, ("width", "320px")], ""),
            Node(2, &[("height", "50%")], "ab"),
            Node(2, &[("width", "32px"), ("height", "64px")], ""),
        ])[1..]
            .iter()
            .map(|cells| cells.3)
            .collect::<Vec<_>>()
    };
    assert_eq!(row(&[("display", "block")]), [4, 1, 4]);
    let column = [FLEX, ("flex-direction", "column"), ("height", "320px")];
    assert_eq!(row(&column), [4, 2, 4]);
}

#[test]
fn a_percentage_inside_a_shrink_wrapped_box_counts_as_its_content() {
    let limits = [("width", "50%"), ("max-width", "calc(100% - 8px)")];
    let boxes = solve(&[
        Node(0, &[("display", "block"), ("width", "320px")], ""),
        Node(1, &[("display", "block"), ("width", "fit-content")], ""),
        Node(2, &limits, "abcdefgh"),
    ]);
    assert_eq!(boxes[1].2, 8);
}

#[test]
fn a_percentage_gap_is_a_share_of_the_box_it_sits_in() {
    let boxes = solve(&[
        Node(0, &[FLEX, ("width", "480px")], ""),
        Node(
            1,
            &[FLEX, ("width", "320px"), ("flex-shrink", "0"), ("column-gap", "calc(10% - 16px)")],
            "",
        ),
        Node(2, &[("width", "32px"), ROW], ""),
        Node(2, &[("width", "32px"), ROW], ""),
    ]);
    assert_eq!(boxes[3].0, 6);
}

#[test]
fn a_flexible_pane_bounds_its_content_and_keeps_its_neighbour() {
    let boxes = |css: Css<'_>| {
        solve(&[
            Node(0, &[FLEX, ("width", "480px")], ""),
            Node(1, &[("flex-grow", "1"), ("flex-basis", "0px"), ("display", "block")], ""),
            Node(2, css, "text"),
            Node(1, &[("width", "160px"), ("flex-shrink", "0"), ROW], ""),
        ])
    };
    for css in [("width", "min(100%, 640px)"), ("width", "clamp(80px, 100%, 640px)")] {
        let cells = boxes(&[css]);
        assert_eq!((cells[2].2, cells[3].0), (40, 40), "{css:?}");
    }
    assert_eq!(boxes(&[("max-width", "calc(100% - 32px)")])[2].2, 36);
    assert_eq!(boxes(&[("margin-left", "calc(50% - 8px)"), ("width", "32px")])[2].0, 19);
    assert_eq!(boxes(&[("padding-left", "calc(10% + 8px)"), ("width", "160px")])[2].2, 20);
}

/// Boxes of `px` pixels wide in a cell of 9 by 20 device pixels, where a column is 7.2 of the 16
/// pixels a row has.
#[test]
fn fixed_widths_keep_the_fraction_of_a_column_on_both_routes() {
    let widths = [("256px", 36), ("448px", 62), ("320px", 44), ("16px", 2), ("72px", 10)];
    let mut scene = vec![Mutation::CreateRoot { handle: handle(1) }];
    let (mut packets, mut attached) = (Vec::new(), Vec::new());
    for (id, (width, _)) in (2_u64..).zip(widths) {
        scene.push(Mutation::CreateView { handle: handle(id), parent: handle(1) });
        scene.push(Mutation::Append { parent: handle(1), child: handle(id) });
        let program = u32::try_from(id).expect("program") + 1000;
        packets.push(record(
            program,
            &format!("node-{id}"),
            &[("width", width), ("height", "16px"), ("flex-shrink", "0")],
        ));
        attached.push((id, [program]));
    }
    let attached: Vec<(u64, &[u32])> =
        attached.iter().map(|(id, programs)| (*id, programs.as_slice())).collect();
    let mut engine = engine_for(packets, scene, &attached, 120, 44);
    let cell = sytui_engine::PixelDimensions::try_new(9, 20).ok();
    for (cells_only, pixels) in [(cell, None), (None, cell)] {
        engine.set_reported_cell_size(cells_only);
        engine.set_cell_pixel_metrics(pixels);
        let layout = engine.layout(LayoutViewport { columns: 120, rows: 44 }).expect("layout");
        for (id, (width, columns)) in (2_u64..).zip(widths) {
            let placed =
                layout.placements.all().iter().find(|entry| entry.id == id).expect("box").rect;
            assert_eq!(placed.width, columns, "{width}, pixels: {}", pixels.is_some());
        }
    }
}
