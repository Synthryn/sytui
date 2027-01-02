//! Pictures that go ahead of their frame, while the one before it stays on the screen.

use std::sync::atomic::AtomicBool;

use super::super::{NativeTerminal, PicturesAhead};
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

fn write(terminal: &mut NativeTerminal, cells: &str, seeds: &[u32]) -> String {
    terminal
        .write_committed_graphics_frame(
            cells.as_bytes(),
            Some(&pictures(seeds)),
            8,
            &AtomicBool::new(false),
        )
        .expect("graphics frame");
    output(terminal)
}

fn send_ahead(terminal: &mut NativeTerminal, seeds: &[u32]) -> PicturesAhead {
    terminal
        .send_pictures_ahead(&pictures(seeds), 8, &AtomicBool::new(false))
        .expect("pictures ahead")
}

fn output(terminal: &mut NativeTerminal) -> String {
    String::from_utf8(terminal.take_output(usize::MAX).expect("output")).expect("ascii frame")
}

#[test]
fn pictures_go_ahead_in_writes_of_their_own_and_the_frame_places_them() {
    let mut terminal = terminal();
    assert!(write(&mut terminal, "first", &[1]).contains("a=p,"));
    let seeds = [1, 2, 3, 4];
    assert_eq!(send_ahead(&mut terminal, &seeds), PicturesAhead::NotAwaited, "no one lets it");

    terminal.let_frames_wait(true);
    while send_ahead(&mut terminal, &seeds) == PicturesAhead::Sent {
        let ahead = output(&mut terminal);
        assert!(ahead.contains("a=t,") && !ahead.contains("a=p,"), "only a picture");
    }
    let frame = write(&mut terminal, "<next>", &seeds);
    assert_eq!(frame.matches("<next>").count(), 1);
    assert_eq!(frame.matches("a=p,").count(), 3);
    assert!(!terminal.pictures_pending());
}

#[test]
fn a_frame_that_clears_the_screen_waits_for_nothing() {
    let mut terminal = terminal();
    write(&mut terminal, "first", &[1]);
    terminal.let_frames_wait(true);
    terminal.note_frame_clears(true);
    assert_eq!(send_ahead(&mut terminal, &[1, 2, 3, 4]), PicturesAhead::NotAwaited);
}
