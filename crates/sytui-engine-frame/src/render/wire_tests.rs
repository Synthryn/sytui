//! What a frame puts on the wire: how many bytes, and what a terminal shows after them.

use super::{CompactColor, compact_style_from_parts};
use crate::{
    AnsiColorDepth, AnsiEncodeOptions, ClusterWidths, CompositeFrame, FrameDiagnostics,
    FramePaintSnapshot, FramePipelineOptions, PaintIR, PaintSurface, ScrollGrid, TextStyle,
    UnderlineSupport, VisualLayer, compose, default_unicode_profile, finish_frame,
};
use sytui_engine_text::{CursorShape, TextCursor, TextLayoutOptions, TextRun, TextRunBuffer};

fn screen(lines: &[String], columns: usize, style: TextStyle) -> CompositeFrame {
    let text = lines.join("\n");
    let run = TextRun::new(&text, style).expect("text run");
    let frame = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame");
    compose(columns, lines.len(), &[PaintSurface::new(frame, VisualLayer::Content, 0)])
        .expect("composite")
}

fn wire(
    previous: Option<&CompositeFrame>,
    next: CompositeFrame,
    ansi: AnsiEncodeOptions,
) -> String {
    let columns = u16::try_from(next.screen().columns()).expect("columns");
    let options = FramePipelineOptions::new(columns).with_ansi(ansi);
    let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
    let frame = finish_frame(previous, 1, next, &options, paint, &mut FrameDiagnostics::default())
        .expect("frame");
    frame.ansi().as_str().to_owned()
}

fn scrolling((columns, rows): (u16, u16), side_margins: bool) -> AnsiEncodeOptions {
    AnsiEncodeOptions {
        scroll_grid: Some(ScrollGrid { columns, rows, side_margins }),
        ..AnsiEncodeOptions::default()
    }
}

/// The characters of a terminal that obeys cursor addressing, scroll regions, side margins,
/// delete and insert line, and scrolling up and down.
struct Terminal {
    rows: Vec<Vec<char>>,
    cursor: (usize, usize),
    region: (usize, usize),
    sides: (usize, usize),
}

impl Terminal {
    fn showing(lines: &[String], columns: usize) -> Self {
        let rows = lines
            .iter()
            .map(|line| {
                let mut cells: Vec<char> = line.chars().collect();
                cells.resize(columns, ' ');
                cells
            })
            .collect::<Vec<_>>();
        let region = (0, rows.len());
        Self { rows, cursor: (0, 0), region, sides: (0, columns) }
    }

    fn write(&mut self, ansi: &str) {
        let mut characters = ansi.chars().peekable();
        while let Some(character) = characters.next() {
            if character != '\x1b' {
                let (row, column) = self.cursor;
                self.rows[row][column] = character;
                self.cursor.1 = (column + 1).min(self.rows[row].len() - 1);
                continue;
            }
            assert_eq!(characters.next(), Some('['), "{ansi:?}");
            let mut body = String::new();
            let last = loop {
                let next = characters.next().expect("sequence ends");
                if ('@'..='~').contains(&next) {
                    break next;
                }
                body.push(next);
            };
            self.control(&body, last);
        }
    }

    fn control(&mut self, body: &str, last: char) {
        let mut numbers = body.split(';').map(|number| number.parse::<usize>().unwrap_or(1));
        let first = numbers.next().unwrap_or(1);
        let width = self.rows[0].len();
        match last {
            'H' => self.cursor = (first - 1, numbers.next().unwrap_or(1) - 1),
            'C' => self.cursor.1 = (self.cursor.1 + first).min(width - 1),
            'r' if body.is_empty() => (self.region, self.cursor) = ((0, self.rows.len()), (0, 0)),
            'r' => {
                self.region = (first - 1, numbers.next().expect("bottom margin"));
                self.cursor = (0, 0);
            }
            'M' | 'L' => {
                let top = self.cursor.0;
                assert!((self.region.0..self.region.1).contains(&top));
                for _ in 0..first {
                    let (gone, opened) = if last == 'M' {
                        (top, self.region.1 - 1)
                    } else {
                        (self.region.1 - 1, top)
                    };
                    self.rows.remove(gone);
                    self.rows.insert(opened, vec![' '; width]);
                }
            }
            'l' if body == "?69" => self.sides = (0, width),
            's' => self.sides = (first - 1, numbers.next().expect("right margin")),
            'S' | 'T' => {
                for _ in 0..first {
                    self.scroll_block(last == 'S');
                }
            }
            _ => {}
        }
    }

