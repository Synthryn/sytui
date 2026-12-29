use crate::terminal::NativeTerminal;

fn pass_time(terminal: &mut NativeTerminal) -> bool {
    let Some(wait) = terminal.next_runtime_kitty_reply_deadline() else {
        return false;
    };
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).unwrap());
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    true
}

#[test]
fn the_first_frame_is_held_while_the_start_up_proof_runs() {
    let terminal = NativeTerminal::new_probing_for_test();
    assert_eq!(terminal.observation().graphics_proof, "holding");
}

#[test]
fn a_silent_terminal_settles_on_cells() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    for _ in 0..64 {
        if !pass_time(&mut terminal) {
            break;
        }
    }
    assert_eq!(terminal.observation().graphics_proof, "cells");
}

#[test]
fn a_refusal_settles_on_cells_and_a_later_proof_takes_it_back() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.disable_graphics_probes();
    assert_eq!(terminal.observation().graphics_proof, "cells");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 80, 24, 8, 16, 640, 384)
        .expect("late proof");
    terminal.clear_cursor_probe();
    assert_eq!(terminal.observation().graphics_proof, "open");
}

#[test]
fn a_lost_route_stays_pending_until_the_first_new_question_fails() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.disable_graphics_probes();
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let painted = terminal.graphics_route();
    terminal.note_painted_frame(painted, true);
    terminal
        .retain_runtime_kitty_frame(
            &sytui_terminal::KittyFrameEnvelope::new(b"\x1b_Ga=t,i=1;payload\x1b\\".to_vec()),
            sytui_terminal::KittyFrameBridge::new(),
            sytui_terminal::KittyFrameBridge::new(),
        )
        .expect("reply tracking");
    for _ in 0..2 {
        assert!(pass_time(&mut terminal), "the upload has a deadline");
    }
    assert!(!terminal.renders_kitty_graphics());
    let _ = terminal.take_output(usize::MAX).expect("cleanup");
    assert_eq!(terminal.observation().graphics_proof, "open", "a new question is still to come");
    assert!(pass_time(&mut terminal), "a new question is due");
    assert_eq!(terminal.observation().graphics_proof, "open", "the new question is running");
    for _ in 0..64 {
        if terminal.observation().graphics_proof == "cells" {
            return;
        }
        assert!(pass_time(&mut terminal), "the question has a deadline");
    }
    panic!("a silent terminal never settles");
}
