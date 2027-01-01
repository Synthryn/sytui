use super::COMPACT_STYLE_MARKER;

use crate::{
    CompositeClip, LayoutRect, PaintSurface, TextStyle, VisualLayer, compose,
    default_unicode_profile,
};
use sytui_engine_text::{TextLayoutOptions, TextRun, TextRunBuffer};

fn frame(text: &str, columns: usize) -> crate::TextFrame {
    let run = TextRun::new(text, TextStyle::new(1)).expect("text run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame")
}

fn underlay_and_overlay(
    background: Option<TextStyle>,
    background_clip: Option<CompositeClip>,
    overlay_text: &str,
) -> crate::CompositeFrame {
    let underlay = PaintSurface::new(frame("XY", 2), VisualLayer::Content, 0);
    let mut overlay = PaintSurface::new(frame(overlay_text, 2), VisualLayer::Popover, 1);
    if let Some(background) = background {
        overlay =
            overlay.with_background(LayoutRect { x: 0, y: 0, width: 2, height: 1 }, background);
    }
    if let Some(clip) = background_clip {
        overlay = overlay.with_background_clip(clip);
    }
    compose(2, 1, &[underlay, overlay]).expect("composite")
}

/// An explicit default background: a style without colors that still fills.
fn default_background() -> TextStyle {
    TextStyle::new(COMPACT_STYLE_MARKER)
}

#[test]
fn default_background_clears_monochrome_underlay_and_keeps_overlay_text() {
    let composite = underlay_and_overlay(Some(default_background()), None, "O");
    let screen = composite.screen();

    assert_eq!(screen.text_at(0, 0), Some("O"));
    assert_eq!(screen.text_at(0, 1), None);
}

#[test]
fn a_surface_without_a_background_preserves_the_underlay() {
    let composite = underlay_and_overlay(None, None, "O");
    let screen = composite.screen();

    assert_eq!(screen.text_at(0, 0), Some("O"));
    assert_eq!(screen.text_at(0, 1), Some("Y"));
}

#[test]
fn default_background_respects_clipped_bounds() {
    let clip = CompositeClip::new(1, 0, 1, 1);
    let composite = underlay_and_overlay(Some(default_background()), Some(clip), "");
    let screen = composite.screen();

    assert_eq!(screen.text_at(0, 0), Some("X"));
    assert_eq!(screen.text_at(0, 1), None);
}

