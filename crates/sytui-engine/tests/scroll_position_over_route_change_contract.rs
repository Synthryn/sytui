#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A terminal tells its cell size and its graphics after the first frames, and a font zoom changes
//! them later. The layout is then solved anew, and every scroll container stays where it stood.

mod handle_fixture;
use handle_fixture::handle;

use sytui_engine::{Engine, LayoutViewport, PixelDimensions};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const PORT_ROWS: u32 = 4;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn height(node: u64, rows: i64) -> Mutation {
    style(node, "height", PropertyValue::Integer(rows))
}

fn scroll_to(rows: i64) -> Mutation {
    let value = PropertyValue::Integer(rows);
    Mutation::SetProperty { handle: handle(1), name: text("offsetRow"), value }
}

fn row(node: u64, rows: i64) -> [Mutation; 3] {
    [
        Mutation::CreateView { handle: handle(node), parent: handle(1) },
        height(node, rows),
        style(node, "flex-shrink", PropertyValue::Integer(0)),
    ]
}

/// A scroll container four rows high, and what the terminal told about itself so far.
struct Scene {
    engine: Engine,
    transaction: u64,
}

impl Scene {
    /// With six children of two rows, nodes 2 to 7.
    fn new(follow_end: bool) -> Self {
        let mut mutations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "direction", PropertyValue::Text(text("column"))),
            style(1, "width", PropertyValue::Integer(20)),
            height(1, i64::from(PORT_ROWS)),
            style(1, "overflow-y", PropertyValue::Text(text("scroll"))),
            Mutation::SetProperty {
                handle: handle(1),
                name: text("followEnd"),
                value: PropertyValue::Bool(follow_end),
            },
        ];
        mutations.extend((2..8).flat_map(|node| row(node, 2)));
        let mut scene = Self { engine: Engine::new(), transaction: 0 };
        scene.apply(mutations);
        scene
    }

    fn apply(&mut self, mut mutations: Vec<Mutation>) {
        self.transaction += 1;
        let transaction = TransactionId::new(self.transaction).expect("transaction");
        mutations.push(Mutation::Commit { transaction });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
        self.engine.apply_batch(&batch).expect("batch applies");
    }

    fn told(&mut self, route: Route) {
        tell(&mut self.engine, route);
    }

    fn offset(&mut self) -> u32 {
        offset(&mut self.engine)
    }
}

/// The cell size, and whether layout is in fractions of a pixel.
type Route = (Option<(u32, u32)>, bool);

const CELLS: Route = (None, false);
const MEASURED: Route = (Some((10, 22)), false);
const PIXELS: Route = (Some((10, 22)), true);
const ZOOMED: Route = (Some((15, 31)), true);

fn tell(engine: &mut Engine, (cell, pixel_layout): Route) {
    engine.set_cell_pixel_metrics(
        cell.map(|(width, height)| PixelDimensions::try_new(width, height).expect("cell size")),
    );
    engine.set_pixel_text(pixel_layout);
    engine.set_pixel_layout(pixel_layout);
}

fn offset(engine: &mut Engine) -> u32 {
    let layout =
        engine.layout(LayoutViewport { columns: 20, rows: PORT_ROWS }).expect("layout solves");
    layout.placements.all().iter().find(|item| item.id == 1).expect("container").scroll_offset.rows
}

/// Every change of route that a terminal can bring about.
const CHANGES: [(Route, Route); 5] =
    [(CELLS, MEASURED), (CELLS, PIXELS), (PIXELS, ZOOMED), (ZOOMED, PIXELS), (PIXELS, CELLS)];

/// The offset after `before`, one layout per step, and `last` in the frame of the changed route.
fn over_change(
    (from, to): (Route, Route),
    follow_end: bool,
    before: &[Vec<Mutation>],
    last: Vec<Mutation>,
) -> u32 {
    let mut scene = Scene::new(follow_end);
    scene.told(from);
    scene.offset();
    for step in before {
        scene.apply(step.clone());
        scene.offset();
    }
    scene.told(to);
    scene.apply(last);
    scene.offset()
}

#[test]
fn a_container_at_its_end_stays_there() {
    for change in CHANGES {
        // Asked for the end once; the content that grew then moved it along.
        let grown = [vec![scroll_to(8)], vec![height(7, 5)]];
        assert_eq!(over_change(change, true, &grown, vec![]), 11, "{change:?}");
        let more = vec![height(7, 6)];
        assert_eq!(over_change(change, true, &grown, more), 12, "{change:?}");
    }
}

#[test]
fn a_reader_keeps_the_row_that_growing_content_pushed_down() {
    for change in CHANGES {
        for follow_end in [false, true] {
            let read = [vec![scroll_to(5)], vec![height(2, 6)]];
            assert_eq!(over_change(change, follow_end, &read, vec![]), 9, "{change:?}");
            let above = vec![height(3, 3)];
            assert_eq!(over_change(change, follow_end, &read, above), 10, "{change:?}");
        }
    }
}

#[test]
fn a_scroll_asked_for_in_the_same_frame_wins() {
    for change in CHANGES {
        // The same offset as asked for before: the content has moved the container since.
        let read = [vec![scroll_to(5)], vec![height(2, 6)]];
        for asked in [5, 0, 7] {
            let to = over_change(change, true, &read, vec![scroll_to(asked)]);
            assert_eq!(i64::from(to), asked, "{change:?}");
        }
    }
}

#[test]
fn content_that_got_shorter_in_the_same_frame_ends_the_offset_at_its_end() {
    for change in CHANGES {
        let read = [vec![scroll_to(5)], vec![height(2, 6)]];
        let shorter = (2..6)
            .map(|node| Mutation::Remove { parent: handle(1), child: handle(node) })
            .collect();
        assert_eq!(over_change(change, true, &read, shorter), 0, "{change:?}");
        let one_less = vec![height(7, 1), height(6, 1), height(5, 1), height(4, 1), height(3, 1)];
        assert_eq!(over_change(change, false, &read, one_less), 7, "{change:?}");
    }
}

#[test]
fn a_dropped_frame_with_another_route_leaves_the_place_to_the_next_one() {
    for (from, to) in CHANGES {
        let mut scene = Scene::new(true);
        scene.told(from);
        scene.offset();
        for step in [vec![scroll_to(5)], vec![height(2, 6)]] {
            scene.apply(step);
            scene.offset();
        }
        let mut dropped = scene.engine.fork_for_commit();
        tell(&mut dropped, to);
        assert_eq!(offset(&mut dropped), 9);
        scene.engine.reclaim_layout(dropped);
        assert_eq!(scene.offset(), 9, "{from:?} {to:?}");
    }
}
