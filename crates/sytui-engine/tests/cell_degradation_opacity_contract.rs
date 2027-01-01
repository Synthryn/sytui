#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod cell_degradation_common;
mod handle_fixture;
use cell_degradation_common::*;

use sytui_engine::{AnsiColor, AnsiColorDepth, AnsiStyleTable, Engine, LayoutViewport};
use sytui_protocol::{
    CURRENT_CUSTOM_PAINT_REVISION, CURRENT_PROTOCOL_REVISION, ClipRect, CustomPaintCapability,
    CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintPoint, CustomPaintSemanticRole,
    CustomPaintSemantics, Mutation, MutationBatch, PropertyValue, StylePaintColor, TransactionId,
};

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

/// What the screen holds for an RGB color at a depth: itself in 24-bit color,
/// otherwise the nearest palette entry the depth can carry.
fn at_depth(color: (u8, u8, u8), depth: AnsiColorDepth) -> AnsiColor {
    match depth {
        AnsiColorDepth::Ansi256 => AnsiColor::Ansi256(nearest_index(color, depth)),
        AnsiColorDepth::Ansi16 => AnsiColor::Ansi16(nearest_index(color, depth)),
        _ => AnsiColor::TrueColor { red: color.0, green: color.1, blue: color.2 },
    }
}

#[test]
fn group_opacity_composites_fills_and_text_against_the_backdrop_at_every_depth() {
    // Each channel blends as (over * alpha + under * (255 - alpha) + 127) / 255.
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
        if depth == AnsiColorDepth::Monochrome {
            assert!(backgrounds(&ansi).is_empty() && !ansi.contains("38;"), "{ansi:?}");
            assert!(ansi.contains('h') && ansi.contains('i'), "text survives NO_COLOR: {ansi:?}");
        } else {
            // Red at alpha 128 over blue; below 24-bit, the nearest palette entry.
            let faded_red = at_depth((128, 0, 127), depth);
            assert_eq!(style_at(0).background, faded_red);
            assert_eq!(style_at(1).background, faded_red);
            assert_eq!(
                style_at(2).background,
                at_depth((0, 0, 255), depth),
                "outside the group the backdrop is untouched"
            );
            // White text fades toward the same backdrop.
            assert_eq!(style_at(0).foreground, at_depth((128, 128, 255), depth));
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
    // The opaque first swatch must not become the backdrop of the ones after it: each fades
    // into the blue behind it.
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
    // The terminal's default background is unknown, so there is nothing to fade into.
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
fn text_without_a_colour_fades_between_the_reported_default_colours() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded("hi") },
        style(handle(2), "opacity", int(128)),
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(size(handle(1), 4, 1));
    let mut engine = engine_for(mutations, 4, 1);
    engine.set_default_colors(Some([255, 255, 255]), Some([0, 0, 0]));
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let (_, frame) = render(engine, 4, AnsiColorDepth::TrueColor);
    let style = AnsiStyleTable::new().get(frame.screen().cell(0, 0).expect("cell").style());
    assert_eq!(style.foreground, AnsiColor::TrueColor { red: 128, green: 128, blue: 128 });
    assert!(frame.warnings().is_empty(), "{:?}", frame.warnings());
}

/// White text at 30% in box 2 of root 1, which has the styles `over`.
fn translucent_text(over: Vec<(&str, PropertyValue)>) -> Engine {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("hi") },
        style(handle(3), "foreground", word("truecolor:ffffff4d")),
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
    ];
    mutations.extend(over.into_iter().map(|(name, value)| style(handle(2), name, value)));
    mutations.extend(size(handle(1), 4, 1));
    mutations.extend(size(handle(2), 4, 1));
    engine_for(mutations, 4, 1)
}

/// The grey level of the first letter once the terminal reported `background`.
fn letter_on(engine: &mut Engine, background: Option<[u8; 3]>) -> u8 {
    engine.set_default_colors(Some([255, 255, 255]), background);
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let options = options(4, AnsiColorDepth::TrueColor);
    let frame = engine.commit_frame_with_options(options).expect("cell frame");
    let style = AnsiStyleTable::new().get(frame.screen().cell(0, 0).expect("cell").style());
    let level = match style.foreground {
        AnsiColor::TrueColor { red, green, blue } if red == green && green == blue => Some(red),
        _ => None,
    };
    level.expect("a grey letter")
}

#[test]
fn translucent_text_mixes_with_the_background_the_terminal_reported() {
    let mut engine = translucent_text(Vec::new());
    assert_eq!(letter_on(&mut engine, None), 255, "nothing is known to mix with");
    assert_eq!(letter_on(&mut engine, Some([0; 3])), 77);
    // (255 * 77 + 100 * 178) / 255
    assert_eq!(letter_on(&mut engine, Some([100; 3])), 147, "a later report is followed");
    assert_eq!(letter_on(&mut engine, None), 255);
}

#[test]
fn translucent_text_mixes_with_a_translucent_box_over_the_reported_background() {
    let box_over = |styles| letter_on(&mut translucent_text(styles), Some([0; 3]));
    let half_white = || ("background", word("truecolor:ffffff80"));
    // The box shows as 128; (255 * 77 + 128 * 178) / 255
    assert_eq!(box_over(vec![half_white()]), 166);
    let black = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 255 };
    let sweep = gradient(&[(0, black), (10_000, black)]);
    assert_eq!(box_over(vec![("gradient", sweep)]), 255, "a gradient has no one colour");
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
fn an_authored_normal_font_style_switches_an_inherited_italic_off() {
    let has = |attributes: &[String], code: &str| attributes.iter().any(|value| value == code);
    let upright = nested_text_attributes(Some("underline italic"), Some("not-italic"));
    assert!(has(&upright, "4") && !has(&upright, "3"), "{upright:?}");
}

#[test]
fn an_authored_normal_case_switches_an_inherited_transform_off() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded("Ab") },
        Mutation::Append { parent: handle(2), child: handle(3) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(handle(2), "text-transform", word("uppercase")),
        style(handle(3), "text-transform", word("none")),
    ];
    mutations.extend(size(handle(1), 2, 1));
    let (_, frame) = render(engine_for(mutations, 2, 1), 2, AnsiColorDepth::TrueColor);
    assert_eq!(frame.screen().text_at(0, 1), Some("b"));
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
        AnsiStyleTable::new().get(style).underline.is_some()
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
    // Graphics draws a bare border color as a one-pixel line on rounded boxes only. Cells draw
    // it in the padding cell, so an unpadded box has nowhere to put it.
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
