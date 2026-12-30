//! A tmux that throws output away for a terminal that is behind, by the rule of tmux 3.8a.

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::sync::atomic::AtomicBool;

use sytui_terminal::TmuxClientDiscards;

use super::super::NativeTerminal;
use super::recorded_terminals::plan;

const PICTURES: [(u32, i32); 3] = [(1, 0), (2, 8), (3, 16)];
/// tmux reads this much of a pane at a time.
const READ_BYTES: usize = 1024;
/// `TTY_BLOCK_START`: eight bytes for each cell.
const LIMIT: usize = 1 + 80 * 24 * 8;

#[derive(Default)]
struct Tmux {
    queued: usize,
    /// `TTY_NOBLOCK`: set by a passthrough until the queue is empty.
    keeps: bool,
    /// `TTY_BLOCK`: everything is thrown away.
    blocked: bool,
    discarded: u64,
    uploaded: BTreeSet<String>,
    placed: BTreeSet<String>,
}

impl Tmux {
    /// Takes `output` in. The terminal keeps up for the first `quick` reads, then takes little.
    fn forward(&mut self, output: &[u8], quick: usize) {
        let text = String::from_utf8(output.to_vec()).expect("text");
        let (mut read, mut reads) = (0, 0);
        for (index, part) in text.split("\x1bPtmux;").enumerate() {
            let (command, cells) = match part.split_once("\x1b\x1b\\\x1b\\") {
                Some((command, cells)) if index > 0 => (Some(command), cells),
                _ if index > 0 => {
                    (Some(""), part.strip_prefix("\x1b\\").expect("an empty passthrough"))
                }
                _ => (None, part),
            };
            if let Some(command) = command {
                self.keeps = true;
                if self.take(command.len()) {
                    self.show(command);
                }
            }
            read += command.map_or(0, str::len);
            for cells in cells.as_bytes().chunks(64) {
                self.take(cells.len());
                read += cells.len();
                if read >= READ_BYTES {
                    read = 0;
                    reads += 1;
                    self.write(if reads <= quick { usize::MAX } else { 64 });
                }
            }
        }
    }

    fn take(&mut self, bytes: usize) -> bool {
        if self.blocked {
            self.discarded += u64::try_from(bytes).expect("bytes");
        } else {
            self.queued += bytes;
        }
        !self.blocked
    }

    fn write(&mut self, bytes: usize) {
        self.queued = self.queued.saturating_sub(bytes);
        self.keeps &= self.queued > 0;
        if !self.keeps && !self.blocked && self.queued >= LIMIT {
            self.blocked = true;
            self.discarded += u64::try_from(self.queued).expect("bytes");
            self.queued = 0;
        }
    }

    fn show(&mut self, command: &str) {
        let field = |name: &str| {
            command
                .trim_start_matches("\x1b\x1b_G")
                .split([',', ';'])
                .find_map(|field| field.strip_prefix(name).map(str::to_owned))
        };
        match (field("a=").as_deref(), field("i=")) {
            (Some("t"), Some(image)) => drop(self.uploaded.insert(image)),
            (Some("p"), Some(image)) => drop(self.placed.insert(image)),
            _ => {}
        }
    }

    fn pictures(&self) -> usize {
        self.uploaded.intersection(&self.placed).count()
    }

    fn discards(&self) -> Vec<TmuxClientDiscards> {
        vec![TmuxClientDiscards { client: "1 /dev/ttys1".to_owned(), bytes: self.discarded }]
    }
}

fn terminal_behind_tmux() -> NativeTerminal {
    let mut terminal = NativeTerminal::new_injected(80, 24, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 80, 24, 8, 16, 640, 384)
        .expect("graphics evidence");
    terminal.behind_tmux = true;
    terminal
}

/// Writes a page with a colour for each cell, some 40 KB, and returns the frame.
fn write_page(terminal: &mut NativeTerminal, letter: char) -> Vec<u8> {
    let mut page = String::new();
    for cell in 0..80 * 24 {
        write!(page, "\x1b[38;2;200;100;{}m{letter}", 100 + cell % 100).expect("text");
    }
    let plan = plan(&terminal.probe_generation(), terminal.resize_generation, &PICTURES);
    terminal
        .write_committed_graphics_frame(page.as_bytes(), Some(&plan), 8, &AtomicBool::new(false))
        .expect("frame");
    terminal.take_output(usize::MAX).expect("output")
}

#[test]
fn tmux_throws_nothing_of_a_large_page_away_wherever_the_terminal_falls_behind() {
    let frame = write_page(&mut terminal_behind_tmux(), 'a');
    for quick in 0..frame.len() / READ_BYTES {
        let mut tmux = Tmux::default();
        tmux.forward(&frame, quick);
        assert_eq!((tmux.discarded, tmux.pictures()), (0, PICTURES.len()), "behind after {quick}");
    }
}

#[test]
fn pictures_lost_in_tmux_are_sent_again_once_it_stops_throwing_output_away() {
    let mut terminal = terminal_behind_tmux();
    // Output of another pane set it off.
    let mut tmux = Tmux { blocked: true, ..Tmux::default() };
    terminal.watch_tmux_losses(Some(tmux.discards()));
    tmux.forward(&write_page(&mut terminal, 'a'), usize::MAX);
    assert_eq!(tmux.pictures(), 0);
    let due = terminal.tmux_losses_due_ms().expect("a look is due");
    let sent = terminal.graphics_route();

    terminal.set_runtime_kitty_time_for_test(due);
    terminal.follow_tmux_losses(Some(tmux.discards())).expect("first look");
    assert_eq!(terminal.graphics_route(), sent, "tmux may still be throwing output away");
    tmux.blocked = false;
    terminal.follow_tmux_losses(Some(tmux.discards())).expect("second look");
    assert_ne!(terminal.graphics_route(), sent, "the host draws the page again");

    tmux.forward(&write_page(&mut terminal, 'a'), usize::MAX);
    assert_eq!(tmux.pictures(), PICTURES.len());
    let sent = terminal.graphics_route();
    terminal.follow_tmux_losses(Some(tmux.discards())).expect("third look");
    assert_eq!(terminal.graphics_route(), sent, "nothing more was lost");
}

#[test]
fn a_tmux_that_does_not_count_and_a_terminal_without_it_are_not_asked() {
    let mut terminal = terminal_behind_tmux();
    write_page(&mut terminal, 'a');
    assert_eq!(terminal.tmux_losses_due_ms(), None);

    let mut direct = terminal_behind_tmux();
    direct.behind_tmux = false;
    direct.watch_tmux_losses(Some(Tmux::default().discards()));
    let frame = write_page(&mut direct, 'a');
    assert_eq!(direct.tmux_losses_due_ms(), None);
    assert!(!frame.windows(7).any(|window| window == b"\x1bPtmux;"));
}