    /// Move the block between all four margins one row.
    fn scroll_block(&mut self, up: bool) {
        let width = self.sides.1 - self.sides.0;
        let mut block: Vec<Vec<char>> = self.rows[self.region.0..self.region.1]
            .iter()
            .map(|row| row[self.sides.0..self.sides.1].to_vec())
            .collect();
        if up {
            block.remove(0);
            block.push(vec![' '; width]);
        } else {
            block.pop();
            block.insert(0, vec![' '; width]);
        }
        for (row, cells) in self.rows[self.region.0..].iter_mut().zip(block) {
            row[self.sides.0..self.sides.1].copy_from_slice(&cells);
        }
    }

    fn lines(&self) -> Vec<String> {
        self.rows.iter().map(|row| row.iter().collect()).collect()
    }
}

fn padded(lines: &[String], columns: usize) -> Vec<String> {
    lines.iter().map(|line| format!("{line:<columns$}")).collect()
}

fn entry(index: usize) -> String {
    let word = |seed: usize| -> String {
        (0..5)
            .map(|at| char::from(b'a' + u8::try_from((seed * 7 + at * 3) % 26).unwrap_or(0)))
            .collect()
    };
    format!("{index:03} {} {} {}", word(index), word(index * 5 + 1), word(index * 11 + 2))
}

/// A header and a footer around a list showing the entries from `first`.
fn page(first: usize) -> Vec<String> {
    let mut lines = vec![String::from("Header of the list")];
    lines.extend((first..first + 18).map(entry));
    lines.push(String::from("Footer: 2 of 99"));
    lines
}

#[test]
fn a_scrolled_list_is_moved_by_the_terminal_in_a_few_bytes() {
    let style = TextStyle::default();
    for (from, to) in [(0, 3), (3, 0), (10, 11)] {
        let previous = screen(&page(from), 40, style);
        let moved = wire(Some(&previous), screen(&page(to), 40, style), scrolling((40, 20), false));
        let written =
            wire(Some(&previous), screen(&page(to), 40, style), AnsiEncodeOptions::default());
        let mut terminal = Terminal::showing(&page(from), 40);
        terminal.write(strip_modes(&moved).as_str());
        assert_eq!(terminal.lines(), padded(&page(to), 40), "{moved:?}");
        assert!(moved.len() < 180, "{} bytes: {moved:?}", moved.len());
        assert!(written.len() > 3 * moved.len(), "{} against {}", written.len(), moved.len());
    }
}

/// Private modes (synchronized output, cursor) and the cursor shape do not move cells.
fn strip_modes(ansi: &str) -> String {
    ["\x1b[?2026h", "\x1b[?2026l", "\x1b[?25l", "\x1b[?25h", "\x1b[0 q"]
        .iter()
        .fold(ansi.to_owned(), |ansi, mode| ansi.replace(mode, ""))
}

#[test]
fn a_terminal_of_another_size_than_the_frame_is_never_scrolled() {
    let previous = screen(&page(0), 40, TextStyle::default());
    for grid in [(40, 19), (40, 21), (39, 20)] {
        let ansi = wire(
            Some(&previous),
            screen(&page(3), 40, TextStyle::default()),
            scrolling(grid, true),
        );
        assert!(!ansi.contains("\x1b[3M"), "{ansi:?}");
    }
}

/// Numbers below a bound, the same ones in every run.
fn generator(mut state: u64) -> impl FnMut(usize) -> usize {
    move |below| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % u64::try_from(below).expect("bound")).expect("value")
    }
}

