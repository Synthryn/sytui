#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! OSC 8 hyperlinks: a link wraps exactly the cells of its run, closes at run, line and frame
//! ends, and never stays open across a diff.

use std::collections::BTreeMap;

use sytui_engine::{
    AnsiCapabilities, AnsiColorDepth, AnsiEncodeOptions, AnsiStyle, AnsiStyleTable, ScreenBuffer,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, UnderlineSupport,
    default_unicode_profile, diff_frames, encode_frame_diff_with_options, intern_link,
};

/// A terminal replay that records the link each printed cell was written under.
#[derive(Default)]
struct Terminal {
    cells: BTreeMap<(usize, usize), (char, Option<String>)>,
}

impl Terminal {
    /// Feed one frame; returns the link still open at its end.
    fn feed(&mut self, bytes: &str, positioned: bool) -> Option<String> {
        let (mut row, mut column) = (0_usize, 0_usize);
        let mut link: Option<String> = None;
        let mut chars = bytes.chars();
        while let Some(ch) = chars.next() {
            match ch {
                '\n' if !positioned => (row, column) = (row + 1, 0),
                '\x1b' => match chars.next() {
                    Some('[') => {
                        let mut parameters = String::new();
                        let last = loop {
                            let next = chars.next().expect("CSI final byte");
                            if ('@'..='~').contains(&next) {
                                break next;
                            }
                            parameters.push(next);
                        };
                        match last {
                            'H' if parameters.is_empty() => (row, column) = (0, 0),
                            'H' => {
                                let (r, c) = parameters.split_once(';').expect("row;column");
                                row = r.parse::<usize>().expect("row") - 1;
                                column = c.parse::<usize>().expect("column") - 1;
                            }
                            'C' => column += parameters.parse::<usize>().unwrap_or(1),
                            _ => {}
                        }
                    }
                    Some(']') => {
                        let mut body = String::new();
                        loop {
                            match chars.next().expect("OSC terminator") {
                                '\x1b' => {
                                    assert_eq!(chars.next(), Some('\\'), "ST ends the OSC");
                                    break;
                                }
                                other => body.push(other),
                            }
                        }
                        let target = body.strip_prefix("8;").and_then(|rest| rest.split_once(';'));
                        let (_, target) = target.expect("only OSC 8 is expected");
                        link = (!target.is_empty()).then(|| target.to_owned());
                    }
                    other => unreachable!("unexpected escape {other:?}"),
                },
                _ => {
                    self.cells.insert((row, column), (ch, link.clone()));
                    column += 1;
                }
            }
        }
        link
    }

    fn linked(&self, row: usize) -> String {
        self.cells
            .iter()
            .filter(|((r, _), (_, link))| *r == row && link.is_some())
            .map(|(_, (ch, _))| *ch)
            .collect()
    }
}

