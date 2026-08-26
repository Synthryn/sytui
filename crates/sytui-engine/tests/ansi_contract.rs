#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, AnsiStyleTable,
    CursorShape, DiffOperation, ScreenBuffer, TextCursor, TextLayoutOptions, TextRun,
    TextRunBuffer, TextStyle, default_unicode_profile, diff_frames, encode_frame_diff,
    encode_frame_diff_with_options,
};

fn screen(value: &str, columns: usize, style: u64, options: TextLayoutOptions) -> ScreenBuffer {
    let run = TextRun::new(value, TextStyle::new(style)).expect("bounded run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, options)
        .expect("text frame");
    ScreenBuffer::from_frame(&frame).expect("screen")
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
fn resize_remains_the_first_wire_operation() {
    let before = screen("a", 1, 0, TextLayoutOptions::default());
    let after = screen("b\nx", 2, 0, TextLayoutOptions::default());
    let diff = diff_frames(Some(&before), &after).expect("diff");
    assert!(matches!(diff.operations()[0], DiffOperation::Resize { .. }));
    let frame = encode_frame_diff(&diff).expect("ANSI");
    assert!(frame.as_str().starts_with("\x1b[2J\x1b[H"));
}
