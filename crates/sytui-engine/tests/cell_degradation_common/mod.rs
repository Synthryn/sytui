#![allow(dead_code, reason = "each test binary uses a subset of the helpers")]
use sytui_engine::{
    AnsiCapabilities, AnsiColorDepth, AnsiEncodeOptions, Engine, FramePipelineOptions,
    LayoutViewport,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CustomPaintColor, HostHandle, MAX_TEXT_BYTES, Mutation,
    MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, StyleGradientStop,
    StyleGradientValue, StylePaintColor, TransactionId,
};

pub(crate) const DEPTHS: [AnsiColorDepth; 4] = [
    AnsiColorDepth::TrueColor,
    AnsiColorDepth::Ansi256,
    AnsiColorDepth::Ansi16,
    // NO_COLOR: the shape must survive without any color.
    AnsiColorDepth::Monochrome,
];

pub(crate) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(crate) fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

pub(crate) fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: bounded(name), value }
}

pub(crate) fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(bounded(value))
}

pub(crate) fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

pub(crate) fn size(node: HostHandle, columns: i64, rows: i64) -> [Mutation; 2] {
    [style(node, "width", int(columns)), style(node, "height", int(rows))]
}

pub(crate) fn gradient(stops: &[(u16, StylePaintColor)]) -> PropertyValue {
    let stops = stops
        .iter()
        .map(|(position, color)| StyleGradientStop::new(*position, *color).expect("stop"))
        .collect();
    PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient")))
}

pub(crate) fn engine_for(mut mutations: Vec<Mutation>, columns: u32, rows: u32) -> Engine {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns, rows }).expect("layout");
    engine
}

pub(crate) fn options(columns: u16, depth: AnsiColorDepth) -> FramePipelineOptions {
    FramePipelineOptions::new(columns).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities { color_depth: depth, ..AnsiCapabilities::supported() },
        ..AnsiEncodeOptions::default()
    })
}

/// The ANSI bytes of one frame, with the frame they encode.
pub(crate) fn render(
    mut engine: Engine,
    columns: u16,
    depth: AnsiColorDepth,
) -> (String, sytui_engine::CommittedFrame) {
    let frame = engine.commit_frame_with_options(options(columns, depth)).expect("cell frame");
    (String::from_utf8_lossy(frame.ansi().bytes()).into_owned(), frame)
}

/// The SGR parameter lists of every `ESC [ ... m` sequence, in output order.
pub(crate) fn sgr_lists(ansi: &str) -> Vec<Vec<String>> {
    let mut lists = Vec::new();
    let mut rest = ansi;
    while let Some(start) = rest.find("\x1b[") {
        rest = &rest[start + 2..];
        let end = rest.find(|c: char| ('@'..='~').contains(&c)).expect("terminated sequence");
        if rest[end..].starts_with('m') {
            lists.push(rest[..end].split(';').map(str::to_owned).collect());
        }
        rest = &rest[end + 1..];
    }
    lists
}

/// Background colors of every cell write, in output order, as SGR color specs.
pub(crate) fn backgrounds(ansi: &str) -> Vec<String> {
    sgr_lists(ansi)
        .into_iter()
        .filter_map(|list| {
            let position = list.iter().position(|part| part == "48")?;
            let kind = list.get(position + 1)?;
            let count = if kind == "2" { 3 } else { 1 };
            Some(list[position..=position + count + 1].join(";"))
        })
        .collect()
}

/// The 256-color palette entry for an xterm index. The sixteen standard slots
/// hold the engine's documented quantization palette (terminals theme their
/// own); the color cube and gray ramp are the xterm definitions.
pub(crate) fn xterm_rgb(index: u8) -> (u8, u8, u8) {
    const ANSI16: [(u8, u8, u8); 16] = [
        (0, 0, 0),
        (128, 0, 0),
        (0, 128, 0),
        (128, 128, 0),
        (0, 0, 128),
        (128, 0, 128),
        (0, 128, 128),
        (192, 192, 192),
        (128, 128, 128),
        (255, 0, 0),
        (0, 255, 0),
        (255, 255, 0),
        (92, 92, 255),
        (255, 0, 255),
        (0, 255, 255),
        (255, 255, 255),
    ];
    match index {
        0..=15 => ANSI16[usize::from(index)],
        16..=231 => {
            let level = |step: u8| if step == 0 { 0 } else { 55 + 40 * step };
            let cube = index - 16;
            (level(cube / 36), level(cube / 6 % 6), level(cube % 6))
        }
        _ => {
            let gray = 8 + 10 * (index - 232);
            (gray, gray, gray)
        }
    }
}

/// The palette entry nearest (squared RGB distance, lowest index on a tie) to an
/// RGB color: the 16 standard colors for `Ansi16`, all 256 for `Ansi256`.
pub(crate) fn nearest_index(color: (u8, u8, u8), depth: AnsiColorDepth) -> u8 {
    let entries: u16 = if depth == AnsiColorDepth::Ansi16 { 16 } else { 256 };
    let distance = |index: u8| {
        let (red, green, blue) = xterm_rgb(index);
        let channel = |left: u8, right: u8| u32::from(left.abs_diff(right)).pow(2);
        channel(red, color.0) + channel(green, color.1) + channel(blue, color.2)
    };
    (0..entries)
        .map(|index| u8::try_from(index).expect("palette index"))
        .min_by_key(|index| (distance(*index), *index))
        .expect("palette")
}

pub(crate) fn color(red: u8, green: u8, blue: u8) -> CustomPaintColor {
    CustomPaintColor { red, green, blue, alpha: 255 }
}