/// Whatever moves and changes between two frames, the terminal ends up showing the new one.
#[test]
fn a_terminal_shows_every_scrolled_and_edited_frame() {
    let mut random = generator(0x2545_f491);
    let mut lines: Vec<String> = (0..14).map(entry).collect();
    let mut previous = screen(&lines, 36, TextStyle::default());
    let mut terminal = Terminal::showing(&lines, 36);
    let mut scrolled = 0;
    for round in 0..400 {
        let top = random(8);
        let bottom = top + 2 + random(13 - top);
        let count = 1 + random(bottom - top - 1);
        if random(2) == 0 {
            lines[top..bottom].rotate_left(count);
        } else {
            lines[top..bottom].rotate_right(count);
        }
        for _ in 0..random(3) {
            let row = random(14);
            lines[row] = if random(4) == 0 { String::new() } else { entry(100 + round + row) };
        }
        let ansi = wire(
            Some(&previous),
            screen(&lines, 36, TextStyle::default()),
            scrolling((36, 14), false),
        );
        scrolled += usize::from(ansi.contains("M\x1b") || ansi.contains("L\x1b"));
        terminal.write(&strip_modes(&ansi));
        assert_eq!(terminal.lines(), padded(&lines, 36), "round {round}: {ansi:?}");
        previous = screen(&lines, 36, TextStyle::default());
    }
    assert!(scrolled > 50, "only {scrolled} rounds scrolled");
}

/// A list between a side pane and a border, showing the entries from `first`.
fn beside(first: usize) -> Vec<String> {
    (0..20).map(|row| format!("{:<30}|{:<40}|", entry(300 + row), entry(first + row))).collect()
}

#[test]
fn a_list_beside_a_pane_is_moved_alone_where_the_terminal_has_side_margins() {
    for (from, to) in [(0, 3), (3, 0), (10, 11)] {
        let previous = screen(&beside(from), 72, TextStyle::default());
        let written = |options| {
            let ansi =
                wire(Some(&previous), screen(&beside(to), 72, TextStyle::default()), options);
            let mut terminal = Terminal::showing(&beside(from), 72);
            terminal.write(&strip_modes(&ansi));
            assert_eq!(terminal.lines(), padded(&beside(to), 72), "{ansi:?}");
            ansi
        };
        let block = written(scrolling((72, 20), true));
        let rows = written(scrolling((72, 20), false));
        assert!(!rows.contains("?69"), "{rows:?}");
        assert!(block.len() < 180, "{} bytes: {block:?}", block.len());
        assert!(rows.len() > 3 * block.len(), "{} against {}", rows.len(), block.len());
    }
}

#[test]
fn a_side_margin_never_cuts_a_wide_glyph() {
    // The list starts in column 20. On one row a wide glyph covers its first cell.
    let page = |first: usize, wide: bool| -> Vec<String> {
        (0..12)
            .map(|row| {
                let list = &entry(first + row)[4..];
                match (row, wide) {
                    (5, true) => format!("abcdefghijklmnopqrs\u{4e16}{}", &list[1..]),
                    _ => format!("abcdefghijklmnopqrs|{list}"),
                }
            })
            .collect()
    };
    let moved = |wide: bool| {
        let previous = screen(&page(0, wide), 50, TextStyle::default());
        let next = screen(&page(2, wide), 50, TextStyle::default());
        wire(Some(&previous), next, scrolling((50, 12), true))
    };
    assert!(moved(false).contains("\x1b[21;"), "{:?}", moved(false));
    assert!(!moved(true).contains("\x1b[21;"), "{:?}", moved(true));
}

