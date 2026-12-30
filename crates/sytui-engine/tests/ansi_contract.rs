#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, AnsiStyleTable,
    CursorShape, DiffOperation, LayoutRect, PaintSurface, ScreenBuffer, TextCursor,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnderlineSupport, VisualLayer, compose,
    default_unicode_profile, diff_frames, encode_frame_diff, encode_frame_diff_with_options,
};

fn screen(value: &str, columns: usize, style: u64, options: TextLayoutOptions) -> ScreenBuffer {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, options)
        .expect("text frame");
    ScreenBuffer::from_frame(&frame).expect("screen")
}

fn frame(value: &str, columns: usize, style: u64) -> sytui_engine::TextFrame {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame")
}

#[test]
fn full_frame_encoding_clears_inside_the_synchronized_block() {
    let after = screen("a", 2, 1, TextLayoutOptions::default());
    let diff = diff_frames(None, &after).expect("diff");
    let options = AnsiEncodeOptions { full_frame: true, ..AnsiEncodeOptions::default() };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert_eq!(frame.as_str(), "\x1b[?2026h\x1b[2J\x1b[H\x1b[1;1H\x1b[0;39;49ma\x1b[0m\x1b[?2026l");
}

#[test]
fn ansi_frame_ranges_exclude_controls_when_styles_split_display_text() {
    let runs = [
        TextRun::new("sec", TextStyle::new(1)).expect("first run"),
        TextRun::new("ret", TextStyle::new(2)).expect("second run"),
    ];
    let text_frame = TextRunBuffer::new(&runs, default_unicode_profile())
        .expect("text buffer")
        .layout(6, TextLayoutOptions::default())
        .expect("text frame");
    let screen = ScreenBuffer::from_frame(&text_frame).expect("screen");
    let diff = diff_frames(None, &screen).expect("diff");
    let frame = encode_frame_diff(&diff).expect("ANSI");

    assert_eq!(frame.spans().len(), 6);
    let display_text = ["s", "e", "c", "r", "e", "t"];
    for (index, expected) in display_text.iter().enumerate() {
        let span = &frame.spans()[index];
        assert_eq!(&frame.bytes()[span.byte_start()..span.byte_end()], expected.as_bytes());
        assert_eq!((span.row(), span.column(), span.width()), (0, index, 1));
        if index > 0 {
            let previous = &frame.spans()[index - 1];
            assert!(previous.byte_end() <= span.byte_start());
        }
    }
}

#[test]
fn monochrome_encoding_keeps_attributes_but_never_emits_colors() {
    let before = screen("a", 1, 7, TextLayoutOptions::default());
    let after = screen("b", 1, 7, TextLayoutOptions::default());
    let diff = diff_frames(Some(&before), &after).expect("diff");
    let mut styles = AnsiStyleTable::new();
    styles.insert(
        TextStyle::new(7),
        AnsiStyle {
            bold: true,
            foreground: AnsiColor::TrueColor { red: 255, green: 0, blue: 0 },
            ..AnsiStyle::plain()
        },
    );
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities::monochrome(),
        styles,
        ..AnsiEncodeOptions::default()
    };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert!(frame.as_str().contains("\x1b[0;1m"));
    assert!(!frame.as_str().contains("38;"));
    assert!(!frame.as_str().contains("48;"));
}

#[test]
fn plain_output_suppresses_every_terminal_control() {
    let after = screen("a\nb", 2, 7, TextLayoutOptions::default());
    let diff = diff_frames(None, &after).expect("diff");
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities::supported(),
        full_frame: true,
        plain_output: true,
        ..AnsiEncodeOptions::default()
    };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("plain output");

    assert_eq!(frame.as_str(), "a\nb");
    assert!(!frame.as_str().contains('\x1b'));
}

