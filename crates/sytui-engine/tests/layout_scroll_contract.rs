//! Clipping, scrolling and scroll snapping, with the boxes and offsets Chrome gives them.
#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_program_paint_common;
use style_program_paint_common::{engine_for, handle, record, text};

use sytui_engine::{
    Engine, FocusGeometry, FramePipelineOptions, LayoutPlacement, LayoutRect, LayoutResult,
    LayoutViewport, ScreenPoint, ScreenSelection, ScrollAxis, ScrollCommand, ScrollFeelConfig,
    ScrollIntent,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

type Css<'a> = &'a [(&'a str, &'a str)];
type Cells = (i32, i32, u32, u32);

const VIEWPORT: LayoutViewport = LayoutViewport { columns: 120, rows: 30 };
/// The scroller of most scenes: 32 by 5 cells at column 4, row 1.
const PORT: [(&str, &str); 6] = [
    ("display", "flex"),
    ("flex-direction", "column"),
    ("width", "256px"),
    ("height", "80px"),
    ("margin-left", "32px"),
    ("margin-top", "16px"),
];
const ROW: Css<'_> = &[("height", "16px"), ("flex-shrink", "0")];

/// Boxes with ids from 2 up, in document order, on a screen whose root is a column.
#[derive(Default)]
struct Scene {
    operations: Vec<Mutation>,
    packets: Vec<Vec<u8>>,
    attached: Vec<(u64, [u32; 1])>,
}

impl Scene {
    fn add(&mut self, parent: u64, css: Css<'_>) -> u64 {
        let id = u64::try_from(self.attached.len()).expect("id") + 2;
        let program = u32::try_from(id).expect("program") + 1000;
        self.operations.push(Mutation::CreateView { handle: handle(id), parent: handle(parent) });
        self.operations.push(Mutation::Append { parent: handle(parent), child: handle(id) });
        self.packets.push(record(program, &format!("node-{id}"), css));
        self.attached.push((id, [program]));
        id
    }

    fn port(&mut self, css: Css<'_>) -> u64 {
        self.add(1, &[&PORT, css].concat())
    }

    fn rows(&mut self, parent: u64, count: usize, css: Css<'_>) -> Vec<u64> {
        (0..count).map(|_| self.add(parent, css)).collect()
    }

    fn build(self) -> Page {
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: text("flex-direction"),
                value: PropertyValue::Text(text("column")),
            },
        ];
        operations.extend(self.operations);
        let attached: Vec<(u64, &[u32])> =
            self.attached.iter().map(|(id, program)| (*id, program.as_slice())).collect();
        let mut engine =
            engine_for(self.packets, operations, &attached, VIEWPORT.columns, VIEWPORT.rows);
        engine.scroll_feel().configure(ScrollFeelConfig { notch_rows: 1, animate: false });
        let layout = engine.layout(VIEWPORT).expect("layout");
        Page { engine, layout, viewport: VIEWPORT, transaction: 1, at_micros: 0 }
    }
}

struct Page {
    engine: Engine,
    layout: LayoutResult,
    viewport: LayoutViewport,
    transaction: u64,
    at_micros: u64,
}

impl Page {
    fn apply(&mut self, mut operations: Vec<Mutation>) {
        self.transaction += 1;
        let transaction = TransactionId::new(self.transaction).expect("transaction");
        operations.push(Mutation::Commit { transaction });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        self.engine.apply_batch(&batch).expect("batch applies");
        self.layout = self.engine.layout(self.viewport).expect("layout");
    }

    /// Ends a commit and lays the scene out on a screen `columns` wide.
    fn resize(&mut self, columns: u32) {
        self.engine.note_scroll_standing(&self.layout);
        self.viewport.columns = columns;
        self.layout = self.engine.layout(self.viewport).expect("layout");
        self.rest(&[]);
    }

    fn set(&mut self, id: u64, axis: ScrollAxis, offset: u32) {
        let name = match axis {
            ScrollAxis::Rows => "offsetRow",
            ScrollAxis::Columns => "offsetColumn",
        };
        self.apply(vec![Mutation::SetProperty {
            handle: handle(id),
            name: text(name),
            value: PropertyValue::Integer(offset.into()),
        }]);
    }

