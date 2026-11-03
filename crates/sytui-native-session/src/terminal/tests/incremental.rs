//! Engine-to-terminal counting proofs: bytes cross the wire only for content
//! the terminal has not been sent.

use std::sync::atomic::AtomicBool;

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

use super::super::NativeTerminal;
use super::support::*;

const COLUMNS: u16 = 10;
const ROWS: u16 = 6;
const CARD_ROWS: i64 = 2;
const LIST: u64 = 2;

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn integer(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

/// Five scrolling cards, three visible, each with its own corner radius.
fn scene() -> Engine {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(LIST), parent: handle(1) },
        style(1, "direction", PropertyValue::Text(text("column"))),
        style(1, "width", integer(i64::from(COLUMNS))),
        style(1, "height", integer(i64::from(ROWS))),
        style(LIST, "direction", PropertyValue::Text(text("column"))),
        style(LIST, "width", integer(i64::from(COLUMNS))),
        style(LIST, "height", integer(i64::from(ROWS))),
        style(LIST, "overflow", PropertyValue::Text(text("scroll"))),
        Mutation::Append { parent: handle(1), child: handle(LIST) },
    ];
    for index in 0..5_i64 {
        let node = 10 + u64::try_from(index).expect("index");
        operations.extend([
            Mutation::CreateView { handle: handle(node), parent: handle(LIST) },
            style(node, "width", integer(i64::from(COLUMNS))),
            style(node, "height", integer(CARD_ROWS)),
            style(node, "radius", integer(4 + 3 * index)),
            style(node, "background", PropertyValue::Text(text("blue"))),
            Mutation::Append { parent: handle(LIST), child: handle(node) },
        ]);
    }
    let mut engine = Engine::new();
    apply(&mut engine, 1, operations);
    engine
}

fn frame(engine: &mut Engine) -> CommittedFrame {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(80, 96).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");
    engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("frame")
}

/// Write `frame` to the terminal and count the image uploads it caused.
fn uploads(terminal: &mut NativeTerminal, frame: &CommittedFrame) -> usize {
    terminal
        .write_committed_graphics_frame(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            8,
            &AtomicBool::new(false),
        )
        .expect("graphics output");
    let output = terminal.take_output(usize::MAX).expect("output");
    output.windows(4).filter(|window| *window == b"a=t,").count()
}

#[test]
fn moves_and_scrolls_upload_nothing_and_one_changed_card_uploads_once() {
    let mut engine = scene();
    let mut terminal =
        NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", COLUMNS, ROWS, 8, 16, 80, 96)
        .expect("graphics evidence");

    assert_eq!(uploads(&mut terminal, &frame(&mut engine)), 3, "each visible card uploads once");

    apply(&mut engine, 2, vec![style(LIST, "padding-left", integer(3))]);
    assert_eq!(uploads(&mut terminal, &frame(&mut engine)), 0, "a move re-places resident images");

    apply(&mut engine, 3, vec![style(LIST, "padding-left", integer(0))]);
    assert_eq!(uploads(&mut terminal, &frame(&mut engine)), 0, "and so does moving back");

    apply(
        &mut engine,
        4,
        vec![Mutation::SetProperty {
            handle: handle(LIST),
            name: text("offsetRow"),
            value: integer(CARD_ROWS),
        }],
    );
    assert_eq!(
        uploads(&mut terminal, &frame(&mut engine)),
        1,
        "a one-card scroll uploads only the card that enters"
    );

    apply(&mut engine, 5, vec![style(11, "background", PropertyValue::Text(text("green")))]);
    assert_eq!(
        uploads(&mut terminal, &frame(&mut engine)),
        1,
        "one recolored card uploads exactly one image"
    );
}