/// Whatever moves in a pane while the text beside it changes, the terminal shows the new frame.
#[test]
fn a_terminal_with_side_margins_shows_every_scrolled_and_edited_frame() {
    let mut random = generator(0x9e37_79b9);
    let side = |row: usize, seed: usize| entry(500 + row + seed);
    let compose = |sides: &[String], list: &[String]| -> Vec<String> {
        sides.iter().zip(list).map(|(side, line)| format!("{side:<24}{line:<24}")).collect()
    };
    let mut sides: Vec<String> = (0..14).map(|row| side(row, 0)).collect();
    let mut list: Vec<String> = (0..14).map(entry).collect();
    let mut shown = compose(&sides, &list);
    let mut terminal = Terminal::showing(&shown, 48);
    let mut blocks = 0;
    for round in 0..400 {
        let top = random(6);
        let bottom = top + 4 + random(11 - top);
        let count = 1 + random(3);
        if random(2) == 0 {
            list[top..bottom].rotate_left(count);
        } else {
            list[top..bottom].rotate_right(count);
        }
        for _ in 0..random(3) {
            list[random(14)] = entry(100 + round);
            sides[random(14)] = side(round, 100);
        }
        let next = compose(&sides, &list);
        let previous = screen(&shown, 48, TextStyle::default());
        let ansi = wire(
            Some(&previous),
            screen(&next, 48, TextStyle::default()),
            scrolling((48, 14), true),
        );
        blocks += usize::from(ansi.contains("\x1b[?69h"));
        terminal.write(&strip_modes(&ansi));
        assert_eq!(terminal.lines(), padded(&next, 48), "round {round}: {ansi:?}");
        shown = next;
    }
    assert!(blocks > 50, "only {blocks} rounds moved a block");
}

#[test]
fn the_same_letters_from_another_place_in_the_source_are_not_written_again() {
    let rows = |first: &str| [String::from(first), String::from("same text")];
    let before = screen(&rows("a"), 12, TextStyle::default());
    let after = screen(&rows("ab"), 12, TextStyle::default());
    let id = |frame: &CompositeFrame| frame.screen().cell(1, 0).expect("cell").glyph_id();
    assert_ne!(id(&before), id(&after), "the rows come from different source offsets");
    let diff = crate::diff_frames(Some(before.screen()), after.screen()).expect("diff");
    assert_eq!(diff.operation_count(), 1);
}

#[test]
fn clearing_several_runs_resets_the_style_once() {
    let line = |text: &str| screen(&[text.to_owned()], 12, TextStyle::default());
    let ansi = wire(Some(&line("a b c")), line(""), AnsiEncodeOptions::default());
    // One before the first blank and the one that ends the frame.
    assert_eq!(ansi.matches("\x1b[0m").count(), 2, "{ansi:?}");
}

#[test]
fn a_wide_cluster_a_terminal_may_draw_narrow_is_written_over_its_background() {
    let style = compact_style_from_parts(None, CompactColor::Default, CompactColor::Ansi16(4));
    let encode =
        |text: &str| wire(None, screen(&[text.to_owned()], 2, style), AnsiEncodeOptions::default());
    assert!(encode("\u{1f44d}").contains("  \x1b[1;1H\u{1f44d}"));
    assert!(encode("\u{2764}\u{fe0f}").contains("  \x1b[1;1H\u{2764}"));
    let ideograph = encode("\u{4e16}");
    assert!(!ideograph.contains("  "), "{ideograph:?}");
}

#[test]
fn joined_letters_are_sent_with_their_width_to_a_terminal_that_takes_it() {
    let encode = |cluster_widths: ClusterWidths, text: &str| {
        let options = AnsiEncodeOptions { cluster_widths, ..AnsiEncodeOptions::default() };
        wire(None, screen(&[text.to_owned()], 6, TextStyle::default()), options)
    };
    let conjunct = "\u{1781}\u{17d2}\u{1798}\u{17c2}";
    let sent = format!("\x1b]66;w=2;{conjunct}\x1b\\");
    assert!(encode(ClusterWidths::Stated, conjunct).contains(&sent));
    assert!(!encode(ClusterWidths::Counted, conjunct).contains("\x1b]66"));
    let agreed = encode(ClusterWidths::Stated, "a\u{301}\u{4e16}b");
    assert!(!agreed.contains("\x1b]66"), "no terminal doubts these: {agreed:?}");
}

