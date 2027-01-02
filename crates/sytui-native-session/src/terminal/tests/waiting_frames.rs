//! Frames whose pictures take more than one write, while the one before stays on the screen.

use std::sync::atomic::AtomicBool;

use super::super::NativeTerminal;
use super::support::*;

const WINDOW: sytui_engine::PaintRect = sytui_engine::PaintRect::new(0, 0, 80, 80);
const SIDE: u32 = 256;

fn terminal() -> NativeTerminal {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal
}

/// A frame of pictures over the whole window, each too large to go out with another.
fn pictures(seeds: &[u32]) -> sytui_engine::GraphicsFramePlan {
    let mut plan = empty_graphics_fixture(5);
    for (order, seed) in seeds.iter().enumerate() {
        let mut state = *seed;
        let pixels = (0..SIDE * SIDE)
            .flat_map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                let [red, green, blue, _] = state.to_le_bytes();
                [red, green, blue, 255]
            })
            .collect::<Vec<_>>();
        let id = u64::from(*seed);
        let resource = sytui_engine::GraphicsFrameResource::new(
            sytui_engine::PaintResourceRef::image(id, 1).expect("resource"),
            SIDE,
            SIDE,
            pixels,
        )
        .expect("frame resource");
        let reference = resource.resource();
        plan.push_resource(resource).expect("resource admission");
        let placement = sytui_engine::GraphicsFramePlacement::new(id, reference, WINDOW)
            .with_source_order(order)
            .with_visible_destination(Some(WINDOW));
        plan.push_placement(placement).expect("placement admission");
    }
    plan
}

fn write(terminal: &mut NativeTerminal, cells: &str, pictures: &[u32]) -> String {
    terminal
        .write_committed_graphics_frame(
            cells.as_bytes(),
            Some(&self::pictures(pictures)),
            8,
            &AtomicBool::new(false),
        )
        .expect("graphics frame");
    output(terminal)
}

fn output(terminal: &mut NativeTerminal) -> String {
    String::from_utf8(terminal.take_output(usize::MAX).expect("output")).expect("ascii frame")
}

fn follow_up(terminal: &mut NativeTerminal) -> String {
    terminal
        .continue_waiting_frame(8, &AtomicBool::new(false), false)
        .expect("a frame waits")
        .expect("follow-up");
    output(terminal)
}

fn shown(terminal: &mut NativeTerminal) {
    assert!(write(terminal, "first", &[1]).contains("a=p,"));
    assert!(!terminal.has_waiting_frame());
}

#[test]
fn cells_of_frames_that_wait_go_out_once_and_in_order_with_the_last_picture() {
    let mut terminal = terminal();
    shown(&mut terminal);
    for cells in ["<one>", "<two>"] {
        let output = write(&mut terminal, cells, &[1, 2, 3, 4]);
        assert!(output.contains("a=t,") && !output.contains("a=p,"), "only a picture");
        assert!(!output.contains('<'), "no cells");
        assert!(terminal.pictures_pending());
    }
    let output = follow_up(&mut terminal);
    assert!(output.contains("a=p,") && output.contains("<one><two>"));
    assert!(!terminal.has_waiting_frame() && !terminal.pictures_pending());
    assert!(!write(&mut terminal, "<three>", &[1, 2, 3, 4]).contains("<two>"));
}

/// The page scrolled up by `offset` lines of four words. They are on the terminal from the first frame;
/// `seeds` are pictures it still has to get.
fn scrolled(offset: i32, seeds: &[u32]) -> sytui_engine::GraphicsFramePlan {
    let mut plan = pictures(seeds);
    for word in 0..20_u8 {
        let (line, column) = (i32::from(word / 4), i32::from(word % 4));
        let resource = sytui_engine::GraphicsFrameResource::new(
            sytui_engine::PaintResourceRef::image(900 + u64::from(word), 1).expect("resource"),
            8,
            16,
            [word, 0, 0, 255].repeat(8 * 16),
        )
        .expect("frame resource");
        let place = sytui_engine::PaintRect::new(column * 8, (line - offset) * 16, 8, 16);
        let placement = sytui_engine::GraphicsFramePlacement::new(
            900 + u64::from(word),
            resource.resource(),
            place,
        )
        .with_source_order(seeds.len() + usize::from(word))
        .with_visible_destination((place.y >= 0).then_some(place));
        plan.push_resource(resource).expect("resource admission");
        plan.push_placement(placement).expect("placement admission");
    }
    plan
}

/// The scroll offsets named by the cells in `output`, in order.
fn offsets(output: &str) -> Vec<u32> {
    output.split('<').skip(1).filter_map(|cells| cells.split_once('>')?.0.parse().ok()).collect()
}

#[test]
fn a_frame_that_waited_is_never_shown_after_a_newer_one() {
    let mut terminal = terminal();
    terminal.set_runtime_kitty_time_for_test(5000);
    let scroll = |terminal: &mut NativeTerminal, offset: i32, seeds: &[u32]| {
        terminal.begin_frame(false);
        let cells = format!("<{offset}>");
        terminal
            .write_committed_graphics_frame(
                cells.as_bytes(),
                Some(&scrolled(offset, seeds)),
                8,
                &AtomicBool::new(false),
            )
            .expect("graphics frame");
        output(terminal)
    };
    scroll(&mut terminal, 0, &[1]);
    while terminal.pictures_pending() {
        scroll(&mut terminal, 0, &[1]);
    }
    // A terminal that is quick enough for frames to wait.
    terminal.pace.answered(usize::MAX, 1);

    assert!(!scroll(&mut terminal, 1, &[1, 2, 3, 4, 5]).contains('<'), "offset 1 waits");
    assert!(!scroll(&mut terminal, 2, &[1, 2, 3, 4, 5]).contains('<'), "offset 2 takes its place");
    let mut shown = String::new();
    while terminal.has_waiting_frame() {
        shown.push_str(&follow_up(&mut terminal));
    }
    assert_eq!(offsets(&shown), [1, 2], "the cells end at the newer offset");
    assert_eq!(shown.matches("a=p,").count(), 4 + 12, "the new pictures and the words of offset 2");

    assert!(!scroll(&mut terminal, 3, &[1, 2, 3, 4, 5, 6, 7, 8]).contains('<'), "offset 3 waits");
    terminal.set_runtime_kitty_time_for_test(5500);
    assert_eq!(offsets(&scroll(&mut terminal, 4, &[1, 2, 3, 4, 5, 6, 7, 8])), [3, 4]);
    assert!(!terminal.has_waiting_frame(), "offset 4 is overdue and shown at once");
    let nothing = terminal.continue_waiting_frame(8, &AtomicBool::new(false), false);
    assert!(nothing.is_none(), "offset 3 is gone with the frame that took its place");
}

#[test]
fn a_repaint_that_clears_the_screen_does_not_repeat_the_cells_that_waited() {
    let mut terminal = terminal();
    shown(&mut terminal);
    write(&mut terminal, "<one>", &[1, 2, 3]);
    let output = write(&mut terminal, "\x1b[2J<all>", &[1, 2, 3]);
    assert!(output.contains("<all>") && !output.contains("<one>"));
    assert!(!terminal.has_waiting_frame());
}

#[test]
fn cells_that_waited_are_written_when_the_pictures_are_gone() {
    let mut terminal = terminal();
    shown(&mut terminal);
    write(&mut terminal, "<one>", &[1, 2, 3]);
    assert!(write(&mut terminal, "<two>", &[]).contains("<one><two>"));
}
