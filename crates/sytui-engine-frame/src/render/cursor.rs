//! Moves, shows and shapes the terminal cursor.

use std::fmt;

use sytui_engine_text::CursorShape;

use super::{AnsiEncodeOptions, FrameDiff, HIDE_CURSOR, SHOW_CURSOR};

// A bar is drawn in the terminal's text layer. Kitty paints a block cursor below the images that
// sit under text, so a block caret vanishes behind an input's image on the graphics route.
const CARET_SHAPE_BAR: &str = "\x1b[6 q";
const CARET_SHAPE_BLOCK: &str = "\x1b[2 q";
const CARET_SHAPE_UNDERLINE: &str = "\x1b[4 q";
const CARET_SHAPE_DEFAULT: &str = "\x1b[0 q";

/// Put the terminal cursor on the text caret after every frame, because the patches leave it wherever
/// the last write ended. A caret drawn as a picture has it there unseen.
pub(super) fn park_cursor(
    output: &mut String,
    diff: &FrameDiff,
    options: &AnsiEncodeOptions,
    says_color: bool,
) {
    if let Some((row, column)) = diff.cursor() {
        output.push_str(match diff.cursor_shape() {
            CursorShape::Bar => CARET_SHAPE_BAR,
            CursorShape::Block => CARET_SHAPE_BLOCK,
            CursorShape::Underline => CARET_SHAPE_UNDERLINE,
        });
        output.push_str(&cursor_position(row, column));
        output.push_str(SHOW_CURSOR);
        if says_color {
            push_cursor_color(output, diff.cursor_color());
        }
        return;
    }
    if diff.cursor_was_visible() {
        output.push_str(HIDE_CURSOR);
        output.push_str(CARET_SHAPE_DEFAULT);
        if options.caret_color && diff.previous_cursor_color().is_some() {
            push_cursor_color(output, None);
        }
    }
    if let Some((row, column)) = diff.hidden_cursor() {
        output.push_str(&cursor_position(row, column));
    }
}

/// Move to `(row, column)`: nothing when the cursor is already there, a relative move
/// along the same row, otherwise an absolute address.
pub(super) fn write_cursor(
    output: &mut String,
    cursor: Option<(usize, usize)>,
    row: usize,
    column: usize,
) {
    match cursor {
        Some((cursor_row, cursor_column)) if cursor_row == row && cursor_column == column => {}
        Some((cursor_row, cursor_column)) if cursor_row == row && cursor_column < column => {
            match column - cursor_column {
                1 => output.push_str("\x1b[C"),
                gap => {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "formatting into an in-memory buffer cannot fail"
                    )]
                    let _ = fmt::Write::write_fmt(output, format_args!("\x1b[{gap}C"));
                }
            }
        }
        _ => output.push_str(&cursor_position(row, column)),
    }
}

/// OSC 12 sets the cursor colour; OSC 112 returns it to the terminal's configured one.
fn push_cursor_color(output: &mut String, color: Option<[u8; 3]>) {
    match color {
        Some([red, green, blue]) => {
            let sequence = format!("\x1b]12;#{red:02x}{green:02x}{blue:02x}\x1b\\");
            output.push_str(&sequence);
        }
        None => output.push_str("\x1b]112\x1b\\"),
    }
}

pub(super) fn cursor_position(row: usize, column: usize) -> String {
    format!("\x1b[{};{}H", row.saturating_add(1), column.saturating_add(1))
}