#[test]
fn cursorless_ansi_output_uses_text_positions_without_cursor_controls() {
    let after = screen("a\nb", 2, 2, TextLayoutOptions::default());
    let diff = diff_frames(None, &after).expect("diff");
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi16,
            synchronized_output: false,
            cursor: false,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        },
        full_frame: true,
        ..AnsiEncodeOptions::default()
    };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("cursorless ANSI");

    assert!(frame.as_str().contains('\n'));
    assert_eq!(frame.as_str().matches('a').count(), 1);
    assert_eq!(frame.as_str().matches('b').count(), 1);
    assert!(!frame.as_str().contains("\x1b[2J"));
    assert!(!frame.as_str().contains("\x1b[1;1H"));
    assert!(!frame.as_str().contains("\x1b[?25"));
}

#[test]
fn color_depth_and_cursor_capabilities_are_honored() {
    let before = screen("a", 2, 8, TextLayoutOptions::default());
    let after = screen(
        "b",
        2,
        8,
        TextLayoutOptions {
            cursor: Some(TextCursor::new(0, CursorShape::Bar, true)),
            ..TextLayoutOptions::default()
        },
    );
    let diff = diff_frames(Some(&before), &after).expect("diff");
    let mut styles = AnsiStyleTable::new();
    styles.insert(
        TextStyle::new(8),
        AnsiStyle {
            foreground: AnsiColor::Ansi256(196),
            background: AnsiColor::Ansi16(4),
            ..AnsiStyle::plain()
        },
    );
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi256,
            synchronized_output: false,
            cursor: true,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        },
        styles,
        ..AnsiEncodeOptions::default()
    };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert!(frame.as_str().contains("38;5;196;48;5;4"));
    assert!(frame.as_str().contains("\x1b[?25h"));
}

#[test]
fn output_limit_rejects_hostile_unbounded_requests_without_partial_result() {
    let after = screen("wide", 4, 0, TextLayoutOptions::default());
    let diff = diff_frames(None, &after).expect("diff");
    let options = AnsiEncodeOptions { maximum_bytes: 2, ..AnsiEncodeOptions::default() };
    let error = encode_frame_diff_with_options(&diff, &options).expect_err("bounded output");
    assert!(matches!(error, sytui_engine::AnsiEncodeError::OutputLimitExceeded { .. }));
}

#[test]
fn narrower_replacement_clears_the_old_span_tail() {
    let before = screen("界", 3, 1, TextLayoutOptions::default());
    let after = screen("a", 3, 0, TextLayoutOptions::default());
    let diff = diff_frames(Some(&before), &after).expect("diff");
    let mut styles = AnsiStyleTable::new();
    styles.insert(TextStyle::new(1), AnsiStyle { reverse: true, ..AnsiStyle::plain() });
    let options = AnsiEncodeOptions { styles, ..AnsiEncodeOptions::default() };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert_eq!(frame.as_str(), "\x1b[?2026h\x1b[1;1H\x1b[0;39;49ma \x1b[0m\x1b[?2026l");
}

#[test]
fn shifted_wide_composition_ansi_clears_then_redraws() {
    let wide = frame("界", 3, 1);
    let before = compose(
        4,
        1,
        &[PaintSurface::new(wide.clone(), VisualLayer::Content, 0).with_origin(1, 0)],
    )
    .expect("before composition");
    let after =
        compose(4, 1, &[PaintSurface::new(wide, VisualLayer::Content, 0).with_origin(0, 0)])
            .expect("after composition");
    let diff = diff_frames(Some(before.screen()), after.screen()).expect("diff");

    let frame = encode_frame_diff(&diff).expect("ANSI");

    assert_eq!(frame.as_str(), "\x1b[?2026h\x1b[1;2H\x1b[0m  \x1b[1;1H界\x1b[0m\x1b[?2026l");
}