    /// A gesture over `node`, long after the one before.
    fn gesture(&mut self, node: u64, axis: ScrollAxis, intent: ScrollIntent) {
        self.at_micros += 1_000_000;
        let command = ScrollCommand { node, axis, intent, at_micros: self.at_micros, scope: None };
        for request in self.engine.run_scroll_commands(&[command], &self.layout.clone(), true) {
            self.set(request.container, request.axis, request.offset);
        }
    }

    /// `scrollTo` of the script: the offset, then where the container comes to rest.
    fn scroll_to(&mut self, id: u64, offset: u32) -> u32 {
        self.set(id, ScrollAxis::Rows, offset);
        self.rest(&[(id, ScrollAxis::Rows)]);
        self.offset(id)
    }

    fn rest(&mut self, scrolled: &[(u64, ScrollAxis)]) {
        let layout = self.layout.clone();
        for request in self.engine.rest_scrolled(scrolled, &layout) {
            self.set(request.container, request.axis, request.offset);
        }
    }

    /// What the first row of the screen shows on cells.
    fn first_row(&mut self) -> String {
        let columns = u16::try_from(self.viewport.columns).expect("columns");
        let frame = self.engine.commit_frame(columns).expect("frame");
        let row: String =
            (0..columns).map(|at| frame.screen().text_at(0, at.into()).unwrap_or(" ")).collect();
        row.trim_end().to_owned()
    }

    fn column(&self, id: u64) -> u32 {
        self.placement(id).scroll_offset.columns
    }

    fn placement(&self, id: u64) -> &LayoutPlacement {
        self.layout.placements.all().iter().find(|entry| entry.id == id).expect("box")
    }

    fn rect(&self, id: u64) -> Cells {
        cells(self.placement(id).rect)
    }

    fn clipped(&self, id: u64) -> Option<Cells> {
        self.placement(id).clipped_rect.map(cells)
    }

    fn offset(&self, id: u64) -> u32 {
        self.placement(id).scroll_offset.rows
    }
}

const fn cells(rect: LayoutRect) -> Cells {
    (rect.x, rect.y, rect.width, rect.height)
}

#[test]
fn a_box_is_clipped_by_its_containing_blocks_and_not_by_a_static_box_between() {
    for (position, clipped) in [("static", (12, 3, 16, 4)), ("relative", (16, 3, 8, 2))] {
        let mut scene = Scene::default();
        let outer =
            scene.add(1, &[("position", "relative"), ("width", "512px"), ("height", "256px")]);
        let clip = scene.add(
            outer,
            &[
                ("position", position),
                ("margin-left", "64px"),
                ("margin-top", "16px"),
                ("width", "128px"),
                ("height", "64px"),
                ("overflow", "hidden"),
            ],
        );
        let (left, top) = if position == "static" { ("96px", "48px") } else { ("64px", "32px") };
        let child = scene.add(
            clip,
            &[
                ("position", "absolute"),
                ("left", left),
                ("top", top),
                ("width", "128px"),
                ("height", "64px"),
            ],
        );
        let page = scene.build();
        assert_eq!(page.clipped(child), Some(clipped), "{position}");
    }
}

#[test]
fn hiding_one_axis_clips_the_other_too() {
    for property in ["overflow-x", "overflow-y"] {
        let mut scene = Scene::default();
        let port = scene.port(&[(property, "hidden")]);
        let child =
            scene.add(port, &[("width", "512px"), ("height", "160px"), ("flex-shrink", "0")]);
        assert_eq!(scene.build().clipped(child), Some((4, 1, 32, 5)), "{property}");
    }
}

