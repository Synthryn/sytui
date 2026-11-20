#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Translucent text inside an opaque rounded box is a layer of its own. The box under it stays
//! cells with corner pixels, so every fill a cell paints inside the box still shows: the box's
//! own, the background of a text run, a flat box. This is what a child terminal frame with dim
//! and inverse runs lays out.

use sytui_engine::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, LayoutViewport,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 20;
const ROWS: u16 = 6;
const CARD: AnsiColor = AnsiColor::TrueColor { red: 0x20, green: 0x40, blue: 0x80 };
const INVERSE: AnsiColor = AnsiColor::TrueColor { red: 0, green: 0xff, blue: 0 };
const BAND: AnsiColor = AnsiColor::TrueColor { red: 0x30, green: 0x30, blue: 0x30 };
/// The text row sits one cell inside the card: "ab", dim "c d", then "ef" on its own background.
const TEXT_ROW: usize = 1;
const PLAIN: usize = 1;
const DIM_GLYPH: usize = 3;
const DIM_BLANK: usize = 4;
const INVERSE_RUN: usize = 6;
/// The flat box fills the row below the text.
const BAND_ROW: usize = 2;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(bounded(value))
}

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: bounded(name), value }
}

/// A rounded card on a dark root holding one row of three text runs and, below it, a flat box.
fn frame() -> CommittedFrame {
    let (root, card, row, plain, dim, inverse, band) = (1, 2, 3, 4, 5, 6, 7);
    let label = |node, value| Mutation::CreateText {
        handle: handle(node),
        parent: handle(row),
        text: bounded(value),
    };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(root) },
        Mutation::CreateView { handle: handle(card), parent: handle(root) },
        Mutation::CreateView { handle: handle(row), parent: handle(card) },
        label(plain, "ab"),
        label(dim, "c d"),
        label(inverse, "ef"),
        Mutation::CreateView { handle: handle(band), parent: handle(card) },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(card, "width", PropertyValue::Integer(14)),
        style(card, "height", PropertyValue::Integer(4)),
        style(card, "padding", PropertyValue::Integer(1)),
        style(card, "radius", PropertyValue::Integer(16)),
        style(card, "background", text("truecolor:204080")),
        style(row, "direction", text("row")),
        style(row, "width", PropertyValue::Integer(12)),
        style(row, "height", PropertyValue::Integer(1)),
        // Cell text, whose cell backgrounds these tests are about.
        style(plain, "fontFamily", text("mono")),
        style(dim, "fontFamily", text("mono")),
        style(inverse, "fontFamily", text("mono")),
        style(plain, "foreground", text("truecolor:ffffff")),
        style(dim, "foreground", text("truecolor:ffff00")),
        style(dim, "opacity", PropertyValue::Integer(153)),
        style(inverse, "foreground", text("truecolor:000000")),
        style(inverse, "background", text("truecolor:00ff00")),
        style(band, "width", PropertyValue::Integer(12)),
        style(band, "height", PropertyValue::Integer(1)),
        style(band, "background", text("truecolor:303030")),
    ];
    for (parent, child) in
        [(row, plain), (row, dim), (row, inverse), (card, row), (card, band), (root, card)]
    {
        mutations.push(Mutation::Append { parent: handle(parent), child: handle(child) });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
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
        observed(u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(COLUMNS),
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("graphics frame")
}

fn background(frame: &CommittedFrame, row: usize, column: usize) -> AnsiColor {
    AnsiStyleTable::new().get(frame.screen().cell(row, column).expect("cell").style()).background
}

/// The alpha of every image pixel the terminal draws over one cell.
fn alphas_over(frame: &CommittedFrame, row: usize, column: usize) -> Vec<u8> {
    let left = i64::try_from(column).expect("column") * i64::from(CELL.0);
    let top = i64::try_from(row).expect("row") * i64::from(CELL.1);
    let mut alphas = Vec::new();
    for placement in frame.graphics().placements() {
        let destination = placement.destination();
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("placement resource");
        for y in top..top + i64::from(CELL.1) {
            for x in left..left + i64::from(CELL.0) {
                let (x, y) = (x - i64::from(destination.x), y - i64::from(destination.y));
                if x < 0
                    || y < 0
                    || x >= i64::from(destination.width)
                    || y >= i64::from(destination.height)
                {
                    continue;
                }
                let offset =
                    usize::try_from((y * i64::from(resource.width()) + x) * 4).expect("offset");
                alphas.push(resource.rgba()[offset + 3]);
            }
        }
    }
    alphas
}

/// Whether the terminal shows the cell's own background: no image pixel lies over it.
fn shows_cell_background(frame: &CommittedFrame, row: usize, column: usize) -> bool {
    alphas_over(frame, row, column).iter().all(|alpha| *alpha == 0)
}

#[test]
fn dim_text_does_not_change_the_background_behind_it() {
    let frame = frame();
    for column in [PLAIN, DIM_GLYPH, DIM_BLANK] {
        assert_eq!(background(&frame, TEXT_ROW, column), CARD, "column {column}");
    }
    assert!(shows_cell_background(&frame, TEXT_ROW, PLAIN), "plain text is cells on the card");
    assert!(
        shows_cell_background(&frame, TEXT_ROW, DIM_BLANK),
        "a blank of the dim run is the card's own cell"
    );
    let ink = alphas_over(&frame, TEXT_ROW, DIM_GLYPH);
    assert!(
        ink.iter().any(|alpha| *alpha != 0) && ink.iter().all(|alpha| *alpha != u8::MAX),
        "the dim glyph is translucent ink and nothing opaque: {ink:?}"
    );
}

#[test]
fn a_run_with_its_own_background_beside_dim_text_shows_that_background() {
    let frame = frame();
    assert_eq!(background(&frame, TEXT_ROW, INVERSE_RUN), INVERSE);
    assert!(shows_cell_background(&frame, TEXT_ROW, INVERSE_RUN));
}

#[test]
fn a_flat_box_beside_dim_text_keeps_its_fill() {
    let frame = frame();
    for column in [1, 6, 12] {
        assert_eq!(background(&frame, BAND_ROW, column), BAND, "column {column}");
        assert!(shows_cell_background(&frame, BAND_ROW, column), "column {column}");
    }
}