#[test]
fn resize_remains_the_first_wire_operation() {
    let before = screen("a", 1, 0, TextLayoutOptions::default());
    let after = screen("b\nx", 2, 0, TextLayoutOptions::default());
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert!(matches!(diff.operations()[0], DiffOperation::Resize { .. }));
    let frame = encode_frame_diff(&diff).expect("ANSI");
    assert!(frame.as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"));
}

#[test]
fn compact_truecolor_preserves_arbitrary_rgb_and_lowers_for_ansi256() {
    // Compact native styles reserve one tag bit in each 25-bit color field;
    // the production decoder owns the exact layout.
    let compact_truecolor = |red: u8, green: u8, blue: u8| {
        (1_u64 << 24) | (u64::from(red) << 16) | (u64::from(green) << 8) | u64::from(blue)
    };
    let style = (1_u64 << 63)
        | (compact_truecolor(0x12, 0xab, 0xef) << 8)
        | (compact_truecolor(0x34, 0x56, 0x78) << 33);
    let after = screen("x", 1, style, TextLayoutOptions::default());
    let diff = diff_frames(None, &after).expect("diff");

    let truecolor = encode_frame_diff_with_options(
        &diff,
        &AnsiEncodeOptions {
            capabilities: AnsiCapabilities::supported(),
            ..AnsiEncodeOptions::default()
        },
    )
    .expect("truecolor ANSI");
    assert!(truecolor.as_str().contains("38;2;18;171;239"));
    assert!(truecolor.as_str().contains("48;2;52;86;120"));

    let ansi256 = encode_frame_diff_with_options(
        &diff,
        &AnsiEncodeOptions {
            capabilities: AnsiCapabilities {
                color_depth: AnsiColorDepth::Ansi256,
                synchronized_output: false,
                cursor: true,
                osc8: false,
                underlines: UnderlineSupport::Straight,
            },
            ..AnsiEncodeOptions::default()
        },
    )
    .expect("ANSI256");
    assert!(ansi256.as_str().contains("38;5;"));
    assert!(ansi256.as_str().contains("48;5;"));
    assert!(!ansi256.as_str().contains("38;2;"));
    assert!(!ansi256.as_str().contains("48;2;"));
}

#[test]
fn styled_empty_cells_emit_background_colored_terminal_spaces() {
    let style = TextStyle::new((1_u64 << 63) | (272 << 33));
    let text = TextRun::new("", TextStyle::default()).expect("empty run");
    let empty = TextRunBuffer::new(&[text], default_unicode_profile())
        .expect("buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("frame");
    let composed = compose(
        4,
        1,
        &[PaintSurface::new(empty, VisualLayer::Content, 0)
            .with_origin(0, 0)
            .with_background(LayoutRect { x: 0, y: 0, width: 4, height: 1 }, style)],
    )
    .expect("background");
    let diff = diff_frames(None, composed.screen()).expect("diff");
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi256,
            synchronized_output: false,
            cursor: true,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        },
        ..AnsiEncodeOptions::default()
    };

    let output = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert!(output.as_str().contains("\x1b[0;39;48;5;255m    "));
    assert_eq!(output.spans(), []);
}

#[test]
fn opaque_fill_restores_background_after_clearing_underlying_text() {
    let style = TextStyle::new((1_u64 << 63) | (272 << 33));
    let glyph = TextRun::new("x", TextStyle::default()).expect("glyph run");
    let glyph_frame = TextRunBuffer::new(&[glyph], default_unicode_profile())
        .expect("glyph buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("glyph frame");
    let before =
        compose(4, 1, &[PaintSurface::new(glyph_frame, VisualLayer::Content, 0).with_origin(2, 0)])
            .expect("underlay");
    let empty = TextRun::new("", TextStyle::default()).expect("empty run");
    let empty_frame = TextRunBuffer::new(&[empty], default_unicode_profile())
        .expect("buffer")
        .layout(1, TextLayoutOptions::default())
        .expect("frame");
    let after = compose(
        4,
        1,
        &[PaintSurface::new(empty_frame, VisualLayer::Popover, 0)
            .with_origin(0, 0)
            .with_background(LayoutRect { x: 0, y: 0, width: 4, height: 1 }, style)],
    )
    .expect("opaque overlay");
    let diff = diff_frames(Some(before.screen()), after.screen()).expect("diff");
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi256,
            synchronized_output: false,
            cursor: true,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        },
        ..AnsiEncodeOptions::default()
    };

    let output = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert_eq!(output.as_str(), "\x1b[1;1H\x1b[0;39;48;5;255m    \x1b[0m");
}

