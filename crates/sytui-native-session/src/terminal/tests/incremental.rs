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

/// What keeps a card `CARD_ROWS` tall in a list with too little room.
#[derive(Clone, Copy)]
enum Card {
    /// A given height that does not shrink.
    Rigid,
    /// Its own rows of text, as in an app.
    Filled,
}

/// The cards are translucent so each is one whole surface: an opaque rounded box is pixels
/// only at its corners.
fn scene(kind: Card) -> Engine {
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
            style(node, "radius", integer(4 + 3 * index)),
            style(node, "background", PropertyValue::Text(text("#0000ffcc"))),
            Mutation::Append { parent: handle(LIST), child: handle(node) },
        ]);
        match kind {
            Card::Rigid => operations.extend([
                style(node, "height", integer(CARD_ROWS)),
                style(node, "flex-shrink", integer(0)),
            ]),
            Card::Filled => {
                operations.push(style(node, "direction", PropertyValue::Text(text("column"))));
                for line in 0..u64::try_from(CARD_ROWS).expect("rows") {
                    let label = handle(10 * node + line);
                    operations.extend([
                        Mutation::CreateText {
                            handle: label,
                            parent: handle(node),
                            text: text("row"),
                        },
                        Mutation::Append { parent: handle(node), child: label },
                    ]);
                }
            }
        }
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
    uploads_only_what_changed(Card::Rigid);
    uploads_only_what_changed(Card::Filled);
}

fn uploads_only_what_changed(kind: Card) {
    let mut engine = scene(kind);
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

    apply(&mut engine, 5, vec![style(11, "background", PropertyValue::Text(text("#00ff00cc")))]);
    assert_eq!(
        uploads(&mut terminal, &frame(&mut engine)),
        1,
        "one recolored card uploads exactly one image"
    );
}

struct Unlimited;

impl sytui_engine::RichStyleBudget for Unlimited {
    fn reserve(&mut self, _additional: usize) -> sytui_engine::EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> sytui_engine::EngineResult<()> {
        Ok(())
    }
}

/// Two panels of 4 MiB decoded each: one frame's upload budget admits only one.
const WIDE_COLUMNS: u16 = 128;
const WIDE_ROWS: u16 = 128;

fn wide_scene() -> Engine {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", PropertyValue::Text(text("column"))),
        style(1, "width", integer(i64::from(WIDE_COLUMNS))),
        style(1, "height", integer(i64::from(WIDE_ROWS))),
    ];
    // Different colors: identical surfaces would share one content-addressed upload.
    // Translucent: an opaque rounded panel would be pixels only at its corners.
    for (node, color) in [(10_u64, "#0000ffcc"), (11, "#00ff00cc")] {
        operations.extend([
            Mutation::CreateView { handle: handle(node), parent: handle(1) },
            style(node, "width", integer(i64::from(WIDE_COLUMNS))),
            style(node, "height", integer(i64::from(WIDE_ROWS / 2))),
            style(node, "radius", integer(8)),
            style(node, "background", PropertyValue::Text(text(color))),
            Mutation::Append { parent: handle(1), child: handle(node) },
        ]);
    }
    let mut engine = Engine::new();
    apply(&mut engine, 1, operations);
    engine
}

/// Commit under the terminal's own verdict on which uploads it defers.
fn frame_for(engine: &mut Engine, terminal: &NativeTerminal) -> CommittedFrame {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(WIDE_COLUMNS), rows: u32::from(WIDE_ROWS) })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(u32::from(WIDE_COLUMNS) * 8, u32::from(WIDE_ROWS) * 16)
                .expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");
    let mut options = FramePipelineOptions::new(WIDE_COLUMNS);
    options.ansi.capabilities.color_depth = sytui_engine::AnsiColorDepth::TrueColor;
    engine
        .commit_frame_with_rich_budget(options, Some(&geometry), &mut Unlimited, terminal)
        .expect("frame")
}

#[test]
fn a_surface_over_the_upload_budget_is_painted_by_cells_until_it_lands() {
    let mut engine = wide_scene();
    let mut terminal =
        NativeTerminal::new_injected(WIDE_COLUMNS, WIDE_ROWS, 64 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", WIDE_COLUMNS, WIDE_ROWS, 8, 16, 1024, 2048)
        .expect("graphics evidence");

    let first = frame_for(&mut engine, &terminal);
    assert_eq!(first.graphics().placements().len(), 2, "both panels are promoted to graphics");
    let painted_rows = |frame: &CommittedFrame| {
        String::from_utf8_lossy(frame.ansi().bytes()).matches("48;2;").count()
    };
    assert!(painted_rows(&first) > 0, "the deferred panel is drawn by cells, not left blank");
    assert_eq!(uploads(&mut terminal, &first), 1, "the budget admits one 4 MiB upload");

    // Any later revision: the first panel is resident, the second now fits.
    apply(&mut engine, 2, vec![style(1, "padding", integer(0))]);
    let second = frame_for(&mut engine, &terminal);
    assert_eq!(uploads(&mut terminal, &second), 1, "the deferred panel uploads next");
    let third = frame_for(&mut engine, &terminal);
    assert_eq!(
        painted_rows(&third),
        0,
        "once every image is resident the cells leave both surfaces to graphics"
    );
}
