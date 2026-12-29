#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::collections::BTreeMap;

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, AnsiStyleTable,
    CellRole, ScreenBuffer, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnderlineSupport,
    default_unicode_profile, diff_frames, encode_frame_diff_with_options,
};

const PLAIN: &str = "0;39;49";

/// A cursorless terminal: text prints at the cursor, `\n` starts the next line, SGR persists.
#[derive(Default)]
struct Stream {
    cells: BTreeMap<(usize, usize), (String, String)>,
}

impl Stream {
    fn feed(&mut self, bytes: &str) {
        let (mut row, mut column) = (0_usize, 0_usize);
        let mut sgr = String::from(PLAIN);
        let mut chars = bytes.chars();
        while let Some(ch) = chars.next() {
            match ch {
                '\n' => (row, column) = (row + 1, 0),
                '\x1b' => {
                    assert_eq!(chars.next(), Some('['), "only CSI sequences are expected");
                    let mut parameters = String::new();
                    let final_byte = loop {
                        let next = chars.next().expect("CSI final byte");
                        if ('@'..='~').contains(&next) {
                            break next;
                        }
                        parameters.push(next);
                    };
                    assert_eq!(final_byte, 'm', "cursorless output only styles");
                    sgr = if parameters == "0" { PLAIN.to_owned() } else { parameters };
                }
                _ => {
                    let width = if ch >= '\u{1100}' { 2 } else { 1 };
                    self.cells.insert((row, column), (ch.to_string(), sgr.clone()));
                    column += width;
                }
            }
        }
    }
}

fn striped(parts: &[(&str, u64)], columns: usize) -> ScreenBuffer {
    let runs: Vec<TextRun> = parts
        .iter()
        .map(|(text, style)| TextRun::new(text, TextStyle::new(*style)).expect("run"))
        .collect();
    let frame = TextRunBuffer::new(&runs, default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame");
    ScreenBuffer::from_frame(&frame).expect("screen")
}

fn options() -> AnsiEncodeOptions {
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
    AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi16,
            synchronized_output: false,
            cursor: false,
            osc8: false,
            underlines: UnderlineSupport::Straight,
        },
        styles,
        ..AnsiEncodeOptions::default()
    }
}

fn expected_sgr(style: u64) -> &'static str {
    match style {
        1 => PLAIN,
        2 => "0;31;49",
        _ => "0;1;39;44",
    }
}

#[test]
fn adjacent_cells_share_one_style_sequence_and_every_cell_keeps_its_style() {
    let after = striped(&[("abcd", 2), ("efgh", 2), ("界", 3), ("ij\n", 1), ("klmn", 3)], 12);
    let output =
        encode_frame_diff_with_options(&diff_frames(None, &after).expect("diff"), &options())
            .expect("frame");

    let mut stream = Stream::default();
    stream.feed(output.as_str());
    for row in 0..after.rows() {
        for column in 0..after.columns() {
            let Some(cell) = after.cell(row, column) else { continue };
            if cell.role() != CellRole::Head {
                continue;
            }
            let (glyph, sgr) = stream.cells.get(&(row, column)).expect("head cell printed");
            assert_eq!(Some(glyph.as_str()), after.cell_text(cell), "glyph at {row},{column}");
            assert_eq!(sgr, expected_sgr(cell.style().id()), "style at {row},{column}");
        }
    }
    // The first row is eight red cells then a bold wide glyph: red is announced once, not per cell.
    assert_eq!(output.as_str().matches("\x1b[0;31;49m").count(), 1, "{:?}", output.as_str());
}

#[test]
fn line_breaks_between_patches_are_never_styled() {
    let before = striped(&[("aa\nbb\ncc", 1)], 4);
    let after = striped(&[("aa", 3), ("\nbb\n", 2), ("cc", 3)], 4);
    let output = encode_frame_diff_with_options(
        &diff_frames(Some(&before), &after).expect("diff"),
        &options(),
    )
    .expect("frame");

    // Each newline follows a reset, never a still-active bold-blue patch.
    assert_eq!(
        output.as_str(),
        "\x1b[0;1;39;44maa\x1b[0m\n\x1b[0;31;49mbb\x1b[0m\n\x1b[0;1;39;44mcc\x1b[0m",
        "{:?}",
        output.as_str()
    );
}
