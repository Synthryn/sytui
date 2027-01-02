#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Layout in fractions of a device pixel: where graphics draw the frames, boxes stand at their CSS
//! pixels and not on the cell grid.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use std::collections::BTreeMap;

use sytui_engine::{
    CommittedFrame, ComputedValue, Engine, FocusDirection, FocusGeometry, FocusQuery, FocusTarget,
    FramePipelineOptions, HitRegion, InteractionRect, LayoutRect, LayoutResult, LayoutViewport,
    NoGraphicsDeferral, PixelDimensions, ScreenPoint, ScreenSelection, ScrollAxis, ScrollCommand,
    ScrollIntent,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

/// The cell of a 16 px font at a scale where no class of the spacing scale is whole cells.
const TALL: (u32, u32) = (10, 22);

/// A length as the class compiler lowers `pixels` CSS pixels.
fn px(pixels: usize) -> PropertyValue {
    text(&format!("sum({pixels},0,0,0,0,0)"))
}

fn engine(mut mutations: Vec<Mutation>, pixel_layout: bool) -> Engine {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine
        .set_cell_pixel_metrics(Some(PixelDimensions::try_new(TALL.0, TALL.1).expect("cell size")));
    engine.set_pixel_layout(pixel_layout);
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn viewport() -> LayoutViewport {
    LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) }
}

/// A root that fills the screen, with `styles`.
fn root(styles: &[(&str, PropertyValue)]) -> Vec<Mutation> {
    let root = handle(1);
    let size = [("width", i64::from(COLUMNS)), ("height", i64::from(ROWS))];
    let size =
        size.into_iter().map(|(name, cells)| style(root, name, PropertyValue::Integer(cells)));
    let mut mutations = vec![Mutation::CreateRoot { handle: root }];
    mutations.extend(size);
    mutations.extend(styles.iter().map(|(name, value)| style(root, name, value.clone())));
    mutations
}

/// Six `size-4` squares with `gap-0.5` in a `p-4` row.
fn squares() -> Vec<Mutation> {
    let mut mutations = root(&[
        ("direction", text("row")),
        ("padding-left", px(16)),
        ("padding-top", px(16)),
        ("column-gap", px(2)),
    ]);
    for square in (2..8).map(handle) {
        mutations.extend([
            Mutation::CreateView { handle: square, parent: handle(1) },
            style(square, "width", px(16)),
            style(square, "height", px(16)),
            style(square, "background", text("blue")),
            Mutation::Append { parent: handle(1), child: square },
        ]);
    }
    mutations
}

fn boxes(frame: &CommittedFrame) -> Vec<(i32, i32, u32, u32)> {
    let placements = frame.graphics().placements().iter();
    let mut boxes: Vec<_> = placements
        .map(|placement| placement.destination())
        .map(|rect| (rect.x, rect.y, rect.width, rect.height))
        .collect();
    boxes.sort_unstable();
    boxes
}

#[test]
fn squares_stand_at_the_pixels_a_browser_puts_them_at() {
    let frame = kitty_frame_on(&mut engine(squares(), true), TALL, &NoGraphicsDeferral);
    let starts = [22, 47, 72, 96, 121, 146];
    // Every square starts and ends on a whole pixel, so rounding leaves some a pixel narrower.
    let ends = [44, 69, 94, 118, 143, 168];
    let squares: Vec<_> = starts
        .into_iter()
        .zip(ends)
        .map(|(start, end): (i32, i32)| (start, 22, start.abs_diff(end), 22))
        .collect();
    assert_eq!(boxes(&frame), squares);
}

