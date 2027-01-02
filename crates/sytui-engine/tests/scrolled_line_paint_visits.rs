#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A line of scrolling paints what is in view. What is mounted above and below it costs the paint
//! of a frame nothing, however long the document is.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    Engine, LayoutViewport, NoGraphicsDeferral, PixelDimensions, SHARED_BLOCK, StageVisits,
    take_visits,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const ROOT: u64 = 1;
const SCROLLER: u64 = 2;
/// A rounded card of two rows with one centred line, which stands half a row off its cells, and
/// two lines of text below it.
const GROUP_LINES: u64 = 4;
const GROUPS_PER_BATCH: u64 = 200;

struct Page {
    engine: Engine,
    transaction: u64,
}

impl Page {
    fn new(lines: u64, pixel_layout: bool) -> Self {
        let mut engine = Engine::new();
        engine.set_cell_pixel_metrics(PixelDimensions::try_new(CELL.0, CELL.1).ok());
        engine.set_pixel_text(true);
        engine.set_pixel_layout(pixel_layout);
        let mut page = Self { engine, transaction: 0 };
        let (root, scroller) = (handle(ROOT), handle(SCROLLER));
        page.apply(vec![
            Mutation::CreateRoot { handle: root },
            style(root, "width", PropertyValue::Integer(COLUMNS.into())),
            style(root, "height", PropertyValue::Integer(ROWS.into())),
            Mutation::CreateView { handle: scroller, parent: root },
            style(scroller, "width", PropertyValue::Integer(COLUMNS.into())),
            style(scroller, "height", PropertyValue::Integer(ROWS.into())),
            style(scroller, "direction", text("column")),
            style(scroller, "overflow", text("scroll")),
            Mutation::Append { parent: root, child: scroller },
        ]);
        let groups = lines / GROUP_LINES;
        for first in (0..groups).step_by(usize::try_from(GROUPS_PER_BATCH).expect("batch")) {
            let batch = first..groups.min(first + GROUPS_PER_BATCH);
            page.apply(batch.flat_map(group).collect());
        }
        page
    }

    fn apply(&mut self, mut mutations: Vec<Mutation>) {
        self.transaction += 1;
        mutations.push(Mutation::Commit {
            transaction: TransactionId::new(self.transaction).expect("transaction"),
        });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
        self.engine.apply_batch(&batch).expect("batch applies");
    }

    /// What painting the frame scrolled to `row` visited.
    fn scrolled_to(&mut self, row: i64) -> StageVisits {
        self.apply(vec![Mutation::SetProperty {
            handle: handle(SCROLLER),
            name: BoundedText::try_from_str("offsetRow", MAX_TEXT_BYTES).expect("name"),
            value: PropertyValue::Integer(row),
        }]);
        let viewport = LayoutViewport { columns: COLUMNS.into(), rows: ROWS.into() };
        let layout = self.engine.layout(viewport).expect("layout");
        let _earlier = take_visits();
        let frame = kitty_frame_of(&mut self.engine, &layout, CELL, &NoGraphicsDeferral);
        let visits = take_visits();
        assert!(!surfaces(&frame).is_empty(), "the cards are drawn as pixels");
        visits
    }
}

fn group(index: u64) -> Vec<Mutation> {
    let scroller = handle(SCROLLER);
    let card = handle(10 + index * GROUP_LINES);
    let line = |offset: u64, parent, value: String| {
        let line = handle(10 + index * GROUP_LINES + offset);
        let text = BoundedText::try_from_str(&value, MAX_TEXT_BYTES).expect("line");
        [
            Mutation::CreateText { handle: line, parent, text },
            style(line, "flex-shrink", PropertyValue::Integer(0)),
            Mutation::Append { parent, child: line },
        ]
    };
    let mut mutations = vec![
        Mutation::CreateView { handle: card, parent: scroller },
        style(card, "height", PropertyValue::Integer(2)),
        style(card, "flex-shrink", PropertyValue::Integer(0)),
        style(card, "direction", text("row")),
        style(card, "align-items", text("center")),
        style(card, "radius", PropertyValue::Integer(8)),
        style(card, "background", text("blue")),
        Mutation::Append { parent: scroller, child: card },
    ];
    mutations.extend(line(1, card, "card".to_owned()));
    mutations.extend(line(2, scroller, "first".to_owned()));
    mutations.extend(line(3, scroller, "second".to_owned()));
    mutations
}

#[test]
fn a_scrolled_line_paints_the_same_work_however_long_the_document_is() {
    for pixel_layout in [false, true] {
        let visits = [200, 5_000, 20_000].map(|lines| {
            let mut page = Page::new(lines, pixel_layout);
            page.scrolled_to(80);
            // The middle and the end of the shortest page: what lies above counts as little as
            // what lies below.
            [81, 82, 150].map(|row| page.scrolled_to(row).paint)
        });
        assert!(visits[0].iter().all(|paint| *paint > 0), "paint counts what it visits");
        assert_eq!(visits[1], visits[2], "pixel layout: {pixel_layout}");
        // What is in view is looked for in whole blocks of boxes, and the shortest page is less
        // than one.
        for (long, short) in visits[2].iter().zip(visits[0]) {
            assert!(*long <= short + SHARED_BLOCK, "{long} and {short}, {pixel_layout}");
        }
    }
}
