use super::support::{kitty_reply, sign_of_life};
use crate::terminal::{NativeTerminal, RUNTIME_KITTY_GIVE_UP_MS};

const UPLOAD_AND_PLACE: &str = "\x1b_Ga=t,i=1;payload\x1b\\\x1b_Ga=p,q=1,i=1,p=1\x1b\\\x1b[5n";

fn slow_terminal() -> NativeTerminal {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal.vt_controls_allowed = true;
    terminal.paces_motion = true;
    terminal
}

fn at(terminal: &NativeTerminal, now_ms: u64) {
    terminal.set_runtime_kitty_time_for_test(now_ms);
}

fn answer(terminal: &mut NativeTerminal) {
    terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("answer");
}

fn pixels(terminal: &mut NativeTerminal, commands: &str) {
    terminal
        .retain_runtime_kitty_frame(
            &sytui_terminal::KittyFrameEnvelope::new(commands.to_owned().into_bytes()),
            sytui_terminal::KittyFrameBridge::new(),
            sytui_terminal::KittyFrameBridge::new(),
        )
        .expect("reply tracking");
}

fn held(terminal: &NativeTerminal, now_ms: u64) -> bool {
    terminal.motion_hold().is_some_and(|hold| hold.holds_at(now_ms))
}

/// A cell frame answered after 100 ms, so answers count as late after 300 ms.
fn answered_once() -> NativeTerminal {
    let mut terminal = slow_terminal();
    terminal.note_cell_status_query();
    at(&terminal, 100);
    answer(&mut terminal);
    terminal
}

#[test]
fn a_late_answer_holds_animation_until_it_arrives() {
    let mut terminal = answered_once();
    at(&terminal, 1_000);
    terminal.note_cell_status_query();
    assert!(!held(&terminal, 1_300));
    assert!(held(&terminal, 1_301));

    at(&terminal, 4_000);
    answer(&mut terminal);
    assert!(!held(&terminal, 4_000));
}

#[test]
fn a_pixel_frame_holds_by_its_own_query_and_an_error_only_frame_does_not() {
    let mut terminal = answered_once();
    at(&terminal, 1_000);
    pixels(&mut terminal, "\x1b_Ga=p,q=1,i=1,p=1\x1b\\");
    assert!(!held(&terminal, 2_000), "silence is the good answer to a placement");
    pixels(&mut terminal, UPLOAD_AND_PLACE);
    assert!(held(&terminal, 2_000));
}

#[test]
fn a_terminal_that_never_answered_is_not_held_and_is_not_asked_again() {
    let mut terminal = slow_terminal();
    assert!(terminal.asks_after_cell_frames());
    terminal.note_cell_status_query();
    assert!(!held(&terminal, RUNTIME_KITTY_GIVE_UP_MS - 1));
    at(&terminal, RUNTIME_KITTY_GIVE_UP_MS);
    assert!(!terminal.asks_after_cell_frames());
}

#[test]
fn a_lost_answer_ends_the_hold_after_the_give_up_time() {
    let mut terminal = answered_once();
    at(&terminal, 1_000);
    terminal.note_cell_status_query();
    assert!(held(&terminal, 1_000 + RUNTIME_KITTY_GIVE_UP_MS - 1));
    assert!(!held(&terminal, 1_000 + RUNTIME_KITTY_GIVE_UP_MS));
    at(&terminal, 1_000 + RUNTIME_KITTY_GIVE_UP_MS);
    assert!(terminal.asks_after_cell_frames(), "it has answered before");
}

#[test]
fn a_local_terminal_is_neither_asked_nor_held() {
    let mut terminal = answered_once();
    terminal.paces_motion = false;
    assert!(!terminal.asks_after_cell_frames());
    pixels(&mut terminal, UPLOAD_AND_PLACE);
    assert!(!held(&terminal, 5_000));
}

#[test]
fn the_answer_to_a_cell_frame_does_not_vouch_for_a_later_pixel_frame() {
    let mut terminal = slow_terminal();
    terminal.note_cell_status_query();
    pixels(&mut terminal, UPLOAD_AND_PLACE);
    terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK")).expect("upload answer");
    answer(&mut terminal);
    assert_eq!(terminal.runtime_kitty_frames.len(), 1, "the placement is still unanswered");
    answer(&mut terminal);
    assert!(terminal.runtime_kitty_frames.is_empty());
}

#[test]
fn an_answer_from_before_a_resize_does_not_settle_a_later_query() {
    let mut terminal = answered_once();
    at(&terminal, 1_000);
    terminal.note_cell_status_query();
    let early = sign_of_life(7, "kitty");
    terminal.resize(12, 5).expect("resize");
    terminal.note_cell_status_query();

    terminal.observe_probe_record(&early).expect("answer to the first query");
    assert!(held(&terminal, 2_000), "the query after the resize is still open");
    terminal.observe_probe_record(&early).expect("a stray old answer");
    assert!(held(&terminal, 2_000));
}