#[test]
fn computed_lengths_are_told_in_cells_and_css_pixels() {
    let told = |engine: &Engine, node: u64, property: &str| {
        let values = engine.computed_values(handle(node)).expect("values");
        let value = values.into_iter().find(|(name, _)| name == property).expect("property").1;
        let Some(ComputedValue::Length(length)) = value else { panic!("no length: {value:?}") };
        (length.cells, length.pixels)
    };
    let mut engine = engine(squares(), true);
    let names = |engine: &Engine| {
        let values = engine.computed_values(handle(2)).expect("values");
        let mut names: Vec<_> = values.into_iter().map(|(name, _)| name).collect();
        names.sort_unstable();
        names
    };
    let before = names(&engine);
    engine.layout(viewport()).expect("layout");
    assert_eq!(before, names(&engine), "a node without a layout names the same properties");
    // 16 CSS pixels are 22 of the device's, in a cell of 10 by 22.
    assert_eq!(told(&engine, 2, "width"), (Some(2.2), 16.0));
    assert_eq!(told(&engine, 2, "height"), (Some(1.0), 16.0));
    assert_eq!(told(&engine, 1, "padding-left"), (Some(2.2), 16.0));
    assert_eq!(told(&engine, 1, "column-gap"), (Some(0.28), 2.0));
}

#[test]
fn the_cell_route_and_a_host_that_did_not_ask_keep_the_cell_grid() {
    let layout = |pixels: bool, measured: bool| {
        let mut engine = engine(squares(), pixels);
        let cell = PixelDimensions::try_new(TALL.0, TALL.1).expect("cell size");
        engine.set_cell_pixel_metrics(measured.then_some(cell));
        engine.layout(viewport()).expect("layout").placements
    };
    assert!(layout(true, true).exact().is_some());
    assert!(layout(false, true).exact().is_none());
    assert_eq!(layout(true, false), layout(false, false));
    assert!(layout(true, false).exact().is_none());
}

/// The pixels of the frame's first picture, column by column.
fn columns(frame: &CommittedFrame) -> Vec<Vec<[u8; 4]>> {
    let picture = frame.graphics().resources().first().expect("picture");
    let width = usize::try_from(picture.width()).expect("width");
    let (pixels, _) = picture.rgba().as_chunks::<4>();
    (0..width).map(|x| pixels.iter().skip(x).step_by(width).copied().collect()).collect()
}

/// The text "Hamburg" 5 CSS pixels in, which is 7 pixels into a cell of ten, with `styles`.
fn word(styles: &[(&str, PropertyValue)]) -> Vec<Mutation> {
    let mut mutations = root(&[("padding-left", px(5)), ("padding-top", px(5))]);
    mutations.extend([
        Mutation::CreateText {
            handle: handle(2),
            parent: handle(1),
            text: BoundedText::try_from_str("Hamburg", MAX_TEXT_BYTES).expect("text"),
        },
        style(handle(2), "foreground", text("white")),
        style(handle(2), "align-self", text("start")),
        Mutation::SetProperty {
            handle: handle(2),
            name: BoundedText::try_from_str("selectable", MAX_TEXT_BYTES).expect("name"),
            value: PropertyValue::Bool(true),
        },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ]);
    mutations.extend(styles.iter().map(|(name, value)| style(handle(2), name, value.clone())));
    mutations
}

#[test]
fn monospace_text_goes_with_its_box_and_code_stays_in_the_terminals_cells() {
    let draw =
        |styles: &[_]| kitty_frame_on(&mut engine(word(styles), true), TALL, &NoGraphicsDeferral);
    let label = draw(&[("fontFamily", text("mono"))]);
    // Seven characters of a cell each.
    assert_eq!(boxes(&label), [(7, 7, 70, 22)]);
    let code = draw(&[("fontFamily", text("mono")), ("white-space", text("pre"))]);
    assert_eq!(boxes(&code), []);
    assert_eq!(code.screen().text_at(0, 1), Some("H"));

    let mut marked = word(&[("fontFamily", text("mono"))]);
    marked.push(Mutation::SetProperty {
        handle: handle(2),
        name: BoundedText::try_from_str("inCells", MAX_TEXT_BYTES).expect("name"),
        value: PropertyValue::Bool(true),
    });
    let gutter = kitty_frame_on(&mut engine(marked, true), TALL, &NoGraphicsDeferral);
    assert_eq!(boxes(&gutter), []);
    assert_eq!(gutter.screen().text_at(0, 1), Some("H"));
}

