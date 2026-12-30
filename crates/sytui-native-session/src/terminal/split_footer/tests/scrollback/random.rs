//! Whatever happens in whatever order, a written line is there once and in its place. Where the
//! footer stands is not always known; a row of an old one may stay, and no line may go.
//!
//! The terminal reads the bytes of each step before the next one: an app cannot tell whether a
//! screen that changes at the same moment has read them yet.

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

/// A sequence of numbers that a seed repeats.
struct Numbers(u64);

impl Numbers {
    /// A number from `low` to `high`.
    fn between(&mut self, low: u16, high: u16) -> u16 {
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
}

impl Run {
    fn new(terminal: Emulated, seed: u64) -> Self {
        let mut numbers = Numbers(seed);
        let anchor_cursor = numbers.between(0, 3) == 0;
        let inline = Inline::new(anchor_cursor, numbers.between(0, 20), terminal);
        let steps = vec![format!("{terminal:?}, seed {seed}, anchor_cursor {anchor_cursor}")];
        Self { inline, numbers, rows: ROWS, height: 3, steps }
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
        match self.numbers.between(0, 2) {
            0 => "\x1b[?25l".to_owned(),
            _ => format!("\x1b[{row};{column}H\x1b[?25h"),
        }
    }

    fn resize(&mut self, columns: u16, rows: u16) {
        self.steps.push(format!("resize to {columns}x{rows}"));
        self.rows = rows;
        self.inline.resize(columns, rows);
    }

    fn step(&mut self) {
        let (columns, rows) = (self.inline.width, self.rows);
        let (wide, tall) = (self.numbers.between(12, 60), self.numbers.between(4, 20));
        match self.numbers.between(0, 9) {
            0 | 1 => {
                let count = self.numbers.between(1, 5);
                self.steps.push(format!("write {count}"));
                self.inline.write(count);
            }
            2 => self.resize(wide, rows),
            3 => self.resize(columns, tall),
            // Another font size.
            4 => self.resize(wide, tall),
            5 => {
                self.height = self.numbers.between(1, 8);
                self.steps.push(format!("footer of {}", self.height));
                self.inline.set_rows(self.height);
            }
            // A caret that moves and a row that changes need a footer that is drawn.
            6 | 7 if !self.inline.terminal.split_footer_needs_repaint() => {
                let row = self.numbers.between(1, self.height);
                let text = self.row();
                let frame = format!("\x1b[{row};1H{text}{}", self.caret());
                self.steps.push(format!("change {frame:?}"));
                self.inline.paint_changes(&frame);
            }
            _ => {
                let frame = self.frame();
                self.steps.push(format!("frame {frame:?}"));
                self.inline.paint_changes(&frame);
            }
        }
    }

    fn leave(&mut self) {
        self.steps.push("leave".to_owned());
        let cancel = AtomicBool::new(false);
        self.inline.terminal.write_split_footer_exit(false, &cancel).expect("exit");
        self.inline.drain();
        self.inline.shell("after", 2);
    }

    fn check(&self) {
        let screen = &self.inline.screen;
        assert_eq!(names(screen), self.inline.written, "{:#?}\n{:#?}", self.steps, screen.text());
    }
}

#[test]
fn every_written_line_is_there_once_and_in_order_whatever_happens() {
    for terminal in TERMINALS {
        for seed in 0..RUNS {
            let mut run = Run::new(terminal, seed);
            for _ in 0..STEPS {
                run.step();
                run.check();
            }
            run.leave();
            run.check();
        }
    }
}
