#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! How rich paint degrades on cells. Every expectation is derived from the
//! authored scene (gradient stops, geometry, alpha arithmetic) and from the
//! standard xterm/ANSI palettes, never from the engine's own conversions.

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyleTable, Engine,
    FramePipelineOptions, LayoutViewport,
};
use sytui_protocol::{
    BoundedText, CURRENT_CUSTOM_PAINT_REVISION, CURRENT_PROTOCOL_REVISION, ClipRect,
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback,
    CustomPaintNodeValue, CustomPaintPathCommand, CustomPaintPayload, CustomPaintPoint,
    CustomPaintSemanticRole, CustomPaintSemantics, HostHandle, MAX_TEXT_BYTES, Mutation,
    MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, StyleGradientStop,
    StyleGradientValue, StylePaintColor, StyleShadowValue, TransactionId,
};

const DEPTHS: [AnsiColorDepth; 4] = [
    AnsiColorDepth::TrueColor,
    AnsiColorDepth::Ansi256,
    AnsiColorDepth::Ansi16,
    // NO_COLOR: the shape must survive without any color.
    AnsiColorDepth::Monochrome,
];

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

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: bounded(name), value }
}

fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(bounded(value))
}

fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn size(node: HostHandle, columns: i64, rows: i64) -> [Mutation; 2] {
    [style(node, "width", int(columns)), style(node, "height", int(rows))]
}

fn gradient(stops: &[(u16, StylePaintColor)]) -> PropertyValue {
    let stops = stops
        .iter()
        .map(|(position, color)| StyleGradientStop::new(*position, *color).expect("stop"))
        .collect();
    PropertyValue::Gradient(Some(StyleGradientValue::new(stops).expect("gradient")))
}

fn rgba(red: u8, green: u8, blue: u8) -> StylePaintColor {
    StylePaintColor::Rgba { red, green, blue, alpha: 255 }
}

fn engine_for(mut mutations: Vec<Mutation>, columns: u32, rows: u32) -> Engine {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns, rows }).expect("layout");
    engine
}

fn options(columns: u16, depth: AnsiColorDepth) -> FramePipelineOptions {
    FramePipelineOptions::new(columns).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities { color_depth: depth, ..AnsiCapabilities::supported() },
        ..AnsiEncodeOptions::default()
    })
}

/// The ANSI bytes of one frame, with the frame they encode.
fn render(
    mut engine: Engine,
    columns: u16,
    depth: AnsiColorDepth,
) -> (String, sytui_engine::CommittedFrame) {
    let frame = engine.commit_frame_with_options(options(columns, depth)).expect("cell frame");
    (String::from_utf8_lossy(frame.ansi().bytes()).into_owned(), frame)
}

/// The visible text of an ANSI stream: control sequences removed.
fn plain(ansi: &str) -> String {
    let mut visible = String::new();
    let mut characters = ansi.chars();
    while let Some(character) = characters.next() {
        if character == '\x1b' && characters.next() == Some('[') {
            for next in characters.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
        } else {
            visible.push(character);
        }
    }
    visible
}

