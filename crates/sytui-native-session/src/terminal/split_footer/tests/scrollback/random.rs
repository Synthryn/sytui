//! Whatever happens in whatever order, a written line is there once and in its place. Where the
//! footer stands is not always known; a row of an old one may stay, and no line may go.
//!
//! The terminal reads the bytes of each step before the next one: an app cannot tell whether a
//! screen that changes at the same moment has read them yet.

use super::super::super::{FooterChange, bytes};
use super::*;

const TERMINALS: [Emulated; 6] = [
    Emulated::Ghostty,
    Emulated::Kitty,
    Emulated::WezTerm,
    Emulated::Tmux,
    Emulated::XtermJs,
    Emulated::Xterm,
];
const RUNS: u64 = 250;
const STEPS: usize = 40;

/// `line`, some of the time in a colour that goes on over a wrap, or as a link.
pub(super) fn decorated(line: &str, kind: usize) -> String {
    match kind % 5 {
        1 => format!("\x1b[1;38;2;200;80;80m{line}\x1b[0m"),
        2 => format!("\x1b]8;;https://example.com/a\x1b\\{line}\x1b]8;;\x1b\\"),
        _ => line.to_owned(),
    }
}

/// A sequence of numbers that a seed repeats.
pub(super) struct Numbers(pub(super) u64);

impl Numbers {
    /// A number from `low` to `high`.
    pub(super) fn between(&mut self, low: u16, high: u16) -> u16 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963);
        let span = u64::from(high - low) + 1;
        low + u16::try_from((self.0 >> 33) % span).expect("within the span")
    }
}

struct Run {
    inline: Inline,
    numbers: Numbers,
    rows: u16,
    height: u16,
    steps: Vec<String>,
    /// The printed lines in full, and whether the app lays them out again at a new width.
    lines: Vec<String>,
    rebuilds: bool,
    /// The width changes too before the app is told.
    late_widths: bool,
    heights: Heights,
}

/// How the footer gets another height.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Heights {
    Alone,
    AfterAKey,
    /// In one write with lines and the frame.
    WithLines,
}

impl Run {
    fn new(terminal: Emulated, seed: u64) -> Self {
        let mut numbers = Numbers(seed);
        let anchor_cursor = numbers.between(0, 3) == 0;
        let mut inline = Inline::new(anchor_cursor, numbers.between(0, 20), terminal);
        let rebuilds = numbers.between(0, 3) == 0;
        inline.terminal.split_footer.as_mut().expect("footer").settings.rebuilds = rebuilds;
        if terminal == Emulated::Tmux && seed.is_multiple_of(2) {
            answer_alternate_screen(&mut inline.terminal);
        }
        let steps = vec![format!(
            "{terminal:?}, seed {seed}, anchor_cursor {anchor_cursor}, rebuilds {rebuilds}"
        )];
        Self {
            inline,
            numbers,
            rows: ROWS,
            height: 3,
            steps,
            lines: Vec::new(),
            rebuilds,
            late_widths: false,
            heights: Heights::Alone,
        }
    }

    /// Rows go from the footer to the lines above it. The terminal can change while it reads that.
    fn hand_over(&mut self) {
        let count = self.numbers.between(0, 5);
        let start = self.lines.len();
        for _ in 0..count {
            let line = self.inline.line("item");
            self.lines.push(line);
        }
        let lines = self.lines[start..].to_vec();
        let frame = self.frame();
        self.steps.push(format!("hand over {count} with {frame:?}"));
        self.inline.ask_first();
        let change = FooterChange { rows: Some(self.height), lines: &lines };
        let terminal = &mut self.inline.terminal;
        if !terminal.draws_with(&change, self.inline.width) {
            let cancel = AtomicBool::new(false);
            self.inline.set_rows(self.height);
            self.inline.terminal.write_above(&lines, &cancel).expect("write above");
            self.inline.drain();
            self.inline.send_frame(&frame).expect("frame");
            return self.inline.drain();
        }
        let bytes = terminal.changed_footer_frame(&change, frame.as_bytes()).expect("footer");
        self.inline.read(&bytes);
    }

