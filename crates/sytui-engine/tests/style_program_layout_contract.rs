#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_program_paint_common;
use style_program_paint_common::{
    engine_for, fixture_packets, handle, record, size, style, text, word,
};

use sytui_engine::{Engine, LayoutRect, LayoutViewport, PixelDimensions};
use sytui_protocol::{Mutation, PropertyValue};

const VIEWPORT: LayoutViewport = LayoutViewport { columns: 40, rows: 20 };

/// Views `(id, parent)` in order below root 1, followed by `scene`.
fn tree(views: &[(u64, u64)], scene: Vec<Mutation>) -> Vec<Mutation> {
    let mut mutations = vec![Mutation::CreateRoot { handle: handle(1) }];
    for (id, parent) in views {
        mutations.push(Mutation::CreateView { handle: handle(*id), parent: handle(*parent) });
        mutations.push(Mutation::Append { parent: handle(*parent), child: handle(*id) });
    }
    mutations.extend(scene);
    mutations
}

fn engine(packets: Vec<Vec<u8>>, scene: Vec<Mutation>, attachments: &[(u64, &[u32])]) -> Engine {
    engine_for(packets, scene, attachments, VIEWPORT.columns, VIEWPORT.rows)
}

fn rect_of(engine: &mut Engine, id: u64) -> LayoutRect {
    engine
        .layout(VIEWPORT)
        .expect("layout")
        .placements
        .all()
        .iter()
        .find(|placement| placement.id == id)
        .expect("placement")
        .rect
}

fn rect(x: i32, y: i32, width: u32, height: u32) -> LayoutRect {
    LayoutRect { x, y, width, height }
}

#[test]
fn w_full_fills_an_unsized_root_and_not_its_content() {
    // Unsized root 1 > `w-full` box 2, 6 rows high > child 3 (4x1).
    let mut scene = size(3, 4, 1).to_vec();
    scene.push(style(2, "height", PropertyValue::Integer(6)));
    let mut engine = engine(
        vec![record(100, "w-full", &[("width", "100%")])],
        tree(&[(2, 1), (3, 2)], scene),
        &[(2, &[100])],
    );
    assert_eq!(rect_of(&mut engine, 1).width, 40);
    assert_eq!(rect_of(&mut engine, 2), rect(0, 0, 40, 6));
}

#[test]
fn aspect_ratio_converts_pixel_ratios_with_the_cell_metrics() {
    // 8x16 fallback cells: 32 columns = 256px; 16/9 -> 144px = 9 rows; 1/1 on 16 columns -> 8
    // rows; 4/3 on 24 columns = 192px -> 144px = 9 rows.
    for (ratio, columns, rows) in [("16 / 9", 32, 9), ("1 / 1", 16, 8), ("4 / 3", 24, 9)] {
        let scene = vec![
            style(2, "width", PropertyValue::Integer(columns)),
            style(2, "box-sizing", word("border-box")),
        ];
        let mut engine = engine(
            vec![record(100, "aspect", &[("aspect-ratio", ratio)])],
            tree(&[(2, 1)], scene),
            &[(2, &[100])],
        );
        let got = rect_of(&mut engine, 2);
        assert_eq!((got.width, got.height), (u32::try_from(columns).expect("w"), rows), "{ratio}");
    }
}

#[test]
fn fixed_stays_at_viewport_coordinates_inside_a_scrolled_parent() {
    // Scroller 2 (20x5, offsetRow 3) holds a 30-row spacer 4 and a fixed box 3 (4x2) at
    // top 1 / left 2 of the viewport, not of the scroller.
    let mut scene = vec![];
    scene.extend(size(2, 20, 5));
    scene.push(style(2, "overflow", word("scroll")));
    scene.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("offsetRow"),
        value: PropertyValue::Integer(3),
    });
    scene.extend(size(4, 20, 30));
    scene.push(style(4, "flex-shrink", PropertyValue::Integer(0)));
    scene.extend(size(3, 4, 2));
    scene.push(style(3, "position", word("fixed")));
    scene.push(style(3, "top", PropertyValue::Integer(1)));
    scene.push(style(3, "left", PropertyValue::Integer(2)));
    let mut engine = engine(vec![], tree(&[(2, 1), (4, 2), (3, 2)], scene), &[]);
    assert_eq!(rect_of(&mut engine, 3), rect(2, 1, 4, 2));
    assert_eq!(rect_of(&mut engine, 4).y, -3);
}

#[test]
fn sticky_header_pins_to_the_top_of_a_scrolled_container() {
    // Scroller 2 (20x4, offsetRow 3) holds a sticky 1-row header 3 (top 0) above a 20-row body 4.
    let mut scene = vec![];
    scene.extend(size(2, 20, 4));
    scene.push(style(2, "overflow", word("scroll")));
    scene.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("offsetRow"),
        value: PropertyValue::Integer(3),
    });
    scene.extend(size(3, 20, 1));
    scene.extend(size(4, 20, 20));
    for item in [3, 4] {
        scene.push(style(item, "flex-shrink", PropertyValue::Integer(0)));
    }
    let mut engine = engine(
        vec![
            record(100, "sticky", &[("position", "sticky")]),
            record(101, "top-0", &[("top", "0px")]),
        ],
        tree(&[(2, 1), (3, 2), (4, 2)], scene),
        &[(3, &[100, 101])],
    );
    assert_eq!(rect_of(&mut engine, 3), rect(0, 0, 20, 1));
    assert_eq!(rect_of(&mut engine, 4).y, -2);
}

#[test]
fn a_container_just_short_of_a_breakpoint_in_pixels_has_not_reached_it() {
    let (container, wide) =
        (fixture_packets(22).swap_remove(0), fixture_packets(23).swap_remove(0));
    // `@md` is 56 columns, 560 pixels of the 10x22 cell, where a CSS pixel is 22/16 of one.
    let beside = |css_pixels: u32| {
        let mut scene = vec![style(2, "width", word(&format!("sum({css_pixels},0,0,0,0,0)")))];
        scene.extend(size(4, 4, 1));
        scene.extend(size(5, 4, 1));
        let scene = tree(&[(2, 1), (3, 2), (4, 3), (5, 3)], scene);
        let packets = vec![container.1.clone(), wide.1.clone()];
        let attachments: [(u64, &[u32]); 2] = [(2, &[container.0]), (3, &[wide.0])];
        let mut engine = engine_for(packets, scene, &attachments, 80, VIEWPORT.rows);
        let cell = PixelDimensions::try_new(10, 22).expect("cell size");
        engine.set_cell_pixel_metrics(Some(cell));
        engine.set_pixel_layout(true);
        let layout = engine.layout(LayoutViewport { columns: 80, ..VIEWPORT }).expect("layout");
        let row =
            |id| layout.placements.all().iter().find(|item| item.id == id).expect("item").rect.y;
        row(4) == row(5)
    };
    // 556.9 pixels round to 56 columns.
    assert!(!beside(405));
    assert!(beside(408));
}