#[test]
fn a_selection_covers_the_words_where_they_are_drawn() {
    let mutations = word(&[]);
    let draw = |selection: Option<ScreenSelection>| {
        let mut engine = engine(mutations.clone(), true);
        let layout = engine.layout(viewport()).expect("layout");
        let options = FramePipelineOptions { selection, ..FramePipelineOptions::new(COLUMNS) };
        kitty_frame_with(&mut engine, &layout, TALL, options, &NoGraphicsDeferral)
    };
    let last = usize::from(COLUMNS) - 1;
    let row = ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, last));
    let (plain, selected) = (draw(None), draw(Some(row)));
    assert_eq!(boxes(&plain), boxes(&selected));
    let (before, after) = (columns(&plain), columns(&selected));
    let bare: Vec<_> = (0..before.len())
        .filter(|&x| before[x].iter().any(|pixel| pixel[3] > 0) && before[x] == after[x])
        .collect();
    assert!(bare.is_empty(), "of {} columns, these have ink and no fill: {bare:?}", before.len());
}

/// The square drawn under the middle of a cell.
fn drawn_at(squares: &[(i32, i32, u32, u32)], column: i64, row: i64) -> Option<HostHandle> {
    let middle = |cell: i64, size: u32| cell * i64::from(size) + i64::from(size / 2);
    let (x, y) = (middle(column, TALL.0), middle(row, TALL.1));
    let covers =
        |start: i32, size: u32, at: i64| (0..i64::from(size)).contains(&(at - i64::from(start)));
    let square = squares.iter().position(|(left, top, width, height)| {
        covers(*left, *width, x) && covers(*top, *height, y)
    })?;
    Some(handle(2 + u64::try_from(square).expect("square")))
}

#[test]
fn the_pointer_and_the_arrow_keys_reach_the_box_that_is_drawn_there() {
    let mut engine = engine(squares(), true);
    let layout = engine.layout(viewport()).expect("layout");
    let squares = boxes(&kitty_frame_of(&mut engine, &layout, TALL, &NoGraphicsDeferral));
    let regions: Vec<_> = (2..8)
        .map(|node| {
            let square =
                layout.placements.all().iter().find(|item| item.id == node).expect("placement");
            let LayoutRect { x, y, width, height } = square.rect;
            let rect = InteractionRect::new(x.into(), y.into(), width, height);
            HitRegion::new(handle(node), handle(node), rect)
        })
        .collect();
    engine.replace_hit_regions(&regions).expect("regions");
    for (column, row) in (0..i64::from(ROWS)).flat_map(|row| (0..24).map(move |at| (at, row))) {
        let hit = engine.hit_test(column, row).expect("hit test").map(|hit| hit.target());
        assert_eq!(hit, drawn_at(&squares, column, row), "column {column}, row {row}");
    }

    let targets: Vec<_> = (2..8).map(FocusTarget::new).collect();
    let query = FocusQuery::new(layout.placements.all(), &targets, 2, FocusDirection::Right);
    let next = FocusGeometry::candidates(&query).expect("candidates");
    assert_eq!(next.iter().map(|item| item.id).collect::<Vec<_>>(), [3, 4, 5, 6, 7]);
}

/// Deterministic xorshift so a failing seed reproduces.
struct Rng(u64);

impl Rng {
    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % u64::try_from(bound).expect("bound")).expect("index")
    }

    fn pick<'a>(&mut self, words: &[&'a str]) -> &'a str {
        words[self.below(words.len())]
    }
}

/// Views 2..=5 in the root, a view 6 and 7 in the first two, and a text in each of 3..=7.
const PARENTS: [(u64, u64); 6] = [(2, 1), (3, 1), (4, 1), (5, 1), (6, 2), (7, 3)];

