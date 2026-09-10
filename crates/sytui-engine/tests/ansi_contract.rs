#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, AnsiStyleTable,
    CursorShape, DiffOperation, LayoutRect, PaintSurface, ScreenBuffer, TextCursor,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, VisualLayer, compose,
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
fn full_frame_encoding_preserves_exact_control_order_and_reset() {
    let after = screen("a", 2, 1, TextLayoutOptions::default());
    let diff = diff_frames(None, &after).expect("diff");
    let options = AnsiEncodeOptions { full_frame: true, ..AnsiEncodeOptions::default() };
    let frame = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert_eq!(
        frame.as_str(),
        "\x1b[2J\x1b[H\x1b[?2026h\x1b[1;1H\x1b[0;39;49ma\x1b[0m\x1b[0m\x1b[?2026l"
    );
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

    assert_eq!(frame.as_str(), "\x1b[?2026h\x1b[1;1H\x1b[0;39;49ma\x1b[0m \x1b[0m\x1b[?2026l");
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

    assert_eq!(
        frame.as_str(),
        "\x1b[?2026h\x1b[1;2H\x1b[0m  \x1b[?25l\x1b[1;1H\x1b[0;39;49m界\x1b[0m\x1b[0m\x1b[?2026l"
    );
}

#[test]
fn resize_remains_the_first_wire_operation() {
    let before = screen("a", 1, 0, TextLayoutOptions::default());
    let after = screen("b\nx", 2, 0, TextLayoutOptions::default());
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert!(matches!(diff.operations()[0], DiffOperation::Resize { .. }));
    let frame = encode_frame_diff(&diff).expect("ANSI");
    assert!(frame.as_str().starts_with("\x1b[2J\x1b[H"));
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
        },
        ..AnsiEncodeOptions::default()
    };

    let output = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert!(output.as_str().contains("\x1b[0;39;48;5;255m    "));
    assert!(output.spans().is_empty());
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
        },
        ..AnsiEncodeOptions::default()
    };

    let output = encode_frame_diff_with_options(&diff, &options).expect("ANSI");

    assert_eq!(
        output.as_str(),
        "\x1b[1;1H\x1b[0;39;48;5;255m  \x1b[0m\x1b[1;3H\x1b[0m \x1b[?25l\x1b[1;3H\x1b[0;39;48;5;255m  \x1b[0m\x1b[0m"
    );
}
