use crate::terminal::{is_high_latency_route, motion_frame_interval_ms};

#[test]
fn ssh_and_mosh_are_high_latency_even_behind_a_multiplexer() {
    let with = |names: &'static [&'static str]| move |name: &str| names.contains(&name);
    assert!(is_high_latency_route(with(&["SSH_TTY"])));
    assert!(is_high_latency_route(with(&["SSH_CONNECTION", "TMUX"])));
    assert!(is_high_latency_route(with(&["MOSH_CONNECTION"])));
    assert!(!is_high_latency_route(with(&[])));
    assert!(!is_high_latency_route(with(&["TMUX"])));
}

#[test]
fn a_slow_route_paces_motion_at_the_slow_link_interval() {
    let with = |names: &'static [&'static str]| move |name: &str| names.contains(&name);
    assert_eq!(
        motion_frame_interval_ms(with(&["SSH_TTY"])),
        sytui_terminal::HIGH_LATENCY_MOTION_FRAME_INTERVAL_MS
    );
    assert_eq!(motion_frame_interval_ms(with(&[])), sytui_terminal::MOTION_FRAME_INTERVAL_MS);
}
