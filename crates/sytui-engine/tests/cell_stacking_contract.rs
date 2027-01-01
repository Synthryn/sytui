#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! What one cell shows where decorations, fills and text of several boxes meet.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod cell_degradation_common;
mod handle_fixture;
use cell_degradation_common::*;

use sytui_engine::{
    AnsiColor, AnsiColorDepth, AnsiStyleTable, CommittedFrame, LayoutViewport, PixelDimensions,
};
use sytui_protocol::{HostHandle, Mutation, PropertyValue, StylePaintColor, StyleShadowValue};

const COLUMNS: u16 = 12;

/// A committed 12x8 screen of a root holding `mutations`.
fn screen(mutations: Vec<Mutation>, depth: AnsiColorDepth) -> CommittedFrame {
    let mut all = vec![Mutation::CreateRoot { handle: handle(1) }];
    all.extend(size(handle(1), i64::from(COLUMNS), 8));
    all.extend(mutations);
    render(engine_for(all, u32::from(COLUMNS), 8), COLUMNS, depth).1
}

fn view(node: HostHandle, parent: HostHandle) -> Mutation {
    Mutation::CreateView { handle: node, parent }
}

fn text_node(node: HostHandle, parent: HostHandle, content: &str) -> Mutation {
    Mutation::CreateText { handle: node, parent, text: cell_degradation_common::bounded(content) }
}

fn row(frame: &CommittedFrame, row: usize) -> String {
    (0..usize::from(COLUMNS)).map(|at| frame.screen().text_at(row, at).unwrap_or(" ")).collect()
}

fn colors(frame: &CommittedFrame, row: usize, column: usize) -> (AnsiColor, AnsiColor) {
    let style = AnsiStyleTable::new().get(frame.screen().cell(row, column).expect("cell").style());
    (style.foreground, style.background)
}

fn shadow(y: i32, red: u8, blue: u8) -> PropertyValue {
    let color = StylePaintColor::Rgba { red, green: 0, blue, alpha: 255 };
    PropertyValue::Shadow(Some(StyleShadowValue::new(0, y, 0, 0, color).expect("shadow")))
}

fn absolute(node: HostHandle, top: i64, columns: i64, rows: i64) -> Vec<Mutation> {
    let mut mutations = vec![
        style(node, "position", word("absolute")),
        style(node, "top", int(top)),
        style(node, "left", int(0)),
    ];
    mutations.extend(size(node, columns, rows));
    mutations
}

fn bordered(node: HostHandle, width: &PropertyValue) -> Vec<Mutation> {
    let mut mutations = vec![style(node, "border", word("white"))];
    for side in ["top", "right", "bottom", "left"] {
        mutations.push(style(node, &format!("border-{side}-width"), width.clone()));
    }
    mutations
}

#[test]
fn an_outline_line_stays_over_the_rim_of_the_same_boxs_shadow() {
    let mut mutations = vec![
        style(handle(1), "padding", int(2)),
        view(handle(2), handle(1)),
        style(handle(2), "background", word("blue")),
        style(handle(2), "shadow", shadow(1, 0, 0)),
        style(handle(2), "outline-style", word("solid")),
        style(handle(2), "outline-width", int(1)),
        style(handle(2), "outline-color", word("white")),
    ];
    mutations.extend(size(handle(2), 6, 2));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!(row(&frame, 4), " └──────┘   ");
}

#[test]
fn a_border_class_of_two_pixels_draws_a_heavy_line() {
    for (pixels, corner) in [(1, "┌"), (2, "┏")] {
        let mut mutations = vec![view(handle(2), handle(1))];
        mutations.extend(bordered(handle(2), &word(&format!("sum({pixels},0,0,0,0,0)"))));
        mutations.extend(size(handle(2), 6, 3));
        let frame = screen(mutations, AnsiColorDepth::TrueColor);
        assert_eq!(frame.screen().text_at(0, 0), Some(corner), "{pixels}px");
    }
}