#[test]
fn a_letter_and_its_vowel_sign_are_sent_together() {
    for cluster in ["\u{9ae}\u{9be}", "\u{bae}\u{bca}"] {
        for cluster_widths in [ClusterWidths::Counted, ClusterWidths::Stated] {
            let options = AnsiEncodeOptions { cluster_widths, ..AnsiEncodeOptions::default() };
            let cells = screen(&[format!("a{cluster}b")], 6, TextStyle::default());
            let sent = wire(None, cells, options);
            assert!(sent.contains(cluster), "{sent:?}");
        }
    }
}

fn sixteen(text: &str, foreground: CompactColor, background: CompactColor) -> String {
    let style = compact_style_from_parts(None, foreground, background);
    let mut options = AnsiEncodeOptions::default();
    options.capabilities.color_depth = AnsiColorDepth::Ansi16;
    wire(None, screen(&[text.to_owned()], 1, style), options)
}

#[test]
fn text_that_sixteen_colours_make_unreadable_takes_a_colour_that_reads() {
    let grey = |level| CompactColor::TrueColor { red: level, green: level, blue: level };
    // Dark grey and silver round to two greys that are hard to tell apart.
    assert!(sixteen("a", grey(75), grey(195)).contains("\x1b[0;30;47ma"));
    assert!(sixteen("a", grey(195), grey(75)).contains("\x1b[0;97;100ma"));
    let blocks = sixteen("\u{2580}", grey(75), grey(195));
    assert!(blocks.contains("\x1b[0;90;47m"), "half blocks are picture cells: {blocks:?}");
    let (red, black) = (CompactColor::Ansi16(1), CompactColor::Ansi16(0));
    assert!(sixteen("a", red, black).contains("\x1b[0;31;40ma"), "a named pair stays");
}

#[test]
fn no_style_sequence_has_more_than_ten_parameters() {
    let style = compact_style_from_parts(
        Some("bold italic"),
        CompactColor::TrueColor { red: 1, green: 2, blue: 3 },
        CompactColor::TrueColor { red: 4, green: 5, blue: 6 },
    );
    let ansi = wire(None, screen(&[String::from("a")], 1, style), AnsiEncodeOptions::default());
    assert!(ansi.contains("\x1b[0;1;3;38;2;1;2;3m\x1b[48;2;4;5;6ma"), "{ansi:?}");
}

#[test]
fn an_underline_style_reaches_only_a_terminal_that_draws_it() {
    let red = CompactColor::TrueColor { red: 255, green: 60, blue: 60 };
    for (words, styled) in [
        ("underline-double", "\x1b[0;4m\x1b[4:2m\x1b[38;2;255;60;60;49ma"),
        ("bold underline-wavy", "\x1b[0;1;4m\x1b[4:3m\x1b[38;2;255;60;60;49ma"),
        ("underline-dotted", "\x1b[0;4m\x1b[4:4m\x1b[38;2;255;60;60;49ma"),
        ("underline-dashed", "\x1b[0;4m\x1b[4:5m\x1b[38;2;255;60;60;49ma"),
        ("underline", "\x1b[0;4;38;2;255;60;60;49ma"),
    ] {
        let style = compact_style_from_parts(Some(words), red, CompactColor::Default);
        let written = |underlines| {
            let mut options = AnsiEncodeOptions::default();
            options.capabilities.underlines = underlines;
            wire(None, screen(&[String::from("a")], 1, style), options)
        };
        let drawn = written(UnderlineSupport::Styled);
        assert!(drawn.contains(styled), "{words}: {drawn:?}");
        let straight = written(UnderlineSupport::Straight);
        assert!(straight.contains("4;38;2;255;60;60;49ma"), "{words}: {straight:?}");
        assert!(!straight.contains("4:"), "{words}: {straight:?}");
    }
}

