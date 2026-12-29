#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
mod style_program_paint_common;
use style_program_paint_common::*;

use sytui_engine::{AnsiColor, CommittedFrame, Engine};
use sytui_protocol::{Mutation, PropertyValue};

const BG_RED_500_HALF: u32 = 10;

const ROUNDED_FULL: u32 = 16;

const SHADOW_MD: u32 = 17;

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
    let packets = vec![
        record(101, "border-2", &[("border-style", "solid"), ("border-width", "2px")]),
        record(102, "border-dashed", &[("border-style", "dashed")]),
        record(103, "border-red-500", &[("border-color", "#fb2c36")]),
    ];
    let mut scene = boxed(8, 4);
    scene.push(style(2, "background", word("black")));
    let mut engine = engine_for(packets, scene, &[(2, &[101, 102, 103])], 20, 8);
    let frame = commit(&mut engine, 20);

    // 2px is one cell on both axes at the 8x16 fallback cell; dashed runs are `┄`
    // horizontally and `┆` vertically, the corners stay light.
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
    // top side's light corners, the bottom and verticals stay solid, heavy at 2px.
    let top = styled_border(&[("border-top-style", "dashed")], false);
    let screen = top.screen();
    assert_eq!(screen.text_at(0, 3), Some("┄"));
    assert_eq!(screen.text_at(3, 3), Some("━"));
    assert_eq!(screen.text_at(2, 0), Some("┃"));
    assert_eq!(screen.text_at(2, 7), Some("┃"));
}

#[test]
fn a_styled_border_without_any_colour_uses_the_terminal_foreground() {
    let line = record(101, "border", &[("border-style", "solid"), ("border-width", "1px")]);
    let mut engine = engine_for(vec![line], boxed(8, 4), &[(2, &[101])], 20, 8);
    let frame = commit(&mut engine, 20);
    for (row, column, glyph) in [(0, 0, "┌"), (0, 3, "─"), (2, 0, "│"), (3, 7, "┘")] {
        assert_eq!(frame.screen().text_at(row, column), Some(glyph), "{row},{column}");
        assert_eq!(foreground(&frame, row, column), AnsiColor::Default, "{row},{column}");
    }
}

#[test]
fn the_ascii_profile_tells_line_styles_apart_with_ascii_only() {
    for (style, horizontal, vertical, top, bottom) in [
        ("dashed", "-", "!", ".", "'"),
        ("dotted", ".", ":", ".", "'"),
        ("double", "=", "I", "#", "#"),
    ] {
        let frame = styled_border(&[("border-style", style)], true);
        let screen = frame.screen();
        assert_eq!(screen.text_at(0, 3), Some(horizontal), "{style} horizontal");
        assert_eq!(screen.text_at(2, 0), Some(vertical), "{style} vertical");
        assert_eq!(screen.text_at(0, 0), Some(top), "{style} top corner");
        assert_eq!(screen.text_at(3, 7), Some(bottom), "{style} bottom corner");
    }
}

#[test]
fn a_glyph_profile_program_on_an_ancestor_makes_descendant_borders_ascii() {
    let border = record(
        101,
        "border-2",
        &[("border-style", "solid"), ("border-width", "1px"), ("border-color", "#fb2c36")],
    );
    let ascii = record(102, "[glyph-profile:ascii]", &[("glyph-profile", "ascii")]);
    let mut engine = engine_for(vec![border, ascii], boxed(8, 4), &[(2, &[101, 102])], 20, 8);
    let frame = commit(&mut engine, 20);
    let screen = frame.screen();
    assert_eq!(screen.text_at(0, 0), Some("."));
    assert_eq!(screen.text_at(0, 3), Some("-"));
    assert_eq!(screen.text_at(2, 0), Some("|"));
    assert_eq!(screen.text_at(3, 0), Some("'"));
}

#[test]
fn a_linear_gradient_program_is_sampled_per_cell() {
    let mut scene = boxed(5, 1);
    scene.push(style(2, "background", word("default")));
    // `bg-linear-to-r from-red-500 to-blue-500` after the gradient-stop variables are
    // substituted.
    let gradient = record(
        105,
        "bg-linear-to-r from-red-500 to-blue-500",
        &[("background-image", "linear-gradient(to right, #fb2c36, #2b7fff)")],
    );
    let mut engine = engine_for(vec![gradient], scene, &[(2, &[105])], 20, 8);
    assert_red_to_blue(&mut engine);
}

/// The least alpha a cell shadow composites at, so a faint shadow survives quantization.
const MIN_SHADOW_ALPHA: u8 = 64;

/// The cell shows the upper half block in `ink` over the white backdrop.
fn assert_half(frame: &CommittedFrame, row: usize, column: usize, ink: AnsiColor) {
    assert_eq!(frame.screen().text_at(row, column), Some("\u{2580}"), "({row}, {column})");
    assert_eq!(foreground(frame, row, column), ink, "({row}, {column})");
    assert_eq!(background(frame, row, column), rgb(WHITE), "({row}, {column})");
}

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
    assert_eq!((shadow.offset_x(), shadow.offset_y()), (0, 4));
    assert_eq!((shadow.blur_radius(), shadow.spread()), (6, -1));
    assert_eq!(styles.get("shadowInset"), Some(&PropertyValue::Bool(false)));
    assert_eq!(engine.take_style_diagnostics().len(), 0);

    // 4px is a quarter of a 16px row but never rounds to nothing, so the shadow is the box
    // moved down one row, minus the box. Both layers of `shadow-md` land on that row; each
    // 10% black is raised to the minimum alpha and they composite in turn.
    let frame = commit(&mut engine, 20);
    let shade =
        composite((0, 0, 0), composite((0, 0, 0), WHITE, MIN_SHADOW_ALPHA), MIN_SHADOW_ALPHA);
    assert_eq!(shade, (143, 143, 143), "independent arithmetic");
    // The rim is half a row: the upper half block in the shade over what is behind.
    for column in 0..6 {
        assert_half(&frame, 3, column, rgb(shade));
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
        assert_half(&frame, 5, column, shade);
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
        assert_half(&frame, 5, column, rgb(blended));
    }
}

/// Commits `engine` and checks that the five cells of row 0 sample a red-500 to blue-500
/// gradient running left to right.
fn assert_red_to_blue(engine: &mut Engine) {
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