fn styled_frame(text: &str, style: TextStyle) -> crate::TextFrame {
    let run = TextRun::new(text, style).expect("text run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(text.len(), TextLayoutOptions::default())
        .expect("text frame")
}

fn veil(bounds: LayoutRect) -> crate::Veil {
    crate::Veil {
        bounds,
        color: (0, 0, 0),
        alpha: 128,
        depth: crate::AnsiColorDepth::TrueColor,
        background: false,
        defaults: crate::DefaultColors::default(),
    }
}

#[test]
fn a_veil_fades_the_glyphs_below_it_and_keeps_their_backgrounds() {
    use crate::CompactColor::TrueColor;
    let background = TrueColor { red: 20, green: 40, blue: 60 };
    let style = super::compact_style_from_parts(
        None,
        TrueColor { red: 200, green: 100, blue: 50 },
        background,
    );
    let text = PaintSurface::new(styled_frame("abd", style), VisualLayer::Content, 0);
    let veil_surface = PaintSurface::new(frame("", 3), VisualLayer::Popover, 1)
        .with_origin(0, 0)
        .with_veil(veil(LayoutRect { x: 0, y: 0, width: 3, height: 1 }));
    let above =
        PaintSurface::new(styled_frame("c", style), VisualLayer::Popover, 2).with_origin(2, 0);
    let composite = compose(3, 1, &[text, veil_surface, above]).expect("composite");
    let screen = composite.screen();
    let faded = super::compact_style_from_parts(
        None,
        TrueColor { red: 100, green: 50, blue: 25 },
        background,
    );
    assert_eq!(screen.cell(0, 0).expect("cell").style(), faded, "under the veil");
    assert_eq!(screen.cell(0, 1).expect("cell").style(), faded, "under the veil");
    assert_eq!(screen.text_at(0, 2), Some("c"));
    assert_eq!(screen.cell(0, 2).expect("cell").style(), style, "above the veil");
}

#[test]
fn in_sixteen_colors_a_scrim_dims_a_light_page_to_grey() {
    use crate::{AnsiColor, CompactColor::TrueColor};
    let shown = |page: u8, layers: u64, through: u8| {
        let white = TrueColor { red: page, green: page, blue: page };
        let black = TrueColor { red: 0, green: 0, blue: 0 };
        let style = super::compact_style_from_parts(None, black, white);
        let mut surfaces =
            vec![PaintSurface::new(styled_frame("a", style), VisualLayer::Content, 0)];
        surfaces.extend((1..=layers).map(|order| {
            PaintSurface::new(frame("", 1), VisualLayer::Popover, order).with_veil(crate::Veil {
                alpha: through,
                depth: crate::AnsiColorDepth::Ansi16,
                background: true,
                ..veil(LayoutRect { x: 0, y: 0, width: 1, height: 1 })
            })
        }));
        let composite = compose(1, 1, &surfaces).expect("composite");
        let style = composite.screen().cell(0, 0).expect("cell").style();
        let style = super::compact_style(style.id()).expect("compact style");
        (style.foreground, style.background)
    };
    let (black, grey) = (AnsiColor::Ansi16(0), AnsiColor::Ansi16(8));
    assert_eq!(shown(255, 1, 51), (black, grey), "the page and its text stay in sight");
    assert_eq!(shown(255, 2, 51), (black, grey), "under a second dialog too");
    assert_eq!(shown(12, 1, 51), (black, black), "a dark page stays dark");
    assert_eq!(shown(255, 1, 13), (black, black), "a fill meant to hide the page hides it");
}

#[test]
fn a_veil_leaves_the_text_it_covers_in_the_cells() {
    let text = PaintSurface::new(frame("XY", 2), VisualLayer::Content, 0);
    let veil_surface = PaintSurface::new(frame("", 2), VisualLayer::Popover, 1)
        .with_origin(0, 0)
        .with_veil(veil(LayoutRect { x: 0, y: 0, width: 2, height: 1 }));
    let composite = compose(2, 1, &[text, veil_surface]).expect("composite");
    assert_eq!(composite.screen().text_at(0, 0), Some("X"));
    assert_eq!(composite.screen().text_at(0, 1), Some("Y"));
}

/// The cells a terminal holds after `ansi` is written over a row of `x`: cursor addressing and
/// printable text only, one column per character and none for a variation selector, as a terminal
/// that draws emoji narrow. As in xterm, the cursor stays on the last column with a wrap pending.
fn terminal_row(ansi: &str, columns: usize) -> String {
    let mut row = vec!['x'; columns];
    let (mut cursor, mut wrap_pending) = (0_usize, false);
    let mut chars = ansi.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\x1b' {
            // What follows a pending wrap goes to the next row.
            if ch != '\u{fe0f}' && !wrap_pending {
                row[cursor] = ch;
                wrap_pending = cursor + 1 == columns;
                cursor = (cursor + 1).min(columns - 1);
            }
            continue;
        }
        let mut sequence = String::new();
        while let Some(next) = chars.next_if(|next| !next.is_ascii_alphabetic()) {
            sequence.push(next);
        }
        let Some(last) = chars.next() else { break };
        let number = sequence.rsplit([';', '[']).next().and_then(|n| n.parse::<usize>().ok());
        match last {
            'H' => cursor = number.unwrap_or(1) - 1,
            'C' => cursor = (cursor + number.unwrap_or(1)).min(columns - 1),
            'D' => cursor = cursor.saturating_sub(number.unwrap_or(1)),
            _ => continue,
        }
        wrap_pending = false;
    }
    row.into_iter().collect()
}