#[test]
fn a_cell_in_the_terminals_own_background_is_sent_one_level_off() {
    let fill = |blue| CompactColor::TrueColor { red: 9, green: 9, blue };
    let page = |blue, inverse| {
        let style = if inverse {
            compact_style_from_parts(Some("inverse"), fill(blue), fill(200))
        } else {
            compact_style_from_parts(None, CompactColor::Default, fill(blue))
        };
        screen(&["word".to_owned()], 6, style)
    };
    let sent = |frame, own_background| {
        wire(None, frame, AnsiEncodeOptions { own_background, ..AnsiEncodeOptions::default() })
    };
    let own = Some([9, 9, 11]);
    let shifted = sent(page(11, false), own);
    assert!(shifted.contains("48;2;9;9;12") && !shifted.contains("48;2;9;9;11"), "{shifted:?}");
    // In reverse video the text colour is the one that fills the cell.
    let reversed = sent(page(11, true), own);
    assert!(reversed.contains("38;2;9;9;12"), "{reversed:?}");
    for (blue, own) in [(13, own), (11, None)] {
        let kept = sent(page(blue, false), own);
        assert!(kept.contains(&format!("48;2;9;9;{blue}")), "{kept:?}");
    }
    assert_eq!(super::one_level_off([255; 3]), [255, 255, 254]);
}

/// The rows of `frame` as they are sent to a terminal that turns no text.
fn sent_in_visual_order(frame: &CompositeFrame) -> Vec<String> {
    let columns = frame.screen().columns();
    let options = FramePipelineOptions {
        sent_text: crate::SentText::AsSeen,
        ..FramePipelineOptions::new(u16::try_from(columns).expect("columns"))
    };
    let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
    let sent =
        finish_frame(None, 1, frame.clone(), &options, paint, &mut FrameDiagnostics::default())
            .expect("frame");
    let mut terminal = Terminal::showing(&vec![String::new(); frame.screen().rows()], columns);
    terminal.write(&strip_modes(sent.ansi().as_str()));
    terminal.lines().iter().map(|line| line.trim_end().to_owned()).collect()
}

#[test]
fn right_to_left_text_is_sent_as_it_is_seen_to_a_terminal_that_does_not_turn_it() {
    for (text, seen) in [
        ("say \u{5d0}\u{5d1}\u{5d2} now", "say \u{5d2}\u{5d1}\u{5d0} now"),
        // Numbers keep their own order, and a bracket opens towards what it holds.
        ("\u{5d0}\u{5d1} (12) \u{5d2}", "\u{5d2} (12) \u{5d1}\u{5d0}"),
        // The words of a table stay in their columns.
        ("\u{5d0}\u{5d1}\u{2502}\u{5d2}\u{5d3}", "\u{5d1}\u{5d0}\u{2502}\u{5d3}\u{5d2}"),
        ("plain (text)", "plain (text)"),
    ] {
        let frame = screen(&[text.to_owned()], 20, TextStyle::default());
        assert_eq!(sent_in_visual_order(&frame), [seen], "{text}");
    }
}

#[test]
fn a_pointer_on_turned_text_is_on_the_letter_shown_there() {
    let frame = screen(&["a \u{5d0}\u{5d1}\u{5d2} b".to_owned()], 10, TextStyle::default());
    let columns = (0..8).map(|column| frame.screen().logical_column(0, column)).collect::<Vec<_>>();
    assert_eq!(columns, [0, 1, 4, 3, 2, 5, 6, 7]);
    let plain = screen(&["abc".to_owned()], 10, TextStyle::default());
    assert_eq!(plain.screen().logical_column(0, 1), 1);
}