/// A minimal terminal: cursor moves, SGR state and printed glyphs, one entry per head cell.
#[derive(Default)]
struct Terminal {
    cells: std::collections::BTreeMap<(usize, usize), (String, String)>,
}

impl Terminal {
    fn feed(&mut self, bytes: &str) {
        let (mut row, mut column) = (0_usize, 0_usize);
        let (mut bold, mut foreground, mut background) = (false, "39".to_owned(), "49".to_owned());
        let mut chars = bytes.chars();
        while let Some(ch) = chars.next() {
            if ch != '\x1b' {
                let width = if ch >= '\u{1100}' { 2 } else { 1 };
                let sgr = format!("0;{}{foreground};{background}", if bold { "1;" } else { "" });
                self.cells.retain(|&(r, c), _| r != row || c < column || c >= column + width);
                self.cells.insert((row, column), (ch.to_string(), sgr));
                column += width;
                continue;
            }
            assert_eq!(chars.next(), Some('['), "only CSI sequences are expected");
            let mut parameters = String::new();
            let final_byte = loop {
                let next = chars.next().expect("a CSI sequence ends with a final byte");
                if ('@'..='~').contains(&next) {
                    break next;
                }
                parameters.push(next);
            };
            match final_byte {
                'H' if parameters.is_empty() => (row, column) = (0, 0),
                'H' => {
                    let (r, c) = parameters.split_once(';').expect("row;column");
                    row = r.parse::<usize>().expect("row") - 1;
                    column = c.parse::<usize>().expect("column") - 1;
                }
                'C' => column += parameters.parse::<usize>().unwrap_or(1),
                'm' => {
                    for code in parameters.split(';') {
                        match code.parse::<u8>().unwrap_or(0) {
                            0 => (bold, foreground, background) = (false, "39".into(), "49".into()),
                            1 => bold = true,
                            22 => bold = false,
                            30..=37 | 39 => code.clone_into(&mut foreground),
                            40..=47 | 49 => code.clone_into(&mut background),
                            other => unreachable!("unexpected SGR code {other}"),
                        }
                    }
                }
                'J' => self.cells.clear(),
                'h' | 'l' => {}
                other => unreachable!("unexpected CSI final byte {other}"),
            }
        }
    }
}

