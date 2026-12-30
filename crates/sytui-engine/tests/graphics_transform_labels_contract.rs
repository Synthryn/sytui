#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;
use sytui_engine::SaturatingFrom;

use sytui_engine::{
    AnsiStyleTable, CommittedFrame, Engine, NoGraphicsDeferral, ProgramEnvironment,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

/// The flat card holding the white label "MM" one cell in from its left edge, as a button's
/// padding puts it: layout pixels 88..104 of row 0.
fn labelled_scene(card_styles: &[(&str, &str)]) -> Engine {
    styled_label_scene(card_styles, &[("foreground", "truecolor:ffffff")])
}

/// `labelled_scene` with the label styled by `label_styles` alone, in the cell grid's monospace
/// (the default family is the sans, which is pixels wherever it is drawn).
fn styled_label_scene(card_styles: &[(&str, &str)], label_styles: &[(&str, &str)]) -> Engine {
    let mut engine = flat_scene(card_styles);
    let label = handle(4);
    let mut mutations = vec![
        Mutation::CreateText {
            handle: label,
            parent: handle(3),
            text: BoundedText::try_from_str("MM", MAX_TEXT_BYTES).expect("text"),
        },
        style(handle(3), "padding-left", PropertyValue::Integer(1)),
        Mutation::Append { parent: handle(3), child: label },
    ];
    mutations.extend(
        std::iter::once(&("fontFamily", "mono"))
            .chain(label_styles)
            .map(|(name, value)| style(label, name, text(value))),
    );
    amend(&mut engine, mutations);
    engine
}

/// The glyphs the terminal draws as cells; a concealed cell holds text a surface draws.
fn cell_glyphs(frame: &CommittedFrame) -> String {
    let table = AnsiStyleTable::new();
    (0..usize::from(ROWS))
        .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
        .filter(|&(row, column)| {
            !table.get(frame.screen().cell(row, column).expect("cell").style()).conceal
        })
        .filter_map(|(row, column)| frame.screen().text_at(row, column))
        .collect::<String>()
        .replace(' ', "")
}

/// The device box `(left, top, right, bottom)` of the white label ink on the frame's surfaces.
fn label_ink(frame: &CommittedFrame) -> Option<(i32, i32, i32, i32)> {
    let mut ink: Option<(i32, i32, i32, i32)> = None;
    for placement in frame.graphics().placements() {
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("surface resource");
        let destination = placement.destination();
        let width = resource.width() as usize;
        for (index, pixel) in resource.rgba().as_chunks::<4>().0.iter().enumerate() {
            // Ink over a surface is blended into it by the engine, ink over cells keeps its alpha.
            let lit = |channel: &u8| u32::from(*channel) * u32::from(pixel[3]) >= 160 * 255;
            if !pixel[..3].iter().all(lit) {
                continue;
            }
            let x = destination.x + i32::try_from(index % width).expect("x");
            let y = destination.y + i32::try_from(index / width).expect("y");
            let (left, top, right, bottom) = ink.unwrap_or((x, y, x + 1, y + 1));
            ink = Some((left.min(x), top.min(y), right.max(x + 1), bottom.max(y + 1)));
        }
    }
    ink
}

#[test]
fn the_label_of_a_box_at_rest_is_cell_glyphs() {
    let plain = kitty_frame(&mut labelled_scene(&[]));
    assert_eq!(cell_glyphs(&plain), "MM");
    assert_eq!(surfaces(&plain), []);
    // An identity transform, and one too small to move a pixel.
    for card_styles in
        [&[("translate", "0 0 0 0 0 0"), ("scale", "1 1")][..], &[("translate", "0.3 0 0 0 0 0")]]
    {
        let frame = kitty_frame(&mut labelled_scene(card_styles));
        assert_eq!(surfaces(&frame), [], "{card_styles:?}");
        assert_eq!(plain.ansi().as_str(), frame.ansi().as_str(), "{card_styles:?}");
        assert_eq!(plain.screen(), frame.screen(), "{card_styles:?}");
    }
}

#[test]
fn a_sans_label_is_pixels_at_rest_and_follows_its_box_when_it_moves() {
    let sans = [("foreground", "truecolor:ffffff"), ("fontFamily", "sans")];
    let rest = kitty_frame(&mut styled_label_scene(&[], &sans));
    assert_eq!(cell_glyphs(&rest), "", "cells do not draw the sans label");
    let at_rest = label_ink(&rest).expect("the label is drawn as pixels");
    // "MM" shaped needs three cells: layout pixels 88..112 of row 0.
    assert!(88 <= at_rest.0 && at_rest.2 <= 112, "inside the label's cells: {at_rest:?}");

    let moved = kitty_frame(&mut styled_label_scene(&[("translate", "0 0 2 0 0 0")], &sans));
    let (left, top, right, bottom) = label_ink(&moved).expect("the label is drawn as pixels");
    assert_eq!((left - 16, top, right - 16, bottom), at_rest, "two cells right of where it was");
}

/// A two-row button centres its one-row label on a half row, also while its panel slides.
#[test]
fn a_label_centred_on_a_half_row_stays_in_the_middle_while_its_box_moves() {
    let ink = |slide: Option<&str>| {
        let sans = [("foreground", "truecolor:ffffff"), ("fontFamily", "sans")];
        let card = [("direction", "row"), ("align-items", "center")];
        let mut engine = styled_label_scene(&card, &sans);
        let mut styles = vec![style(handle(3), "height", PropertyValue::Integer(2))];
        styles.extend(slide.map(|slide| style(handle(1), "translate", text(slide))));
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, {
            styles.push(Mutation::Commit {
                transaction: TransactionId::new(3).expect("transaction"),
            });
            styles
        });
        engine.apply_batch(&batch.expect("batch")).expect("styles");
        label_ink(&kitty_frame(&mut engine)).expect("the label is drawn as pixels")
    };
    let rest = ink(None);
    // The box is rows 0..2, 32 px: the ink of capitals is about its middle, not its first row's.
    assert!(rest.1 > 8 && rest.3 > 16, "{rest:?}");
    let (left, top, right, bottom) = ink(Some("16 0 0 0 0 0"));
    assert_eq!((left - 16, top, right - 16, bottom), rest);
}