/// The SGR parameter lists of every `ESC [ ... m` sequence, in output order.
fn sgr_lists(ansi: &str) -> Vec<Vec<String>> {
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
fn backgrounds(ansi: &str) -> Vec<String> {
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
fn xterm_rgb(index: u8) -> (u8, u8, u8) {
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
fn nearest_index(color: (u8, u8, u8), depth: AnsiColorDepth) -> u8 {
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

/// What the screen holds for an RGB color at a depth: itself in 24-bit color,
/// otherwise the nearest palette entry the depth can carry.
fn at_depth(color: (u8, u8, u8), depth: AnsiColorDepth) -> AnsiColor {
    match depth {
        AnsiColorDepth::Ansi256 => AnsiColor::Ansi256(nearest_index(color, depth)),
        AnsiColorDepth::Ansi16 => AnsiColor::Ansi16(nearest_index(color, depth)),
        _ => AnsiColor::TrueColor { red: color.0, green: color.1, blue: color.2 },
    }
}

/// A grayscale background spec's brightness, `0..=255`.
fn gray_level(spec: &str, depth: AnsiColorDepth) -> u16 {
    let parts: Vec<&str> = spec.split(';').collect();
    match depth {
        AnsiColorDepth::TrueColor => {
            assert_eq!(parts[1], "2", "{spec}");
            let channels: Vec<u16> =
                parts[2..5].iter().map(|p| p.parse().expect("channel")).collect();
            assert!(channels.iter().all(|c| *c == channels[0]), "gray in truecolor: {spec}");
            channels[0]
        }
        AnsiColorDepth::Ansi256 => {
            assert_eq!(parts[1], "5", "{spec}");
            let (red, _, _) = xterm_rgb(parts[2].parse().expect("index"));
            u16::from(red)
        }
        _ => unreachable!("only color depths carry background specs"),
    }
}

#[test]
fn a_gradient_is_sampled_per_cell_and_degrades_with_color_depth() {
    // A black-to-white line over five cells runs from the first cell to the
    // last, so cell i is sampled at t = (i + 0.5) / 4, clamped to 1:
    // 255 * (0.125, 0.375, 0.625, 0.875, 1.125) = 31.9, 95.6, 159.4, 223.1, 255.
    let expected = [32_u16, 96, 159, 223, 255];
    for depth in DEPTHS {
        let mut mutations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            style(handle(2), "background", word("default")),
            style(
                handle(2),
                "gradient",
                gradient(&[(0, rgba(0, 0, 0)), (10_000, rgba(255, 255, 255))]),
            ),
            Mutation::Append { parent: handle(1), child: handle(2) },
        ];
        mutations.extend(size(handle(1), 5, 1));
        mutations.extend(size(handle(2), 5, 1));
        let (ansi, _) = render(engine_for(mutations, 5, 1), 5, depth);
        let specs = backgrounds(&ansi);
        match depth {
            AnsiColorDepth::TrueColor => {
                let levels: Vec<u16> = specs.iter().map(|spec| gray_level(spec, depth)).collect();
                assert_eq!(levels, expected, "{ansi:?}");
            }
            AnsiColorDepth::Ansi256 => {
                // Cells that quantize to one entry share a style and one write.
                let mut entries: Vec<u8> = expected
                    .iter()
                    .map(|level| {
                        let gray = u8::try_from(*level).expect("gray level");
                        nearest_index((gray, gray, gray), depth)
                    })
                    .collect();
                entries.dedup();
                let written: Vec<u8> = specs
                    .iter()
                    .map(|spec| spec.split(';').nth(2).expect("index").parse().expect("index"))
                    .collect();
                assert_eq!(written, entries, "{ansi:?}");
                let levels: Vec<u16> = specs.iter().map(|spec| gray_level(spec, depth)).collect();
                assert!(levels.windows(2).all(|pair| pair[0] <= pair[1]), "{levels:?}");
            }
            AnsiColorDepth::Ansi16 => {
                // 16 colors keep the ramp ordered from black to white.
                let codes: Vec<u8> = sgr_lists(&ansi)
                    .into_iter()
                    .flatten()
                    .filter_map(|part| part.parse::<u8>().ok())
                    .filter(|code| (40..=47).contains(code) || (100..=107).contains(code))
                    .collect();
                let mut entries: Vec<u8> = expected
                    .iter()
                    .map(|level| {
                        let gray = u8::try_from(*level).expect("gray level");
                        nearest_index((gray, gray, gray), depth)
                    })
                    .collect();
                entries.dedup();
                assert_eq!(codes.len(), entries.len(), "{ansi:?}");
                let brightness = |code: u8| {
                    let index = if code >= 100 { code - 100 + 8 } else { code - 40 };
                    let (red, green, blue) = xterm_rgb(index);
                    u32::from(red) + u32::from(green) + u32::from(blue)
                };
                let levels: Vec<u32> = codes.iter().map(|code| brightness(*code)).collect();
                assert!(levels.windows(2).all(|pair| pair[0] <= pair[1]), "{levels:?}");
                assert!(levels.first() < levels.last(), "{levels:?}");
            }
            AnsiColorDepth::Monochrome => {
                assert!(backgrounds(&ansi).is_empty(), "NO_COLOR emits no background: {ansi:?}");
            }
        }
    }
}

#[test]
fn the_composed_screen_holds_sampled_colors_at_the_output_depth() {
    // The screen, the native frame and the style table read it, so it must
    // say what the terminal shows: a color the depth cannot carry is already
    // its nearest palette entry, and the ANSI bytes name that same entry.
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "background", word("default")),
        style(
            handle(2),
            "gradient",
            gradient(&[(0, rgba(0, 0, 0)), (10_000, rgba(255, 255, 255))]),
        ),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 5, 1));
    mutations.extend(size(handle(2), 5, 1));
    for depth in [AnsiColorDepth::TrueColor, AnsiColorDepth::Ansi256, AnsiColorDepth::Ansi16] {
        let (ansi, frame) = render(engine_for(mutations.clone(), 5, 1), 5, depth);
        let table = AnsiStyleTable::new();
        let screen: Vec<AnsiColor> = (0..5)
            .map(|column| {
                table.get(frame.screen().cell(0, column).expect("cell").style()).background
            })
            .collect();
        for color in &screen {
            let holds_depth = match depth {
                AnsiColorDepth::TrueColor => matches!(color, AnsiColor::TrueColor { .. }),
                AnsiColorDepth::Ansi256 => matches!(color, AnsiColor::Ansi256(_)),
                _ => matches!(color, AnsiColor::Ansi16(_)),
            };
            assert!(holds_depth, "{depth:?} screen holds {color:?}");
        }
        if depth == AnsiColorDepth::Ansi256 {
            let written: Vec<u8> = backgrounds(&ansi)
                .iter()
                .map(|spec| spec.split(';').nth(2).expect("index").parse().expect("index"))
                .collect();
            let held: Vec<u8> = screen
                .iter()
                .map(|color| match color {
                    AnsiColor::Ansi256(index) => *index,
                    other => panic!("{other:?}"),
                })
                .collect();
            assert_eq!(held, written, "{ansi:?}");
        }
    }
}