/// Narrow `i` (0.4 cell) and wide `W` (2 cells), the shape of a proportional face.
fn proportional(text: &str, columns: usize) -> crate::TextFrame {
    let stops = |text: &str, offsets: &[usize]| {
        let mut at = 0.0_f32;
        let mut stops = Vec::new();
        for (index, ch) in text.char_indices() {
            while offsets.get(stops.len()).is_some_and(|offset| *offset <= index) {
                stops.push(at);
            }
            at += match ch {
                'i' => 0.4,
                'W' => 2.0,
                'M' => 3.0,
                _ => 1.0,
            };
        }
        stops.push(at);
        Some(stops)
    };
    frame(text, columns)
        .proportional(columns, 1, sytui_engine_text::TextAlign::Start, false, &mut |t, o| {
            stops(t, o).map(Into::into)
        })
        .expect("proportional frame")
}

#[test]
fn visible_proportional_text_fills_exactly_the_cells_the_screen_gives_it() {
    // "ii" shares one cell and "W" takes two: a terminal prints one column per character, so
    // written as it is the cluster would spill into the cell after it and the wide letter would
    // leave its second cell as it was. The screen model owns three cells and nothing past them.
    let screen = PaintSurface::new(proportional("Wii", 8), VisualLayer::Content, 0);
    let composite = compose(8, 1, &[screen]).expect("composite");
    let diff = crate::diff_frames(None, composite.screen()).expect("diff");
    let ansi = crate::encode_frame_diff(&diff).expect("ansi");
    let row = terminal_row(ansi.as_str(), 8);
    assert_eq!(&row[..3], "W i", "{:?}", ansi.as_str());
    assert_eq!(&row[3..], "xxxxx", "text spilled past the cells it owns: {:?}", ansi.as_str());
}

#[test]
fn a_double_width_character_never_spills_past_the_one_cell_it_owns() {
    // A face without the character draws a narrow box, so the layout gives it one cell. The
    // terminal would print two, over a neighbour the diff holds as empty and never clears.
    let encode = |text: &str| {
        let screen = PaintSurface::new(proportional(text, 4), VisualLayer::Content, 0);
        let composite = compose(4, 1, &[screen]).expect("composite");
        let diff = crate::diff_frames(None, composite.screen()).expect("diff");
        crate::encode_frame_diff(&diff).expect("ansi").as_str().to_owned()
    };
    let squeezed = encode("a\u{ad6d}");
    assert!(!squeezed.contains('\u{ad6d}'), "{squeezed:?}");
    assert_eq!(terminal_row(&squeezed, 4), "a xx", "{squeezed:?}");
    // One that owns both its cells is still written.
    let surface = PaintSurface::new(frame("\u{ad6d}", 4), VisualLayer::Content, 0);
    let composite = compose(4, 1, &[surface]).expect("composite");
    let diff = crate::diff_frames(None, composite.screen()).expect("diff");
    assert!(crate::encode_frame_diff(&diff).expect("ansi").as_str().contains('\u{ad6d}'));
}

#[test]
fn a_caret_that_leaves_without_a_cell_change_hides_the_terminal_cursor() {
    // On a graphics route focus moves as images, so the cells under the caret may not change.
    let hidden = crate::FrameDiff::no_op(4, 1).with_caret(None, Some((0, 2)));
    let ansi = crate::encode_frame_diff(&hidden).expect("ansi");
    assert!(ansi.as_str().contains("\x1b[?25l"), "{:?}", ansi.as_str());
    let moved = crate::FrameDiff::no_op(4, 1).with_caret(Some((0, 3)), Some((0, 2)));
    let ansi = crate::encode_frame_diff(&moved).expect("ansi");
    assert!(ansi.as_str().contains("\x1b[1;4H\x1b[?25h"), "{:?}", ansi.as_str());
    let still = crate::FrameDiff::no_op(4, 1).with_caret(Some((0, 2)), Some((0, 2)));
    assert_eq!(crate::encode_frame_diff(&still).expect("ansi").as_str(), "");
}