    /// Text for a footer row, blank at its end now and then.
    fn row(&mut self) -> String {
        let width = self.inline.width;
        let text = usize::from(self.numbers.between(0, width - 1));
        let blank = usize::from(self.numbers.between(0, width - 1)).saturating_sub(text);
        format!("{FOOTER}{}{}", "-".repeat(text), " ".repeat(blank))
    }

    fn frame(&mut self) -> String {
        let mut frame = "\x1b[2J\x1b[H".to_owned();
        for row in 1..=self.height {
            // A row drawn with a picture has no text.
            let text = if self.numbers.between(0, 3) == 0 { String::new() } else { self.row() };
            write!(frame, "\x1b[{row};1H{text}").expect("a string takes text");
        }
        frame + &self.caret()
    }

    fn caret(&mut self) -> String {
        let row = self.numbers.between(1, self.height);
        let column = match self.numbers.between(0, 3) {
            0 => 1,
            _ => self.numbers.between(1, self.inline.width),
        };
        let column =
            if self.late_widths && self.loses_first_column() { column.max(2) } else { column };
        match self.numbers.between(0, 2) {
            0 => "\x1b[?25l".to_owned(),
            _ => format!("\x1b[{row};{column}H\x1b[?25h"),
        }
    }

    /// Whether nothing can find a caret in the first column again: `WezTerm` moves it a row up when the
    /// width changes and does not say so. Only from the foot of the screen is there a way back.
    fn loses_first_column(&self) -> bool {
        let footer = self.inline.terminal.split_footer.as_ref().expect("footer");
        self.inline.screen.terminal == Emulated::WezTerm && !footer.stays_at_the_foot()
    }

    /// Whether a write was cut short in `WezTerm`: the cursor can be in the first column then, too.
    fn is_cut_in_wezterm(&self) -> bool {
        let footer = self.inline.terminal.split_footer.as_ref().expect("footer");
        self.inline.screen.terminal == Emulated::WezTerm && footer.rest.is_some()
    }

    fn resize(&mut self, columns: u16, rows: u16) {
        self.steps.push(format!("resize to {columns}x{rows}"));
        self.rows = rows;
        let narrowed = columns != self.inline.width;
        self.inline.resize(columns, rows);
        if self.rebuilds && narrowed {
            self.complete_frame();
            self.rewrite();
        }
    }

    /// The size changes while the app prints and draws on, and it hears of it afterwards. tmux
    /// keeps the news from it for as long as the changes go on, any other terminal for a moment.
    fn resize_untold(&mut self) {
        let changes = match self.inline.screen.terminal {
            Emulated::Tmux => self.numbers.between(1, 4),
            _ => 1,
        };
        let mut wide = self.inline.width;
        for _ in 0..changes {
            self.rows = self.numbers.between(4, 20);
            if self.late_widths && !self.is_cut_in_wezterm() {
                wide = self.numbers.between(12, 60);
            }
            self.steps.push(format!("{wide}x{}, untold", self.rows));
            self.inline.screen.resize(wide, self.rows);
            for _ in 0..self.numbers.between(0, 2) {
                if self.numbers.between(0, 2) == 0 {
                    self.complete_frame();
                } else {
                    let count = self.numbers.between(1, 5);
                    self.write(count);
                }
            }
        }
        self.steps.push("told".to_owned());
        self.inline.resize(wide, self.rows);
    }

