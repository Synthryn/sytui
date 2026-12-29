//! What a frame puts on the wire: how many bytes, and what a terminal shows after them.

use super::{CompactColor, compact_style_from_parts};
use crate::{
    AnsiColorDepth, AnsiEncodeOptions, CompositeFrame, FrameDiagnostics, FramePaintSnapshot,
    FramePipelineOptions, PaintIR, PaintSurface, TextStyle, VisualLayer, compose,
    default_unicode_profile, finish_frame,
};
use sytui_engine_text::{TextLayoutOptions, TextRun, TextRunBuffer};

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

fn scrolling(grid: (u16, u16)) -> AnsiEncodeOptions {
    AnsiEncodeOptions { scroll_grid: Some(grid), ..AnsiEncodeOptions::default() }
}

/// The characters of a terminal that obeys cursor addressing, scroll regions and delete and
/// insert line.
struct Terminal {
    rows: Vec<Vec<char>>,
    cursor: (usize, usize),
    region: (usize, usize),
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
        Self { rows, cursor: (0, 0), region }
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
            _ => {}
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
        let moved = wire(Some(&previous), screen(&page(to), 40, style), scrolling((40, 20)));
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
        let ansi =
            wire(Some(&previous), screen(&page(3), 40, TextStyle::default()), scrolling(grid));
        assert!(!ansi.contains("\x1b[3M"), "{ansi:?}");
    }
}

/// Whatever moves and changes between two frames, the terminal ends up showing the new one.
#[test]
fn a_terminal_shows_every_scrolled_and_edited_frame() {
    let mut state = 0x2545_f491_u64;
    let mut random = move |below: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % u64::try_from(below).expect("bound")).expect("value")
    };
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
        let ansi =
            wire(Some(&previous), screen(&lines, 36, TextStyle::default()), scrolling((36, 14)));
        scrolled += usize::from(ansi.contains("M\x1b") || ansi.contains("L\x1b"));
        terminal.write(&strip_modes(&ansi));
        assert_eq!(terminal.lines(), padded(&lines, 36), "round {round}: {ansi:?}");
        previous = screen(&lines, 36, TextStyle::default());
    }
    assert!(scrolled > 50, "only {scrolled} rounds scrolled");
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
        let written = |styled_underlines| {
            let mut options = AnsiEncodeOptions::default();
            options.capabilities.styled_underlines = styled_underlines;
            wire(None, screen(&[String::from("a")], 1, style), options)
        };
        assert!(written(true).contains(styled), "{words}: {:?}", written(true));
        let straight = written(false);
        assert!(straight.contains("4;38;2;255;60;60;49ma"), "{words}: {straight:?}");
        assert!(!straight.contains("4:"), "{words}: {straight:?}");
    }
}
