//! A tmux that throws output away for a terminal that is behind, by the rule of tmux 3.8a.

use std::collections::BTreeSet;
use std::fmt::Write as _;
use std::sync::atomic::AtomicBool;

use sytui_terminal::TmuxClientDiscards;

use super::super::NativeTerminal;
use super::recorded_terminals::plan;

const PICTURES: [(u32, i32); 3] = [(1, 0), (2, 8), (3, 16)];
/// tmux reads up to 1024 bytes of a pane at a time, and less when no more has arrived.
const READ_BYTES: [usize; 2] = [256, 1024];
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
    /// Cells of the open synchronized update; tmux writes them at once when it ends.
    held: Option<usize>,
    uploaded: BTreeSet<String>,
    placed: BTreeSet<String>,
}

impl Tmux {
    /// Takes `output` in by reads of `size` bytes, `read` bytes into the first. The terminal keeps
    /// up for the first `quick` reads, then takes little.
    fn forward(&mut self, output: &[u8], size: usize, mut read: usize, quick: usize) {
        let text = String::from_utf8(output.to_vec()).expect("text");
        let mut reads = 0;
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
            for cells in cells.split('\x1b') {
                self.print(cells);
                read += cells.len();
                if read >= size {
                    read -= size;
                    reads += 1;
                    self.write(if reads <= quick { usize::MAX } else { 64 });
                }
            }
        }
        self.write(64);
    }

    /// Takes in what follows one escape byte.
    fn print(&mut self, cells: &str) {
        if let Some(cells) = cells.strip_prefix("[?2026h") {
            self.held = Some(cells.len());
        } else if let Some(cells) = cells.strip_prefix("[?2026l") {
            let held = self.held.take().unwrap_or(0);
            self.take(held + cells.len());
        } else if let Some(held) = &mut self.held {
            *held += cells.len();
        } else {
            self.take(cells.len());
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
fn write_page(terminal: &mut NativeTerminal, synchronized: bool) -> Vec<u8> {
    let (start, end) = if synchronized { ("\x1b[?2026h", "\x1b[?2026l") } else { ("", "") };
    let mut page = start.to_owned();
    for cell in 0..80 * 23 {
        write!(page, "\x1b[38;2;200;100;{}ma", 100 + cell % 100).expect("text");
    }
    page.push_str(end);
    let plan = plan(&terminal.probe_generation(), terminal.resize_generation, &PICTURES);
    terminal
        .write_committed_graphics_frame(page.as_bytes(), Some(&plan), 8, &AtomicBool::new(false))
        .expect("frame");
    terminal.take_output(usize::MAX).expect("output")
}

#[test]
fn tmux_throws_nothing_of_a_large_page_away_wherever_the_terminal_falls_behind() {
    for synchronized in [false, true] {
        let frame = write_page(&mut terminal_behind_tmux(), synchronized);
        for size in READ_BYTES {
            for (quick, read) in (0..frame.len() / size)
                .flat_map(|quick| (0..size).step_by(8).map(move |read| (quick, read)))
            {
                let mut tmux = Tmux::default();
                tmux.forward(&frame, size, read, quick);
                assert_eq!(
                    (tmux.discarded, tmux.pictures()),
                    (0, PICTURES.len()),
                    "synchronized: {synchronized}, reads of {size} from {read}, behind after {quick}"
                );
            }
        }
    }
}

#[test]
fn pictures_lost_in_tmux_are_sent_again_once_it_stops_throwing_output_away() {
    let mut terminal = terminal_behind_tmux();
    // Output of another pane set it off.
    let mut tmux = Tmux { blocked: true, ..Tmux::default() };
    terminal.watch_tmux_losses(Some(tmux.discards()));
    tmux.forward(&write_page(&mut terminal, false), 1024, 0, usize::MAX);
    assert_eq!(tmux.pictures(), 0);
    let due = terminal.tmux_losses_due_ms().expect("a look is due");
    let sent = terminal.graphics_route();

    terminal.set_runtime_kitty_time_for_test(due);
    terminal.follow_tmux_losses(Some(tmux.discards())).expect("first look");
    assert_eq!(terminal.graphics_route(), sent, "tmux may still be throwing output away");
    tmux.blocked = false;
    terminal.follow_tmux_losses(Some(tmux.discards())).expect("second look");
    assert_ne!(terminal.graphics_route(), sent, "the host draws the page again");

    tmux.forward(&write_page(&mut terminal, false), 1024, 0, usize::MAX);
    assert_eq!(tmux.pictures(), PICTURES.len());
    let sent = terminal.graphics_route();
    terminal.follow_tmux_losses(Some(tmux.discards())).expect("third look");
    assert_eq!(terminal.graphics_route(), sent, "nothing more was lost");
}

#[test]
fn a_tmux_that_does_not_count_and_a_terminal_without_it_are_not_asked() {
    let mut terminal = terminal_behind_tmux();
    write_page(&mut terminal, false);
    assert_eq!(terminal.tmux_losses_due_ms(), None);

    let mut direct = terminal_behind_tmux();
    direct.behind_tmux = false;
    direct.watch_tmux_losses(Some(Tmux::default().discards()));
    let frame = write_page(&mut direct, false);
    assert_eq!(direct.tmux_losses_due_ms(), None);
    assert!(!frame.windows(7).any(|window| window == b"\x1bPtmux;"));
}
