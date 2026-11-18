use crate::terminal::is_high_latency_route;

#[test]
fn ssh_and_mosh_are_high_latency_even_behind_a_multiplexer() {
    let with = |names: &'static [&'static str]| move |name: &str| names.contains(&name);
    assert!(is_high_latency_route(with(&["SSH_TTY"])));
    assert!(is_high_latency_route(with(&["SSH_CONNECTION", "TMUX"])));
    assert!(is_high_latency_route(with(&["MOSH_CONNECTION"])));
    assert!(!is_high_latency_route(with(&[])));
    assert!(!is_high_latency_route(with(&["TMUX"])));
}