fn striped(parts: &[(&str, u64)], columns: usize) -> ScreenBuffer {
    let runs: Vec<TextRun> = parts
        .iter()
        .map(|(text, style)| TextRun::new(text, TextStyle::new(*style)).expect("run"))
        .collect();
    let text_frame = TextRunBuffer::new(&runs, default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame");
    ScreenBuffer::from_frame(&text_frame).expect("screen")
}

#[test]
fn carried_cursor_and_style_reproduce_the_screen_exactly() {
    // Style 1 plain, 2 red, 3 bold on blue: runs adjacent, split, wide and rewritten.
    let mut styles = AnsiStyleTable::new();
    styles.insert(TextStyle::new(1), AnsiStyle::plain());
    styles.insert(
        TextStyle::new(2),
        AnsiStyle { foreground: AnsiColor::Ansi16(1), ..AnsiStyle::plain() },
    );
    styles.insert(
        TextStyle::new(3),
        AnsiStyle { bold: true, background: AnsiColor::Ansi16(4), ..AnsiStyle::plain() },
    );
    let expected_sgr = |style: u64| match style {
        1 => "0;39;49",
        2 => "0;31;49",
        _ => "0;1;39;44",
    };
    let options = AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi16,
            synchronized_output: true,
            cursor: true,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        },
        styles,
        ..AnsiEncodeOptions::default()
    };
    let before = striped(&[("abcd", 1), ("efgh", 2), ("界", 3), ("ij\n", 1), ("klmnop", 3)], 12);
    let after = striped(&[("abXd", 1), ("efYh", 1), ("界", 3), ("ij\n", 1), ("kLmnoP", 3)], 12);

    let mut terminal = Terminal::default();
    let first =
        encode_frame_diff_with_options(&diff_frames(None, &before).expect("diff"), &options)
            .expect("first frame");
    terminal.feed(first.as_str());
    let second = encode_frame_diff_with_options(
        &diff_frames(Some(&before), &after).expect("diff"),
        &options,
    )
    .expect("second frame");
    terminal.feed(second.as_str());

    for row in 0..after.rows() {
        for column in 0..after.columns() {
            let Some(cell) = after.cell(row, column) else { continue };
            if cell.role() != sytui_engine::CellRole::Head {
                continue;
            }
            let printed = terminal.cells.get(&(row, column));
            assert!(
                printed.is_some(),
                "head cell {row},{column} was never printed: {:?}",
                second.as_str()
            );
            let (glyph, sgr) = printed.expect("printed head cell");
            assert_eq!(Some(glyph.as_str()), after.cell_text(cell), "glyph at {row},{column}");
            assert_eq!(
                sgr,
                expected_sgr(cell.style().id()),
                "style at {row},{column} in {:?}",
                second.as_str()
            );
        }
    }
    // The delta must not repaint what did not change, and adjacent same-style
    // cells must share one cursor move and one style sequence.
    assert!(second.as_str().matches("\x1b[1;3H").count() <= 1);
    assert_eq!(first.as_str().matches("\x1b[1;1H").count(), 1);
    assert!(
        first.as_str().matches("\x1b[").count() < before.columns() * before.rows(),
        "a frame of runs must be cheaper than a move and a style per cell: {:?}",
        first.as_str()
    );
}

fn caret(offset: usize) -> TextLayoutOptions {
    TextLayoutOptions {
        cursor: Some(TextCursor::new(offset, CursorShape::Bar, true)),
        ..TextLayoutOptions::default()
    }
}

fn encode_between(before: Option<&ScreenBuffer>, after: &ScreenBuffer) -> String {
    let diff = diff_frames(before, after).expect("diff");
    encode_frame_diff_with_options(&diff, &AnsiEncodeOptions::default())
        .expect("ANSI")
        .as_str()
        .to_owned()
}

#[test]
fn caret_is_parked_after_the_last_patch_of_every_frame() {
    let before = screen("ab", 4, 1, caret(0));
    let after = screen("ac", 4, 1, caret(0));
    let ansi = encode_between(Some(&before), &after);
    // Only column 1 changed, so the terminal cursor ends there unless it is moved back.
    assert!(ansi.ends_with("\x1b[0m\x1b[6 q\x1b[1;1H\x1b[?25h\x1b[?2026l"), "{ansi:?}");
}

#[test]
fn caret_is_a_bar_because_a_block_hides_under_graphics_placed_below_text() {
    let after = screen("ab", 4, 1, caret(0));
    let ansi = encode_between(None, &after);
    assert!(ansi.contains("\x1b[6 q\x1b[1;1H\x1b[?25h"), "{ansi:?}");
}

#[test]
fn caret_that_leaves_the_frame_hides_the_cursor() {
    let before = screen("ab", 4, 1, caret(0));
    let after = screen("ab", 4, 1, TextLayoutOptions::default());
    let ansi = encode_between(Some(&before), &after);
    assert!(ansi.contains("\x1b[?25l\x1b[0 q"), "{ansi:?}");
    assert!(!ansi.contains("\x1b[?25h") && !ansi.contains("\x1b[6 q"), "{ansi:?}");
}

#[test]
fn frames_without_a_caret_never_touch_cursor_visibility() {
    let before = screen("ab", 4, 1, TextLayoutOptions::default());
    let after = screen("ac", 4, 1, TextLayoutOptions::default());
    let ansi = encode_between(Some(&before), &after);
    assert!(!ansi.contains("\x1b[?25"), "{ansi:?}");
}