#[test]
fn a_changed_letter_and_the_caret_go_where_turned_text_is_shown() {
    // The caret is before the second letter of the word.
    let page = |text: &str| {
        let caret = TextCursor::new(4, CursorShape::Block, true);
        let run = TextRun::new(text, TextStyle::default()).expect("text run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(8, TextLayoutOptions { cursor: Some(caret), ..TextLayoutOptions::default() })
            .expect("text frame");
        compose(8, 1, &[PaintSurface::new(frame, VisualLayer::Content, 0)]).expect("composite")
    };
    let before = page("a \u{5d0}\u{5d1}\u{5d2}");
    let options =
        FramePipelineOptions { sent_text: crate::SentText::AsSeen, ..FramePipelineOptions::new(8) };
    let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
    let after = page("a \u{5d0}\u{5d1}\u{5d3}");
    let sent =
        finish_frame(Some(&before), 1, after, &options, paint, &mut FrameDiagnostics::default())
            .expect("frame");
    let mut terminal = Terminal::showing(&["a \u{5d2}\u{5d1}\u{5d0}".to_owned()], 8);
    terminal.write(&strip_modes(sent.ansi().as_str()));
    assert_eq!(terminal.lines(), ["a \u{5d3}\u{5d1}\u{5d0}   "]);
    // Left of the first letter, where one typed now goes.
    assert_eq!(terminal.cursor, (0, 4));
}

/// A palette colour is sent as 24-bit too, so it must not be the terminal's own background either.
#[test]
fn a_palette_cell_in_the_terminals_own_background_is_sent_one_level_off() {
    for (fill, own) in
        [(CompactColor::Ansi16(0), [0, 0, 0]), (CompactColor::Ansi256(232), [8, 8, 8])]
    {
        let page = screen(
            &["word".to_owned()],
            6,
            compact_style_from_parts(None, CompactColor::Default, fill),
        );
        let options =
            AnsiEncodeOptions { own_background: Some(own), ..AnsiEncodeOptions::default() };
        let sent = wire(None, page, options);
        let [red, green, blue] = own;
        assert!(!sent.contains(&format!("48;2;{red};{green};{blue}")), "{sent:?}");
    }
}

/// The caret of a field is a bar at the left edge of its cell.
#[test]
fn the_caret_beside_turned_text_is_where_the_next_letter_goes() {
    let page = |text: &str, before: usize| {
        let caret = TextCursor::new(before, CursorShape::Block, true);
        let run = TextRun::new(text, TextStyle::default()).expect("text run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(8, TextLayoutOptions { cursor: Some(caret), ..TextLayoutOptions::default() })
            .expect("text frame");
        compose(8, 1, &[PaintSurface::new(frame, VisualLayer::Content, 0)]).expect("composite")
    };
    let options =
        FramePipelineOptions { sent_text: crate::SentText::AsSeen, ..FramePipelineOptions::new(8) };
    let shown = |text: &str, before: usize| {
        let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
        let page = page(text, before);
        let sent = finish_frame(None, 1, page, &options, paint, &mut FrameDiagnostics::default())
            .expect("frame");
        let mut terminal = Terminal::showing(&[String::new()], 8);
        terminal.write(&strip_modes(sent.ansi().as_str()));
        (terminal.lines().concat().trim_end().to_owned(), terminal.cursor.1)
    };
    let mixed = "a \u{5d0}\u{5d1}\u{5d2}";
    let seen = "a \u{5d2}\u{5d1}\u{5d0}".to_owned();
    assert_eq!(shown(mixed, mixed.len()), (seen.clone(), 2));
    assert_eq!(shown(mixed, 1), (seen, 1));
    // The start of a line of such text is its right end.
    assert_eq!(shown("\u{5d0}\u{5d1}\u{5d2}", 0), ("\u{5d2}\u{5d1}\u{5d0}".to_owned(), 3));
    // Text of the other direction beside it keeps its own.
    let followed = "\u{5d0}\u{5d1} ab";
    let seen = "\u{5d1}\u{5d0} ab".to_owned();
    assert_eq!(shown(followed, 4), (seen.clone(), 0));
    assert_eq!(shown(followed, followed.len()), (seen, 5));
}

#[test]
fn a_screen_that_did_not_change_is_turned_once() {
    let options =
        FramePipelineOptions { sent_text: crate::SentText::AsSeen, ..FramePipelineOptions::new(8) };
    let finish = |previous: Option<&CompositeFrame>, page: CompositeFrame| {
        let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
        finish_frame(previous, 1, page, &options, paint, &mut FrameDiagnostics::default())
            .expect("frame")
    };
    let page = screen(&["\u{5d0}\u{5d1}".to_owned()], 8, TextStyle::default());
    let first = finish(None, page.clone());
    let again = finish(Some(first.composite()), page);
    assert!(again.diff().is_noop());
    let [first, again] = [&first, &again].map(|frame| frame.composite().sent_screen());
    assert!(again.shares_storage_with(first));
}

#[test]
fn a_new_selection_colour_reaches_a_terminal_that_scrolls() {
    use crate::{AnsiColor, ScreenPoint, ScreenSelection, SelectionColors};
    let sent = |previous: Option<&CompositeFrame>, blue: u8| {
        let point = |column| ScreenPoint::new(0, column);
        let background = AnsiColor::TrueColor { red: 1, green: 2, blue };
        let options = FramePipelineOptions::new(8)
            .with_selection(Some(ScreenSelection::new(point(0), point(1))))
            .with_ansi(AnsiEncodeOptions {
                selection_colors: SelectionColors { background, ..SelectionColors::default() },
                ..scrolling((8, 2), true)
            });
        let page = screen(&["word".to_owned(), "next".to_owned()], 8, TextStyle::default());
        let snapshot = FramePaintSnapshot::new(PaintIR::new(), 0, None);
        finish_frame(previous, 1, page, &options, snapshot, &mut FrameDiagnostics::default())
            .expect("frame")
    };
    let before = sent(None, 3);
    let after = sent(Some(before.composite()), 4);
    let ansi = after.ansi().as_str();
    assert!(ansi.contains("48;2;1;2;4"), "{ansi:?}");
    assert!(!ansi.contains("next"), "the row outside the selection stays: {ansi:?}");
}

/// The rows of the screen may have moved, so a single cell would be written into another row.
#[test]
fn a_changed_cell_draws_all_rows_where_they_may_have_moved() {
    let options =
        FramePipelineOptions { redraw: crate::Redraw::AllRows, ..FramePipelineOptions::new(8) };
    let sent = |previous: Option<&CompositeFrame>, count: usize| {
        let page = screen(&["word".to_owned(), format!("at {count}")], 8, TextStyle::default());
        let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
        finish_frame(previous, 1, page, &options, paint, &mut FrameDiagnostics::default())
            .expect("frame")
    };
    let first = sent(None, 1);
    let changed = sent(Some(first.composite()), 2);
    assert!(changed.ansi().clears_screen());
    assert!(changed.ansi().as_str().contains("word"), "{:?}", changed.ansi().as_str());
    assert!(changed.ansi().as_str().contains("at 2"), "{:?}", changed.ansi().as_str());
    let same = sent(Some(changed.composite()), 2);
    assert!(!same.ansi().as_str().contains("at 2"), "{:?}", same.ansi().as_str());
    assert!(!same.ansi().clears_screen());
}

/// The rows between the two are counted on the way to the caret, and they may have moved too.
#[test]
fn a_caret_on_another_row_draws_all_rows_where_they_may_have_moved() {
    let options =
        FramePipelineOptions { redraw: crate::Redraw::AllRows, ..FramePipelineOptions::new(8) };
    let sent = |previous: Option<&CompositeFrame>, before: usize, visible: bool| {
        let caret = TextCursor::new(before, CursorShape::Bar, true);
        let run = TextRun::new("one\ntwo", TextStyle::default()).expect("text run");
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(8, TextLayoutOptions { cursor: Some(caret), ..TextLayoutOptions::default() })
            .expect("text frame");
        let mut page =
            compose(8, 2, &[PaintSurface::new(frame, VisualLayer::Content, 0)]).expect("composite");
        if !visible {
            page.hide_cursor();
        }
        let paint = FramePaintSnapshot::new(PaintIR::new(), 0, None);
        finish_frame(previous, 1, page, &options, paint, &mut FrameDiagnostics::default())
            .expect("frame")
    };
    for visible in [true, false] {
        let first = sent(None, 1, visible);
        let beside = sent(Some(first.composite()), 2, visible);
        // The cell under a caret that is shown has changed.
        assert_eq!(beside.ansi().clears_screen(), visible, "{:?}", beside.ansi().as_str());
        let below = sent(Some(beside.composite()), 5, visible);
        assert!(below.ansi().clears_screen(), "{:?}", below.ansi().as_str());
        assert!(below.ansi().as_str().contains("one"), "{:?}", below.ansi().as_str());
    }
}
