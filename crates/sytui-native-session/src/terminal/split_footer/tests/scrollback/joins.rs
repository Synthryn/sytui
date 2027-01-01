//! No row of an old footer is joined to a printed line, and no printed line to the next.

use super::super::super::bytes;
use super::*;

/// How the footer's rows are drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Drawn {
    Text,
    /// As text, with a cell changed since.
    Changed,
    /// With text sizing, and so as one with pictures is.
    Sized,
    /// Its rows are pictures and have no cells.
    Blank,
}

struct Case {
    drawn: Drawn,
    height: u16,
    caret: Option<u16>,
    /// The size Kitty gets while it reads the write.
    size: (u16, u16),
    /// It has the size from before again when the app hears of it.
    back: bool,
}

/// Take the character from the printed line that it misses. A Kitty that gets just as narrow as what it has read
/// of a long line puts the cursor on the last one, and the next goes over it. Nothing around the line prevents
/// that.
fn overwrite(written: &mut [String], head: &str, tail: &str, columns: u16) {
    let read = head.rsplit_once("\x1b[0m").map_or("", |(_, read)| read);
    if !read.is_empty()
        && !tail.starts_with('\x1b')
        && read.len().is_multiple_of(columns.into())
        && let Some(line) = written.iter_mut().find(|line| line.starts_with(read))
    {
        line.remove(read.len() - 1);
    }
}

impl Case {
    fn frame(&self, inline: &mut Inline, height: u16) -> String {
        let caret = self.caret.filter(|&row| row < height);
        let frame = inline.composed(height, caret);
        match self.drawn {
            Drawn::Text | Drawn::Changed => frame,
            Drawn::Sized => frame.replacen("\x1b[H", "\x1b[H\x1b]66;s=1;~\x1b\\", 1),
            Drawn::Blank => caret.map_or("\x1b[2J\x1b[H\x1b[?25l".to_owned(), |row| {
                format!("\x1b[2J\x1b[H\x1b[{};{}H\x1b[?25h", row + 1, inline.caret_column)
            }),
        }
    }

    fn draw(&self, inline: &mut Inline, height: u16) {
        let frame = self.frame(inline, height);
        inline.paint_changes(&frame);
    }

    /// A Kitty with lines above the footer, and the bytes of a frame or a print that it has not read.
    fn start(&self, print: bool) -> (Inline, String) {
        let mut inline = Inline::new(false, 3, Emulated::Kitty);
        inline.write(12);
        inline.set_rows(self.height);
        self.draw(&mut inline, self.height);
        if self.drawn == Drawn::Changed {
            let bytes = inline.terminal.split_footer_frame(b"\x1b[1;2HR").expect("split footer");
            inline.screen.apply(&bytes);
        }
        let bytes = if print {
            let lines = [long(&mut inline), inline.line("item")];
            let cancel = AtomicBool::new(false);
            inline.terminal.write_above(&lines, &cancel).expect("write above");
            inline.terminal.take_output(usize::MAX).expect("output")
        } else {
            let frame = self.frame(&mut inline, self.height);
            inline.terminal.split_footer_frame(frame.as_bytes()).expect("split footer")
        };
        (inline, String::from_utf8(bytes).expect("terminal bytes are text"))
    }

    /// The terminal gets its new size after the first `part` bytes, and the app hears of it some writes later.
    fn run(&self, print: bool, part: usize) -> Option<usize> {
        let (mut inline, bytes) = self.start(print);
        let (head, tail) = bytes.split_at_checked(part)?;
        let (columns, rows) = self.size;
        inline.screen.apply(head.as_bytes());
        inline.screen.resize(columns, rows);
        inline.read(tail.as_bytes());
        print_lines(&mut inline);
        self.draw(&mut inline, self.height);
        print_lines(&mut inline);
        let (columns, rows) = if self.back { (COLUMNS, ROWS) } else { self.size };
        inline.resize(columns, rows);
        self.draw(&mut inline, self.height.min(rows));
        inline.set_rows(self.height + 1);
        print_lines(&mut inline);
        self.draw(&mut inline, (self.height + 1).min(rows));
        inline.set_rows(self.height);
        print_lines(&mut inline);
        self.draw(&mut inline, self.height.min(rows));
        overwrite(&mut inline.written, head, tail, self.size.0);
        let text = inline.screen.text();
        let shown: Vec<&String> = text.iter().filter(|row| inline.written.contains(row)).collect();
        let Self { drawn, height, caret, size: (columns, rows), back } = self;
        assert!(
            shown.iter().copied().eq(&inline.written),
            "{drawn:?}, {height} rows, caret {caret:?}, print {print}, {columns}x{rows}, back {back} between {head:?} and \
             {tail:?}: {text:#?}"
        );
        Some(part + step(tail))
    }
}