#[test]
fn sixteen_colors_judge_text_against_the_authored_background() {
    // Tailwind gray-300 on gray-600, then blue-700 on slate-300.
    for (ink, fill, entry) in [("d1d5db", "4b5563", 15), ("1d4ed8", "cbd5e1", 4)] {
        let mutations = vec![
            view(handle(2), handle(1)),
            style(handle(2), "background", word(&format!("truecolor:{fill}"))),
            text_node(handle(3), handle(2), "ink"),
            style(handle(3), "foreground", word(&format!("truecolor:{ink}"))),
        ];
        let frame = screen(mutations, AnsiColorDepth::Ansi16);
        assert_eq!(colors(&frame, 0, 0).0, AnsiColor::Ansi16(entry), "{ink} on {fill}");
    }
}

#[test]
fn a_popover_takes_no_junction_from_the_borders_it_hides() {
    let mut mutations = Vec::new();
    for field in [handle(2), handle(3)] {
        mutations.push(view(field, handle(1)));
        mutations.extend(bordered(field, &int(1)));
        mutations.extend(size(field, 10, 3));
    }
    mutations.push(view(handle(4), handle(1)));
    mutations.extend(bordered(handle(4), &int(1)));
    mutations.push(style(handle(4), "background", word("black")));
    mutations.extend(absolute(handle(4), 1, 10, 4));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    for at in [2, 3] {
        assert_eq!(frame.screen().text_at(at, 0), Some("│"), "left side, row {at}");
        assert_eq!(frame.screen().text_at(at, 9), Some("│"), "right side, row {at}");
    }
}

#[test]
fn a_shadow_rim_is_even_over_the_words_below_it() {
    let mut mutations = vec![
        view(handle(2), handle(1)),
        style(handle(2), "padding-top", int(1)),
        text_node(handle(3), handle(2), "ab cd ef"),
        view(handle(4), handle(1)),
        style(handle(4), "background", word("blue")),
        style(handle(4), "shadow", shadow(1, 0, 0)),
    ];
    mutations.extend(absolute(handle(4), 0, 8, 1));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!(row(&frame, 1), "▀▀▀▀▀▀▀▀    ");
}

#[test]
fn a_shadow_layer_covers_the_rim_of_the_layer_below_it() {
    // The first layer is on top: two rows of red over one row of blue.
    let mut mutations = vec![
        view(handle(2), handle(1)),
        style(handle(2), "background", word("green")),
        style(handle(2), "shadow", shadow(32, 255, 0)),
        style(handle(2), "shadow-layer-1", shadow(16, 0, 255)),
    ];
    mutations.extend(size(handle(2), 4, 2));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!(row(&frame, 2), "            ");
    let red = AnsiColor::TrueColor { red: 255, green: 0, blue: 0 };
    assert_eq!(colors(&frame, 2, 0).1, red);
}

#[test]
fn text_with_its_own_vertical_gradient_shows_its_blanks_like_its_letters() {
    let mutations = vec![
        view(handle(2), handle(1)),
        text_node(handle(3), handle(2), "two words"),
        style(
            handle(3),
            "gradient",
            gradient(&[
                (0, StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 255 }),
                (10_000, StylePaintColor::Rgba { red: 255, green: 255, blue: 255, alpha: 255 }),
            ]),
        ),
        style(handle(3), "gradientDirection", word("to bottom")),
    ];
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!(row(&frame, 0), "two words   ");
    let blank = colors(&frame, 0, 3).1;
    assert_ne!(blank, AnsiColor::Default, "the gradient fills the span");
    assert_eq!(blank, colors(&frame, 0, 2).1);
}

#[test]
fn a_padding_box_background_leaves_the_border_cells_unfilled() {
    let blue = AnsiColor::TrueColor { red: 0, green: 0, blue: 255 };
    for (clip, border_background) in [(None, blue), (Some("padding-box"), AnsiColor::Default)] {
        let mut mutations = vec![
            view(handle(2), handle(1)),
            style(handle(2), "background", word("truecolor:0000ff")),
        ];
        mutations.extend(bordered(handle(2), &word("sum(1,0,0,0,0,0)")));
        mutations.extend(size(handle(2), 6, 3));
        if let Some(clip) = clip {
            mutations.push(style(handle(2), "background-clip", word(clip)));
        }
        let frame = screen(mutations, AnsiColorDepth::TrueColor);
        assert_eq!(row(&frame, 0), "\u{250c}\u{2500}\u{2500}\u{2500}\u{2500}\u{2510}      ");
        assert_eq!(colors(&frame, 0, 0).1, border_background, "{clip:?}");
        assert_eq!(colors(&frame, 1, 0).1, border_background, "{clip:?}");
        assert_eq!(colors(&frame, 1, 1).1, blue, "{clip:?}");
    }
}

