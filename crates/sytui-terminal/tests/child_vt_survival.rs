//! Valid or unreadable child output that must neither fail the pane nor hide what follows.

use std::time::Duration;

use sytui_terminal::{ChildPty, ChildPtyOptions, ChildVtSurface, TerminalSize};

#[test]
fn a_child_that_clears_history_and_sets_a_region_lives_on() {
    let mut options = ChildPtyOptions::new(String::from("/bin/sh"), TerminalSize::new(200, 50));
    let script = r"printf '\033[3J\033[r%.0s' 1 2 3 4 5 6; sleep 1; echo alive";
    options.command.args = vec![String::from("-c"), String::from(script)];
    let mut child = ChildPty::spawn(options).expect("shell");
    let mut ticks = 4_000;
    while !child.model().text().contains("alive") {
        child.poll().expect("the pane stays alive");
        ticks -= 1;
        assert!(ticks > 0, "no output");
        std::thread::park_timeout(Duration::from_millis(5));
    }
}

#[test]
fn clearing_history_before_a_region_or_a_scroll_is_not_refused() {
    for unit in [&b"\x1b[3J\x1b[r"[..], b"\x1b[3J\x1b[S"] {
        let mut surface = ChildVtSurface::new(80, 24).expect("surface");
        surface.feed(&unit.repeat(4)).expect("an empty screen is within every limit");
    }
    let lines = [&b"\x1b[3J"[..], &b"\n".repeat(600)].concat();
    let mut surface = ChildVtSurface::new(200, 50).expect("surface");
    surface.feed(&lines.repeat(6)).expect("history keeps to its limit");
}

#[test]
fn malformed_utf8_does_not_open_a_control_string() {
    for bad in [
        &b"\xe0\x9f\xbf"[..],
        b"\xe0\x90\x80",
        b"\xe0\x9b\x80",
        b"\xf4\x90\x80\x80",
        b"\xf4\x90\x90\x90",
        b"\xe0\x80\x9b",
    ] {
        let mut surface = ChildVtSurface::new(40, 3).expect("surface");
        surface.feed(&[b"a", bad, b"visible\x1b[0m\r\nnext line"].concat()).expect("feed");
        let shown = surface.model().text();
        // One replacement a byte, as Kitty shows it, and nothing of what follows is lost.
        let expected = format!("a{}visible\nnext line\n", "\u{fffd}".repeat(bad.len()));
        assert_eq!(shown, expected, "{bad:x?}");
    }
}

#[test]
fn repeated_alignment_patterns_are_not_refused() {
    let mut surface = ChildVtSurface::new(200, 50).expect("surface");
    surface.feed(&b"\x1b#8".repeat(420)).expect("the screen holds 10,000 bytes");
}

#[test]
fn text_after_malformed_bytes_in_one_read_is_kept() {
    let bytes = [vec![0xff; 12 * 1024], b"\r\ndone".to_vec()].concat();
    let mut surface = ChildVtSurface::new(80, 24).expect("surface");
    surface.feed(&bytes).expect("feed");
    assert!(surface.model().text().contains("done"));
}

#[test]
fn a_pane_with_alignment_patterns_in_its_history_can_be_resized() {
    let mut surface = ChildVtSurface::new(200, 50).expect("surface");
    let row = format!("a{}", "\u{301}".repeat(31)).repeat(200);
    for _ in 0..330 {
        surface.feed(format!("{row}\r\n").as_bytes()).expect("row");
    }
    surface.feed(b"\x1b[50S").expect("scroll");
    surface.feed(&b"\x1b#8\x1b[50S".repeat(5)).expect("patterns");
    assert!(surface.model().retained_bytes() <= surface.limits().model.max_bytes);
    surface.resize(200, 49).expect("a smaller screen fits");
}

#[test]
fn a_lone_eight_bit_control_shows_as_one_and_hides_nothing() {
    for bad in [0x80, 0x90, 0x98, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f] {
        for lead in [&b""[..], b"\xc0", b"\xf5"] {
            let mut surface = ChildVtSurface::new(40, 3).expect("surface");
            surface.feed(&[b"a", lead, &[bad], b"visible"].concat()).expect("feed");
            let expected = format!("a{}visible\n\n", "\u{fffd}".repeat(lead.len() + 1));
            assert_eq!(surface.model().text(), expected, "{lead:x?} {bad:x}");
        }
    }
}
