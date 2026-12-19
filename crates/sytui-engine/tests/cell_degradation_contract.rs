#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! How rich paint degrades on cells. Every expectation is derived from the
//! authored scene (gradient stops, geometry, alpha arithmetic) and from the
//! standard xterm/ANSI palettes, never from the engine's own conversions.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod cell_degradation_common;
use cell_degradation_common::*;

use sytui_engine::{AnsiColor, AnsiColorDepth, AnsiStyleTable};
use sytui_protocol::{Mutation, PropertyValue, StylePaintColor, StyleShadowValue};

fn rgba(red: u8, green: u8, blue: u8) -> StylePaintColor {
    StylePaintColor::Rgba { red, green, blue, alpha: 255 }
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
                    // Square corners are `┌┐└┘` in Unicode and `.`/`'` in ASCII, never `+`.
                    if profile.is_some() {
                        (".----.".to_owned(), "'----'".to_owned())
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

/// A 3-column-padded scene: a 6x`rows` box at (2,2) in a 12x(rows+4) root, with `extra` styles.
fn decorated(rows: i64, extra: Vec<Mutation>) -> Vec<String> {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "background", word("blue")),
        style(handle(1), "padding", int(2)),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(extra);
    mutations.extend(size(handle(1), 12, rows + 4));
    mutations.extend(size(handle(2), 6, rows));
    let (_, frame) = render(
        engine_for(mutations, 12, u32::try_from(rows + 4).expect("rows")),
        12,
        AnsiColorDepth::TrueColor,
    );
    (0..rows + 4)
        .map(|row| {
            (0..12)
                .map(|column| {
                    frame
                        .screen()
                        .text_at(usize::try_from(row).expect("row"), column)
                        .unwrap_or(" ")
                })
                .collect()
        })
        .collect()
}

fn ring(spread: u32, inset: bool, radius: i64) -> Vec<Mutation> {
    let shadow = PropertyValue::Shadow(Some(
        StyleShadowValue::new(0, 0, 0, spread, rgba(255, 0, 0)).expect("shadow"),
    ));
    let mut extra =
        vec![style(handle(2), "shadow", shadow), style(handle(2), "radius", int(radius))];
    if inset {
        extra.push(style(handle(2), "shadowInset", PropertyValue::Bool(true)));
    }
    extra
}

#[test]
fn a_ring_is_one_cell_outside_or_on_the_edge_cells_and_takes_the_radius() {
    // Outside ring of a 3-row box at columns 2..=7, rows 2..=4: the frame at 1..=8 x 1..=5.
    for spread in [1, 2] {
        let rows = decorated(3, ring(spread, false, 0));
        assert_eq!(rows[1], " ┌──────┐   ", "ring-{spread} outside top");
        assert_eq!(rows[3].chars().nth(1), Some('│'), "ring-{spread} outside side");
        assert_eq!(rows[5], " └──────┘   ", "ring-{spread} outside bottom");
        assert_eq!(rows[2].chars().nth(2), Some(' '), "zero layout: the box keeps its cells");
    }
    let rounded = decorated(3, ring(1, false, 8));
    assert_eq!(rounded[1], " ╭──────╮   ");
    assert_eq!(rounded[5], " ╰──────╯   ");
    // Inset: the box's own edge cells; a box under three rows has no frame to show.
    let inset = decorated(3, ring(1, true, 0));
    assert_eq!(inset[2], "  ┌────┐    ");
    assert_eq!(inset[4], "  └────┘    ");
    assert_eq!(inset[1], "            ");
    let two_rows = decorated(2, ring(1, false, 0));
    assert_eq!(two_rows[1], " ┌──────┐   ");
    assert_eq!(two_rows[4], " └──────┘   ");
}

#[test]
fn a_ring_on_a_one_row_box_paints_nothing_over_its_neighbours() {
    for inset in [false, true] {
        let rows = decorated(1, ring(1, inset, 8));
        // Only the fill's own caps remain on the box row; no frame glyph anywhere.
        assert_eq!(rows[1], "            ", "inset={inset} row above");
        assert_eq!(rows[3], "            ", "inset={inset} row below");
        assert!(
            !rows.concat().chars().any(|c| "│─┌┐└┘╭╮╰╯".contains(c)),
            "inset={inset}: {rows:?}"
        );
    }
}

#[test]
fn a_rounded_filled_box_wears_block_caps_and_a_bordered_one_keeps_its_arcs() {
    let three = decorated(3, vec![style(handle(2), "radius", int(8))]);
    // A multi-row box stays square: a quarter-cell corner would read as a notch.
    assert_eq!(three[2], "            ");
    assert_eq!(three[3], "            ");
    assert_eq!(three[4], "            ");
    let one = decorated(1, vec![style(handle(2), "radius", int(8))]);
    assert_eq!(one[2], "  ▐    ▌    ");
    let square = decorated(3, vec![style(handle(2), "radius", int(0))]);
    assert_eq!(square[2], "            ");
    let bordered = decorated(
        3,
        vec![
            style(handle(2), "radius", int(8)),
            style(handle(2), "border", word("red")),
            style(handle(2), "borderWidth", int(1)),
        ],
    );
    assert_eq!(bordered[2], "  ╭────╮    ");
    assert_eq!(bordered[4], "  ╰────╯    ");
}