#[test]
fn a_child_before_the_start_of_a_clipped_box_moves_nothing_and_adds_no_scrolling() {
    for overflow in ["hidden", "auto"] {
        let mut scene = Scene::default();
        let port = scene.port(&[("position", "relative"), ("overflow", overflow)]);
        let decoration = scene.add(
            port,
            &[
                ("position", "absolute"),
                ("left", "-64px"),
                ("top", "-64px"),
                ("width", "64px"),
                ("height", "32px"),
            ],
        );
        let row = scene.add(port, ROW);
        let page = scene.build();
        assert_eq!(page.rect(decoration), (-4, -3, 8, 2), "{overflow}");
        assert_eq!(page.rect(row), (4, 1, 32, 1), "{overflow}");
        assert_eq!(page.placement(port).scroll_extent.height, 5, "{overflow}");
    }
}

#[test]
fn a_hidden_box_scrolls_from_a_script_and_not_from_the_wheel() {
    let mut scene = Scene::default();
    let port = scene.port(&[("overflow-y", "hidden")]);
    let rows = scene.rows(port, 20, ROW);
    let mut page = scene.build();
    page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Wheel(3));
    assert_eq!(page.offset(port), 0);
    page.gesture(port, ScrollAxis::Rows, ScrollIntent::To { offset: 4, smooth: false });
    assert_eq!(page.offset(port), 4);
}

#[test]
fn a_wide_box_scrolls_along_its_columns() {
    let mut scene = Scene::default();
    let port = scene.port(&[("flex-direction", "row"), ("overflow-x", "auto")]);
    let sticky = scene.add(
        port,
        &[("position", "sticky"), ("left", "0"), ("width", "64px"), ("flex-shrink", "0")],
    );
    let items = scene.rows(port, 10, &[("width", "64px"), ("flex-shrink", "0")]);
    let mut page = scene.build();
    assert_eq!(page.placement(port).scroll_extent.width, 88);

    page.gesture(items[0], ScrollAxis::Columns, ScrollIntent::Wheel(6));
    assert_eq!(page.rect(items[0]).0, 6);
    page.gesture(items[0], ScrollAxis::Columns, ScrollIntent::Line(4));
    assert_eq!((page.rect(items[0]).0, page.rect(sticky).0), (2, 4));

    page.gesture(items[0], ScrollAxis::Columns, ScrollIntent::Page(1));
    assert_eq!(page.placement(port).scroll_offset.columns, 41, "a page keeps one column in view");
    page.gesture(items[0], ScrollAxis::Columns, ScrollIntent::Edge { end: true });
    assert_eq!(page.placement(port).scroll_offset.columns, 56);
    page.gesture(items[0], ScrollAxis::Rows, ScrollIntent::Wheel(3));
    assert_eq!(page.placement(port).scroll_offset.columns, 56);
}

#[test]
fn both_offsets_move_a_box_larger_than_its_scroller() {
    let mut scene = Scene::default();
    let port = scene.port(&[("overflow", "auto")]);
    let big = scene.add(port, &[("width", "512px"), ("height", "320px"), ("flex-shrink", "0")]);
    let mut page = scene.build();
    page.set(port, ScrollAxis::Rows, 4);
    page.set(port, ScrollAxis::Columns, 8);
    assert_eq!(page.rect(big), (-4, -3, 64, 20));
}

fn snap_list<'a>(strictness: &'a str, align: &'a str) -> (Page, u64, Vec<u64>) {
    let mut scene = Scene::default();
    let port = scene.port(&[("overflow-y", "auto"), ("scroll-snap-type", strictness)]);
    let rows = scene.rows(
        port,
        8,
        &[("height", "48px"), ("flex-shrink", "0"), ("scroll-snap-align", align)],
    );
    (scene.build(), port, rows)
}

#[test]
fn a_snapping_scroller_comes_to_rest_at_its_boxes() {
    // Boxes of 3 rows in a view of 5.
    for (strictness, align, to, rest) in [
        ("y mandatory", "start", 4, 3),
        ("y mandatory", "start", 5, 6),
        ("y mandatory", "center", 4, 5),
        ("y proximity", "start", 4, 3),
        ("y", "start", 4, 3),
        ("y mandatory", "end", 4, 4),
        ("x mandatory", "start", 4, 4),
        ("y mandatory", "none", 4, 4),
    ] {
        let (mut page, port, _) = snap_list(strictness, align);
        assert_eq!(page.scroll_to(port, to), rest, "{strictness}, {align}, to {to}");
    }
}

