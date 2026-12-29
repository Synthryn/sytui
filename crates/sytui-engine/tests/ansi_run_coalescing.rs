#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Positioned ANSI output must replay to exactly the cell model while spending
//! one cursor move and one style change per run, not per cell.

use std::collections::BTreeMap;

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, AnsiStyleTable,
    CellRole, ScreenBuffer, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnderlineStyle,
    UnderlineSupport, default_unicode_profile, diff_frames, encode_frame_diff_with_options,
};

/// A terminal that interprets cursor addressing, relative moves and SGR into the
/// style each printed cell carries.
struct Terminal {
    cells: BTreeMap<(usize, usize), (String, AnsiStyle)>,
}

impl Terminal {
    fn new() -> Self {
        Self { cells: BTreeMap::new() }
    }

    fn feed(&mut self, bytes: &str) {
        let (mut row, mut column) = (0_usize, 0_usize);
        let mut pen = AnsiStyle::plain();
        let mut chars = bytes.chars();
        while let Some(ch) = chars.next() {
            if ch != '\x1b' {
                let width = if ch >= '\u{3000}' { 2 } else { 1 };
                self.cells.retain(|&(r, c), _| r != row || c < column || c >= column + width);
                self.cells.insert((row, column), (ch.to_string(), pen));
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
                'm' => pen = apply_sgr(pen, &parameters),
                'J' => self.cells.clear(),
                'h' | 'l' => {}
                other => unreachable!("unexpected CSI final byte {other}"),
            }
        }
    }
}

fn apply_sgr(mut pen: AnsiStyle, parameters: &str) -> AnsiStyle {
    // An underline style paints the text black, as in xterm: only a colour after it repairs that.
    if let Some(number) = parameters.strip_prefix("4:") {
        pen.underline = Some(match number {
            "2" => UnderlineStyle::Double,
            "3" => UnderlineStyle::Wavy,
            "4" => UnderlineStyle::Dotted,
            "5" => UnderlineStyle::Dashed,
            other => unreachable!("unexpected underline style {other}"),
        });
        pen.foreground = AnsiColor::Ansi16(0);
        return pen;
    }
    let codes: Vec<u32> = if parameters.is_empty() {
        vec![0]
    } else {
        parameters.split(';').map(|code| code.parse().expect("numeric SGR code")).collect()
    };
    let mut index = 0;
    while index < codes.len() {
        let code = codes[index];
        index += 1;
        match code {
            0 => pen = AnsiStyle::plain(),
            1 => pen.bold = true,
            2 => pen.dim = true,
            3 => pen.italic = true,
            4 => pen.underline = Some(UnderlineStyle::Solid),
            7 => pen.reverse = true,
            8 => pen.conceal = true,
            22 => (pen.bold, pen.dim) = (false, false),
            23 => pen.italic = false,
            24 => pen.underline = None,
            27 => pen.reverse = false,
            28 => pen.conceal = false,
            30..=37 => pen.foreground = AnsiColor::Ansi16(u8::try_from(code - 30).expect("16")),
            39 => pen.foreground = AnsiColor::Default,
            40..=47 => pen.background = AnsiColor::Ansi16(u8::try_from(code - 40).expect("16")),
            49 => pen.background = AnsiColor::Default,
            38 | 48 => {
                let color = if codes[index] == 2 {
                    index += 4;
                    AnsiColor::TrueColor {
                        red: u8::try_from(codes[index - 3]).expect("red"),
                        green: u8::try_from(codes[index - 2]).expect("green"),
                        blue: u8::try_from(codes[index - 1]).expect("blue"),
                    }
                } else {
                    index += 2;
                    AnsiColor::Ansi256(u8::try_from(codes[index - 1]).expect("index"))
                };
                if code == 38 {
                    pen.foreground = color;
                } else {
                    pen.background = color;
                }
            }
            other => unreachable!("unexpected SGR code {other}"),
        }
    }
    pen
}

fn options(styles: AnsiStyleTable) -> AnsiEncodeOptions {
    AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::TrueColor,
            synchronized_output: true,
            cursor: true,
            osc8: false,
            underlines: UnderlineSupport::Styled,
        },
        styles,
        ..AnsiEncodeOptions::default()
    }
}

fn rgb(red: u8, green: u8, blue: u8) -> AnsiColor {
    AnsiColor::TrueColor { red, green, blue }
}

