#![expect(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Attached Tailwind programs painted on cells: composited alpha, corner glyphs, border
//! widths and colour, gradient sampling, the shadow approximation and padded boxes. Every
//! expectation is computed from the authored colours and geometry, never from the engine's own
//! conversions.

use std::{fs, path::Path};

use sytui_engine::{AnsiColor, AnsiStyleTable, CommittedFrame, Engine, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StylePaintColor, TransactionId,
};

const RED_500: (u8, u8, u8) = (0xfb, 0x2c, 0x36);
const BLUE_500: (u8, u8, u8) = (0x2b, 0x7f, 0xff);
const BG_RED_500_HALF: u32 = 10;
const ROUNDED_FULL: u32 = 16;
const SHADOW_MD: u32 = 17;
const P4: u32 = 6;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}

fn size(id: u64, columns: i64, rows: i64) -> [Mutation; 2] {
    [
        style(id, "width", PropertyValue::Integer(columns)),
        style(id, "height", PropertyValue::Integer(rows)),
    ]
}

fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

/// The wire packets of every program of an official fixture, with their program ids.
fn fixture_packets(index: u32) -> Vec<(u32, Vec<u8>)> {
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

/// The wire packet of the first program of an official fixture.
fn fixture(index: u32) -> Vec<u8> {
    fixture_packets(index).swap_remove(0).1
}

/// Every program of the fixtures, as registrable packets and the ids to attach.
fn composed(indices: &[u32]) -> (Vec<Vec<u8>>, Vec<u32>) {
    fixture_packets_of(indices).into_iter().map(|(id, packet)| (packet, id)).unzip()
}

fn fixture_packets_of(indices: &[u32]) -> Vec<(u32, Vec<u8>)> {
    indices.iter().flat_map(|index| fixture_packets(*index)).collect()
}

fn push_text(out: &mut Vec<u8>, value: &str) {
    out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
    out.extend(value.as_bytes());
}

/// An unconditional class record with the same declaration metadata as official utilities.
fn record(program_id: u32, candidate: &str, declarations: &[(&str, &str)]) -> Vec<u8> {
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

fn engine_for(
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

fn commit(engine: &mut Engine, columns: u16) -> CommittedFrame {
    engine.commit_frame(columns).expect("cell frame")
}

fn background(frame: &CommittedFrame, row: usize, column: usize) -> AnsiColor {
    let style = frame.screen().cell(row, column).expect("cell").style();
    AnsiStyleTable::new().get(style).background
}

fn foreground(frame: &CommittedFrame, row: usize, column: usize) -> AnsiColor {
    let style = frame.screen().cell(row, column).expect("cell").style();
    AnsiStyleTable::new().get(style).foreground
}

const fn rgb((red, green, blue): (u8, u8, u8)) -> AnsiColor {
    AnsiColor::TrueColor { red, green, blue }
}

/// `over` at coverage `alpha / 255` on `under`, per channel, rounded to nearest.
fn composite(over: (u8, u8, u8), under: (u8, u8, u8), alpha: u8) -> (u8, u8, u8) {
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
fn boxed(columns: i64, rows: i64) -> Vec<Mutation> {
    let mut scene = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    scene.extend(size(1, 20, 8));
    scene.extend(size(2, columns, rows));
    scene
}

#[test]
fn a_translucent_program_background_composites_over_the_ancestor_background() {
    let mut scene = boxed(10, 4);
    scene.push(style(2, "background", word("truecolor:2b7fff")));
    scene.push(Mutation::CreateView { handle: handle(3), parent: handle(2) });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    scene.extend(size(3, 4, 2));
    let mut engine =
        engine_for(vec![fixture(BG_RED_500_HALF)], scene, &[(3, &[BG_RED_500_HALF])], 20, 8);
    let frame = commit(&mut engine, 20);

    // `color-mix(oklch red-500 50%, transparent)` is red-500 at alpha byte 128.
    let blended = composite(RED_500, BLUE_500, 128);
    assert_eq!(blended, (147, 85, 154), "independent arithmetic");
    for (row, column) in [(0, 0), (1, 3)] {
        assert_eq!(background(&frame, row, column), rgb(blended), "covered cell {row},{column}");
    }
    // Beside the translucent child the ancestor shows unblended.
    assert_eq!(background(&frame, 0, 4), rgb(BLUE_500));
    assert_eq!(background(&frame, 3, 0), rgb(BLUE_500));
}

#[test]
fn rounded_programs_retain_pixel_radii_and_round_the_cell_border_corners() {
    let mut scene = boxed(8, 4);
    scene.push(style(2, "border", word("white")));
    scene.push(style(2, "borderWidth", PropertyValue::Integer(1)));
    scene.push(style(2, "background", word("blue")));
    let mut engine = engine_for(vec![fixture(14)], scene, &[(2, &[ROUNDED_FULL])], 20, 8);
    let styles = engine.node(handle(2)).expect("node").styles().clone();
    // `rounded-full` is the unbounded radius; the rasterizer shrinks it to half the shorter side.
    assert_eq!(styles.get("radius"), Some(&PropertyValue::Integer(32_768)));
    let frame_full = commit(&mut engine, 20);
    assert_eq!(frame_full.screen().text_at(0, 0), Some("╭"));
    assert_eq!(frame_full.screen().text_at(0, 7), Some("╮"));
    assert_eq!(frame_full.screen().text_at(3, 0), Some("╰"));
    assert_eq!(frame_full.screen().text_at(3, 7), Some("╯"));

    // `rounded-md` is 0.375rem = 6 logical pixels.
    let mut scene = boxed(8, 4);
    scene.push(style(2, "border", word("white")));
    scene.push(style(2, "borderWidth", PropertyValue::Integer(1)));
    let mut engine = engine_for(
        vec![record(100, "rounded-md", &[("border-radius", "0.375rem")])],
        scene,
        &[(2, &[100])],
        20,
        8,
    );
    assert_eq!(
        engine.node(handle(2)).expect("node").styles().get("radius"),
        Some(&PropertyValue::Integer(6))
    );
    assert_eq!(commit(&mut engine, 20).screen().text_at(0, 0), Some("╭"));

    // Without a program the same box keeps square corners.
    let mut engine = engine_for(vec![], boxed_with_border(), &[], 20, 8);
    assert_eq!(commit(&mut engine, 20).screen().text_at(0, 0), Some("┌"));
}

fn boxed_with_border() -> Vec<Mutation> {
    let mut scene = boxed(8, 4);
    scene.push(style(2, "border", word("white")));
    scene.push(style(2, "borderWidth", PropertyValue::Integer(1)));
    scene
}

#[test]
fn border_width_and_colour_programs_paint_a_cell_border_in_the_authored_line_style() {
    // `border-2 border-dashed border-red-500` as the official compiler lowers them.
    let packets = vec![
        record(101, "border-2", &[("border-style", "solid"), ("border-width", "2px")]),
        record(102, "border-dashed", &[("border-style", "dashed")]),
        record(103, "border-red-500", &[("border-color", "#fb2c36")]),
    ];
    let mut scene = boxed(8, 4);
    scene.push(style(2, "background", word("black")));
    let mut engine = engine_for(packets, scene, &[(2, &[101, 102, 103])], 20, 8);
    let frame = commit(&mut engine, 20);

    // 2px resolves through D-05 at the 8x16 fallback cell to one cell on both axes; dashed
    // runs are `┄` horizontally and `┆` vertically, the corners stay light.
    let screen = frame.screen();
    assert_eq!(screen.text_at(0, 0), Some("┌"));
    assert_eq!(screen.text_at(0, 3), Some("┄"));
    assert_eq!(screen.text_at(0, 7), Some("┐"));
    assert_eq!(screen.text_at(2, 0), Some("┆"));
    assert_eq!(screen.text_at(2, 7), Some("┆"));
    assert_eq!(screen.text_at(3, 0), Some("└"));
    assert_eq!(screen.text_at(3, 4), Some("┄"));
    assert_eq!(screen.text_at(3, 7), Some("┘"));
    for (row, column) in [(0, 0), (0, 3), (2, 0), (2, 7), (3, 4)] {
        assert_eq!(foreground(&frame, row, column), rgb(RED_500), "border cell {row},{column}");
    }
    // The inside keeps the box background: `black` is the palette entry the author named.
    assert_eq!(background(&frame, 1, 3), AnsiColor::Ansi16(0));
    assert!(engine.take_style_diagnostics().iter().all(|d| !d.property.ends_with("-style")));
}

/// A bordered 8x4 box carrying `border-2` and the programs `extra` declares.
fn styled_border(extra: &[(&str, &str)], ascii: bool) -> CommittedFrame {
    let mut packets = vec![record(
        101,
        "border-2",
        &[("border-style", "solid"), ("border-width", "2px"), ("border-color", "#fb2c36")],
    )];
    let mut ids = vec![101];
    for (id, (property, value)) in (102..).zip(extra) {
        packets.push(record(id, "border-line", &[(property, value)]));
        ids.push(id);
    }
    let mut scene = boxed(8, 4);
    if ascii {
        scene.push(style(2, "glyphProfile", word("ascii")));
    }
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    commit(&mut engine, 20)
}

#[test]
fn dotted_and_double_borders_use_their_glyphs_and_each_side_keeps_its_own_style() {
    let dotted = styled_border(&[("border-style", "dotted")], false);
    let screen = dotted.screen();
    assert_eq!(screen.text_at(0, 0), Some("┌"));
    assert_eq!(screen.text_at(0, 3), Some("┈"));
    assert_eq!(screen.text_at(2, 0), Some("┊"));
    assert_eq!(screen.text_at(3, 7), Some("┘"));

    let double = styled_border(&[("border-style", "double")], false);
    let screen = double.screen();
    for (row, column, glyph) in [
        (0, 0, "╔"),
        (0, 3, "═"),
        (0, 7, "╗"),
        (2, 0, "║"),
        (2, 7, "║"),
        (3, 0, "╚"),
        (3, 4, "═"),
        (3, 7, "╝"),
    ] {
        assert_eq!(screen.text_at(row, column), Some(glyph), "double {row},{column}");
    }

    // `border-top-style: dashed` alone: only the top run is dashed; its corners are the
    // top side's light corners, the bottom and verticals stay solid.
    let top = styled_border(&[("border-top-style", "dashed")], false);
    let screen = top.screen();
    assert_eq!(screen.text_at(0, 3), Some("┄"));
    assert_eq!(screen.text_at(3, 3), Some("─"));
    assert_eq!(screen.text_at(2, 0), Some("│"));
    assert_eq!(screen.text_at(2, 7), Some("│"));
}

#[test]
fn the_ascii_profile_tells_line_styles_apart_with_ascii_only() {
    for (style, horizontal, vertical, corner) in
        [("dashed", "-", "!", "+"), ("dotted", ".", ":", "+"), ("double", "=", "I", "#")]
    {
        let frame = styled_border(&[("border-style", style)], true);
        let screen = frame.screen();
        assert_eq!(screen.text_at(0, 3), Some(horizontal), "{style} horizontal");
        assert_eq!(screen.text_at(2, 0), Some(vertical), "{style} vertical");
        assert_eq!(screen.text_at(0, 0), Some(corner), "{style} corner");
        assert_eq!(screen.text_at(3, 7), Some(corner), "{style} corner");
    }
}

#[test]
fn a_linear_gradient_program_is_sampled_per_cell() {
    let mut scene = boxed(5, 1);
    scene.push(style(2, "background", word("default")));
    // `bg-linear-to-r from-red-500 to-blue-500` after the gradient-stop variables are
    // substituted: one `background-image` over the two theme colours (as sRGB hex).
    let gradient = record(
        105,
        "bg-linear-to-r from-red-500 to-blue-500",
        &[("background-image", "linear-gradient(to right, #fb2c36, #2b7fff)")],
    );
    let mut engine = engine_for(vec![gradient], scene, &[(2, &[105])], 20, 8);
    let frame = commit(&mut engine, 20);
    // `to right` over a five-cell box is the line (0, y)..(5, y), so the centre of cell i lies
    // at t = (i + 0.5) / 5 of the way along it.
    for column in 0..5_u32 {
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
        let AnsiColor::TrueColor { red, green, blue } =
            background(&frame, 0, usize::try_from(column).unwrap())
        else {
            panic!(
                "cell {column} has no truecolor background: {:?}",
                engine.take_style_diagnostics()
            );
        };
        assert_eq!((red, green, blue), expected, "cell {column}");
    }
}

/// `shadow` and friends: root 1 is padded by two cells and white, so a 6x3 box 2 lies at
/// columns 2..=7 and rows 2..=4 and its shadow composites over known white cells.
fn shadowed(declaration: &str, background: &str) -> CommittedFrame {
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

const WHITE: (u8, u8, u8) = (255, 255, 255);
/// The least alpha a cell shadow composites at, so a faint shadow survives quantization.
const MIN_SHADOW_ALPHA: u8 = 64;

#[test]
fn shadow_md_retains_its_first_layer_and_paints_the_row_its_offset_uncovers() {
    let mut scene = boxed(6, 3);
    scene.push(style(1, "background", word("truecolor:ffffff")));
    scene.push(style(2, "background", word("white")));
    let mut engine = engine_for(vec![fixture(15)], scene, &[(2, &[SHADOW_MD])], 20, 8);
    let styles = engine.node(handle(2)).expect("node").styles().clone();
    let Some(PropertyValue::Shadow(Some(shadow))) = styles.get("shadow") else {
        panic!("shadow-md retains a typed shadow: {styles:?}");
    };
    // `0 4px 6px -1px`: the first of the two layered shadows; the negative spread is clamped.
    assert_eq!((shadow.offset_x(), shadow.offset_y()), (0, 4));
    assert_eq!((shadow.blur_radius(), shadow.spread()), (6, 0));
    assert_eq!(styles.get("shadowInset"), Some(&PropertyValue::Bool(false)));
    assert!(engine.take_style_diagnostics().is_empty());

    // 4px is a quarter of a 16px row; D-05 never rounds it to nothing, so the shadow is the
    // box moved down one row and minus the box: row 3 under columns 0..=5. Both layers of
    // `shadow-md` (`0 4px 6px -1px`, `0 2px 4px -2px`) land on that row; each 10% black is
    // raised to the minimum alpha and they composite in turn over the white behind them.
    let frame = commit(&mut engine, 20);
    let shade =
        composite((0, 0, 0), composite((0, 0, 0), WHITE, MIN_SHADOW_ALPHA), MIN_SHADOW_ALPHA);
    assert_eq!(shade, (143, 143, 143), "independent arithmetic");
    for column in 0..6 {
        assert_eq!(background(&frame, 3, column), rgb(shade), "shadow row, column {column}");
    }
    assert_eq!(background(&frame, 3, 6), rgb(WHITE), "right of the shadow");
    assert_eq!(background(&frame, 4, 0), rgb(WHITE), "below the shadow");
    assert_eq!(background(&frame, 2, 6), rgb(WHITE), "beside the box");
    assert_eq!(background(&frame, 0, 0), AnsiColor::Ansi16(7), "the box keeps its own fill");
    assert_eq!(background(&frame, 2, 5), AnsiColor::Ansi16(7));
}

#[test]
fn shadow_lg_and_a_translucent_colour_composite_below_the_box() {
    // `shadow-lg`: the 10px offset is 0.625 rows, which rounds half-up to one row; the second
    // layer's 4px also rounds to one row, so both layers composite on the same row.
    let frame = shadowed(
        "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
        "truecolor:ffffff",
    );
    let shade = rgb((143, 143, 143));
    for column in 2..8 {
        assert_eq!(background(&frame, 5, column), shade, "shadow row, column {column}");
    }
    assert_eq!(background(&frame, 5, 1), rgb(WHITE));
    assert_eq!(background(&frame, 5, 8), rgb(WHITE));
    assert_eq!(background(&frame, 4, 5), rgb(WHITE), "the box itself");
    assert_eq!(background(&frame, 6, 5), rgb(WHITE));

    // `shadow-blue-500/50`: alpha 128 is above the minimum and blends as authored.
    let frame = shadowed("0 4px 6px -1px #2b7fff80", "truecolor:ffffff");
    let blended = composite(BLUE_500, WHITE, 128);
    assert_eq!(blended, (149, 191, 255), "independent arithmetic");
    for column in 2..8 {
        assert_eq!(background(&frame, 5, column), rgb(blended), "column {column}");
    }
}

#[test]
fn an_inset_shadow_paints_the_padding_box_edge_the_offset_points_away_from() {
    // `inset-shadow-sm`: `inset 0 2px 4px`; the 2px offset is one row, so the hole moves
    // down one row and the strip it uncovers is the top row of the box.
    let frame = shadowed("inset 0 2px 4px rgb(0 0 0 / 0.05)", "truecolor:ffffff");
    for column in 2..8 {
        assert_eq!(background(&frame, 2, column), rgb((191, 191, 191)), "top row, column {column}");
        assert_eq!(background(&frame, 3, column), rgb(WHITE), "middle row, column {column}");
        assert_eq!(background(&frame, 4, column), rgb(WHITE), "bottom row, column {column}");
    }
    // Nothing outside the box changes.
    assert_eq!(background(&frame, 1, 5), rgb(WHITE));
    assert_eq!(background(&frame, 2, 1), rgb(WHITE));
}

#[test]
fn a_ring_is_two_lines_on_the_edges_of_its_own_box_and_never_covers_a_neighbour() {
    // `ring-2 ring-red-500`: `0 0 0 2px`. Cells have no room to draw around the box
    // without painting over whatever sits beside it, so the box wears the ring.
    let mut scene = boxed(6, 3);
    scene.push(style(1, "padding", PropertyValue::Integer(2)));
    scene.push(style(1, "background", word("truecolor:ffffff")));
    scene.push(style(2, "background", word("white")));
    let (packets, ids) = composed(&[32, 33]);
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    let frame = commit(&mut engine, 20);
    let screen = frame.screen();
    // Box: columns 2..=7, rows 2..=4.
    for row in 2..=4 {
        for column in [2, 7] {
            assert_eq!(screen.text_at(row, column), Some("│"), "edge {row},{column}");
            assert_eq!(foreground(&frame, row, column), rgb(RED_500), "edge {row},{column}");
            assert_eq!(background(&frame, row, column), AnsiColor::Ansi16(7));
        }
    }
    for (row, column) in [(1, 1), (1, 5), (1, 8), (3, 1), (3, 8), (5, 1), (5, 4), (5, 8)] {
        assert_eq!(background(&frame, row, column), rgb(WHITE), "beside the box {row},{column}");
        assert!(
            matches!(screen.text_at(row, column), None | Some(" ")),
            "beside the box {row},{column}"
        );
    }
    for (row, column) in [(2, 3), (3, 5), (4, 6)] {
        assert_eq!(background(&frame, row, column), AnsiColor::Ansi16(7), "box {row},{column}");
    }
}

/// `outline-2`, an optional `outline-offset-2`, and extra outline declarations on box 2.
fn outlined(extra: &[(&str, &str)], offset: bool) -> CommittedFrame {
    let mut packets = vec![record(
        120,
        "outline-2",
        &[("outline-style", "solid"), ("outline-width", "2px"), ("outline-color", "#2b7fff")],
    )];
    let mut ids = vec![120];
    if offset {
        packets.push(record(121, "outline-offset-2", &[("outline-offset", "2px")]));
        ids.push(121);
    }
    for (id, (property, value)) in (122..).zip(extra) {
        packets.push(record(id, "outline-extra", &[(property, value)]));
        ids.push(id);
    }
    let mut scene = boxed(6, 3);
    scene.push(style(1, "padding", PropertyValue::Integer(2)));
    scene.push(style(2, "background", word("white")));
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    commit(&mut engine, 20)
}

#[test]
fn an_outline_draws_outside_the_border_box_at_its_offset_without_moving_layout() {
    // Box: columns 2..=7, rows 2..=4. `outline-offset-2` is one cell (2px of an 8x16 cell is
    // never less than one) and the 2px width is one cell, so the outline's one-cell ring
    // sits two cells out: columns 0..=9, rows 0..=6, with a one-cell gap to the box.
    let frame = outlined(&[], true);
    let screen = frame.screen();
    for (row, column, glyph) in [
        (0, 0, "┌"),
        (0, 5, "─"),
        (0, 9, "┐"),
        (3, 0, "│"),
        (3, 9, "│"),
        (6, 0, "└"),
        (6, 5, "─"),
        (6, 9, "┘"),
    ] {
        assert_eq!(screen.text_at(row, column), Some(glyph), "outline {row},{column}");
        assert_eq!(foreground(&frame, row, column), rgb(BLUE_500), "colour {row},{column}");
    }
    for (row, column) in [(1, 1), (1, 5), (3, 1), (3, 8), (5, 5)] {
        assert_eq!(screen.text_at(row, column), None, "gap {row},{column}");
    }
    // Layout is untouched: the box keeps its cells and fill.
    assert_eq!(background(&frame, 2, 2), AnsiColor::Ansi16(7));
    assert_eq!(background(&frame, 4, 7), AnsiColor::Ansi16(7));

    // Without an offset the ring hugs the box: columns 1..=8, rows 1..=5.
    let frame = outlined(&[], false);
    let screen = frame.screen();
    assert_eq!(screen.text_at(1, 1), Some("┌"));
    assert_eq!(screen.text_at(1, 8), Some("┐"));
    assert_eq!(screen.text_at(5, 1), Some("└"));
    assert_eq!(screen.text_at(5, 8), Some("┘"));
    assert_eq!(screen.text_at(0, 0), None);

    // Style and colour apply: a dashed outline uses dashed runs; `outline-none` draws nothing.
    let frame = outlined(&[("outline-style", "dashed")], false);
    assert_eq!(frame.screen().text_at(1, 4), Some("┄"));
    assert_eq!(frame.screen().text_at(3, 1), Some("┆"));
    let frame = outlined(&[("outline-style", "none")], false);
    assert_eq!(frame.screen().text_at(1, 1), None);
}

#[test]
fn composed_gradient_utilities_resolve_the_stops_variable_across_candidates() {
    let mut scene = boxed(5, 1);
    scene.push(style(2, "background", word("default")));
    // Real compiler output of `bg-linear-to-r`, `from-red-500` and `to-blue-500`: the stops
    // variable is written by `from-`/`to-` and read by `bg-linear-to-r`.
    let (packets, ids) = composed(&[11, 12, 13]);
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    let frame = commit(&mut engine, 20);
    for column in 0..5_u32 {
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
        let AnsiColor::TrueColor { red, green, blue } =
            background(&frame, 0, usize::try_from(column).unwrap())
        else {
            panic!(
                "cell {column} has no truecolor background: {:?}",
                engine.take_style_diagnostics()
            );
        };
        assert_eq!((red, green, blue), expected, "cell {column}");
    }
}

#[test]
fn composed_ring_and_shadow_colour_utilities_retain_a_typed_shadow() {
    for (candidates, spread, alpha) in
        [(&[32, 33][..], 2, 255..=255), (&[15, 34][..], 0, 127..=128)]
    {
        let mut scene = boxed(6, 3);
        scene.push(style(2, "background", word("white")));
        let (packets, ids) = composed(candidates);
        let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
        let styles = engine.node(handle(2)).expect("node").styles().clone();
        let Some(PropertyValue::Shadow(Some(shadow))) = styles.get("shadow") else {
            panic!(
                "{candidates:?} retain a typed shadow: {styles:?} {:?}",
                engine.take_style_diagnostics()
            );
        };
        assert_eq!(shadow.spread(), spread, "{candidates:?}");
        let StylePaintColor::Rgba { red, green, blue, alpha: got } = shadow.color() else {
            panic!("{candidates:?} shadow colour is not rgba: {:?}", shadow.color());
        };
        assert_eq!((red, green, blue), RED_500, "{candidates:?}");
        assert!(alpha.contains(&got), "{candidates:?} alpha {got}");
        // The only diagnostic allowed is the undecided `@supports` verdict of the oklab branch.
        let diagnostics = engine.take_style_diagnostics();
        assert!(
            diagnostics.iter().all(|d| d.code == "SYTUI_CONDITION_SUPPORTS_UNDECIDED"),
            "{candidates:?} {diagnostics:?}"
        );
    }
}

#[test]
fn padded_programs_render_with_cell_padding_resolved_by_the_layout_rule() {
    // `p-4` is 16px = 2 columns x 1 row; `min(24px, 50%)` of a 10-column parent is 3 columns.
    let mut scene = boxed(10, 4);
    scene.push(Mutation::CreateView { handle: handle(3), parent: handle(2) });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    scene.push(Mutation::SetProperty {
        handle: handle(3),
        name: text("text"),
        value: PropertyValue::Text(text("x")),
    });
    scene.extend(size(3, 4, 1));
    let mut engine = engine_for(vec![fixture(P4)], scene, &[(2, &[P4])], 20, 8);
    let frame = commit(&mut engine, 20);
    assert_eq!(frame.screen().text_at(1, 2), Some("x"), "p-4 offsets the child by (2, 1)");

    let mut scene = boxed(10, 4);
    scene.push(Mutation::CreateView { handle: handle(3), parent: handle(2) });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    scene.push(Mutation::SetProperty {
        handle: handle(3),
        name: text("text"),
        value: PropertyValue::Text(text("x")),
    });
    scene.extend(size(3, 4, 1));
    let mut engine = engine_for(
        vec![record(104, "pl-min", &[("padding-left", "min(24px, 50%)")])],
        scene,
        &[(2, &[104])],
        20,
        8,
    );
    let frame = commit(&mut engine, 20);
    assert_eq!(frame.screen().text_at(0, 3), Some("x"), "min() resolves to 3 columns");
}

#[test]
fn a_translucent_text_colour_composites_over_the_boxs_own_background() {
    let mut scene = boxed(6, 1);
    scene.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("text"),
        value: PropertyValue::Text(text("hi")),
    });
    scene.push(style(2, "background", word("truecolor:2b7fff")));
    scene.push(style(2, "foreground", word("truecolor:fb2c3680")));
    let mut engine = engine_for(vec![], scene, &[], 20, 8);
    let frame = commit(&mut engine, 20);
    assert_eq!(frame.screen().text_at(0, 0), Some("h"));
    assert_eq!(foreground(&frame, 0, 0), rgb(composite(RED_500, BLUE_500, 128)));
    assert_eq!(background(&frame, 0, 0), rgb(BLUE_500));
}

#[test]
fn text_transform_programs_retain_every_keyword_for_layout_and_paint() {
    for word in ["uppercase", "lowercase", "capitalize"] {
        let program = record(105, word, &[("text-transform", word)]);
        let engine = engine_for(vec![program], boxed(5, 1), &[(2, &[105])], 20, 8);
        let styles = engine.node(handle(2)).expect("node").styles().clone();
        assert_eq!(styles.get("text-transform"), Some(&PropertyValue::Text(text(word))), "{word}");
    }
}

struct Quota {
    held: usize,
}

impl sytui_engine::RichStyleBudget for Quota {
    fn reserve(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.held += bytes;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.held = self
            .held
            .checked_sub(bytes)
            .ok_or_else(|| sytui_engine::EngineError::internal("underflow"))?;
        Ok(())
    }
}

/// A projected gradient owns exactly its stops, so a clone's reservation covers what deleting
/// the node later releases.
#[test]
fn a_projected_gradient_is_released_as_charged_after_a_rich_clone() {
    let mut scene = boxed(5, 1);
    scene.push(style(2, "background", word("default")));
    let gradient = record(
        105,
        "bg-linear-to-r from-red-500 via-green-500 to-blue-500",
        &[("background-image", "linear-gradient(to right, #fb2c36, #00ff00, #2b7fff)")],
    );
    let mut engine = engine_for(vec![gradient], scene, &[(2, &[105])], 20, 8);
    let _ = commit(&mut engine, 20);
    let mut quota = Quota { held: 0 };
    let mut clone = engine.try_clone_rich(&mut quota).expect("clone");
    assert_eq!(quota.held, engine.rich_style_resident_bytes().expect("resident"));
    clone
        .apply_batch_with_rich_budget(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::Remove { parent: handle(1), child: handle(2) },
                    Mutation::Delete { handle: handle(2) },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("batch"),
            &mut quota,
        )
        .expect("delete releases what the clone charged");
    let remaining = clone.rich_style_resident_bytes().expect("resident");
    drop(clone);
    sytui_engine::RichStyleBudget::release_after_drop(&mut quota, remaining).expect("retirement");
}

fn no_effect_properties(engine: &mut Engine) -> Vec<String> {
    engine
        .take_style_diagnostics()
        .into_iter()
        .filter(|diagnostic| diagnostic.code == "SYTUI_STYLE_NO_EFFECT")
        .map(|diagnostic| format!("{}:{}", diagnostic.candidate, diagnostic.property))
        .collect()
}

#[test]
fn a_flex_only_utility_on_a_block_container_is_reported_once_with_its_remedy() {
    let packets = vec![
        record(900, "flex-col", &[("flex-direction", "column")]),
        record(901, "gap-1", &[("row-gap", "4px"), ("column-gap", "4px")]),
    ];
    let mut engine = engine_for(packets, boxed(6, 3), &[(2, &[900, 901])], 20, 8);
    let diagnostics = engine.take_style_diagnostics();
    let reported: Vec<_> = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.code == "SYTUI_STYLE_NO_EFFECT")
        .map(|diagnostic| (diagnostic.candidate.as_str(), diagnostic.property.as_str()))
        .collect();
    // One per program: the first flex-only property each one sets.
    assert_eq!(reported, [("flex-col", "flex-direction"), ("gap-1", "row-gap")]);
    assert!(diagnostics.iter().all(|diagnostic| diagnostic.remedy.contains("`flex`")));
}

#[test]
fn the_same_utilities_on_a_flex_container_are_not_reported() {
    let packets = vec![
        record(910, "flex", &[("display", "flex")]),
        record(911, "flex-col", &[("flex-direction", "column")]),
        record(912, "gap-1", &[("row-gap", "4px"), ("column-gap", "4px")]),
    ];
    let mut engine = engine_for(packets, boxed(6, 3), &[(2, &[910, 911, 912])], 20, 8);
    assert_eq!(no_effect_properties(&mut engine), Vec::<String>::new());
}

#[test]
fn text_inverse_and_text_intensity_programs_reverse_and_dim_the_cells_and_inherit() {
    let mut scene = boxed(6, 1);
    scene.push(Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("ab") });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    let packets = vec![
        record(1, "inverse", &[("text-inverse", "inverse")]),
        record(2, "dim", &[("text-intensity", "dim")]),
    ];
    let mut engine = engine_for(packets, scene, &[(2, &[1, 2])], 20, 8);
    let frame = commit(&mut engine, 20);
    let table = AnsiStyleTable::new();
    // The text node inherits both from its box, as it does bold and italic.
    for column in 0..2 {
        let style = table.get(frame.screen().cell(0, column).expect("cell").style());
        assert!(style.reverse && style.dim, "column {column}: {style:?}");
    }
}