#[test]
fn a_line_key_in_a_snapping_scroller_goes_on_to_the_next_box() {
    let (mut page, port, rows) = snap_list("y mandatory", "start");
    page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Line(1));
    assert_eq!(page.offset(port), 3);
    page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Line(-1));
    assert_eq!(page.offset(port), 0);
}

#[test]
fn a_line_key_against_the_end_it_stands_at_goes_nowhere() {
    let (mut page, port, rows) = snap_list("y mandatory", "start");
    page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Line(-1));
    assert_eq!(page.offset(port), 0);
}

#[test]
fn a_line_key_leaves_a_box_the_scroller_only_snaps_to_nearby() {
    // Boxes of 3 rows in a view of 5, which pulls from one row away.
    let (mut page, port, rows) = snap_list("y proximity", "start");
    for offset in [1, 3, 4, 6] {
        page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Line(1));
        assert_eq!(page.offset(port), offset);
    }
}

#[test]
fn a_carousel_keeps_its_slide_when_the_screen_changes_size() {
    let mut scene = Scene::default();
    let port = scene.port(&[
        ("flex-direction", "row"),
        ("width", "50%"),
        ("overflow-x", "auto"),
        ("scroll-snap-type", "x mandatory"),
    ]);
    let slide = [("width", "100%"), ("flex-shrink", "0"), ("scroll-snap-align", "start")];
    let slides = scene.rows(port, 5, &slide);
    let mut page = scene.build();
    page.set(port, ScrollAxis::Columns, 120);
    assert_eq!(page.rect(slides[2]).0, 4);
    page.resize(80);
    assert_eq!((page.rect(slides[2]).0, page.column(port)), (4, 80));
}

#[test]
fn boxes_come_to_rest_against_the_padding_box() {
    for (scroll_padding, rest) in [("0px", 22), ("16px", 20)] {
        let mut scene = Scene::default();
        let port = scene.port(&[
            ("flex-direction", "row"),
            ("overflow-x", "auto"),
            ("padding-left", "16px"),
            ("padding-right", "16px"),
            ("scroll-padding-left", scroll_padding),
            ("scroll-snap-type", "x mandatory"),
        ]);
        let card = [("width", "80px"), ("flex-shrink", "0"), ("scroll-snap-align", "start")];
        scene.rows(port, 10, &card);
        let mut page = scene.build();
        page.set(port, ScrollAxis::Columns, 19);
        page.rest(&[(port, ScrollAxis::Columns)]);
        assert_eq!(page.column(port), rest, "scroll-padding: {scroll_padding}");
    }
}

#[test]
fn the_wheel_comes_to_rest_at_a_box_once_it_is_still() {
    let (mut page, port, rows) = snap_list("y mandatory", "start");
    page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Wheel(2));
    assert_eq!(page.offset(port), 2, "the wheel is followed while it turns");
    let layout = page.layout.clone();
    assert_eq!(page.engine.scroll_feel().step(&layout.placements, true, 0), []);
    let rest = page.engine.scroll_feel().step(&layout.placements, true, 1_000_000);
    assert_eq!(rest.iter().map(|request| request.offset).collect::<Vec<_>>(), [3]);
}

#[test]
fn snapping_leaves_the_scroll_padding_and_margin_free() {
    let mut scene = Scene::default();
    let port = scene.port(&[
        ("overflow-y", "auto"),
        ("scroll-snap-type", "y mandatory"),
        ("scroll-padding-top", "16px"),
    ]);
    scene.rows(
        port,
        8,
        &[
            ("height", "64px"),
            ("flex-shrink", "0"),
            ("scroll-snap-align", "start"),
            ("scroll-margin-top", "16px"),
        ],
    );
    assert_eq!(scene.build().scroll_to(port, 5), 6);
}