fn screen_of(parts: &[(String, u64)], columns: usize) -> ScreenBuffer {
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

/// Every cell `screen` paints, as the terminal must show it.
fn expected(
    screen: &ScreenBuffer,
    styles: &AnsiStyleTable,
) -> BTreeMap<(usize, usize), (String, AnsiStyle)> {
    let mut cells = BTreeMap::new();
    for row in 0..screen.rows() {
        for column in 0..screen.columns() {
            let Some(cell) = screen.cell(row, column) else { continue };
            let style = styles.get(cell.style());
            match cell.role() {
                // A concealed glyph is held by the cell and written as a blank.
                CellRole::Head if style.conceal => {
                    cells.insert((row, column), (String::from(" "), style));
                }
                CellRole::Head => {
                    let text = screen.cell_text(cell).expect("head text").to_owned();
                    cells.insert((row, column), (text, style));
                }
                CellRole::Empty if style != AnsiStyle::plain() => {
                    cells.insert((row, column), (String::from(" "), style));
                }
                _ => {}
            }
        }
    }
    cells
}

fn visible(terminal: &Terminal) -> BTreeMap<(usize, usize), (String, AnsiStyle)> {
    terminal
        .cells
        .iter()
        .filter(|(_, (text, style))| text != " " || *style != AnsiStyle::plain())
        .map(|(position, cell)| (*position, cell.clone()))
        .collect()
}

fn replay(
    before: Option<&ScreenBuffer>,
    after: &ScreenBuffer,
    options: &AnsiEncodeOptions,
    terminal: &mut Terminal,
) -> usize {
    let diff = diff_frames(before, after).expect("diff");
    let frame = encode_frame_diff_with_options(&diff, options).expect("encode");
    terminal.feed(frame.as_str());
    frame.as_str().len()
}

/// The page fixture: borders, a filled card with text, and a selected row.
fn page_styles() -> AnsiStyleTable {
    let mut styles = AnsiStyleTable::new();
    styles.insert(TextStyle::new(1), AnsiStyle::plain());
    styles.insert(
        TextStyle::new(2),
        AnsiStyle {
            foreground: rgb(46, 46, 55),
            background: rgb(22, 22, 26),
            ..AnsiStyle::plain()
        },
    );
    styles.insert(
        TextStyle::new(3),
        AnsiStyle {
            foreground: rgb(216, 216, 222),
            background: rgb(22, 22, 26),
            ..AnsiStyle::plain()
        },
    );
    styles.insert(
        TextStyle::new(4),
        AnsiStyle {
            bold: true,
            foreground: rgb(139, 124, 246),
            background: rgb(15, 15, 18),
            ..AnsiStyle::plain()
        },
    );
    styles
        .insert(TextStyle::new(5), AnsiStyle { background: rgb(15, 15, 18), ..AnsiStyle::plain() });
    styles
}

fn card(width: usize, label: &str) -> Vec<(String, u64)> {
    let inner = width - 2;
    let mut parts = vec![(format!("╭{}╮\n", "─".repeat(inner)), 2)];
    for line in 0..4 {
        parts.push((String::from("│"), 2));
        if line == 1 {
            parts.push((format!(" {label:<w$}", w = inner - 1), 4));
        } else {
            parts.push((format!(" Row {line} of the card body{}", " ".repeat(inner - 22)), 3));
        }
        parts.push((String::from("│\n"), 2));
    }
    parts.push((format!("╰{}╯\n", "─".repeat(inner)), 2));
    parts
}

fn page(label: &str) -> ScreenBuffer {
    let mut parts = Vec::new();
    for _ in 0..4 {
        parts.extend(card(60, label));
        parts.push((format!("{}\n", " ".repeat(60)), 5));
    }
    screen_of(&parts, 60)
}

#[test]
fn a_page_replays_to_the_cell_model_in_few_bytes() {
    let styles = page_styles();
    let options = options(styles.clone());
    let first = page("Dashboard");
    let second = page("Forms");

    let mut terminal = Terminal::new();
    let first_bytes = replay(None, &first, &options, &mut terminal);
    assert_eq!(visible(&terminal), expected(&first, &styles), "first frame replays to the model");

    // A page change rewrites one label per card; everything else is unchanged.
    let change_bytes = replay(Some(&first), &second, &options, &mut terminal);
    assert_eq!(visible(&terminal), expected(&second, &styles), "page change replays to the model");

    assert_eq!(first_bytes, 3911, "first frame size");
    // Unchanged cells are skipped: the label diff costs far less than any full repaint.
    assert_eq!(change_bytes, 122, "page change size");
}

#[test]
fn full_repaint_of_a_new_page_stays_run_coalesced() {
    // Every cell differs (different style ids on the same glyphs): the diff cannot skip
    // anything, so the encoder alone must keep the repaint small.
    let styles = page_styles();
    let options = options(styles.clone());
    let first = page("Dashboard");
    // Re-tint the page: same layout, card borders and fills swap colours.
    let mut parts = Vec::new();
    for _ in 0..4 {
        parts.extend(card(60, "Dashboard").into_iter().map(|(text, style)| {
            (
                text,
                match style {
                    2 => 3,
                    3 => 2,
                    other => other,
                },
            )
        }));
        parts.push((format!("{}\n", " ".repeat(60)), 5));
    }
    let swapped = screen_of(&parts, 60);

    let mut terminal = Terminal::new();
    replay(None, &first, &options, &mut terminal);
    let bytes = replay(Some(&first), &swapped, &options, &mut terminal);
    assert_eq!(visible(&terminal), expected(&swapped, &styles));

    assert_eq!(bytes, 2984, "full repaint size");
}

#[test]
fn style_deltas_replay_exactly_for_every_pair_of_styles() {
    let palette = [
        AnsiStyle::plain(),
        AnsiStyle { bold: true, ..AnsiStyle::plain() },
        AnsiStyle { dim: true, ..AnsiStyle::plain() },
        AnsiStyle { bold: true, dim: true, ..AnsiStyle::plain() },
        AnsiStyle { italic: true, underline: Some(UnderlineStyle::Solid), ..AnsiStyle::plain() },
        AnsiStyle { underline: Some(UnderlineStyle::Wavy), ..AnsiStyle::plain() },
        AnsiStyle {
            bold: true,
            underline: Some(UnderlineStyle::Dotted),
            foreground: rgb(1, 2, 3),
            ..AnsiStyle::plain()
        },
        AnsiStyle {
            underline: Some(UnderlineStyle::Double),
            background: rgb(4, 5, 6),
            ..AnsiStyle::plain()
        },
        AnsiStyle { underline: Some(UnderlineStyle::Dashed), ..AnsiStyle::plain() },
        AnsiStyle { reverse: true, conceal: true, ..AnsiStyle::plain() },
        AnsiStyle { foreground: rgb(200, 0, 0), ..AnsiStyle::plain() },
        AnsiStyle { background: rgb(255, 255, 255), ..AnsiStyle::plain() },
        AnsiStyle {
            bold: true,
            foreground: rgb(1, 2, 3),
            background: rgb(4, 5, 6),
            ..AnsiStyle::plain()
        },
        AnsiStyle {
            dim: true,
            foreground: rgb(1, 2, 3),
            background: rgb(7, 8, 9),
            ..AnsiStyle::plain()
        },
        AnsiStyle { italic: true, background: rgb(4, 5, 6), ..AnsiStyle::plain() },
    ];
    let mut styles = AnsiStyleTable::new();
    for (index, style) in palette.iter().enumerate() {
        styles.insert(TextStyle::new(u64::try_from(index).expect("index") + 1), *style);
    }
    let options = options(styles.clone());
    for left in 1..=palette.len() {
        for right in 1..=palette.len() {
            let parts = [
                (String::from("a"), u64::try_from(left).expect("left")),
                (String::from("│"), u64::try_from(right).expect("right")),
                (String::from("b"), u64::try_from(left).expect("left")),
            ];
            let screen = screen_of(&parts, 3);
            let mut terminal = Terminal::new();
            replay(None, &screen, &options, &mut terminal);
            assert_eq!(
                visible(&terminal),
                expected(&screen, &styles),
                "styles {left} then {right} then {left}"
            );
        }
    }
}

#[test]
fn adjacent_box_drawing_shares_one_cursor_move_and_one_style() {
    let styles = page_styles();
    let options = options(styles);
    let screen = screen_of(&[(String::from("╭────╮"), 2)], 6);
    let frame =
        encode_frame_diff_with_options(&diff_frames(None, &screen).expect("diff"), &options)
            .expect("encode");
    assert_eq!(
        frame.as_str(),
        "\x1b[?2026h\x1b[1;1H\x1b[0;38;2;46;46;55m\x1b[48;2;22;22;26m╭────╮\x1b[0m\x1b[?2026l"
    );
}

#[test]
fn a_gap_on_the_same_row_uses_a_relative_move() {
    let styles = page_styles();
    let options = options(styles);
    let before = screen_of(&[(String::from("ab  cd"), 3)], 6);
    let after = screen_of(&[(String::from("Xb  cY"), 3)], 6);
    let frame = encode_frame_diff_with_options(
        &diff_frames(Some(&before), &after).expect("diff"),
        &options,
    )
    .expect("encode");
    assert_eq!(
        frame.as_str(),
        "\x1b[?2026h\x1b[1;1H\x1b[0;38;2;216;216;222m\x1b[48;2;22;22;26mX\x1b[4CY\x1b[0m\x1b[?2026l"
    );
}