fn change(rng: &mut Rng) -> (u64, &'static str, PropertyValue) {
    let node = 1 + u64::try_from(rng.below(7)).expect("node");
    let align = ["start", "center", "end", "stretch"];
    let (name, value) = match rng.below(10) {
        0 => ("direction", text(rng.pick(&["row", "column"]))),
        1 => ("align-items", text(rng.pick(&align))),
        2 => ("justify-content", text(rng.pick(&["start", "center", "space-between"]))),
        3 => ("padding-left", px(rng.below(20))),
        4 => ("padding-top", px(rng.below(12))),
        5 => ("column-gap", px(rng.below(9))),
        6 => ("row-gap", px(rng.below(9))),
        7 => ("flex-grow", PropertyValue::Integer(i64::from(rng.below(2) == 1))),
        8 => ("height", px(8 + rng.below(40))),
        _ => ("width", px(8 + rng.below(120))),
    };
    // The root keeps the size of the screen.
    let node = if matches!(name, "width" | "height") { node.max(2) } else { node };
    (node, name, value)
}

fn tree(styles: &BTreeMap<(u64, &'static str), PropertyValue>) -> Vec<Mutation> {
    let mut mutations = root(&[]);
    for (node, parent) in PARENTS {
        let label = node + 10;
        mutations.extend([
            Mutation::CreateView { handle: handle(node), parent: handle(parent) },
            style(handle(node), "background", text(if node % 2 == 0 { "blue" } else { "red" })),
            Mutation::CreateText {
                handle: handle(label),
                parent: handle(node),
                text: BoundedText::try_from_str("quick brown fox", MAX_TEXT_BYTES).expect("text"),
            },
            style(handle(label), "foreground", text("white")),
            style(handle(label), "fontFamily", text(if node % 3 == 0 { "mono" } else { "sans" })),
            Mutation::Append { parent: handle(node), child: handle(label) },
            Mutation::Append { parent: handle(parent), child: handle(node) },
        ]);
    }
    mutations.extend(
        styles.iter().map(|((node, name), value)| style(handle(*node), name, value.clone())),
    );
    mutations
}

type Picture = ((i32, i32, u32, u32), Vec<u8>);

/// What a frame shows: its cells, and each picture where it is.
fn shown(engine: &mut Engine, layout: &LayoutResult) -> (Vec<String>, Vec<Picture>) {
    let frame = kitty_frame_of(engine, layout, TALL, &NoGraphicsDeferral);
    let cells = (0..usize::from(ROWS))
        .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
        .map(|(row, column)| frame.screen().text_at(row, column).unwrap_or_default().to_owned())
        .collect();
    let graphics = frame.graphics();
    let pictures = graphics.placements().iter().map(|placement| {
        let rect = placement.destination();
        let resource = graphics
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("the placement's picture");
        ((rect.x, rect.y, rect.width, rect.height), resource.rgba().to_vec())
    });
    (cells, pictures.collect())
}

#[test]
fn an_updated_layout_is_the_one_a_fresh_tree_gets() {
    for seed in 1..=12 {
        let mut rng = Rng(seed * 0x9e37_79b9);
        let mut styles = BTreeMap::new();
        let mut updated = engine(tree(&styles), true);
        updated.layout(viewport()).expect("first layout");
        for step in 2..=16 {
            let mut mutations = Vec::new();
            for _ in 0..=rng.below(3) {
                let (node, name, value) = change(&mut rng);
                styles.insert((node, name), value.clone());
                mutations.push(style(handle(node), name, value));
            }
            let transaction = TransactionId::new(step).expect("transaction");
            mutations.push(Mutation::Commit { transaction });
            let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
            updated.apply_batch(&batch).expect("batch applies");

            let mut fresh = engine(tree(&styles), true);
            let (one, other) = (updated.layout(viewport()), fresh.layout(viewport()));
            let (one, other) = (one.expect("updated"), other.expect("fresh"));
            let rects = |layout: &LayoutResult| {
                let (_, exact) = layout.placements.exact().expect("solved in pixels");
                exact.all().iter().map(|p| (p.id, p.rect, p.content_rect)).collect::<Vec<_>>()
            };
            assert_eq!(rects(&one), rects(&other), "seed {seed}, step {step}: {styles:?}");
            let same = shown(&mut updated, &one) == shown(&mut fresh, &other);
            assert!(same, "seed {seed}, step {step} draws something else: {styles:?}");
        }
    }
}

/// A row that grows above a scrolled view by a part of a cell moves nothing that shows.
#[test]
fn content_growing_above_a_scrolled_view_leaves_what_it_shows_on_its_pixels() {
    let mut mutations = root(&[("overflow-y", text("scroll"))]);
    mutations.push(Mutation::SetProperty {
        handle: handle(1),
        name: BoundedText::try_from_str("offsetRow", MAX_TEXT_BYTES).expect("name"),
        value: PropertyValue::Integer(5),
    });
    for row in 2..12 {
        mutations.extend([
            Mutation::CreateView { handle: handle(row), parent: handle(1) },
            style(handle(row), "height", px(40)),
            style(handle(row), "flex-shrink", PropertyValue::Integer(0)),
            Mutation::Append { parent: handle(1), child: handle(row) },
        ]);
    }
    let mut engine = engine(mutations, true);
    let tops = |layout: &LayoutResult| {
        let (_, exact) = layout.placements.exact().expect("solved in pixels");
        exact
            .all()
            .iter()
            .filter(|box_| (4..12).contains(&box_.id))
            .map(|box_| box_.rect.y)
            .collect()
    };
    let before: Vec<i32> = tops(&engine.layout(viewport()).expect("layout"));
    // 110 pixels are scrolled away and a row is 55 high, so the third row is the first to show.
    assert_eq!(before.first(), Some(&0));
    for (step, height) in [(2, 45), (3, 33), (4, 61)] {
        let transaction = TransactionId::new(step).expect("transaction");
        let grown = vec![style(handle(2), "height", px(height)), Mutation::Commit { transaction }];
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, grown).expect("batch");
        engine.apply_batch(&batch).expect("batch applies");
        let after: Vec<i32> = tops(&engine.layout(viewport()).expect("layout"));
        assert_eq!(after, before, "the first row is {height} CSS pixels high");
    }
}

