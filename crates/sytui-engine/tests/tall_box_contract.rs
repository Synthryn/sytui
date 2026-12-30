#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A bordered box many screens tall keeps its border, its corners and its fill, and what it
//! costs follows the screen rather than the box.

use std::collections::HashSet;

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, GraphicsFrameResource, LayoutViewport,
    PaintResourceRef, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const CELL: (u32, u32) = (18, 38);
const COLUMNS: u16 = 100;
const ROWS: u16 = 30;
const SCREEN: (u32, u32) = (1800, 1140);
const ROOT: u64 = 1;
const SCROLLER: u64 = 2;
const CARD: u64 = 3;
const LINE: [u8; 4] = [0xff, 0, 0, 0xff];
const FILL: [u8; 4] = [0x20, 0x40, 0x80, 0xff];

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(bounded(value))
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: bounded(name), value }
}

fn cells(node: u64, name: &str, value: i64) -> Mutation {
    style(node, name, PropertyValue::Integer(value))
}

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

/// A rounded, bordered and filled card `rows` tall in a scroll area over the whole screen.
fn page(rows: i64) -> Engine {
    let mut engine = Engine::new();
    let view = |node, parent| Mutation::CreateView { handle: handle(node), parent: handle(parent) };
    let append = |parent, child| Mutation::Append { parent: handle(parent), child: handle(child) };
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: handle(ROOT) },
            view(SCROLLER, ROOT),
            view(CARD, SCROLLER),
            append(ROOT, SCROLLER),
            append(SCROLLER, CARD),
            cells(ROOT, "width", COLUMNS.into()),
            cells(ROOT, "height", ROWS.into()),
            cells(SCROLLER, "width", COLUMNS.into()),
            cells(SCROLLER, "height", ROWS.into()),
            style(SCROLLER, "direction", text("column")),
            style(SCROLLER, "overflow", text("scroll")),
            cells(CARD, "width", COLUMNS.into()),
            cells(CARD, "height", rows),
            cells(CARD, "flex-shrink", 0),
            style(CARD, "background", text("truecolor:204080")),
            style(CARD, "border", text("truecolor:ff0000")),
            cells(CARD, "borderWidth", 1),
            cells(CARD, "radius", 8),
        ],
    );
    engine
}

fn scroll(engine: &mut Engine, transaction: u64, rows: i64) {
    let offset = Mutation::SetProperty {
        handle: handle(SCROLLER),
        name: bounded("offsetRow"),
        value: PropertyValue::Integer(rows),
    };
    apply(engine, transaction, vec![offset]);
}

fn commit(engine: &mut Engine) -> CommittedFrame {
    let layout = engine
        .layout(LayoutViewport { columns: COLUMNS.into(), rows: ROWS.into() })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(CELL.0, CELL.1),
        observed(SCREEN.0, SCREEN.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame")
}

/// The image pixel shown at a device pixel, topmost first; `None` where only cells are.
fn image(frame: &CommittedFrame, x: u32, y: u32) -> Option<[u8; 4]> {
    frame.graphics().placements().iter().rev().find_map(|placement| {
        let at = placement.destination();
        let (dx, dy) = (x.checked_add_signed(-at.x)?, y.checked_add_signed(-at.y)?);
        if dx >= at.width || dy >= at.height {
            return None;
        }
        let resource =
            frame.graphics().resources().iter().find(|r| r.resource() == placement.resource())?;
        let offset = usize::try_from((dy * resource.width() + dx) * 4).ok()?;
        resource.rgba()[offset..offset + 4].try_into().ok()
    })
}

fn image_pixels(frame: &CommittedFrame) -> u32 {
    frame.graphics().resources().iter().map(|r| r.width() * r.height()).sum()
}

/// The identities of the images on screen: the terminal keeps one it already has.
fn images(frame: &CommittedFrame) -> HashSet<PaintResourceRef> {
    frame.graphics().resources().iter().map(GraphicsFrameResource::resource).collect()
}

#[test]
fn a_card_many_screens_tall_keeps_its_border_at_every_scroll_position() {
    for (transaction, rows) in (2..).zip([40, 300, 800, 2_000]) {
        let mut engine = page(rows);
        let top = commit(&mut engine);
        assert_eq!(image(&top, 900, 0), Some(LINE), "{rows} rows: the top line");
        assert_ne!(image(&top, 0, 0), Some(LINE), "{rows} rows: the corner is round");
        let end = rows - i64::from(ROWS);
        for (step, offset) in (0..).zip([0, 1, end / 2, end - 1]) {
            scroll(&mut engine, transaction + step, offset);
            let frame = commit(&mut engine);
            for y in [600, SCREEN.1 / 2 + 1, SCREEN.1 - 60] {
                for x in [0, SCREEN.0 - 1] {
                    assert_eq!(image(&frame, x, y), Some(LINE), "{rows} rows at {offset}: {x},{y}");
                }
                assert_eq!(image(&frame, 900, y), Some(FILL), "{rows} rows at {offset}: {y}");
            }
        }
        scroll(&mut engine, transaction + 4, end);
        let last = commit(&mut engine);
        assert_eq!(image(&last, 900, SCREEN.1 - 1), Some(LINE), "{rows} rows: the last line");
        assert_ne!(image(&last, 0, SCREEN.1 - 1), Some(LINE), "{rows} rows: the last corner");
    }
}

#[test]
fn the_images_of_a_tall_card_are_bounded_by_the_screen() {
    for rows in [100, 300, 800, 2_000] {
        let mut engine = page(rows);
        for (transaction, offset) in (2..).zip([0, 5, 17, 41, rows - i64::from(ROWS)]) {
            scroll(&mut engine, transaction, offset);
            let pixels = image_pixels(&commit(&mut engine));
            assert!(pixels > 0, "{rows} rows at {offset}: the card is drawn");
            assert!(
                pixels <= 2 * SCREEN.0 * SCREEN.1,
                "{rows} rows at {offset}: {pixels} pixels of images"
            );
        }
    }
}

/// The box a long list keeps its rows in, as tall as the paint domain and past it.
#[test]
fn a_row_of_scrolling_sends_at_most_one_new_part() {
    for rows in [300, 2_000] {
        let mut engine = page(rows);
        scroll(&mut engine, 2, 100);
        let mut known = images(&commit(&mut engine));
        assert!(!known.is_empty(), "{rows} rows: the card is drawn");
        for step in 1..=20 {
            scroll(&mut engine, 2 + u64::try_from(step).expect("step"), 100 + step);
            let shown = images(&commit(&mut engine));
            let new = shown.difference(&known).count();
            assert!(new <= 1, "{rows} rows, row {step}: {new} new images");
            known.extend(shown);
        }
    }
}

#[test]
fn a_translucent_card_many_screens_tall_keeps_its_border() {
    let mut engine = page(300);
    apply(&mut engine, 2, vec![cells(CARD, "opacity", 128)]);
    let frame = commit(&mut engine);
    let line = image(&frame, 0, 600).expect("the border is drawn");
    assert!(line[0] > 100 && line[2] < 20, "{line:?}");
    assert!(image_pixels(&frame) <= 2 * SCREEN.0 * SCREEN.1);
}
