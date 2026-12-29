use sytui_terminal::{InputEvent, TerminalInputEvent};

use super::super::NativeTerminal;
use super::super::carry::WindowReport;

/// A terminal with a settled 8x16 proof that reports `width` x `height` pixels for 100x30 cells.
fn resized_with_report(width: u16, height: u16) -> (NativeTerminal, String) {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 80, 24, 8, 16, 640, 384)
        .expect("trusted test evidence");
    terminal.geometry_probe = None;
    terminal.kitty_probe = None;
    terminal.clear_cursor_probe();
    assert!(terminal.renders_kitty_graphics());
    let _startup = terminal.take_output(usize::MAX).expect("startup output");
    terminal.test_window_report = Some(WindowReport { columns: 100, rows: 30, width, height });
    terminal.resize(100, 30).expect("resize");
    let written = terminal.take_output(usize::MAX).expect("resize output");
    (terminal, String::from_utf8_lossy(&written).into_owned())
}

fn resize_record(terminal: &NativeTerminal) -> TerminalInputEvent {
    let generation = terminal.probe_generation();
    TerminalInputEvent {
        session_generation: generation.session(),
        route_generation: generation.route().to_owned(),
        event: InputEvent::Resize(sytui_terminal::TerminalSize::new(100, 30)),
    }
}

#[test]
fn a_resize_that_keeps_the_cell_size_keeps_pixels_without_asking_again() {
    // 7 and 15 pixels of padding: less than one cell each.
    let (mut terminal, written) = resized_with_report(807, 495);
    assert!(terminal.renders_kitty_graphics(), "pixels after the resize");
    assert!(!written.contains("\x1b[14t") && !written.contains("_G"), "{written:?}");
    let record = resize_record(&terminal);
    terminal.observe_probe_record(&record).expect("resize record");
    assert!(terminal.renders_kitty_graphics(), "the record of the same resize keeps the proof");
}

#[test]
fn the_window_size_gives_the_cell_size_whatever_padding_it_counts() {
    let (terminal, _) = resized_with_report(907, 615);
    let cell = terminal.reported_cell_pixels().expect("cell size");
    assert_eq!((cell.width(), cell.height()), (9, 20));
    let (silent, _) = resized_with_report(0, 0);
    assert!(silent.reported_cell_pixels().is_none());
}

#[test]
fn a_resize_that_changed_the_cell_size_asks_the_terminal_again() {
    let (terminal, _) = resized_with_report(900, 540);
    assert!(!terminal.renders_kitty_graphics());
    assert!(terminal.geometry_probe.is_some() && terminal.graphics_probe_in_flight());
}

#[test]
fn without_an_answer_the_cell_size_comes_from_the_window_report() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.geometry_probe = None;
    terminal.test_window_report =
        Some(WindowReport { columns: 80, rows: 24, width: 720, height: 456 });
    let cell = terminal.observed_cell_pixels().expect("cell size");
    assert_eq!((cell.width(), cell.height()), (9, 19));
}