fn encode_colored(
    before: &ScreenBuffer,
    after: &ScreenBuffer,
    colors: (Option<[u8; 3]>, Option<[u8; 3]>),
    caret_color: bool,
) -> String {
    let diff =
        diff_frames(Some(before), after).expect("diff").with_cursor_colors(colors.0, colors.1);
    let options = AnsiEncodeOptions { caret_color, ..AnsiEncodeOptions::default() };
    encode_frame_diff_with_options(&diff, &options).expect("ANSI").as_str().to_owned()
}

#[test]
fn caret_color_sets_the_cursor_colour_after_the_cursor_is_shown() {
    let before = screen("ab", 4, 1, caret(0));
    let after = screen("ac", 4, 1, caret(0));
    let ansi = encode_colored(&before, &after, (Some([0xff, 0x88, 0x00]), None), true);
    assert!(
        ansi.ends_with("\x1b[6 q\x1b[1;1H\x1b[?25h\x1b]12;#ff8800\x1b\\\x1b[?2026l"),
        "{ansi:?}"
    );
}

#[test]
fn caret_color_is_said_on_change_and_reset_when_dropped() {
    let before = screen("ab", 4, 1, caret(0));
    let after = screen("ac", 4, 1, caret(0));
    let orange = Some([0xff, 0x88, 0x00]);
    let unchanged = encode_colored(&before, &after, (orange, orange), true);
    assert!(unchanged.contains("\x1b[?25h") && !unchanged.contains("\x1b]12;"), "{unchanged:?}");
    let dropped = encode_colored(&before, &after, (None, orange), true);
    assert!(dropped.contains("\x1b]112\x1b\\"), "{dropped:?}");
    let hidden = screen("ac", 4, 1, TextLayoutOptions::default());
    let left = encode_colored(&before, &hidden, (None, orange), true);
    assert!(left.contains("\x1b[?25l") && left.contains("\x1b]112\x1b\\"), "{left:?}");
}

#[test]
fn a_caret_that_only_changes_colour_is_written_and_an_idle_one_is_not() {
    let still = screen("ab", 4, 1, caret(0));
    let (light, dark) = (Some([0xf4, 0xf4, 0xf5]), Some([0x18, 0x18, 0x1b]));
    let recolored = encode_colored(&still, &still, (dark, light), true);
    assert!(recolored.contains("\x1b]12;#18181b\x1b\\"), "{recolored:?}");
    let dropped = encode_colored(&still, &still, (None, light), true);
    assert!(dropped.contains("\x1b]112\x1b\\"), "{dropped:?}");
    assert_eq!(encode_colored(&still, &still, (light, light), true), "");
    assert_eq!(encode_colored(&still, &still, (dark, light), false), "");
}

#[test]
fn caret_color_is_ignored_unless_the_route_honours_it() {
    let before = screen("ab", 4, 1, caret(0));
    let after = screen("ac", 4, 1, caret(0));
    let ansi = encode_colored(&before, &after, (Some([1, 2, 3]), None), false);
    assert!(!ansi.contains("\x1b]12;") && !ansi.contains("\x1b]112"), "{ansi:?}");
}

#[test]
fn concealed_text_that_changes_or_shrinks_writes_nothing() {
    let concealed = |value: &str| {
        let surface = PaintSurface::new(frame(value, 3, 0), VisualLayer::Content, 0);
        compose(3, 1, &[surface.with_concealed()]).expect("composed").screen().clone()
    };
    for (before, after) in [("69", "20"), ("100", "99"), ("99", "100")] {
        let diff = diff_frames(Some(&concealed(before)), &concealed(after)).expect("diff");
        assert!(encode_frame_diff(&diff).expect("ANSI").bytes().is_empty(), "{before}->{after}");
    }

    let full = AnsiEncodeOptions { full_frame: true, ..AnsiEncodeOptions::default() };
    let diff = diff_frames(None, &concealed("69")).expect("diff");
    let frame = encode_frame_diff_with_options(&diff, &full).expect("ANSI");
    assert!(frame.spans().is_empty(), "the clear already shows the blanks");
}