#[test]
fn a_radial_gradient_is_darkest_at_the_corners_it_reaches() {
    // A centered ellipse reaching the farthest corners: the middle column of
    // the middle row is stop 0 (t = 0 at the center only when the center is a
    // cell center, which an odd size gives) and every corner cell approaches
    // stop 1.
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "background", word("default")),
        style(
            handle(2),
            "gradient",
            gradient(&[(0, rgba(255, 255, 255)), (10_000, rgba(0, 0, 0))]),
        ),
        style(handle(2), "gradientShape", word("radial")),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 5, 5));
    mutations.extend(size(handle(2), 5, 5));
    let (_, frame) = render(engine_for(mutations, 5, 5), 5, AnsiColorDepth::TrueColor);
    let table = AnsiStyleTable::new();
    let at = |row: usize, column: usize| match table
        .get(frame.screen().cell(row, column).expect("cell").style())
        .background
    {
        AnsiColor::TrueColor { red, .. } => u32::from(red),
        other => panic!("sampled cells are truecolor, got {other:?}"),
    };
    // Cell (row, column) is sampled at the center of the 5x5 box:
    // t = hypot(dx, dy) / (sqrt(2) / 2) with dx, dy the offsets from the middle
    // in box fractions, and red = 255 * (1 - t).
    assert_eq!(at(2, 2), 255, "the center cell is the first stop");
    assert_eq!(at(2, 3), 183, "t = 0.2 / 0.7071 = 0.283");
    assert_eq!(at(2, 4), 111, "t = 0.4 / 0.7071 = 0.566");
    for corner in [(0, 0), (0, 4), (4, 0), (4, 4)] {
        assert_eq!(
            at(corner.0, corner.1),
            51,
            "corner {corner:?}: t = 0.566 * sqrt(2) / 0.7071 = 0.8"
        );
    }
    assert_eq!(at(0, 2), at(2, 0), "an equal distance on both axes gives equal color");
}

#[test]
fn border_rounding_follows_radius_and_the_ascii_profile() {
    for (profile, top, bottom, side) in
        [(None, "╭────╮", "╰────╯", "│"), (Some("ascii"), ".----.", "'----'", "|")]
    {
        for radius in [0_i64, 2] {
            let mut mutations = vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                style(handle(2), "border", word("red")),
                style(handle(2), "borderWidth", int(1)),
                style(handle(2), "radius", int(radius)),
                Mutation::Append { parent: handle(1), child: handle(2) },
            ];
            if let Some(profile) = profile {
                mutations.push(style(handle(2), "glyphProfile", word(profile)));
            }
            mutations.extend(size(handle(1), 6, 4));
            mutations.extend(size(handle(2), 6, 4));
            for depth in DEPTHS {
                let (_, frame) = render(engine_for(mutations.clone(), 6, 4), 6, depth);
                let screen = frame.screen();
                let row = |index: usize| -> String {
                    (0..6).map(|column| screen.text_at(index, column).unwrap_or(" ")).collect()
                };
                let (want_top, want_bottom) = if radius == 0 {
                    // Square corners are `┌┐└┘` in Unicode and `+` in ASCII.
                    if profile.is_some() {
                        ("+----+".to_owned(), "+----+".to_owned())
                    } else {
                        ("┌────┐".to_owned(), "└────┘".to_owned())
                    }
                } else {
                    (top.to_owned(), bottom.to_owned())
                };
                assert_eq!(row(0), want_top, "{profile:?} radius {radius} at {depth:?}");
                assert_eq!(row(3), want_bottom, "{profile:?} radius {radius} at {depth:?}");
                assert_eq!(row(1), format!("{side}    {side}"));
                assert_eq!(row(2), format!("{side}    {side}"));
                // The line carries the palette red as a foreground, whatever the depth.
                let foreground = AnsiStyleTable::new()
                    .get(screen.cell(0, 0).expect("corner").style())
                    .foreground;
                assert_eq!(foreground, AnsiColor::Ansi16(1));
            }
        }
    }
}

#[test]
fn an_offset_shadow_covers_the_cells_its_offset_uncovers() {
    // CSS paints `box-shadow` outside the box: the box moved by the offset, minus the box.
    let shadow = PropertyValue::Shadow(Some(
        StyleShadowValue::new(1, 1, 0, 0, rgba(0, 0, 0)).expect("shadow"),
    ));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "background", word("blue")),
        style(handle(2), "shadow", shadow),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 6, 4));
    mutations.extend(size(handle(2), 4, 2));
    let (_, frame) = render(engine_for(mutations, 6, 4), 6, AnsiColorDepth::TrueColor);
    let table = AnsiStyleTable::new();
    let background = |row: usize, column: usize| {
        table.get(frame.screen().cell(row, column).expect("cell").style()).background
    };
    let black = AnsiColor::TrueColor { red: 0, green: 0, blue: 0 };
    assert_eq!(background(1, 3), AnsiColor::Ansi16(4), "the box itself keeps its fill");
    // The box is columns 0..=3, rows 0..=1; one pixel is one cell (D-05), so the shadow is
    // columns 1..=4, rows 1..=2 minus the box: column 4 in row 1 and columns 1..=4 in row 2.
    assert_eq!(background(1, 4), black);
    for column in 1..=4 {
        assert_eq!(background(2, column), black, "row 2, column {column}");
    }
    for (row, column) in [(0, 4), (2, 0), (3, 3), (1, 5)] {
        assert_eq!(background(row, column), AnsiColor::Default, "outside {row},{column}");
    }
}