/// A panel that slides in starts here: its images are kept ready, and nothing of it shows.
#[test]
fn a_box_moved_out_of_the_window_leaves_no_trace_in_the_cells() {
    let backgrounds = |frame: &CommittedFrame| {
        let table = AnsiStyleTable::new();
        (0..usize::from(ROWS))
            .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
            .map(|(row, column)| {
                table.get(frame.screen().cell(row, column).expect("cell").style()).background
            })
            .collect::<Vec<_>>()
    };
    let empty = kitty_frame(&mut flat_scene(&[("background", "transparent")]));
    for card_styles in [
        &[("translate", "0 300 0 0 0 0")][..],
        &[("translate", "0 -300 0 0 0 0")],
        &[("translate", "0 300 0 0 0 0"), ("background", "#1e3c5a80")],
    ] {
        for family in ["mono", "sans"] {
            let label = [("foreground", "truecolor:ffffff"), ("fontFamily", family)];
            let frame = kitty_frame(&mut styled_label_scene(card_styles, &label));
            assert_eq!(cell_glyphs(&frame), "", "{card_styles:?} {family}");
            assert_eq!(backgrounds(&frame), backgrounds(&empty), "{card_styles:?} {family}");
            let placements = frame.graphics().placements();
            assert!(placements.iter().all(|placement| !placement.is_visible()));
        }
    }
}

#[test]
fn the_label_of_a_translated_box_is_drawn_where_the_box_is() {
    // Two cells right: the label's box is pixels 104..120 of row 0.
    let whole = kitty_frame(&mut labelled_scene(&[("translate", "0 0 2 0 0 0")]));
    assert_eq!(cell_glyphs(&whole), "", "cells drew the label at its layout cells");
    let (left, top, right, bottom) = label_ink(&whole).expect("the label is drawn as pixels");
    assert!(104 <= left && right <= 120 && 0 <= top && bottom <= 16, "{:?}", label_ink(&whole));
    // The label is a surface of its own text box, stacked above the card's.
    assert_eq!(surfaces(&whole), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (104, 0, 56, 16)]);
    let [card, label] = whole.graphics().placements() else { panic!("two surfaces") };
    assert!(card.z_index() < label.z_index());

    // 5 px right: the same ink, 11 px left of where the two-cell move put it.
    let fraction = kitty_frame(&mut labelled_scene(&[("translate", "5 0 0 0 0 0")]));
    assert_eq!(cell_glyphs(&fraction), "", "cells drew the label at its layout cells");
    assert_eq!(label_ink(&fraction), Some((left - 11, top, right - 11, bottom)));
}