fn prepend(page: &mut Page, parent: u64, before: u64, count: u64) -> Vec<u64> {
    let ids: Vec<u64> = (500..500 + count).collect();
    let mut operations = Vec::new();
    for id in &ids {
        let (child, parent) = (handle(*id), handle(parent));
        operations.push(Mutation::CreateView { handle: child, parent });
        operations.push(Mutation::InsertBefore { parent, child, before: handle(before) });
        for (name, value) in [("height", 1), ("flex-shrink", 0)] {
            operations.push(Mutation::SetStyle {
                handle: child,
                name: text(name),
                value: PropertyValue::Integer(value),
            });
        }
    }
    page.apply(operations);
    ids
}

#[test]
fn rows_added_above_push_the_view_only_when_it_is_not_anchored() {
    for (anchor, offset) in [("auto", 13), ("none", 10)] {
        let mut scene = Scene::default();
        let port = scene.port(&[("overflow-y", "auto"), ("overflow-anchor", anchor)]);
        let rows = scene.rows(port, 20, ROW);
        let mut page = scene.build();
        page.set(port, ScrollAxis::Rows, 10);
        prepend(&mut page, port, rows[0], 3);
        assert_eq!(page.offset(port), offset, "overflow-anchor: {anchor}");
    }
}

#[test]
fn a_reversed_scroller_opens_at_its_newest_row_and_stays_there() {
    let mut scene = Scene::default();
    let port = scene.port(&[("flex-direction", "column-reverse"), ("overflow-y", "auto")]);
    let rows = scene.rows(port, 20, ROW);
    let mut page = scene.build();
    assert_eq!((page.rect(rows[0]).1, page.rect(rows[1]).1), (5, 4));
    let added = prepend(&mut page, port, rows[0], 3);
    assert_eq!((page.rect(added[0]).1, page.rect(rows[0]).1), (5, 2));
}