    /// tmux gets another size while it has read only a part of a write, and the app is told later.
    /// Under a menu nothing tells the app that.
    fn resize_within_a_write(&mut self) {
        let size = self.inline.terminal.live_dimensions();
        if !self.inline.terminal.split_footer.as_ref().expect("footer").asks() {
            return self.complete_frame();
        }
        let bytes = if self.numbers.between(0, 2) == 0 {
            let lines = [self.inline.line("item"), self.inline.line("item")];
            self.lines.extend(lines.iter().cloned());
            self.inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect("write");
            self.inline.terminal.take_output(usize::MAX).expect("output")
        } else {
            let frame = self.frame();
            self.inline.terminal.split_footer_frame(frame.as_bytes()).expect("split footer")
        };
        let mut starts = vec![0];
        while let Some(rest) = bytes.get(starts[starts.len() - 1]..).filter(|rest| !rest.is_empty())
        {
            starts.push(starts[starts.len() - 1] + bytes::token_length(rest));
        }
        let last = u16::try_from(starts.len() - 1).expect("a short write");
        let (head, tail) = bytes.split_at(starts[usize::from(self.numbers.between(0, last))]);
        let wide =
            if self.numbers.between(0, 1) == 0 { self.numbers.between(12, 60) } else { size.0 };
        self.rows = self.numbers.between(4, 20);
        self.steps.push(format!("{wide}x{} between {head:?} and {tail:?}", self.rows));
        self.inline.screen.apply(head);
        self.inline.screen.resize(wide, self.rows);
        self.inline.read(tail);
        let mut last = (wide, self.rows);
        if self.numbers.between(0, 1) == 0 {
            // It is back at its size before the app draws again.
            last = size;
            self.rows = size.1;
            self.steps.push(format!("back at {}x{}", size.0, size.1));
            self.inline.screen.resize(size.0, size.1);
        }
        if self.numbers.between(0, 1) == 0 {
            self.write(1);
        }
        self.check();
        self.resize(last.0, last.1);
    }

    /// Now and then the terminal refuses the next write.
    fn refuses(&mut self) -> bool {
        let refuses = self.numbers.between(0, 3) == 0;
        if refuses {
            self.steps.push("refused".to_owned());
            self.inline.stall_after(None);
        }
        refuses
    }

    /// Print `count` lines, some longer than the screen is wide.
    fn write(&mut self, count: u16) {
        self.steps.push(format!("write {count}"));
        let start = self.lines.len();
        for _ in 0..count {
            let name = self.inline.line("item");
            let rest = usize::from(self.numbers.between(0, 90)).saturating_sub(30);
            let line = format!("{name} {}", "x".repeat(rest));
            self.inline.written.pop();
            self.inline.written.push(line.clone());
            self.lines.push(line);
        }
        let lines: Vec<String> =
            self.lines[start..].iter().map(|line| decorated(line, line.len())).collect();
        let cancel = AtomicBool::new(false);
        self.inline.ask_first();
        let held = self.inline.terminal.held_lines_for_test();
        if self.refuses() {
            let refused = self.inline.terminal.write_above(&lines, &cancel);
            if refused.is_ok() {
                // Nothing is written yet under a menu in Ghostty.
                assert!(self.inline.terminal.held_lines_for_test() > held, "refused");
                self.inline.accept();
                return;
            }
        }
        self.inline.terminal.write_above(&lines, &cancel).expect("write above");
        self.inline.drain();
    }

    /// Lay the last lines out again.
    fn rewrite(&mut self) {
        let kept = usize::from(self.numbers.between(0, 6)).min(self.lines.len());
        self.steps.push(format!("rewrite {kept}"));
        self.lines.drain(..self.lines.len() - kept);
        let cancel = AtomicBool::new(false);
        self.inline.ask_first();
        if self.refuses() {
            // An operation that leaves everything as it is writes nothing to be refused.
            let _refused = self.inline.terminal.rewrite_above(&self.lines, &self.lines, 0, &cancel);
            self.inline.accept();
        }
        self.inline.terminal.rewrite_above(&self.lines, &self.lines, 0, &cancel).expect("rewrite");
        let output = self.inline.terminal.take_output(usize::MAX).expect("output");
        self.inline.read(&output);
        if output.windows(4).any(|bytes| bytes == b"\x1b[3J") {
            self.inline.written.clone_from(&self.lines);
        }
    }

    /// The shell has the terminal for a while.
    fn suspend(&mut self) {
        self.steps.push("suspend".to_owned());
        self.inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
        self.inline.drain();
        self.inline.shell("shell", 2);
        self.inline.terminal.resume().expect("resume");
        self.inline.drain();
        self.complete_frame();
    }

    fn complete_frame(&mut self) {
        if self.inline.screen.terminal == Emulated::Tmux {
            // One of a tall footer can carry a probe. An app that has not heard of a new width for this
            // long takes it that there is none, and only tmux is asked.
            self.inline.pass(100);
        }
        if self.steps.len().is_multiple_of(2) {
            self.inline.print_held();
        }
        let frame = self.frame();
        self.steps.push(format!("frame {frame:?}"));
        self.send(&frame);
    }