#[test]
fn the_label_of_a_scaled_box_grows_with_the_box_about_its_centre() {
    // The card's centre is (112, 32): every edge of the label's ink moves to
    // `centre + factor * (edge - centre)`, as the box's own edges do.
    let sans = [("foreground", "truecolor:ffffff"), ("fontFamily", "sans")];
    let rest = label_ink(&kitty_frame(&mut styled_label_scene(&[], &sans)))
        .expect("the label is drawn as pixels");
    for factor in [0.5_f32, 0.95, 1.5] {
        let value = format!("{factor} {factor}");
        let frame = kitty_frame(&mut styled_label_scene(&[("scale", &value)], &sans));
        assert_eq!(cell_glyphs(&frame), "", "{factor}: cells drew the label at its layout cells");
        let ink = label_ink(&frame).expect("the label is drawn as pixels");
        let about = |edge: i32, centre: f32| {
            let edge = f32::saturating_from(edge);
            i32::saturating_from((centre + factor * (edge - centre)).round())
        };
        let expected =
            (about(rest.0, 112.0), about(rest.1, 32.0), about(rest.2, 112.0), about(rest.3, 32.0));
        let near = |actual: i32, wanted: i32| (actual - wanted).abs() <= 2;
        assert!(
            near(ink.0, expected.0)
                && near(ink.1, expected.1)
                && near(ink.2, expected.2)
                && near(ink.3, expected.3),
            "{factor}: ink {ink:?}, wanted about {expected:?} (at rest {rest:?})"
        );
    }
}

#[test]
fn the_label_returns_to_cells_in_the_frame_the_transform_ends() {
    let mut engine = labelled_scene(&[("translate", "0 0 2 0 0 0")]);
    assert_eq!(cell_glyphs(&kitty_frame(&mut engine)), "");
    let end = vec![
        style(handle(3), "translate", text("0 0 0 0 0 0")),
        Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
    ];
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, end).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let frame = kitty_frame(&mut engine);
    assert_eq!(cell_glyphs(&frame), "MM");
    assert_eq!(label_ink(&frame), None);
}

/// The pixels of every surface of the frame, in placement order.
fn surface_pixels(frame: &CommittedFrame) -> Vec<Vec<u8>> {
    frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| {
            frame
                .graphics()
                .resources()
                .iter()
                .find(|resource| resource.resource() == placement.resource())
                .expect("surface resource")
                .rgba()
                .to_vec()
        })
        .collect()
}

const MOVED_TWO_CELLS: [(&str, &str); 1] = [("translate", "0 0 2 0 0 0")];

#[test]
fn default_colour_text_of_a_translated_box_is_drawn_in_the_scheme_foreground() {
    // The engine knows the terminal's colour scheme, not its colours: a dark scheme, and an
    // unstated one, draw the palette's white, a light scheme its black.
    for (dark, assumed) in [
        (None, "truecolor:e5e5e5"),
        (Some(true), "truecolor:e5e5e5"),
        (Some(false), "truecolor:000000"),
    ] {
        let frame_of = |label_styles: &[(&str, &str)]| {
            let mut engine = styled_label_scene(&MOVED_TWO_CELLS, label_styles);
            engine.set_program_environment(ProgramEnvironment { dark, ..Default::default() });
            kitty_frame(&mut engine)
        };
        let frame = frame_of(&[]);
        assert_eq!(cell_glyphs(&frame), "", "{dark:?}: cells drew the label at its layout cells");
        // The card's surface and, above it, the label's: pixels 104..120 of row 0 hold "MM".
        assert_eq!(surfaces(&frame), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (104, 0, 56, 16)]);
        assert_eq!(
            surface_pixels(&frame),
            surface_pixels(&frame_of(&[("foreground", assumed)])),
            "{dark:?}"
        );
    }
    let (left, top, right, bottom) =
        label_ink(&kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, &[])))
            .expect("the label is drawn as pixels");
    assert!(104 <= left && right <= 120 && 0 <= top && bottom <= 16);
}