#[test]
fn the_wheel_passes_from_an_inner_scroller_to_the_outer_unless_it_is_contained() {
    for (css, inner_at, outer_at) in [
        (&[("overflow-y", "auto")] as Css<'_>, 7, 3),
        (&[("overflow-y", "auto"), ("overscroll-behavior", "contain")], 7, 0),
        (&[("overflow-y", "hidden")], 0, 3),
    ] {
        let mut scene = Scene::default();
        let outer = scene.port(&[("overflow-y", "auto")]);
        let inner = scene.add(
            outer,
            &[
                &[
                    ("display", "flex"),
                    ("flex-direction", "column"),
                    ("height", "80px"),
                    ("flex-shrink", "0"),
                ],
                css,
            ]
            .concat(),
        );
        let rows = scene.rows(inner, 12, ROW);
        scene.add(outer, &[("height", "160px"), ("flex-shrink", "0")]);
        let mut page = scene.build();
        page.set(inner, ScrollAxis::Rows, inner_at);
        page.gesture(rows[0], ScrollAxis::Rows, ScrollIntent::Wheel(3));
        assert_eq!((page.offset(inner), page.offset(outer)), (inner_at, outer_at), "{css:?}");
    }
}

#[test]
fn a_fixed_box_without_insets_stays_where_the_flow_would_put_it() {
    let mut scene = Scene::default();
    let column = scene.add(
        1,
        &[
            ("display", "flex"),
            ("flex-direction", "column"),
            ("margin-left", "128px"),
            ("margin-top", "64px"),
            ("width", "256px"),
            ("height", "128px"),
        ],
    );
    let fixed = scene.add(column, &[("position", "fixed"), ("width", "64px"), ("height", "32px")]);
    assert_eq!(scene.build().rect(fixed), (16, 4, 8, 2));
}

#[test]
fn a_reversed_row_that_does_not_scroll_keeps_its_items_at_its_far_edge() {
    let row = [("display", "flex"), ("flex-direction", "row-reverse"), ("width", "80px")];
    let mut scene = Scene::default();
    let crowded = scene.add(1, &row);
    let items = scene.rows(crowded, 2, &[("width", "64px"), ("flex-shrink", "0")]);
    let badged = scene.add(1, &[&row[..], &[("position", "relative")]].concat());
    let label = scene.add(badged, &[("width", "32px"), ("height", "16px")]);
    let badge = scene.add(
        badged,
        &[("position", "absolute"), ("left", "-16px"), ("width", "16px"), ("height", "16px")],
    );
    let page = scene.build();
    assert_eq!((page.rect(items[0]).0, page.rect(items[1]).0), (2, -6));
    assert_eq!((page.rect(label).0, page.rect(badge).0), (6, -2));
    assert_eq!(
        FocusGeometry::scroll_into_view(&page.layout.placements, label, None, false),
        Ok(Vec::new())
    );
}

#[test]
fn what_lies_past_the_newest_row_of_a_reversed_scroller_is_out_of_reach() {
    let mut scene = Scene::default();
    let port = scene.port(&[
        ("position", "relative"),
        ("flex-direction", "column-reverse"),
        ("overflow-y", "auto"),
    ]);
    let rows = scene.rows(port, 20, ROW);
    scene.add(port, &[("position", "absolute"), ("top", "160px"), ("height", "32px")]);
    assert_eq!(scene.build().rect(rows[0]).1, 5);
}

#[test]
fn a_reversed_row_goes_to_the_column_it_is_told_and_keeps_it_when_the_rows_move() {
    let scene = || {
        let mut scene = Scene::default();
        let port = scene.port(&[("flex-direction", "row-reverse"), ("overflow", "auto")]);
        scene.rows(port, 10, &[("width", "64px"), ("height", "320px"), ("flex-shrink", "0")]);
        (scene.build(), port)
    };
    let (mut page, port) = scene();
    assert_eq!(page.column(port), 48);
    page.set(port, ScrollAxis::Columns, 0);
    assert_eq!(page.column(port), 0);
    let (mut page, port) = scene();
    page.set(port, ScrollAxis::Rows, 4);
    assert_eq!((page.column(port), page.offset(port)), (48, 4));
}

#[test]
fn scrolling_does_not_move_a_fixed_box_without_insets() {
    let mut scene = Scene::default();
    let port = scene.port(&[("overflow-y", "auto")]);
    scene.rows(port, 2, ROW);
    let wrapper = scene.add(port, &[("height", "160px"), ("flex-shrink", "0")]);
    let fixed = scene.add(wrapper, &[("position", "fixed"), ("width", "64px"), ("height", "16px")]);
    let mut page = scene.build();
    assert_eq!(page.rect(fixed), (4, 3, 8, 1));
    page.set(port, ScrollAxis::Rows, 2);
    assert_eq!((page.rect(wrapper).1, page.rect(fixed)), (1, (4, 3, 8, 1)));
}

#[test]
fn a_fixed_box_with_insets_stays_when_its_parent_moves() {
    let mut scene = Scene::default();
    let outer = scene.add(1, &[("position", "relative"), ("flex-shrink", "0")]);
    let parent = scene.add(outer, &[("height", "32px")]);
    let place = [("position", "fixed"), ("top", "160px"), ("left", "80px")];
    let fixed = scene.add(parent, &[&place[..], &[("width", "64px"), ("height", "16px")]].concat());
    let mut page = scene.build();
    prepend(&mut page, 1, outer, 3);
    assert_eq!((page.rect(parent).1, page.rect(fixed)), (3, (10, 10, 8, 1)));
}

/// A line of 20 columns with `css` in a view of 10, inside as many boxes as `wrappers` has.
fn long_line(wrappers: &[Css<'_>], css: Css<'_>) -> (Page, u64, u64) {
    line_in("auto", wrappers, css)
}

fn line_in(overflow: &str, wrappers: &[Css<'_>], css: Css<'_>) -> (Page, u64, u64) {
    let mut scene = Scene::default();
    let view = [("display", "block"), ("width", "80px"), ("overflow", overflow)];
    let port = scene.add(1, &[&view[..], &[("white-space", "nowrap")]].concat());
    let parent = wrappers.iter().fold(port, |parent, css| scene.add(parent, css));
    let line = 500;
    scene.operations.push(Mutation::CreateText {
        handle: handle(line),
        parent: handle(parent),
        text: text("0123456789abcdefghij"),
    });
    scene.operations.push(Mutation::Append { parent: handle(parent), child: handle(line) });
    scene.operations.push(Mutation::SetProperty {
        handle: handle(line),
        name: text("selectable"),
        value: PropertyValue::Bool(true),
    });
    if !css.is_empty() {
        scene.packets.push(record(1500, "line", css));
        scene.attached.push((line, [1500]));
    }
    (scene.build(), port, line)
}

#[test]
fn a_line_longer_than_its_box_shows_and_is_selected_to_its_end() {
    let block: Css<'_> = &[("display", "block")];
    let column: Css<'_> = &[("display", "flex"), ("flex-direction", "column")];
    let bare: Css<'_> = &[];
    let styled: Css<'_> = &[("flex-shrink", "0"), ("color", "#ff0000")];
    for wrappers in [&[] as &[Css<'_>], &[&[]], &[block], &[column, block]] {
        // Styled text is an inline box, as wide as what it holds; bare text is the line of its block.
        for (css, width) in [(bare, 10), (styled, 20)] {
            let (mut page, port, line) = long_line(wrappers, css);
            assert_eq!(page.placement(port).scroll_extent.width, 20, "{wrappers:?}");
            for (offset, shown) in [(4, "456789abcd"), (10, "abcdefghij")] {
                page.set(port, ScrollAxis::Columns, offset);
                let x = -i32::try_from(offset).expect("offset");
                assert_eq!(cells(page.placement(line).content_rect), (x, 0, 20, 1));
                assert_eq!(page.rect(line), (x, 0, width, 1), "{wrappers:?} {css:?}");
                assert_eq!(page.clipped(line), Some((0, 0, 10, 1)), "{wrappers:?}");
                let row = ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, 39));
                let columns = u16::try_from(VIEWPORT.columns).expect("columns");
                let options = FramePipelineOptions::new(columns).with_selection(Some(row));
                let frame = page.engine.commit_frame_with_options(options).expect("frame");
                let seen: String =
                    (0..40).map(|at| frame.screen().text_at(0, at).unwrap_or(" ")).collect();
                assert_eq!(seen.trim_end(), shown, "{wrappers:?} {css:?}");
                assert_eq!(frame.screen().copy_selection(row).trim_end(), shown);
            }
        }
    }
}

#[test]
fn what_a_box_hides_or_cuts_adds_nothing_to_the_scroller_around_it() {
    let hidden: Css<'_> = &[("display", "block"), ("overflow", "hidden")];
    let clipped: Css<'_> = &[("display", "block"), ("overflow-x", "clip")];
    let cut: Css<'_> =
        &[("display", "block"), ("overflow", "hidden"), ("text-overflow", "ellipsis")];
    for wrapper in [hidden, clipped, cut] {
        let (page, port, _) = long_line(&[wrapper], &[]);
        assert_eq!(page.placement(port).scroll_extent.width, 10, "{wrapper:?}");
    }
}

#[test]
fn a_box_deep_in_a_scroller_can_be_scrolled_to() {
    let mut scene = Scene::default();
    let port = scene.port(&[("overflow", "auto")]);
    let list = scene.add(port, &[("display", "flex"), ("flex-direction", "column")]);
    let rows = scene.rows(list, 3, &[("height", "16px"), ("flex-shrink", "0")]);
    scene.add(rows[1], &[("width", "640px"), ("height", "16px"), ("flex-shrink", "0")]);
    let mut page = scene.build();
    assert_eq!(page.placement(port).scroll_extent.width, 80);
    // The list solves only the row that changes; the wide one above it still counts.
    let program = PropertyValue::Integer(2);
    page.apply(vec![Mutation::SetStyle {
        handle: handle(rows[2]),
        name: text("height"),
        value: program,
    }]);
    assert_eq!(page.placement(port).scroll_extent.width, 80);
}

#[test]
fn a_scroller_leaves_out_the_absolute_boxes_it_does_not_contain() {
    let badge = [("position", "absolute"), ("left", "320px"), ("top", "320px")];
    let badge = [&badge[..], &[("width", "16px"), ("height", "16px")]].concat();
    // The badge is a child of the scroller, or of a row in a list in it.
    for deep in [false, true] {
        for contained in [false, true] {
            let mut scene = Scene::default();
            let frame = scene.add(1, &[("position", "relative"), ("height", "480px")]);
            let own = if contained { "relative" } else { "static" };
            let view = [("display", "flex"), ("flex-direction", "column"), ("overflow", "auto")];
            let size = [("width", "160px"), ("height", "80px"), ("position", own)];
            let port = scene.add(frame, &[&view[..], &size].concat());
            let list = scene.add(port, &[("display", "flex"), ("flex-direction", "column")]);
            let rows = scene.rows(list, 20, ROW);
            scene.add(rows[3], &[("width", "240px"), ("height", "16px"), ("flex-shrink", "0")]);
            let badge = scene.add(if deep { rows[3] } else { port }, &badge);
            let mut page = scene.build();
            let label = format!("deep: {deep}, contained: {contained}");
            if !contained {
                assert_eq!(page.placement(port).scroll_extent.width, 30, "{label}");
            }
            assert_eq!(page.rect(badge), (40, 20, 2, 1), "{label}");
            for (columns, rows_by) in [(0, 2), (0, 5), (6, 5), (6, 0)] {
                page.set(port, ScrollAxis::Columns, columns);
                page.set(port, ScrollAxis::Rows, rows_by);
                let (x, y) =
                    (i32::try_from(columns).expect("x"), i32::try_from(rows_by).expect("y"));
                let moved = if contained { (40 - x, 20 - y) } else { (40, 20) };
                let at = page.rect(badge);
                assert_eq!((at.0, at.1), moved, "{label} at {columns}, {rows_by}");
                assert_eq!((page.rect(rows[0]).0, page.rect(rows[0]).1), (-x, -y), "{label}");
            }
        }
    }
}

#[test]
fn an_absolute_box_that_a_scroller_does_not_move_follows_its_containing_block() {
    let mut scene = Scene::default();
    let frame =
        scene.add(1, &[("position", "relative"), ("height", "160px"), ("flex-shrink", "0")]);
    let port = scene.add(frame, &[("overflow-y", "auto"), ("height", "80px")]);
    let rows = scene.rows(port, 20, ROW);
    let badge = [("position", "absolute"), ("top", "0px"), ("width", "16px"), ("height", "16px")];
    let badge = scene.add(rows[1], &badge);
    let mut page = scene.build();
    page.set(port, ScrollAxis::Rows, 3);
    assert_eq!(page.rect(badge).1, 0);
    prepend(&mut page, 1, frame, 2);
    assert_eq!((page.rect(frame).1, page.rect(badge).1), (2, 2));
    page.set(port, ScrollAxis::Rows, 5);
    assert_eq!(page.rect(badge).1, 2);
}

#[test]
fn a_box_that_hides_its_overflow_cuts_a_long_line_at_its_edge() {
    let nested: Css<'_> = &[("display", "block")];
    let bold: Css<'_> = &[("font-weight", "700")];
    let (direct, inside): (&[Css<'_>], &[Css<'_>]) = (&[], &[nested]);
    let scenes = [("hidden", direct), ("hidden", inside), ("auto", direct), ("auto", inside)];
    for (overflow, wrappers) in scenes {
        for css in [&[] as Css<'_>, bold] {
            let (mut page, port, line) = line_in(overflow, wrappers, css);
            let label = format!("{overflow} {wrappers:?} {css:?}");
            assert_eq!(page.clipped(line), Some((0, 0, 10, 1)), "{label}");
            assert_eq!(page.first_row(), "0123456789", "{label}");
            // The second frame takes the line from the first.
            page.resize(VIEWPORT.columns);
            assert_eq!(page.first_row(), "0123456789", "{label}, again");
            page.set(port, ScrollAxis::Columns, 10);
            assert_eq!(page.first_row(), "abcdefghij", "{label}, scrolled");
        }
    }
}