    /// A frame that is not taken, or not in full, is followed by a complete one.
    fn send(&mut self, frame: &str) {
        self.inline.ask_first();
        let cut = self.numbers.between(0, 7);
        if cut < 2 {
            let taken = (cut == 1).then(|| usize::from(self.numbers.between(1, 60)));
            self.steps.push(format!("taken {taken:?}"));
            self.inline.stall_after(taken);
            // One shorter than what is taken goes through.
            let _cut = self.inline.send_frame(frame);
            self.inline.accept();
            self.inline.drain();
            self.check();
            let frame = self.frame();
            self.inline.send_frame(&frame).expect("frame");
        } else if cut < 5 {
            self.inline.send_frame(frame).expect("frame");
        } else {
            // It may wait for the lines of a later step.
            let bytes = self.inline.terminal.frame_cells_or_wait(frame.as_bytes());
            self.inline.read(&bytes.expect("split footer"));
        }
        self.inline.drain();
    }

    fn step(&mut self) {
        let (columns, rows) = (self.inline.width, self.rows);
        let (wide, tall) = (self.numbers.between(12, 60), self.numbers.between(4, 20));
        match self.numbers.between(0, 11) {
            0 | 1 => {
                let count = self.numbers.between(1, 5);
                self.write(count);
            }
            2 => self.resize(wide, rows),
            3 => self.resize(columns, tall),
            // Another font size.
            4 => self.resize(wide, tall),
            5 => {
                self.height = self.numbers.between(1, 9);
                self.steps.push(format!("footer of {}", self.height));
                if self.heights == Heights::WithLines {
                    return self.hand_over();
                }
                if self.heights == Heights::AfterAKey {
                    let key = sytui_terminal::InputEvent::Text("/".to_owned());
                    self.inline.terminal.note_typing(&key);
                }
                self.inline.ask_first();
                if self.refuses() {
                    let cancel = AtomicBool::new(false);
                    let _refused = self.inline.terminal.set_footer_rows(self.height, &cancel);
                    self.inline.accept();
                }
                self.inline.set_rows(self.height);
            }
            // A caret that moves and a row that changes need a footer that is drawn.
            6 | 7 if !self.inline.terminal.split_footer_needs_repaint() => {
                let row = self.numbers.between(1, self.height);
                let text = self.row();
                let frame = format!("\x1b[{row};1H{text}{}", self.caret());
                self.steps.push(format!("change {frame:?}"));
                self.send(&frame);
            }
            8 => self.suspend(),
            10 => self.resize_untold(),
            11 if self.inline.screen.terminal == Emulated::Tmux => self.resize_within_a_write(),
            _ => self.complete_frame(),
        }
    }

    /// Close the app while the terminal takes only part of what is written, the exit's own bytes
    /// included.
    fn leave(&mut self) {
        let clear_on_exit = self.numbers.between(0, 1) == 0;
        self.steps.push(format!("leave, clear {clear_on_exit}"));
        let footer = self.inline.terminal.split_footer.as_mut().expect("footer");
        footer.settings.clear_on_exit = clear_on_exit;
        self.cut();
        let cancel = AtomicBool::new(false);
        match self.numbers.between(0, 2) {
            0 => {
                let lines = [self.inline.line("item"), self.inline.line("item")];
                let _cut = self.inline.terminal.write_above(&lines, &cancel);
            }
            1 => {
                let rows = self.numbers.between(1, 8);
                let _cut = self.inline.terminal.set_footer_rows(rows, &cancel);
            }
            _ => {
                let frame = self.frame();
                let _cut = self.inline.send_frame(&frame);
            }
        }
        self.inline.accept();
        for _ in 0..self.numbers.between(0, 3) {
            self.cut();
            let _cut = self.inline.terminal.write_split_footer_exit(false, &cancel);
            self.inline.accept();
        }
        self.inline.terminal.write_split_footer_exit(false, &cancel).expect("exit");
        self.inline.drain();
        self.inline.shell("after", 2);
        let below: Vec<String> = self
            .inline
            .screen
            .text()
            .into_iter()
            .skip_while(|line| line != &self.after())
            .collect();
        assert!(!below.iter().any(|line| line.contains(FOOTER)), "{:#?}\n{below:#?}", self.steps);
    }

