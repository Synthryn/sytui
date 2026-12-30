#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A translucent panel is drawn as pixels together with its text. Scrolled, it keeps the pixels
//! that stay on screen, so a row of scrolling sends the terminal little more than that row.

use std::collections::HashSet;

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, GraphicsFrameResource, LayoutViewport,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 100;
const ROWS: u16 = 40;
const SCREEN: (u32, u32) = (800, 640);
const ROOT: u64 = 1;
const SCROLLER: u64 = 2;
const PANEL: u64 = 3;
const PANEL_ROWS: u64 = 90;

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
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

/// Ninety rows of text on a half translucent panel, in a scroll area of forty rows.
fn page() -> Engine {
    let mut engine = Engine::new();
    engine.set_pixel_text(true);
    let word = |value: &str| PropertyValue::Text(bounded(value));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(ROOT) },
        cells(ROOT, "width", COLUMNS.into()),
        cells(ROOT, "height", ROWS.into()),
    ];
    for (node, parent) in [(SCROLLER, ROOT), (PANEL, SCROLLER)] {
        mutations.extend([
            Mutation::CreateView { handle: handle(node), parent: handle(parent) },
            Mutation::Append { parent: handle(parent), child: handle(node) },
            cells(node, "width", COLUMNS.into()),
            style(node, "direction", word("column")),
        ]);
    }
    mutations.extend([
        cells(SCROLLER, "height", ROWS.into()),
        style(SCROLLER, "overflow", word("scroll")),
        cells(PANEL, "height", i64::try_from(PANEL_ROWS).expect("rows")),
        cells(PANEL, "flex-shrink", 0),
        cells(PANEL, "opacity", 128),
        style(PANEL, "background", word("truecolor:204080")),
        // Text without a colour stays cells.
        style(PANEL, "foreground", word("truecolor:ffffff")),
    ]);
    for row in 0..PANEL_ROWS {
        let node = 10 + row;
        mutations.extend([
            Mutation::CreateText {
                handle: handle(node),
                parent: handle(PANEL),
                text: bounded(&format!("row {row} of the panel, with a few more words")),
            },
            Mutation::Append { parent: handle(PANEL), child: handle(node) },
        ]);
    }
    apply(&mut engine, 1, mutations);
    engine
}

fn scrolled(engine: &mut Engine, transaction: u64, row: i64) -> CommittedFrame {
    let offset = Mutation::SetProperty {
        handle: handle(SCROLLER),
        name: bounded("offsetRow"),
        value: PropertyValue::Integer(row),
    };
    apply(engine, transaction, vec![offset]);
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

#[test]
fn a_row_of_scrolling_sends_a_small_part_of_a_translucent_panel() {
    let mut engine = page();
    let mut known = HashSet::new();
    for step in 0..12 {
        let frame = scrolled(&mut engine, 2 + step, 4 + i64::try_from(step).expect("row"));
        let resources = frame.graphics().resources();
        let light = |resource: &GraphicsFrameResource| {
            resource.rgba().as_chunks::<4>().0.iter().any(|pixel| pixel[0] > 0x80)
        };
        assert!(resources.iter().all(light), "step {step}: the text is in the pictures");
        let sent: u32 = resources
            .iter()
            .filter(|resource| known.insert(resource.resource()))
            .map(|resource| resource.width() * resource.height())
            .sum();
        if step > 0 {
            assert!(sent <= SCREEN.0 * SCREEN.1 / 4, "step {step}: {sent} new pixels");
        }
    }
}