#[test]
fn group_opacity_composites_fills_and_text_against_the_backdrop_at_every_depth() {
    // Backdrop (0, 0, 255); a group at alpha 128 holds a (255, 0, 0) fill and
    // white text. Blending is (over * 128 + under * 127 + 127) / 255:
    //   fill  -> (128, 0, 127)   text -> (255, 127, 255)... per channel below.
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("hi") },
        style(handle(1), "background", word("truecolor:0000ff")),
        style(handle(2), "background", word("truecolor:ff0000")),
        style(handle(2), "opacity", int(128)),
        style(handle(3), "foreground", word("truecolor:ffffff")),
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 4, 1));
    mutations.extend(size(handle(2), 2, 1));
    for depth in DEPTHS {
        let (ansi, frame) = render(engine_for(mutations.clone(), 4, 1), 4, depth);
        let table = AnsiStyleTable::new();
        let style_at =
            |column: usize| table.get(frame.screen().cell(0, column).expect("cell").style());
        assert_eq!(frame.screen().text_at(0, 0), Some("h"));
        assert!(frame.warnings().is_empty(), "a known backdrop composites: {:?}", frame.warnings());
        // With no colors there is nothing to composite; the content shows as authored.
        if depth != AnsiColorDepth::Monochrome {
            // The group's cells show red faded into blue: (255*128 + 0*127 + 127)/255 = 128,
            // (0, 0) and (0*128 + 255*127 + 127)/255 = 127.
            // A depth below 24-bit shows the nearest palette entry of each blend.
            let faded_red = at_depth((128, 0, 127), depth);
            assert_eq!(style_at(0).background, faded_red);
            assert_eq!(style_at(1).background, faded_red);
            assert_eq!(
                style_at(2).background,
                at_depth((0, 0, 255), depth),
                "outside the group the backdrop is untouched"
            );
            // White text fades toward the backdrop: (255*128 + 0*127 + 127)/255 = 128 for
            // red and green, (255*128 + 255*127 + 127)/255 = 255 for blue.
            assert_eq!(style_at(0).foreground, at_depth((128, 128, 255), depth));
        }
        if depth == AnsiColorDepth::Monochrome {
            assert!(backgrounds(&ansi).is_empty() && !ansi.contains("38;"), "{ansi:?}");
            assert!(ansi.contains('h') && ansi.contains('i'), "text survives NO_COLOR: {ansi:?}");
        } else {
            let colored = sgr_lists(&ansi).iter().flatten().any(|part| {
                part == "48"
                    || part
                        .parse::<u8>()
                        .is_ok_and(|c| (40..=47).contains(&c) || (100..=107).contains(&c))
            });
            assert!(colored, "{ansi:?}");
        }
    }
}

#[test]
fn sibling_opacity_swatches_composite_against_their_parent_not_each_other() {
    // A blue backdrop holds four adjacent (255, 0, 0) swatches at alpha 255,
    // 191, 128 and 64, in a row with one cell between them. Each swatch fades
    // into the blue behind it: (255*a + 0*(255-a) + 127)/255 for red and
    // (0*a + 255*(255-a) + 127)/255 for blue. The opaque swatch must not
    // become the backdrop of the ones after it.
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(handle(1), "background", word("truecolor:0000ff")),
        style(handle(1), "direction", word("row")),
        style(handle(1), "gap", int(1)),
    ];
    let alphas = [255_i64, 191, 128, 64];
    for (index, alpha) in alphas.iter().enumerate() {
        let swatch = handle(2 + u64::try_from(index).expect("index"));
        mutations.push(Mutation::CreateView { handle: swatch, parent: handle(1) });
        mutations.push(style(swatch, "background", word("truecolor:ff0000")));
        mutations.push(style(swatch, "opacity", int(*alpha)));
        mutations.push(Mutation::Append { parent: handle(1), child: swatch });
        mutations.extend(size(swatch, 2, 1));
    }
    mutations.extend(size(handle(1), 11, 1));
    let expected = [(255, 0, 0), (191, 0, 64), (128, 0, 127), (64, 0, 191)];
    let (_, frame) = render(engine_for(mutations, 11, 1), 11, AnsiColorDepth::TrueColor);
    let table = AnsiStyleTable::new();
    for (index, (red, green, blue)) in expected.into_iter().enumerate() {
        for offset in 0..2 {
            let cell = frame.screen().cell(0, index * 3 + offset).expect("swatch cell");
            assert_eq!(
                table.get(cell.style()).background,
                AnsiColor::TrueColor { red, green, blue },
                "swatch {index} (alpha {}) cell {offset}",
                alphas[index]
            );
        }
        let gap = frame.screen().cell(0, index * 3 + 2);
        if index < 3 {
            let gap = table.get(gap.expect("gap cell").style());
            assert_eq!(gap.background, AnsiColor::TrueColor { red: 0, green: 0, blue: 255 });
        }
    }
}