#[test]
fn reverse_video_text_of_a_translated_box_is_drawn_reversed_where_the_box_is() {
    // Reverse video fills the text's cells with the foreground and inks the glyphs with the
    // background, here the blue card's: (36, 114, 200).
    let ink = [36, 114, 200];
    for (label_styles, fill) in [
        (&[("emphasis", "inverse")][..], [229, 229, 229]),
        (&[("emphasis", "inverse"), ("foreground", "truecolor:ff0000")], [255, 0, 0]),
    ] {
        let frame = kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, label_styles));
        assert_eq!(cell_glyphs(&frame), "", "cells drew the label at its layout cells");
        let table = AnsiStyleTable::new();
        for column in 11..13 {
            let style = table.get(frame.screen().cell(0, column).expect("cell").style());
            assert!(!style.reverse, "a reversed block stayed at layout column {column}");
        }
        assert_eq!(surfaces(&frame), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (104, 0, 56, 16)]);
        let pixels = surface_pixels(&frame);
        let label = &pixels[1];
        let pixel = |x: usize, y: usize| &label[(y * 56 + x) * 4..][..4];
        // The two cells of "MM" are filled; the rest of the text box is clear.
        assert_eq!(pixel(0, 0), [fill[0], fill[1], fill[2], 255]);
        assert_eq!(pixel(15, 15), [fill[0], fill[1], fill[2], 255]);
        assert_eq!(pixel(16, 0), [0, 0, 0, 0]);
        let cells: Vec<_> =
            (0..16).flat_map(|y| (0..16).map(move |x| (x, y))).map(|(x, y)| pixel(x, y)).collect();
        // Every pixel is the fill, the ink or a glyph edge between them.
        for value in &cells {
            for channel in 0..3 {
                let (low, high) =
                    (ink[channel].min(fill[channel]), ink[channel].max(fill[channel]));
                assert!((low..=high).contains(&value[channel]) && value[3] == 255, "{value:?}");
            }
        }
        // Glyph cores are nearer the ink than the fill.
        let near_ink = |value: &&&[u8]| {
            (0..3).all(|channel| {
                value[channel].abs_diff(ink[channel]) < value[channel].abs_diff(fill[channel])
                    || ink[channel] == fill[channel]
            })
        };
        assert!(cells.iter().filter(near_ink).count() >= 8, "no glyph ink in the moved cells");
    }
}

fn push_text(out: &mut Vec<u8>, value: &str) {
    out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
    out.extend(value.as_bytes());
}

/// An unconditional class program of one declaration, as the Tailwind compiler registers it.
fn class_program(program_id: u32, candidate: &str, property: &str, value: &str) -> Vec<u8> {
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(program_id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, candidate);
    out.extend(1_u32.to_le_bytes());
    push_text(&mut out, property);
    push_text(&mut out, value);
    out.push(0);
    push_text(&mut out, "utilities");
    for part in [0_u32, 1, 0, 1] {
        out.extend(part.to_le_bytes());
    }
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "self");
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "tailwindcss@4.3.5");
    push_text(&mut out, "");
    push_text(&mut out, "");
    out
}

#[test]
fn the_inverse_utility_fills_a_moved_label_like_inline_reverse_video() {
    let inline = kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, &[("emphasis", "inverse")]));
    let mut engine = styled_label_scene(&MOVED_TWO_CELLS, &[]);
    amend(
        &mut engine,
        vec![
            Mutation::RegisterPrograms {
                packets: vec![class_program(1, "inverse", "text-inverse", "inverse")],
            },
            Mutation::AttachPrograms { handle: handle(4), program_ids: vec![1], theme_scope_id: 0 },
        ],
    );
    let frame = kitty_frame(&mut engine);
    assert_eq!(cell_glyphs(&frame), "", "cells drew the label at its layout cells");
    assert_eq!(surfaces(&frame), surfaces(&inline));
    assert_eq!(surface_pixels(&frame), surface_pixels(&inline));
    let plain = kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, &[]));
    assert_ne!(surface_pixels(&frame), surface_pixels(&plain), "the label is not reversed");
}