#[test]
fn a_radial_extent_stays_round_on_cells_unless_it_is_an_ellipse() {
    let color = |red, blue| StylePaintColor::Rgba { red, green: 0, blue, alpha: 255 };
    let red = AnsiColor::TrueColor { red: 255, green: 0, blue: 0 };
    let blue = AnsiColor::TrueColor { red: 0, green: 0, blue: 255 };
    // Eight cells by two is 64 by 32 pixels: the circle reaches two columns, the ellipse four.
    for (size_of_stops, second_column) in
        [("circle closest-side", blue), ("ellipse closest-side", red)]
    {
        let stops = [(0, color(255, 0)), (10_000, color(255, 0)), (10_000, color(0, 255))];
        let mut mutations = vec![
            view(handle(2), handle(1)),
            style(handle(2), "gradient", gradient(&stops)),
            style(handle(2), "gradientShape", word("radial")),
            style(handle(2), "gradientRadius", word(size_of_stops)),
        ];
        mutations.extend(size(handle(2), 8, 2));
        let frame = screen(mutations, AnsiColorDepth::TrueColor);
        assert_eq!(colors(&frame, 0, 3).1, red, "{size_of_stops}");
        assert_eq!(colors(&frame, 0, 1).1, second_column, "{size_of_stops}");
    }
}

#[test]
fn a_box_as_tall_as_paint_allows_keeps_its_shadow_and_outline() {
    let mut mutations = vec![
        style(handle(1), "padding", int(2)),
        view(handle(2), handle(1)),
        style(handle(2), "flex-shrink", int(0)),
        style(handle(2), "background", word("blue")),
        style(handle(2), "shadow", shadow(1, 0, 0)),
        style(handle(2), "outline-style", word("solid")),
        style(handle(2), "outline-width", int(1)),
        style(handle(2), "outline-color", word("white")),
    ];
    mutations.extend(size(handle(2), 6, 32_768));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!([row(&frame, 1), row(&frame, 7)], [" ┌──────┐   ", " │      │   "]);
}

#[test]
fn an_outline_keeps_its_place_while_an_end_of_its_box_is_scrolled_away() {
    // The box starts above the screen or ends below it, and its first or last row holds words.
    for (top, shown, expected) in [
        (1, [0, 1, 7], [" ┌──────┐   ", " │words │   ", " │      │   "]),
        (-4, [0, 5, 6], [" │      │   ", " │      │   ", " └──────┘   "]),
    ] {
        let mut mutations = vec![
            view(handle(2), handle(1)),
            text_node(handle(3), handle(2), "words"),
            style(handle(2), "outline-style", word("solid")),
            style(handle(2), "outline-width", int(1)),
            style(handle(2), "outline-color", word("white")),
        ];
        mutations.extend(absolute(handle(2), top, 6, 10));
        mutations.push(style(handle(2), "left", int(2)));
        let frame = screen(mutations, AnsiColorDepth::TrueColor);
        assert_eq!(shown.map(|at| row(&frame, at)), expected, "from row {top}");
    }
}

#[test]
fn a_border_stands_on_the_gradient_of_its_box() {
    let rgb = |red, blue| StylePaintColor::Rgba { red, green: 0, blue, alpha: 255 };
    let card = handle(2);
    let mut mutations = vec![
        view(card, handle(1)),
        style(card, "gradient", gradient(&[(0, rgb(0, 255)), (10_000, rgb(255, 0))])),
        style(card, "borderWidth", int(1)),
        style(card, "border", word("white")),
    ];
    mutations.extend(size(card, 8, 4));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!(
        [0, 1, 2, 3].map(|line| row(&frame, line)),
        ["┌──────┐    ", "│▀▀▀▀▀▀│    ", "│▀▀▀▀▀▀│    ", "└──────┘    "]
    );
}