#[test]
fn group_opacity_without_a_known_backdrop_shows_unfaded_with_a_warning() {
    // The terminal's default background is unknown, so there is nothing to fade
    // into: the group's red fill and white text show as authored, and the frame
    // commits with one non-fatal warning instead of failing.
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("hi") },
        style(handle(2), "background", word("truecolor:ff0000")),
        style(handle(2), "opacity", int(128)),
        style(handle(3), "foreground", word("truecolor:ffffff")),
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 4, 1));
    mutations.extend(size(handle(2), 2, 1));
    for depth in [AnsiColorDepth::TrueColor, AnsiColorDepth::Ansi256, AnsiColorDepth::Ansi16] {
        let (_, frame) = render(engine_for(mutations.clone(), 4, 1), 4, depth);
        let table = AnsiStyleTable::new();
        let style_at =
            |column: usize| table.get(frame.screen().cell(0, column).expect("cell").style());
        assert_eq!(frame.screen().text_at(0, 0), Some("h"));
        assert_eq!(style_at(0).background, at_depth((255, 0, 0), depth), "{depth:?}");
        assert_eq!(style_at(1).background, at_depth((255, 0, 0), depth), "{depth:?}");
        // The text keeps its authored color; the encoder quantizes it on output.
        assert_eq!(
            style_at(0).foreground,
            AnsiColor::TrueColor { red: 255, green: 255, blue: 255 },
            "{depth:?}"
        );
        let [warning] = frame.warnings() else { panic!("{depth:?}: {:?}", frame.warnings()) };
        assert_eq!(warning.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
        assert!(warning.message().contains("without fading"), "{}", warning.message());
        assert!(warning.message().contains("opaque background"), "{}", warning.message());
    }
}

#[test]
fn a_translucent_gradient_without_a_known_backdrop_shows_unfaded_with_a_warning() {
    // Not a group: a (255, 0, 0) paint at alpha 128 straight over the terminal default.
    let translucent = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 128 };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "gradient", gradient(&[(0, translucent), (10_000, translucent)])),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 4, 1));
    mutations.extend(size(handle(2), 2, 1));
    let (_, frame) = render(engine_for(mutations, 4, 1), 4, AnsiColorDepth::TrueColor);
    let table = AnsiStyleTable::new();
    let background = table.get(frame.screen().cell(0, 0).expect("cell").style()).background;
    assert_eq!(background, AnsiColor::TrueColor { red: 255, green: 0, blue: 0 });
    assert_eq!(frame.warnings().len(), 1, "{:?}", frame.warnings());
}

#[test]
fn group_opacity_under_no_color_shows_its_content_without_a_diagnostic() {
    // With no colors there is nothing to composite: the group's text stays
    // readable and the frame is not an error.
    let mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded("dim") },
        style(handle(2), "opacity", int(128)),
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(handle(1), "width", int(4)),
        style(handle(1), "height", int(1)),
    ];
    let (ansi, frame) = render(engine_for(mutations, 4, 1), 4, AnsiColorDepth::Monochrome);
    assert_eq!(frame.screen().text_at(0, 0), Some("d"));
    assert!(plain(&ansi).contains("dim"), "{ansi:?}");
    assert!(backgrounds(&ansi).is_empty() && !ansi.contains("38;"), "{ansi:?}");
}

#[test]
fn bold_and_italic_survive_as_sgr_attributes_at_every_depth() {
    let mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded("x") },
        style(handle(2), "emphasis", word("bold italic")),
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(handle(1), "width", int(2)),
        style(handle(1), "height", int(1)),
    ];
    for depth in DEPTHS {
        let (ansi, _) = render(engine_for(mutations.clone(), 2, 1), 2, depth);
        let lists = sgr_lists(&ansi);
        assert!(
            lists.iter().any(|list| list.iter().any(|p| p == "1") && list.iter().any(|p| p == "3")),
            "bold (1) and italic (3) at {depth:?}: {ansi:?}"
        );
    }
}

/// SGR attributes of the cell that writes `x`: a view holding one text.
fn nested_text_attributes(view: Option<&str>, text: Option<&str>) -> Vec<String> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("x") },
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(handle(1), "width", int(2)),
        style(handle(1), "height", int(1)),
    ];
    mutations.extend(view.map(|emphasis| style(handle(2), "emphasis", word(emphasis))));
    mutations.extend(text.map(|emphasis| style(handle(3), "emphasis", word(emphasis))));
    let (ansi, _) = render(engine_for(mutations, 2, 1), 2, AnsiColorDepth::TrueColor);
    sgr_lists(&ansi).into_iter().flatten().collect()
}

