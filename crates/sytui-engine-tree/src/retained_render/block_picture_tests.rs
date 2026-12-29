use sytui_protocol::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use crate::{Engine, FramePipelineOptions, LayoutViewport};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn name(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, 64).expect("name")
}

/// The canvas encoding of one filled square `side` logical pixels wide at the origin.
fn square(side: i32) -> Vec<u8> {
    let mut bytes = vec![1, 1, 0, 1, 255, 0, 0, 255, 0, 5, 0];
    for (tag, x, y) in [(0, 0, 0), (1, side, 0), (1, side, side), (1, 0, side)] {
        bytes.push(tag);
        bytes.extend((x * 256).to_le_bytes());
        bytes.extend((y * 256).to_le_bytes());
    }
    bytes.push(4);
    bytes
}

/// An engine holding a 4x1 canvas whose drawing is `shapes`.
fn canvas_of(shapes: &[u8]) -> Engine {
    let (root, canvas) = (handle(1), handle(2));
    let style = |property: &str, value: i64| Mutation::SetStyle {
        handle: canvas,
        name: name(property),
        value: PropertyValue::Integer(value),
    };
    let property = |property: &str, value: PropertyValue| Mutation::SetProperty {
        handle: canvas,
        name: name(property),
        value,
    };
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::CreateView { handle: canvas, parent: root },
                    Mutation::Append { parent: root, child: canvas },
                    style("width", 4),
                    style("height", 1),
                    property(
                        "canvas.paths",
                        PropertyValue::Bytes(
                            BoundedBytes::try_from_slice(shapes, 1024).expect("bytes"),
                        ),
                    ),
                    property("canvas.alt", PropertyValue::Text(name("art"))),
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("batch applies");
    engine.layout(LayoutViewport { columns: 8, rows: 1 }).expect("layout");
    engine
}

/// The canvas's row of the next frame.
fn row(engine: &mut Engine, graphics_pending: bool) -> String {
    let options = FramePipelineOptions { graphics_pending, ..FramePipelineOptions::new(8) };
    let frame = engine.commit_frame_with_options(options).expect("frame");
    let screen = frame.composite().screen();
    (0..4).map(|column| screen.text_at(0, column).unwrap_or(" ")).collect()
}

#[test]
fn a_canvas_without_graphics_is_drawn_as_blocks_and_an_empty_one_says_its_name() {
    // A cell is 8 logical pixels across and 16 down, so a square 8 wide is a cell's upper half.
    assert_eq!(drawn(&square(8)), "▀   ");
    // At 12 wide it inks the whole first cell, drawn as its background, and half of the second.
    assert_eq!(drawn(&square(12)), " ▌  ");
    assert_eq!(drawn(&[1, 0, 0]), "art ");
}

fn drawn(shapes: &[u8]) -> String {
    row(&mut canvas_of(shapes), false)
}

#[test]
fn a_canvas_stays_blank_while_graphics_are_being_proved() {
    let mut engine = canvas_of(&square(8));
    assert!(engine.has_cell_fallbacks(), "a repaint follows the proof");
    assert_eq!(row(&mut engine, true), "    ");
    assert_eq!(row(&mut engine, false), "▀   ");
}

#[test]
fn a_faint_drawing_stays_on_cells() {
    let mut faint = square(8);
    faint[7] = 32;
    assert_eq!(drawn(&faint), "▀   ");
}