#[test]
fn selectable_text_under_an_absolute_box_is_kept_with_the_node_that_covers_it() {
    let selectable = |node| Mutation::SetProperty {
        handle: node,
        name: cell_degradation_common::bounded("selectable"),
        value: PropertyValue::Bool(true),
    };
    let mut mutations = vec![
        style(handle(1), "position", word("relative")),
        text_node(handle(2), handle(1), "under"),
        selectable(handle(2)),
        view(handle(3), handle(1)),
        style(handle(3), "background", word("blue")),
    ];
    mutations.extend(absolute(handle(3), 0, 3, 1));
    let frame = screen(mutations, AnsiColorDepth::TrueColor);
    assert_eq!(row(&frame, 0), "   er       ");
    let covered = frame.screen().covered().iter();
    let kept: Vec<_> = covered
        .map(|covered| {
            let glyph = covered.glyph();
            (covered.row(), covered.column(), glyph.text(), glyph.source_owner(), covered.cover())
        })
        .collect();
    let under = |column, text| (0, column, text, Some(2), Some(3));
    assert_eq!(kept, [under(0, "u"), under(1, "n"), under(2, "d")]);
}

#[test]
fn a_gradient_stop_at_a_length_falls_on_that_column() {
    // Eight cells are 64 pixels: 16 pixels are two of them, and a stripe of 16 repeats in four.
    let blue = AnsiColor::TrueColor { red: 0, green: 0, blue: 255 };
    for (lengths, blue_columns) in [
        ("once srgb shorter ff0000ff:0:16 0000ffff:0:16", vec![2, 3, 4, 5, 6, 7]),
        ("once srgb shorter ff0000ff:100:-16 0000ffff:100:-16", vec![6, 7]),
        (
            "repeat srgb shorter ff0000ff:0:0 ff0000ff:0:16 0000ffff:0:16 0000ffff:0:32",
            vec![2, 3, 6, 7],
        ),
    ] {
        let color = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
        let mut mutations = vec![
            view(handle(2), handle(1)),
            style(handle(2), "gradient", gradient(&[(0, color), (10_000, color)])),
            style(handle(2), "gradientLengths", word(lengths)),
            style(handle(2), "gradientDirection", word("90deg")),
        ];
        mutations.extend(size(handle(2), 8, 2));
        let frame = screen(mutations, AnsiColorDepth::TrueColor);
        let found: Vec<_> = (0..8).filter(|&at| colors(&frame, 0, at).1 == blue).collect();
        assert_eq!(found, blue_columns, "{lengths}");
    }
}

#[test]
fn a_gradient_stop_is_measured_like_a_width_on_any_cell_size() {
    // 48 logical pixels are three columns of a square cell, as `w-[48px]` is, whatever its size.
    let red = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let mut mutations = vec![Mutation::CreateRoot { handle: handle(1) }];
    mutations.extend(size(handle(1), i64::from(COLUMNS), 8));
    mutations.extend([
        view(handle(2), handle(1)),
        style(handle(2), "gradient", gradient(&[(0, red), (10_000, red)])),
        style(handle(2), "gradientLengths", word("once srgb shorter ff0000ff:0:48 0000ffff:0:48")),
        style(handle(2), "gradientDirection", word("90deg")),
    ]);
    mutations.extend(size(handle(2), 8, 2));
    let mut engine = engine_for(mutations, u32::from(COLUMNS), 8);
    engine.set_reported_cell_size(Some(PixelDimensions::try_new(20, 20).expect("cell")));
    engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: 8 }).expect("layout");
    let frame = render(engine, COLUMNS, AnsiColorDepth::TrueColor).1;
    let blue = AnsiColor::TrueColor { red: 0, green: 0, blue: 255 };
    let first = (0..8).find(|&at| colors(&frame, 0, at).1 == blue);
    assert_eq!(first, Some(3));
}
