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

const COLUMNS: u16 = 20;
const ROWS: u16 = 6;
const INPUT: u64 = 2;
const CARD: u64 = 3;

fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

fn property(name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: handle(INPUT), name: text(name), value }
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

/// A focused input above a translucent card, which the pixel route draws as an image.
fn scene() -> Engine {
    let value = || PropertyValue::Text(text("hello"));
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "direction", PropertyValue::Text(text("column"))),
            style(1, "width", integer(i64::from(COLUMNS))),
            style(1, "height", integer(i64::from(ROWS))),
            Mutation::CreateText { handle: handle(INPUT), parent: handle(1), text: text("hello") },
            style(INPUT, "width", integer(i64::from(COLUMNS))),
            style(INPUT, "height", integer(1)),
            property("value", value()),
            property("semanticRole", PropertyValue::Text(text("textbox"))),
            property("inputFocused", PropertyValue::Bool(true)),
            property("inputCursor", integer(5)),
            Mutation::Append { parent: handle(1), child: handle(INPUT) },
            Mutation::CreateView { handle: handle(CARD), parent: handle(1) },
            style(CARD, "width", integer(8)),
            style(CARD, "height", integer(2)),
            style(CARD, "radius", integer(6)),
            style(CARD, "background", PropertyValue::Text(text("#0000ffcc"))),
            Mutation::Append { parent: handle(1), child: handle(CARD) },
        ],
    );
    engine
}

fn frame(engine: &mut Engine, pixels: bool) -> CommittedFrame {
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout");
    let options = FramePipelineOptions::new(COLUMNS);
    if !pixels {
        return engine.commit_frame(COLUMNS).expect("cell frame");
    }
    let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(160, 96).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");
    engine.commit_frame_with_pixel_geometry(options, geometry).expect("pixel frame")
}

/// `bytes` without each stretch from `open` through the next `close`.
fn without(mut bytes: String, open: &str, close: &str) -> String {
    while let Some(start) = bytes.find(open) {
        let end = start + bytes[start..].find(close).expect("closed sequence") + close.len();
        bytes.replace_range(start..end, "");
    }
    bytes
}

/// Whether these bytes hold only images placed between a cursor save and restore, and sequences
/// that leave the cursor where it is.
fn leaves_the_cursor(bytes: &str) -> bool {
    without(without(bytes.to_owned(), "\x1b_G", "\x1b\\"), "\x1b7", "\x1b8")
        .replace("\x1b[?2026h", "")
        .replace("\x1b[?2026l", "")
        .replace("\x1b[5n", "")
        .is_empty()
}

/// Where a terminal leaves its cursor after these bytes, as zero-based row and column, if it is
/// shown; `before` is where the previous frame left it.
fn shown_cursor(output: &[u8], before: Option<(usize, usize)>) -> Option<(usize, usize)> {
    let output = std::str::from_utf8(output).expect("ascii frame");
    let Some((head, tail)) = output.rsplit_once("\x1b[?25h") else {
        return before.filter(|_| leaves_the_cursor(output));
    };
    assert!(leaves_the_cursor(tail), "moved or hidden after it was shown: {tail:?}");
    let (row, column) = head.strip_suffix('H')?.rsplit_once("\x1b[")?.1.split_once(';')?;
    Some((row.parse::<usize>().ok()? - 1, column.parse::<usize>().ok()? - 1))
}

#[test]
fn every_frame_with_a_focused_input_ends_with_the_cursor_on_the_caret_cell() {
    for pixels in [false, true] {
        let mut engine = scene();
        let mut terminal =
            NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024).expect("terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", COLUMNS, ROWS, 8, 16, 160, 96)
            .expect("graphics evidence");
        let mut shown = None;
        let changes = [
            ("first frame", vec![], (0, 5)),
            ("caret move", vec![property("inputCursor", integer(2))], (0, 2)),
            // Past the last cell of the text, so no cell carries the caret.
            ("caret to the end", vec![property("inputCursor", integer(5))], (0, 5)),
            (
                "typing",
                vec![
                    property("value", PropertyValue::Text(text("heXllo"))),
                    property("inputCursor", integer(3)),
                    Mutation::SetText { handle: handle(INPUT), text: text("heXllo") },
                ],
                (0, 3),
            ),
            (
                "a change elsewhere",
                vec![style(CARD, "background", PropertyValue::Text(text("#00ff00cc")))],
                (0, 3),
            ),
        ];
        for (transaction, (name, mutations, caret)) in (2..).zip(changes) {
            if !mutations.is_empty() {
                apply(&mut engine, transaction, mutations);
            }
            let frame = frame(&mut engine, pixels);
            assert_eq!(!frame.graphics().placements().is_empty(), pixels, "{name}: route");
            terminal
                .write_committed_graphics_frame(
                    frame.ansi().bytes(),
                    pixels.then(|| frame.graphics()),
                    8,
                    &AtomicBool::new(false),
                )
                .expect("output");
            let output = terminal.take_output(usize::MAX).expect("output");
            shown = shown_cursor(&output, shown);
            assert_eq!(shown, Some(caret), "{name}, pixels: {pixels}");
        }
    }
}

#[test]
fn a_caret_colour_is_said_again_when_the_terminal_may_have_replaced_it() {
    const CARET: &str = "\x1b]12;#ff8800\x1b\\";
    let mut terminal = NativeTerminal::new_probing_for_test();
    let cancel = AtomicBool::new(false);
    let mut written_after = |frame: &[u8], input: &[u8]| {
        terminal.write_frame(frame, 8, &cancel).expect("frame");
        let _frame = terminal.take_output(1 << 20).expect("output");
        super::probes::answer_with(&mut terminal, input);
        String::from_utf8(terminal.take_output(1 << 20).expect("output")).expect("ascii")
    };
    let caret = CARET.as_bytes();
    for (frame, input, restated) in [
        (&b"no caret"[..], &b"\x1b[I"[..], false),
        (caret, b"\x1b[I", true),
        (caret, b"\x1b[?997;2n", true),
        (caret, b"\x1b[O", false),
        (caret, b"x", false),
        (b"\x1b]12;red\x07", b"\x1b[I", false),
        (b"\x1b]12;#ff88001\x07", b"\x1b[I", false),
        (caret, b"\x1b[I", true),
        // The caret left the page and the terminal's own colour is back.
        (b"\x1b]112\x1b\\", b"\x1b[I", false),
    ] {
        let written = written_after(frame, input);
        let case = format!("{:?} after {:?}", String::from_utf8_lossy(input), frame);
        assert_eq!(written.contains(CARET), restated, "{case}: {written:?}");
    }
}