/// Bytes up to the next place to cut: a sequence, or a character, of a long run several.
fn step(tail: &str) -> usize {
    let length = bytes::token_length(tail.as_bytes());
    if tail.starts_with('\x1b') || tail.is_empty() {
        return length.max(1);
    }
    let count = if length > 24 { 7 } else { 1 };
    tail.char_indices().nth(count).map_or(length, |(at, _)| at.min(length))
}

/// A line that takes two rows or more at any width here.
fn long(inline: &mut Inline) -> String {
    let line = format!("{} {}", inline.line("item"), "x".repeat(50));
    inline.written.pop();
    inline.written.push(line.clone());
    line
}

fn print_lines(inline: &mut Inline) {
    inline.write(1);
    let lines = [long(inline), inline.line("item")];
    inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect("write above");
    inline.drain();
}

fn at_each_cut(drawn: Drawn, print: bool) {
    for (height, caret) in [(3, Some(0)), (6, Some(2)), (9, None)] {
        for (size, back) in [
            ((39, ROWS), false),
            ((12, ROWS), true),
            ((COLUMNS, 8), false),
            ((25, 8), false),
            ((12, 5), false),
            ((25, 20), false),
        ] {
            let case = Case { drawn, height, caret, size, back };
            let mut part = Some(0);
            while let Some(at) = part {
                part = case.run(print, at);
            }
        }
    }
}

#[test]
fn a_kitty_that_changes_while_it_reads_a_frame_joins_no_line_to_its_old_footer() {
    at_each_cut(Drawn::Text, false);
}

#[test]
fn a_kitty_that_changes_while_it_reads_a_print_joins_no_line_to_its_old_footer() {
    at_each_cut(Drawn::Text, true);
    at_each_cut(Drawn::Changed, true);
}

#[test]
fn a_kitty_that_changes_while_it_reads_pictures_joins_no_line_to_its_old_footer() {
    for drawn in [Drawn::Sized, Drawn::Blank] {
        for print in [false, true] {
            at_each_cut(drawn, print);
        }
    }
}

/// A Kitty before 0.43 keeps a backspace in the first column, and the way up and the end of a wrap would leave
/// the cursor in a wrong row.
#[test]
fn a_kitty_that_keeps_a_backspace_in_its_row_gets_none_that_leaves_it() {
    for (version, leaves) in
        [("kitty(0.42.2)", false), ("kitty(0.43.0)", true), ("kitty(1.0.0)", true)]
    {
        let mut inline = Inline::unnamed(false, Emulated::Kitty);
        answer(&mut inline.terminal, version);
        inline.place(3);
        inline.paint(3, None);
        inline.terminal.write_above(&["item".to_owned()], &AtomicBool::new(false)).expect("print");
        let output = inline.terminal.take_output(usize::MAX).expect("output");
        let holds = |part: &[u8]| output.windows(part.len()).any(|bytes| bytes == part);
        assert_eq!(holds(bytes::END_WRAP), leaves, "{version}");
        assert_eq!(holds(b"\r\x08"), leaves, "{version}");
    }
}

/// Only Kitty joins the letter that finds a wrapped row to the cell before it.
#[test]
fn no_other_terminal_gets_what_ends_a_wrap_in_kitty() {
    for terminal in [
        Emulated::Kitty,
        Emulated::Ghostty,
        Emulated::WezTerm,
        Emulated::Tmux,
        Emulated::XtermJs,
        Emulated::Xterm,
    ] {
        let mut inline = Inline::new(false, 3, terminal);
        inline.paint(3, None);
        inline.terminal.write_above(&["item".to_owned()], &AtomicBool::new(false)).expect("print");
        let output = inline.terminal.take_output(usize::MAX).expect("output");
        let found = output.windows(bytes::END_WRAP.len()).any(|bytes| bytes == bytes::END_WRAP);
        assert_eq!(found, terminal == Emulated::Kitty, "{terminal:?}");
    }
}
