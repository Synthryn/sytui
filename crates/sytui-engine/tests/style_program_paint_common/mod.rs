use std::{fs, path::Path};
use sytui_engine::{AnsiColor, AnsiStyleTable, CommittedFrame, Engine, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

pub(crate) const RED_500: (u8, u8, u8) = (0xfb, 0x2c, 0x36);

pub(crate) const BLUE_500: (u8, u8, u8) = (0x2b, 0x7f, 0xff);

pub(crate) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

pub(crate) fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(crate) fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}

pub(crate) fn size(id: u64, columns: i64, rows: i64) -> [Mutation; 2] {
    [
        style(id, "width", PropertyValue::Integer(columns)),
        style(id, "height", PropertyValue::Integer(rows)),
    ]
}

pub(crate) fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

pub(crate) fn fixture_packets(index: u32) -> Vec<(u32, Vec<u8>)> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../packages/sytui/test/fixtures/tailwind-records/{index:02}.json"));
    let json = fs::read_to_string(path).expect("fixture");
    json.split("\"wireHex\"")
        .skip(1)
        .map(|rest| {
            let hex = rest.split('"').nth(1).expect("hex");
            let bytes: Vec<u8> = (0..hex.len())
                .step_by(2)
                .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).expect("hex digit"))
                .collect();
            let id = u32::from_le_bytes(bytes[8..12].try_into().expect("program id"));
            (id, bytes)
        })
        .collect()
}

pub(crate) fn fixture(index: u32) -> Vec<u8> {
    fixture_packets(index).swap_remove(0).1
}

pub(crate) fn push_text(out: &mut Vec<u8>, value: &str) {
    out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
    out.extend(value.as_bytes());
}

/// An unconditional class record with the same declaration metadata as official utilities.
pub(crate) fn record(program_id: u32, candidate: &str, declarations: &[(&str, &str)]) -> Vec<u8> {
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(program_id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, candidate);
    out.extend(u32::try_from(declarations.len()).expect("count").to_le_bytes());
    for (rule_order, (property, value)) in (1_u32..).zip(declarations) {
        push_text(&mut out, property);
        push_text(&mut out, value);
        out.push(0);
        push_text(&mut out, "utilities");
        for part in [0_u32, 1, 0, rule_order] {
            out.extend(part.to_le_bytes());
        }
    }
    out.push(0); // `and` of no children: unconditional
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "self");
    out.push(0); // empty filter
    out.extend(0_u32.to_le_bytes());
    out.extend(0_u32.to_le_bytes()); // no custom property defaults
    push_text(&mut out, "tailwindcss@4.3.5");
    push_text(&mut out, "");
    push_text(&mut out, "");
    out
}

pub(crate) fn engine_for(
    packets: Vec<Vec<u8>>,
    mut scene: Vec<Mutation>,
    attachments: &[(u64, &[u32])],
    columns: u32,
    rows: u32,
) -> Engine {
    let mut mutations = Vec::new();
    if !packets.is_empty() {
        mutations.push(Mutation::RegisterPrograms { packets });
    }
    mutations.append(&mut scene);
    for (node, programs) in attachments {
        mutations.push(Mutation::AttachPrograms {
            handle: handle(*node),
            program_ids: programs.to_vec(),
            theme_scope_id: 0,
        });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    engine.layout(LayoutViewport { columns, rows }).expect("layout");
    engine
}

pub(crate) fn commit(engine: &mut Engine, columns: u16) -> CommittedFrame {
    engine.commit_frame(columns).expect("cell frame")
}

pub(crate) fn background(frame: &CommittedFrame, row: usize, column: usize) -> AnsiColor {
    let style = frame.screen().cell(row, column).expect("cell").style();
    AnsiStyleTable::new().get(style).background
}

pub(crate) fn foreground(frame: &CommittedFrame, row: usize, column: usize) -> AnsiColor {
    let style = frame.screen().cell(row, column).expect("cell").style();
    AnsiStyleTable::new().get(style).foreground
}

pub(crate) const fn rgb((red, green, blue): (u8, u8, u8)) -> AnsiColor {
    AnsiColor::TrueColor { red, green, blue }
}

/// `over` at coverage `alpha / 255` on `under`, per channel, rounded to nearest.
pub(crate) fn composite(over: (u8, u8, u8), under: (u8, u8, u8), alpha: u8) -> (u8, u8, u8) {
    let coverage = f64::from(alpha) / 255.0;
    let channel = |over: u8, under: u8| {
        let value = f64::from(over) * coverage + f64::from(under) * (1.0 - coverage);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "the blend of two bytes is a byte"
        )]
        let byte = value.round() as u8;
        byte
    };
    (channel(over.0, under.0), channel(over.1, under.1), channel(over.2, under.2))
}

/// Root 1 holding box 2 (`columns` x `rows`) and, optionally, nested box 3.
pub(crate) fn boxed(columns: i64, rows: i64) -> Vec<Mutation> {
    let mut scene = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    scene.extend(size(1, 20, 8));
    scene.extend(size(2, columns, rows));
    scene
}

/// `shadow` and friends: root 1 is padded by two cells and white, so a 6x3 box 2 lies at
/// columns 2..=7 and rows 2..=4 and its shadow composites over known white cells.
pub(crate) fn shadowed(declaration: &str, background: &str) -> CommittedFrame {
    let mut scene = boxed(6, 3);
    scene.push(style(1, "padding", PropertyValue::Integer(2)));
    scene.push(style(1, "background", word("truecolor:ffffff")));
    scene.push(style(2, "background", word(background)));
    let mut engine = engine_for(
        vec![record(110, "shadow", &[("box-shadow", declaration)])],
        scene,
        &[(2, &[110])],
        20,
        8,
    );
    commit(&mut engine, 20)
}

pub(crate) const WHITE: (u8, u8, u8) = (255, 255, 255);

/// Commits `engine` and checks that the five cells of row 0 sample a red-500 to blue-500
/// gradient running left to right.
pub(crate) fn assert_red_to_blue(engine: &mut Engine) {
    let frame = commit(engine, 20);
    for column in 0..5_u32 {
        // The line is (0, y)..(5, y), so the centre of cell i lies at t = (i + 0.5) / 5.
        let t = (f64::from(column) + 0.5) / 5.0;
        let channel = |from: u8, to: u8| {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "an interpolated byte"
            )]
            let byte = (f64::from(from) + (f64::from(to) - f64::from(from)) * t).round() as u8;
            byte
        };
        let expected = (
            channel(RED_500.0, BLUE_500.0),
            channel(RED_500.1, BLUE_500.1),
            channel(RED_500.2, BLUE_500.2),
        );
        let column = usize::try_from(column).expect("column");
        let AnsiColor::TrueColor { red, green, blue } = background(&frame, 0, column) else {
            unreachable!(
                "cell {column} has no truecolor background: {:?}",
                engine.take_style_diagnostics()
            );
        };
        assert_eq!((red, green, blue), expected, "cell {column}");
    }
}