#[test]
fn emphasis_on_a_container_reaches_the_text_inside_it() {
    // CSS inherits weight and style, and a decoration paints across every descendant.
    let has = |attributes: &[String], code: &str| attributes.iter().any(|value| value == code);
    let plain = nested_text_attributes(None, None);
    assert!(!has(&plain, "1") && !has(&plain, "4"), "{plain:?}");
    let underlined = nested_text_attributes(Some("underline"), None);
    assert!(has(&underlined, "4"), "the container's underline (4): {underlined:?}");
    let both = nested_text_attributes(Some("underline italic"), Some("bold"));
    assert!(
        has(&both, "1") && has(&both, "3") && has(&both, "4"),
        "the text adds bold (1) to the inherited italic (3) and underline (4): {both:?}"
    );
}

#[test]
fn inherited_emphasis_follows_a_change_to_the_container() {
    let mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("x") },
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(handle(1), "width", int(2)),
        style(handle(1), "height", int(1)),
    ];
    let mut engine = engine_for(mutations, 2, 1);
    let underlined = |engine: &mut Engine| {
        let frame = engine
            .commit_frame_with_options(options(2, AnsiColorDepth::TrueColor))
            .expect("cell frame");
        let style = frame.screen().cell(0, 0).expect("cell").style();
        AnsiStyleTable::new().get(style).underline
    };
    assert!(!underlined(&mut engine));
    let restyle = |engine: &mut Engine, transaction: u64, emphasis: &str| {
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                style(handle(2), "emphasis", word(emphasis)),
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("batch");
        engine.apply_batch(&batch).expect("batch applies");
        engine.layout(LayoutViewport { columns: 2, rows: 1 }).expect("layout");
    };
    restyle(&mut engine, 2, "underline");
    assert!(underlined(&mut engine), "a focus underline on the container shows on its text");
    restyle(&mut engine, 3, "");
    assert!(!underlined(&mut engine), "and leaves with it");
}

/// A 4x2 chart-like custom paint on the root with the given cell fallback.
fn custom_chart(
    role: CustomPaintSemanticRole,
    label: &str,
    value: Option<&str>,
    fallback: Option<CustomPaintFallback>,
) -> Vec<Mutation> {
    let value = CustomPaintNodeValue::new(
        bounded("charts.sparkline"),
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 1 }),
                CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 3, y: 0 }),
            ],
            fill: CustomPaintColor { red: 9, green: 9, blue: 9, alpha: 255 },
        },
        ClipRect::new(0, 0, 4, 2),
        Some(ClipRect::new(0, 0, 4, 2)),
        ClipRect::new(0, 0, 4, 2),
        CustomPaintSemantics {
            role,
            label: bounded(label),
            value: value.map(bounded),
            description: None,
        },
        fallback,
    )
    .expect("custom paint value");
    vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(handle(1), "width", int(4)),
        style(handle(1), "height", int(2)),
        Mutation::SetCustomPaint { handle: handle(1), value: Some(value) },
    ]
}

fn color(red: u8, green: u8, blue: u8) -> CustomPaintColor {
    CustomPaintColor { red, green, blue, alpha: 255 }
}

#[test]
fn a_custom_paint_paints_its_authored_solid_fallback_over_its_box() {
    let fallback =
        CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color: color(1, 2, 3) });
    let mutations =
        custom_chart(CustomPaintSemanticRole::Graphic, "sparkline", Some("42"), Some(fallback));
    for depth in DEPTHS {
        let (ansi, frame) = render(engine_for(mutations.clone(), 4, 2), 4, depth);
        let table = AnsiStyleTable::new();
        for (row, column) in [(0, 0), (0, 3), (1, 0), (1, 3)] {
            let background = table.get(frame.screen().cell(row, column).expect("cell").style());
            assert_eq!(background.background, at_depth((1, 2, 3), depth), "cell {row},{column}");
        }
        assert!(frame.screen().text_at(0, 0).is_none(), "a solid fallback has no glyphs");
        if depth == AnsiColorDepth::Monochrome {
            assert!(backgrounds(&ansi).is_empty(), "{ansi:?}");
        }
    }
}

#[test]
fn a_custom_paint_shows_its_authored_text_fallback_in_its_colors() {
    let fallback = CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
        text: bounded("42%"),
        foreground: color(200, 0, 0),
        background: color(0, 0, 100),
    });
    let mutations =
        custom_chart(CustomPaintSemanticRole::Status, "progress", Some("42"), Some(fallback));
    for depth in DEPTHS {
        let (ansi, frame) = render(engine_for(mutations.clone(), 4, 2), 4, depth);
        let row: String =
            (0..4).map(|column| frame.screen().text_at(0, column).unwrap_or(" ")).collect();
        assert_eq!(row, "42% ", "{depth:?}");
        let style = AnsiStyleTable::new().get(frame.screen().cell(0, 1).expect("cell").style());
        assert_eq!(style.foreground, at_depth((200, 0, 0), depth));
        assert_eq!(style.background, at_depth((0, 0, 100), depth));
        assert!(plain(&ansi).contains("42%"), "text survives {depth:?}: {ansi:?}");
    }
}