#[test]
fn default_colour_and_reverse_video_labels_at_rest_stay_cells() {
    for label_styles in [&[][..], &[("emphasis", "inverse")]] {
        let plain = kitty_frame(&mut styled_label_scene(&[], label_styles));
        assert_eq!(cell_glyphs(&plain), "MM");
        assert_eq!(surfaces(&plain), []);
        let identity = [("translate", "0 0 0 0 0 0"), ("scale", "1 1")];
        let frame = kitty_frame(&mut styled_label_scene(&identity, label_styles));
        assert_eq!(surfaces(&frame), [], "{label_styles:?}");
        assert_eq!(plain.ansi().as_str(), frame.ansi().as_str(), "{label_styles:?}");
        assert_eq!(plain.screen(), frame.screen(), "{label_styles:?}");
    }
}

/// A one-row rounded box after the ten-cell spacer, padded two cells each side around the
/// seven-cell label "Default": columns 10..21, the label in columns 12..19.
fn padded_label_scene(card_translate: &str, label_styles: &[(&str, &str)]) -> Engine {
    let (root, spacer, card, label) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: spacer, parent: root },
        Mutation::CreateView { handle: card, parent: root },
        Mutation::CreateText {
            handle: label,
            parent: card,
            text: BoundedText::try_from_str("Default", MAX_TEXT_BYTES).expect("text"),
        },
        style(root, "direction", text("row")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(spacer, "width", PropertyValue::Integer(10)),
        style(spacer, "height", PropertyValue::Integer(1)),
        style(card, "height", PropertyValue::Integer(1)),
        style(card, "padding-left", PropertyValue::Integer(2)),
        style(card, "padding-right", PropertyValue::Integer(2)),
        style(card, "radius", PropertyValue::Integer(6)),
        style(card, "background", text("blue")),
        style(card, "translate", text(card_translate)),
    ];
    mutations.extend(
        std::iter::once(&("fontFamily", "mono"))
            .chain(label_styles)
            .map(|(name, value)| style(label, name, text(value))),
    );
    mutations.extend([
        Mutation::Append { parent: card, child: label },
        Mutation::Append { parent: root, child: spacer },
        Mutation::Append { parent: root, child: card },
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ]);
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

/// The frame's surfaces as a terminal shows them: each resource over its destination, cut to
/// the visible part, blended in placement order onto a transparent screen of `cell` cells.
fn composed(frame: &CommittedFrame, cell: (u32, u32)) -> (usize, Vec<[u8; 4]>) {
    let width = usize::from(COLUMNS) * cell.0 as usize;
    let height = usize::from(ROWS) * cell.1 as usize;
    let mut screen = vec![[0_u8; 4]; width * height];
    for placement in frame.graphics().placements() {
        let Some(visible) = placement.visible_destination() else { continue };
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("surface resource");
        let destination = placement.destination();
        for y in visible.y..visible.y + i32::try_from(visible.height).expect("height") {
            for x in visible.x..visible.x + i32::try_from(visible.width).expect("width") {
                let (Ok(column), Ok(row)) = (usize::try_from(x), usize::try_from(y)) else {
                    continue;
                };
                if column >= width || row >= height {
                    continue;
                }
                let source = |at: i32, origin: i32, shown: u32, stored: u32| {
                    usize::saturating_from(at - origin) * stored as usize / shown as usize
                };
                let from = source(y, destination.y, destination.height, resource.height())
                    * resource.width() as usize
                    + source(x, destination.x, destination.width, resource.width());
                let pixel = &resource.rgba()[from * 4..][..4];
                let under = &mut screen[row * width + column];
                let alpha = u32::from(pixel[3]);
                for channel in 0..3 {
                    let mixed = u32::from(pixel[channel]) * alpha
                        + u32::from(under[channel]) * (255 - alpha);
                    under[channel] = u8::try_from(mixed / 255).expect("channel");
                }
                under[3] = under[3].max(pixel[3]);
            }
        }
    }
    (width, screen)
}