#[test]
fn text_scale_bit_shares_no_bits_with_attributes_or_colors() {
    use super::{
        CompactColor, compact_style, compact_style_from_parts, concealed, text_scale,
        with_text_scale2, without_text_scale,
    };
    let all_attributes = compact_style_from_parts(
        Some("bold dim italic underline strikethrough reverse"),
        CompactColor::TrueColor { red: 255, green: 255, blue: 255 },
        CompactColor::TrueColor { red: 255, green: 255, blue: 255 },
    );
    let indexed = compact_style_from_parts(
        Some("bold"),
        CompactColor::Ansi256(255),
        CompactColor::Ansi256(255),
    );
    for style in [all_attributes, indexed, concealed(TextStyle::default())] {
        let scaled = with_text_scale2(style);
        assert_eq!(text_scale(style), 1);
        assert_eq!(text_scale(scaled), 2);
        assert_eq!(compact_style(scaled.id()), compact_style(style.id()));
        assert_eq!(scaled.id() ^ style.id(), 1 << 7);
        assert_eq!(without_text_scale(scaled), style);
    }
}

/// What the terminal row holds after the screen `before` is redrawn as `after`.
fn redrawn(before: crate::TextFrame, after: crate::TextFrame, columns: u16) -> String {
    let screen = |frame| {
        compose(columns.into(), 1, &[PaintSurface::new(frame, VisualLayer::Content, 0)])
            .expect("composite")
    };
    let (before, after) = (screen(before), screen(after));
    let diff = crate::diff_frames(Some(before.screen()), after.screen()).expect("diff");
    let ansi = crate::encode_frame_diff(&diff).expect("encode");
    terminal_row(ansi.as_str(), columns.into())
}

#[test]
fn an_emoji_some_terminals_draw_narrow_leaves_no_old_cell_beside_it() {
    let row = redrawn(frame("abcd", 4), frame("\u{2764}\u{fe0f}cd", 4), 4);

    assert_eq!(row, "\u{2764} xx");
}

#[test]
fn a_narrow_drawn_emoji_in_the_last_columns_stays_in_them() {
    let row = redrawn(frame("abcdefgh", 8), frame("abcdef\u{2764}\u{fe0f}", 8), 8);

    assert_eq!(row, "xxxxxx\u{2764} ");
}

#[test]
fn a_narrow_drawn_emoji_over_a_wider_cluster_blanks_all_of_it() {
    let row = redrawn(proportional("Mb", 4), proportional("\u{2764}\u{fe0f}", 4), 4);

    assert_eq!(row, "\u{2764}   ");
}

#[test]
fn a_soft_hyphen_the_terminal_draws_nothing_for_still_paints_its_cell() {
    let surface = PaintSurface::new(frame("a\u{ad}b", 3), VisualLayer::Content, 0);
    let composite = compose(3, 1, &[surface]).expect("composite");
    let diff = crate::diff_frames(None, composite.screen()).expect("diff");

    let ansi = crate::encode_frame_diff(&diff).expect("ansi");

    assert!(!ansi.as_str().contains('\u{ad}'), "{:?}", ansi.as_str());
    assert_eq!(terminal_row(ansi.as_str(), 3), "a b", "{:?}", ansi.as_str());
}

#[test]
fn a_character_that_draws_nothing_takes_no_cell() {
    for invisible in ["\u{200b}", "\u{2060}"] {
        let text = format!("a{invisible}b");
        let surface = PaintSurface::new(frame(&text, 2), VisualLayer::Content, 0);
        let composite = compose(2, 1, &[surface]).expect("composite");
        let diff = crate::diff_frames(None, composite.screen()).expect("diff");
        let ansi = crate::encode_frame_diff(&diff).expect("ansi");
        assert_eq!(terminal_row(ansi.as_str(), 2), "ab", "{:?}", ansi.as_str());
    }
}