    /// The first line the shell writes after the app has gone.
    fn after(&self) -> String {
        self.inline.written[self.inline.written.len() - 2].clone()
    }

    /// The terminal takes some bytes of the next write and no more.
    fn cut(&mut self) {
        let taken = usize::from(self.numbers.between(1, 200));
        self.steps.push(format!("taken {taken}"));
        self.inline.stall_after(Some(taken));
    }

    fn check(&self) {
        let (screen, written) = (&self.inline.screen, &self.inline.written);
        let written = &written[..written.len() - self.inline.terminal.held_lines_for_test()];
        let text = screen.text();
        let named: Vec<&str> =
            written.iter().map(|line| &line[..line.find(' ').unwrap_or(0) + 4]).collect();
        assert_eq!(names(screen), named, "{:#?}\n{text:#?}", self.steps);
        // xterm cuts the lines on its screen itself.
        if screen.terminal != Emulated::Xterm {
            assert_eq!(cut_line(screen, written), None, "{:#?}\n{text:#?}", self.steps);
        }
        self.check_top();
    }
}

impl Run {
    /// The row pictures and the pointer go by is the one the footer starts at, where it is known.
    fn check_top(&self) {
        let (screen, terminal) = (&self.inline.screen, &self.inline.terminal);
        let footer = terminal.split_footer.as_ref().expect("footer");
        let size = screen.size();
        if terminal.terminal_dimensions() != size
            || !footer.stands(size)
            || footer.rest.is_some()
            || footer.check.wrote_untold()
            || !matches!(screen.terminal, Emulated::Kitty | Emulated::Ghostty)
        {
            return;
        }
        let Some(top) = terminal.top_row() else { return };
        let drawn = screen.cursor().0.checked_sub(usize::from(footer.cursor.row));
        let foot = footer.at_bottom;
        let case = format!("foot {foot}, {:#?}\n{:#?}", self.steps, screen.visible());
        assert_eq!(drawn, Some(usize::from(top)), "{case}");
    }
}

fn whole_run(terminal: Emulated, seed: u64) {
    finish(Run::new(terminal, seed));
}

fn finish(mut run: Run) {
    for _ in 0..STEPS {
        run.step();
        run.check();
    }
    run.leave();
    run.check();
}

#[test]
fn every_written_line_is_there_once_and_in_order_whatever_happens() {
    for terminal in TERMINALS {
        for seed in 0..RUNS {
            whole_run(terminal, seed);
        }
    }
}

/// The same with lines that come from the footer, which are written together with its new height. xterm
/// loses lines in some of these runs however they are written: it cuts those on its screen itself.
#[test]
fn what_goes_from_the_footer_to_the_lines_is_there_once() {
    for terminal in [Emulated::Ghostty, Emulated::Kitty, Emulated::WezTerm, Emulated::Tmux] {
        for seed in 0..RUNS {
            finish(Run { heights: Heights::WithLines, ..Run::new(terminal, seed) });
        }
    }
}

/// Runs in tmux that lost a line once: the pane changed again before a write was read, or while it was.
#[test]
fn resizes_tmux_tells_of_too_late_lose_no_line() {
    for seed in [
        307, 359, 599, 771, 1253, 1446, 1973, 2563, 3264, 3530, 3738, 3861, 4078, 5760, 5962, 9371,
        13_195, 15_135, 19_327, 24_714, 27_398, 35_327, 4888, 20_404, 29_599, 23_000_547,
        26_002_880, // A menu was open meanwhile.
        36_534, 107_286, 113_474, 149_604, 157_068,
    ] {
        whole_run(Emulated::Tmux, seed);
    }
}

/// The same with widths the app is told of too late: the terminal has wrapped the footer by the time it
/// reads a write. Only a terminal that is asked for its size can be known to have done so.
#[test]
fn widths_told_too_late_lose_no_line() {
    for terminal in [Emulated::Ghostty, Emulated::WezTerm, Emulated::Tmux] {
        for seed in 0..RUNS {
            finish(Run { late_widths: true, ..Run::new(terminal, seed) });
        }
    }
    for seed in [
        1913, 1992, 9394, 22_071, 27_867, 35_109, 39_533, 39_704, 103_406, 12_019_534, 14_011_591,
        24_005_242,
    ] {
        finish(Run { late_widths: true, ..Run::new(Emulated::Tmux, seed) });
    }
    // Lines are laid out again after one with a part of an old footer row took a row more than it has.
    finish(Run { late_widths: true, ..Run::new(Emulated::Ghostty, 62_609) });
}