#[test]
fn a_custom_paint_without_a_cell_fallback_reads_as_its_semantic_summary() {
    // An image-like or chart-like visual that declares no cell form still
    // reserves its box and says what it is, as alt text does.
    for (fallback, role, label, value, expected) in [
        (
            Some(CustomPaintFallback::Unsupported {
                capability: CustomPaintCapability::KittyGraphics,
            }),
            CustomPaintSemanticRole::Image,
            "logo",
            None,
            "logo",
        ),
        (
            Some(CustomPaintFallback::Unsupported {
                capability: CustomPaintCapability::KittyGraphics,
            }),
            CustomPaintSemanticRole::Graphic,
            "cpu",
            Some("42"),
            "cpu:",
        ),
    ] {
        let mutations = custom_chart(role, label, value, fallback);
        for depth in DEPTHS {
            let (_, frame) = render(engine_for(mutations.clone(), 4, 2), 4, depth);
            let screen = frame.screen();
            let first: String =
                (0..4).map(|column| screen.text_at(0, column).unwrap_or(" ")).collect();
            assert_eq!(first.trim_end(), expected, "{label} at {depth:?}");
        }
    }
}

/// A 6x4 card whose border is authored with `border_color` (when given).
fn bordered_card(border_color: Option<&str>, width: i64) -> Vec<Mutation> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "borderWidth", int(width)),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    if let Some(color) = border_color {
        mutations.push(style(handle(2), "border", word(color)));
    }
    mutations.extend(size(handle(1), 6, 4));
    mutations.extend(size(handle(2), 6, 4));
    mutations
}

#[test]
fn a_border_authored_as_the_terminal_default_draws_default_foreground_lines() {
    // The TS style environment resolves every color to `default` under
    // NO_COLOR; the border is still the card's structure.
    for depth in DEPTHS {
        let (ansi, frame) = render(engine_for(bordered_card(Some("default"), 1), 6, 4), 6, depth);
        let screen = frame.screen();
        let row = |index: usize| -> String {
            (0..6).map(|column| screen.text_at(index, column).unwrap_or(" ")).collect()
        };
        assert_eq!(row(0), "┌────┐", "{depth:?}");
        assert_eq!(row(1), "│    │", "{depth:?}");
        assert_eq!(row(3), "└────┘", "{depth:?}");
        let table = AnsiStyleTable::new();
        for (r, c) in [(0, 0), (0, 3), (2, 0), (3, 5)] {
            let style = table.get(screen.cell(r, c).expect("edge cell").style());
            assert_eq!(style.foreground, AnsiColor::Default, "{depth:?} {r},{c}");
            assert_eq!(style.background, AnsiColor::Default, "{depth:?} {r},{c}");
            assert!(!style.reverse, "a one-cell line is a glyph, not reverse video");
        }
        let bytes_with_color = sgr_lists(&ansi)
            .iter()
            .flatten()
            .any(|part| matches!(part.as_str(), "38" | "48") || part.starts_with('9'));
        assert!(!bytes_with_color, "default-foreground lines need no color SGR at {depth:?}");
    }
}

#[test]
fn a_wide_terminal_default_border_is_reverse_video_cells() {
    for depth in DEPTHS {
        let (_, frame) = render(engine_for(bordered_card(Some("default"), 2), 6, 4), 6, depth);
        let screen = frame.screen();
        let table = AnsiStyleTable::new();
        let style = |r: usize, c: usize| table.get(screen.cell(r, c).expect("cell").style());
        // Rows 0-1 and 2-3 are the top and bottom edges; columns 0-1 and 4-5 the sides.
        for (r, c) in [(0, 2), (1, 3), (2, 2), (3, 3), (1, 0)] {
            assert!(style(r, c).reverse, "{depth:?} edge cell {r},{c} is reversed");
            assert_eq!(style(r, c).foreground, AnsiColor::Default);
        }
    }
}

#[test]
fn a_border_color_without_a_width_is_a_rounded_line_in_the_padding_of_a_rounded_box() {
    // A bare border color is a one-pixel border on the graphics route, drawn
    // only for rounded boxes (square sub-cell edges stay unpainted on both
    // routes) and reserving no layout cell. On cells a rounded box gets its
    // one-cell rounded line in the padding cell of each side, where it cannot
    // cover content; a box without padding has no cell to draw it in.
    let card = |padding: i64, radius: i64| {
        let mut mutations = bordered_card(Some("truecolor:94a3b8"), 1);
        mutations.remove(2);
        mutations.push(style(handle(2), "padding", int(padding)));
        mutations.push(style(handle(2), "radius", int(radius)));
        mutations
    };
    for depth in DEPTHS {
        let rows = |mutations: Vec<Mutation>| -> Vec<String> {
            let (_, frame) = render(engine_for(mutations, 6, 4), 6, depth);
            (0..4)
                .map(|row| {
                    (0..6)
                        .map(|column| frame.screen().text_at(row, column).unwrap_or(" "))
                        .collect()
                })
                .collect()
        };
        for (label, mutations) in [("square", card(1, 0)), ("unpadded", card(0, 1))] {
            assert!(
                rows(mutations).iter().all(|row| row.trim().is_empty()),
                "{label} box paints no line at {depth:?}"
            );
        }
        assert_eq!(rows(card(1, 1)), ["╭────╮", "│    │", "│    │", "╰────╯"], "{depth:?}");
    }
}