#[test]
fn a_concealed_wide_span_is_drawn_again_where_the_old_span_is_cleared() {
    use super::{CompactColor, compact_style_from_parts, concealed};
    let white = CompactColor::TrueColor { red: 255, green: 255, blue: 255 };
    let style = concealed(compact_style_from_parts(None, white, white));
    let composite = |text: &str| {
        let run = TextRun::new(text, style).expect("text run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(3, TextLayoutOptions::default())
            .expect("text frame");
        compose(3, 1, &[PaintSurface::new(frame, VisualLayer::Content, 0)]).expect("composite")
    };
    for (before, after) in [("x\u{4e16}", "\u{4e16}"), ("\u{4e16}x", "x\u{4e16}")] {
        let (before, after) = (composite(before), composite(after));
        let diff = crate::diff_frames(Some(before.screen()), after.screen()).expect("diff");
        let ansi = crate::encode_frame_diff(&diff).expect("ansi");
        let bytes = ansi.as_str();
        let clear = bytes.find("\u{1b}[0m ");
        let paint = bytes.rfind("48;2;255;255;255");
        assert!(clear.is_none() || paint > clear, "cleared and not drawn again: {bytes:?}");
    }
    let (before, after) = (composite("x\u{4e16}"), composite("\u{4e16}x"));
    let diff = crate::diff_frames(Some(before.screen()), after.screen()).expect("diff");
    assert_eq!(diff.operations(), [], "cells that look the same are not drawn again");
}

#[test]
fn a_fill_that_leaves_half_of_a_concealed_wide_span_is_repainted() {
    use super::{CompactColor, compact_style_from_parts};
    let color = |red, green| CompactColor::TrueColor { red, green, blue: 0 };
    let words = compact_style_from_parts(None, color(9, 9), CompactColor::Default);
    let composite = |right: CompactColor| {
        let run = TextRun::new("\u{4e16}", words).expect("text run");
        let glyph = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(2, TextLayoutOptions::default())
            .expect("text frame");
        let fill = |x, background, order| {
            PaintSurface::new(frame("", 2), VisualLayer::Content, order).with_background(
                LayoutRect { x, y: 0, width: 1, height: 1 },
                compact_style_from_parts(None, CompactColor::Default, background),
            )
        };
        let surfaces = [
            fill(0, color(10, 20), 0),
            fill(1, right, 1),
            PaintSurface::new(glyph, VisualLayer::Content, 2).with_concealed(),
        ];
        compose(2, 1, &surfaces).expect("composite")
    };
    let (even, uneven) = (composite(color(10, 20)), composite(color(200, 0)));
    for (before, after, painted) in
        [(&uneven, &even, "48;2;10;20;0"), (&even, &uneven, "48;2;200;0;0")]
    {
        let diff = crate::diff_frames(Some(before.screen()), after.screen()).expect("diff");
        let ansi = crate::encode_frame_diff(&diff).expect("ansi");
        assert!(ansi.as_str().contains(painted), "{painted} missing: {:?}", ansi.as_str());
    }
    let diff = crate::diff_frames(Some(even.screen()), even.screen()).expect("diff");
    assert_eq!(diff.operations(), [], "an unchanged frame writes nothing");
}

#[test]
fn reduced_colors_never_use_the_entries_a_terminal_theme_replaces() {
    use super::color::nearest_ansi256;
    for (color, index) in
        [((0, 0, 0), 16), ((255, 255, 255), 231), ((255, 0, 0), 196), ((128, 128, 128), 244)]
    {
        assert_eq!(nearest_ansi256(color), index, "{color:?}");
    }
}

#[test]
fn a_new_selection_colour_writes_the_selected_cells_again() {
    use crate::{AnsiEncodeOptions, ScreenPoint, ScreenSelection, SelectionColors};
    let composite = || {
        let run = TextRun::new("ab", crate::TextStyle::default()).expect("run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("buffer")
            .layout(2, TextLayoutOptions::default())
            .expect("frame");
        let mut frame =
            compose(2, 1, &[PaintSurface::new(frame, VisualLayer::Content, 0)]).expect("composite");
        let first = ScreenPoint::new(0, 0);
        frame.apply_selection(Some(ScreenSelection::new(first, first)));
        frame
    };
    let mut before = composite();
    let mut after = composite();
    let options = AnsiEncodeOptions {
        selection_colors: SelectionColors {
            background: crate::AnsiColor::TrueColor { red: 1, green: 2, blue: 3 },
            ..SelectionColors::default()
        },
        ..AnsiEncodeOptions::default()
    };
    assert!(!before.restyles_selection(SelectionColors::default(), None));
    let recolored = after.restyles_selection(options.selection_colors, Some(&before));
    let diff = crate::frame_diff::diff_screens(Some(before.screen()), after.screen(), recolored)
        .expect("diff");
    let ansi = crate::encode_frame_diff_with_options(&diff, &options).expect("ansi");
    assert!(ansi.as_str().contains("48;2;1;2;3"), "{:?}", ansi.as_str());
    assert!(!ansi.as_str().contains('b'), "the cell outside the selection stays");
}

#[test]
fn sixteen_colors_keep_a_readable_pair_readable() {
    use super::{AnsiColor, AnsiColorDepth, AnsiStyle, readable_pair, style_sequence};
    let drawn = |style| {
        style_sequence(readable_pair(style, "a", AnsiColorDepth::Ansi16), AnsiColorDepth::Ansi16)
    };
    let rgb = |red, green, blue| AnsiColor::TrueColor { red, green, blue };
    // Grey text on white: both halves round to silver and white, which no one can read apart.
    let mut style = AnsiStyle::plain();
    style.foreground = rgb(170, 170, 170);
    style.background = rgb(250, 250, 250);
    let authored_faint = drawn(style);
    assert!(authored_faint.contains(";37;"), "a faint pair stays: {authored_faint:?}");
    style.foreground = rgb(115, 115, 115);
    style.background = rgb(229, 229, 229);
    let sequence = drawn(style);
    assert!(sequence.contains(";90;"), "dark grey text on the pale fill: {sequence:?}");
}

#[test]
fn sixteen_colors_keep_the_hue_of_a_strong_color() {
    let entry = |rgb: u32| {
        let [_, red, green, blue] = rgb.to_be_bytes();
        super::nearest_ansi16((red, green, blue))
    };
    // Soft reds are nearer to grey than to pure red.
    for red in [0x00ff_7b7b, 0x00ff_9aa3, 0x00fb_6a55, 0x00f8_7171] {
        assert_eq!(entry(red), 9, "{red:06x}");
    }
    assert_eq!(entry(0x0088_c0d0), 14);
    assert_eq!(entry(0x00bd_93f9), 12);
    assert_eq!(entry(0x00c0_84fc), 13);
    assert_eq!(entry(0x004a_de80), 10);
    // An orange warning is not the red of an error.
    assert_eq!(entry(0x00b4_5309), 3);
    // A tinted grey is a grey.
    for (tint, grey) in [(0x0026_263a, 0), (0x0070_8ca8, 8), (0x00eb_dbb2, 7)] {
        assert_eq!(entry(tint), grey, "{tint:06x}");
    }
}

#[test]
fn a_letter_over_half_of_a_wide_one_leaves_the_background_of_the_other_half() {
    let blue = crate::compact_palette_style(crate::PaletteColor::Ansi16(4), true).expect("blue");
    let styled = |text: &str| {
        let run = TextRun::new(text, blue).expect("text run");
        TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(4, TextLayoutOptions::default())
            .expect("text frame")
    };
    let mut screen = crate::ScreenBuffer::from_frame(&styled("界")).expect("screen");
    let letters = styled("ab");
    screen.write_span(&letters.spans()[1]).expect("a letter in the second cell");
    let left = screen.cell(0, 0).expect("first cell");
    assert_eq!((left.role(), left.style()), (crate::CellRole::Empty, blue));
}