/// A wheel report passes over no row: a box 1.6 rows high is told as two, and shows one whole.
#[test]
fn a_wheel_report_moves_no_further_than_the_whole_rows_a_box_shows() {
    for (height, told, step) in [(16, 1, 1), (26, 2, 1), (32, 2, 2), (48, 3, 3), (160, 10, 3)] {
        let (port, content) = (handle(2), handle(3));
        let mut mutations = root(&[]);
        mutations.extend([
            Mutation::CreateView { handle: port, parent: handle(1) },
            style(port, "height", px(height)),
            style(port, "flex-shrink", PropertyValue::Integer(0)),
            style(port, "overflow-y", text("scroll")),
            Mutation::Append { parent: handle(1), child: port },
            Mutation::CreateView { handle: content, parent: port },
            style(content, "height", px(960)),
            style(content, "flex-shrink", PropertyValue::Integer(0)),
            Mutation::Append { parent: port, child: content },
        ]);
        let mut engine = engine(mutations, true);
        let layout = engine.layout(viewport()).expect("layout");
        let placed = layout.placements.of_node(2).expect("placed");
        assert_eq!(placed.content_rect.height, told, "{height} CSS pixels in cells");
        let report = ScrollCommand {
            node: 3,
            axis: ScrollAxis::Rows,
            intent: ScrollIntent::Wheel(1),
            at_micros: 0,
            scope: None,
        };
        let moved = engine.run_scroll_commands(&[report], &layout, true);
        let offsets: Vec<u32> = moved.iter().map(|request| request.offset).collect();
        assert_eq!(offsets, [step], "{height} CSS pixels");
    }
}