fn screen(parts: &[(&str, Option<&str>)], columns: usize) -> ScreenBuffer {
    let runs: Vec<TextRun> = parts
        .iter()
        .map(|(text, url)| {
            let style = url.map_or(TextStyle::new(1), |url| {
                TextStyle::new(1).with_link(intern_link(url).expect("safe link"))
            });
            TextRun::new(text, style).expect("run")
        })
        .collect();
    let frame = TextRunBuffer::new(&runs, default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame");
    ScreenBuffer::from_frame(&frame).expect("screen")
}

fn options(cursor: bool, osc8: bool) -> AnsiEncodeOptions {
    let mut styles = AnsiStyleTable::new();
    styles.insert(TextStyle::new(1), AnsiStyle::plain());
    AnsiEncodeOptions {
        capabilities: AnsiCapabilities {
            color_depth: AnsiColorDepth::Ansi16,
            synchronized_output: false,
            cursor,
            osc8,
            underlines: UnderlineSupport::Straight,
        },
        styles,
        ..AnsiEncodeOptions::default()
    }
}

fn encode(
    before: Option<&ScreenBuffer>,
    after: &ScreenBuffer,
    options: &AnsiEncodeOptions,
) -> String {
    let diff = diff_frames(before, after).expect("diff");
    encode_frame_diff_with_options(&diff, options).expect("frame").as_str().to_owned()
}

/// The bytes that open the link to `url`.
fn open(url: &str) -> String {
    format!("\x1b]8;id={};{url}\x1b\\", intern_link(url).expect("safe link"))
}

const A: &str = "https://a.test/";
const B: &str = "mailto:b@b.test";

#[test]
fn positioned_run_is_wrapped_and_closed() {
    let after = screen(&[("see ", None), ("docs", Some(A)), (" now", None)], 20);
    let output = encode(None, &after, &options(true, true));

    assert_eq!(output.matches(&open(A)).count(), 1, "{output:?}");
    assert!(output.contains(&format!("{}docs\x1b]8;;\x1b\\", open(A))), "{output:?}");
    let mut terminal = Terminal::default();
    assert_eq!(terminal.feed(&output, true), None, "no link leaks past the frame");
    assert_eq!(terminal.linked(0), "docs");
}

#[test]
fn adjacent_links_split_and_a_link_ends_at_the_line_end() {
    let after = screen(&[("ab", Some(A)), ("cd", Some(B)), ("ef\ngh", Some(A))], 6);
    for cursor in [true, false] {
        let output = encode(None, &after, &options(cursor, true));
        let mut terminal = Terminal::default();
        assert_eq!(terminal.feed(&output, cursor), None, "cursor={cursor} {output:?}");
        let link = |column| terminal.cells[&(0, column)].1.clone();
        assert_eq!(link(0).as_deref(), Some(A));
        assert_eq!(link(2).as_deref(), Some(B));
        assert_eq!(link(4).as_deref(), Some(A));
        assert_eq!(terminal.cells[&(1, 0)].1.as_deref(), Some(A), "cursor={cursor}");
        // A newline is never written under an open link.
        assert!(!output.contains("ef\n"), "cursor={cursor} {output:?}");
    }
}

#[test]
fn a_diff_inside_a_link_reopens_and_closes_it() {
    let before = screen(&[("go ", None), ("home", Some(A)), (" ok", None)], 20);
    let after = screen(&[("go ", None), ("hXme", Some(A)), (" ok", None)], 20);
    // Cursorless output is a stream for fresh frames; only positioned output patches in place.
    let mut terminal = Terminal::default();
    let first = encode(None, &before, &options(true, true));
    assert_eq!(terminal.feed(&first, true), None);
    let patch = encode(Some(&before), &after, &options(true, true));
    assert_eq!(terminal.feed(&patch, true), None, "{patch:?}");
    assert!(patch.contains(&format!("{}X", open(A))), "{patch:?}");
    assert_eq!(terminal.cells[&(0, 4)].0, 'X');
    assert_eq!(terminal.cells[&(0, 4)].1.as_deref(), Some(A));
    assert_eq!(terminal.linked(0), "hXme");
}

#[test]
fn removing_a_link_rewrites_its_cells_unlinked() {
    let before = screen(&[("hi ", None), ("there", Some(A))], 20);
    let after = screen(&[("hi there", None)], 20);
    let mut terminal = Terminal::default();
    terminal.feed(&encode(None, &before, &options(true, true)), true);
    let patch = encode(Some(&before), &after, &options(true, true));
    assert_eq!(terminal.feed(&patch, true), None, "{patch:?}");
    assert_eq!(terminal.linked(0), "");
}

#[test]
fn osc8_off_writes_no_link_bytes() {
    let after = screen(&[("docs", Some(A))], 20);
    for cursor in [true, false] {
        let output = encode(None, &after, &options(cursor, false));
        assert!(!output.contains("\x1b]8"), "cursor={cursor} {output:?}");
        assert!(output.contains("docs"));
    }
}