#[test]
fn a_border_without_a_declared_visible_color_paints_no_edge() {
    // Width alone, or an explicit `transparent`, declares no line to draw.
    for color in [None, Some("transparent")] {
        for depth in DEPTHS {
            let (_, frame) = render(engine_for(bordered_card(color, 1), 6, 4), 6, depth);
            let screen = frame.screen();
            let table = AnsiStyleTable::new();
            for (r, c) in [(0, 0), (0, 3), (2, 0), (3, 5)] {
                let cell = screen.cell(r, c).expect("edge cell");
                assert_eq!(cell.style(), screen.cell(1, 1).expect("inner").style());
                let style = table.get(cell.style());
                assert!(!style.reverse, "{color:?} {depth:?}");
                assert!(
                    matches!(screen.text_at(r, c), None | Some(" ")),
                    "{color:?} {depth:?} drew {:?} at {r},{c}",
                    screen.text_at(r, c)
                );
            }
        }
    }
}

#[test]
fn a_rounded_terminal_default_border_keeps_its_rounded_corners() {
    for depth in DEPTHS {
        let mut mutations = bordered_card(Some("default"), 1);
        mutations.push(style(handle(2), "radius", int(2)));
        let (_, frame) = render(engine_for(mutations, 6, 4), 6, depth);
        let screen = frame.screen();
        let row = |index: usize| -> String {
            (0..6).map(|column| screen.text_at(index, column).unwrap_or(" ")).collect()
        };
        assert_eq!(row(0), "╭────╮", "{depth:?}");
        assert_eq!(row(3), "╰────╯", "{depth:?}");
    }
}

#[test]
fn authored_palette_colors_keep_their_palette_entry_for_fills_and_borders() {
    // The terminal draws its own palette entry, not our RGB for it: indexed
    // 200, ANSI16 bright blue, and a two-cell border (a solid fill, not a line).
    let mut mutations = bordered_card(Some("ansi256:200"), 2);
    mutations.push(style(handle(2), "background", word("bright-blue")));
    mutations.extend(size(handle(1), 8, 6));
    mutations.extend(size(handle(2), 8, 6));
    let (_, frame) = render(engine_for(mutations, 8, 6), 8, AnsiColorDepth::TrueColor);
    let table = AnsiStyleTable::new();
    let background = |row: usize, column: usize| {
        table.get(frame.screen().cell(row, column).expect("cell").style()).background
    };
    assert_eq!(background(0, 0), AnsiColor::Ansi256(200), "two-cell border");
    assert_eq!(background(1, 1), AnsiColor::Ansi256(200), "border is two cells deep");
    assert_eq!(background(2, 2), AnsiColor::Ansi16(12), "the fill inside keeps its ANSI16 entry");
}

/// An 8-column underlay of `X` with a 3-cell overlay of `O` at column 2.
fn overlay_over_text(overlay_background: Option<&str>) -> Engine {
    let (root, under, over) = (handle(1), handle(2), handle(3));
    let text = |node, value: &str| Mutation::SetProperty {
        handle: node,
        name: bounded("text"),
        value: word(value),
    };
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: under, parent: root },
        Mutation::CreateView { handle: over, parent: root },
        text(under, "XXXXXXXX"),
        text(over, "O"),
        Mutation::Append { parent: root, child: under },
        Mutation::Append { parent: root, child: over },
    ];
    mutations.extend(size(root, 8, 1));
    mutations.extend(size(under, 8, 1));
    mutations.extend(size(over, 0, 0));
    if let Some(color) = overlay_background {
        mutations.push(style(over, "background", word(color)));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlay = sytui_engine::LayoutOverlay::rectangle(
        90,
        over.node().get(),
        sytui_engine::LayoutRect { x: 2, y: 0, width: 3, height: 1 },
        1,
        false,
    );
    engine
        .layout_with_overlays(LayoutViewport { columns: 8, rows: 1 }, vec![overlay])
        .expect("layout");
    engine
}

#[test]
fn an_explicit_default_background_clears_the_underlay_but_absence_does_not() {
    for depth in DEPTHS {
        let row = |background| {
            let (_, frame) = render(overlay_over_text(background), 8, depth);
            (0..8)
                .map(|column| frame.screen().text_at(0, column).unwrap_or(" "))
                .collect::<String>()
        };
        assert_eq!(
            row(Some("default")),
            "XXO  XXX",
            "{depth:?}: default clears the cells under it"
        );
        assert_eq!(row(None), "XXOXXXXX", "{depth:?}: no background leaves the underlay");
        assert_eq!(row(Some("transparent")), "XXOXXXXX", "{depth:?}: transparent leaves it too");
    }
}