/// As those, with small menus on a screen of their own.
#[test]
fn small_menus_lose_no_line() {
    for terminal in [Emulated::Ghostty, Emulated::WezTerm, Emulated::Tmux] {
        for late_widths in [false, true] {
            for seed in 0..RUNS {
                let mut run =
                    Run { late_widths, heights: Heights::AfterAKey, ..Run::new(terminal, seed) };
                // Every other one has no rest between its sizes.
                run.inline.hurried = seed % 2 == 1;
                finish(run);
            }
        }
    }
}

/// A frame that only changes single cells leaves no text to print over, and the next print counts screen
/// rows. In a Kitty that got narrower without a word those are more than the footer's, and the write after
/// it takes a printed line for one of them. Kitty is asked for its size only once it has told a new one.
#[test]
#[ignore = "expected loss: a print on a narrower Kitty that has not told so, after a frame of single cells"]
fn a_print_after_single_cells_in_a_kitty_told_too_late_keeps_every_line() {
    for seed in [12_153, 13_315, 19_082] {
        finish(Run { late_widths: true, ..Run::new(Emulated::Kitty, seed) });
    }
}

/// Without the cursor's row nobody knows how many rows above the footer are blank, so they stay.
#[test]
fn a_tmux_that_does_not_tell_where_its_cursor_is_keeps_every_line() {
    for late_widths in [false, true] {
        for seed in 0..RUNS {
            let mut run = Run { late_widths, ..Run::new(Emulated::Tmux, seed) };
            run.inline.tells = Tells::Size;
            finish(run);
        }
    }
}

/// The terminal took a write only up to its way back over a wrapped row. The rest needs the same mode again.
#[test]
fn a_write_cut_on_its_way_up_goes_on_there() {
    for (terminal, seed) in
        [(Emulated::WezTerm, 3951), (Emulated::WezTerm, 7905), (Emulated::Ghostty, 5856)]
    {
        whole_run(terminal, seed);
    }
}

/// A blank row counted above a footer that starts at the top of the screen takes no line.
#[test]
fn a_print_under_the_top_of_a_taller_kitty_moves_the_row_of_its_footer() {
    whole_run(Emulated::Kitty, 1390);
}

/// A footer that was at the foot has blank rows below it where the terminal joined or added some, and lines
/// laid out again leave it above them.
#[test]
fn lines_laid_out_again_do_not_put_a_footer_at_the_foot() {
    for (terminal, seed) in
        [(Emulated::Ghostty, 2449), (Emulated::Ghostty, 4164), (Emulated::Kitty, 15465)]
    {
        whole_run(terminal, seed);
    }
}

/// A frame read by a narrower Kitty wraps its rows over those of the footer before it. None of their text stays
/// behind: a wider one would join it, and the way up would lead to a printed line.
#[test]
fn a_frame_wrapped_over_an_older_one_leaves_none_of_it() {
    for seed in [13637, 11074] {
        finish(Run { late_widths: true, ..Run::new(Emulated::Kitty, seed) });
    }
}

/// The sizes of a dragged window and the writes between them follow each other within a moment.
#[test]
fn a_dragged_window_loses_no_line() {
    for terminal in TERMINALS {
        for seed in 0..RUNS {
            let mut run = Run::new(terminal, seed);
            run.inline.hurried = true;
            finish(run);
        }
    }
}

/// Nothing tells how such a terminal wraps, so how long ago it was written to changes nothing.
#[test]
fn an_unknown_terminal_shows_the_same_however_fast_it_is_dragged() {
    for seed in 0..RUNS {
        let [rested, hurried] = [false, true].map(|hurried| {
            let mut run = Run::new(Emulated::Xterm, seed);
            run.inline.hurried = hurried;
            for _ in 0..STEPS {
                run.step();
            }
            run.inline.screen.text()
        });
        assert_eq!(rested, hurried, "seed {seed}");
    }
}