/// The box `(left, top, right, bottom)` of the composed pixels `matches` accepts.
fn pixel_box(
    (width, screen): &(usize, Vec<[u8; 4]>),
    matches: impl Fn(&[u8; 4]) -> bool,
) -> Option<(i32, i32, i32, i32)> {
    let mut found: Option<(i32, i32, i32, i32)> = None;
    for (index, _) in screen.iter().enumerate().filter(|(_, pixel)| matches(pixel)) {
        let x = i32::try_from(index % width).expect("x");
        let y = i32::try_from(index / width).expect("y");
        let (left, top, right, bottom) = found.unwrap_or((x, y, x + 1, y + 1));
        found = Some((left.min(x), top.min(y), right.max(x + 1), bottom.max(y + 1)));
    }
    found
}

#[test]
fn the_label_of_a_box_moved_part_of_a_row_keeps_its_glyph_size_and_its_box_its_height() {
    // `translate-y-1`: four logical pixels, a sixteenth of the cell height each.
    const PART: &str = "0 0 0 4 0 0";
    const ONE_ROW: &str = "0 0 0 16 0 0";
    // The blue box is (36, 114, 200); white and the scheme's default foreground are brighter.
    let bright = |pixel: &[u8; 4]| pixel[3] == 255 && pixel[0] > 132;
    let painted = |pixel: &[u8; 4]| pixel[3] == 255;
    for cell in [(8_u32, 16_u32), (10, 22)] {
        let (wide, tall) =
            (i32::try_from(cell.0).expect("width"), i32::try_from(cell.1).expect("height"));
        let shift = (tall + 2) / 4;
        let frame_of = |card_translate: &str, label_styles: &[(&str, &str)]| {
            let mut engine = padded_label_scene(card_translate, label_styles);
            let frame = kitty_frame_on(&mut engine, cell, &NoGraphicsDeferral);
            assert_eq!(cell_glyphs(&frame), "", "{cell:?}: cells drew the label");
            composed(&frame, cell)
        };
        for label_styles in [&[][..], &[("foreground", "truecolor:ffffff")]] {
            let part = frame_of(PART, label_styles);
            // The box keeps its one-row layout height, four logical pixels down.
            assert_eq!(
                pixel_box(&part, painted),
                Some((10 * wide, shift, 21 * wide, shift + tall)),
                "{cell:?} {label_styles:?}"
            );
            // The same glyphs as one whole row down, where every pixel lands on the cell grid.
            let (left, top, right, bottom) =
                pixel_box(&part, bright).expect("the label is drawn as pixels");
            let whole = pixel_box(&frame_of(ONE_ROW, label_styles), bright);
            assert_eq!(
                Some((left, top - shift + tall, right, bottom - shift + tall)),
                whole,
                "{cell:?} {label_styles:?}"
            );
            // Ink inside the label's seven cells, a capital's height: over half a row, under one.
            assert!(12 * wide <= left && right <= 19 * wide, "{cell:?} {left}..{right}");
            assert!(right - left > 6 * wide, "{cell:?} {left}..{right}");
            assert!(shift < top && bottom < shift + tall, "{cell:?} {top}..{bottom}");
            assert!(bottom - top > tall / 2, "{cell:?} {top}..{bottom}");
        }
        // Reverse video fills exactly the label's cells; the glyphs are the box's blue.
        let reversed = frame_of(PART, &[("emphasis", "inverse")]);
        assert_eq!(
            pixel_box(&reversed, bright),
            Some((12 * wide, shift, 19 * wide, shift + tall)),
            "{cell:?}"
        );
        let blue = |pixel: &[u8; 4]| pixel[3] == 255 && pixel[0] < 132;
        let glyphs = reversed.1.iter().enumerate().filter(|(index, pixel)| {
            let x = i32::try_from(index % reversed.0).expect("x");
            (12 * wide..19 * wide).contains(&x) && blue(pixel)
        });
        assert!(glyphs.count() >= 8, "{cell:?}: no glyph ink in the reversed cells");
    }
}
