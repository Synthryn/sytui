use super::*;

/// The probe generation the session's input parser stamps replies with.
fn reply_generation(session: &NativeSession) -> u64 {
    session.state.lock().assert_value("session state").input_parser.session_generation()
}

fn set_probes(session: &NativeSession, in_flight: bool, last_resize: Option<(u16, u16)>) {
    let mut state = session.state.lock().assert_value("session state");
    state.startup_probes_in_flight = in_flight;
    state.last_resize = last_resize;
}

/// The size the worker published is the size the startup probes were armed with, so a resize to
/// it while they wait must not fence the replies on their way back.
#[test]
pub(super) fn resize_to_the_probed_size_keeps_replies_in_flight_valid() {
    let session = NativeSession::with_event_limit(8);
    let initial = session.terminal_observation_handle().expect("observation").expect("worker");
    let before = reply_generation(&session);
    set_probes(&session, true, None);

    let ack = session.resize_handle(initial.columns, initial.rows).expect("same-size resize");
    wait_for_ready_input(&session);

    assert_eq!(reply_generation(&session), before);
    assert_eq!((ack.columns, ack.rows), (initial.columns, initial.rows));
    let observation = session.terminal_observation_handle().expect("observation").expect("worker");
    assert_eq!(observation.resize_generation, initial.resize_generation);
}

/// A different size changes what the probes measure: the replies asked under the old size are
/// fenced and the terminal restarts its chain.
#[test]
pub(super) fn resize_to_another_size_fences_replies_in_flight() {
    let session = NativeSession::with_event_limit(8);
    let initial = session.terminal_observation_handle().expect("observation").expect("worker");
    let before = reply_generation(&session);
    set_probes(&session, true, None);

    session.resize_handle(initial.columns + 20, initial.rows + 5).expect("resize");
    wait_for_ready_input(&session);

    assert_eq!(reply_generation(&session), before + 1);
    let observation = session.terminal_observation_handle().expect("observation").expect("worker");
    assert_ne!(observation.resize_generation, initial.resize_generation);
}

/// Once the startup probes settled, a resize re-probes even at the same cell size: the pixel
/// geometry can change under an unchanged grid.
#[test]
pub(super) fn resize_after_the_probes_settled_re_probes_at_the_same_size() {
    let session = NativeSession::with_event_limit(8);
    let initial = session.terminal_observation_handle().expect("observation").expect("worker");
    let before = reply_generation(&session);
    set_probes(&session, false, None);

    session.resize_handle(initial.columns, initial.rows).expect("same-size resize");
    wait_for_ready_input(&session);

    assert_eq!(reply_generation(&session), before + 1);
    let observation = session.terminal_observation_handle().expect("observation").expect("worker");
    assert_ne!(observation.resize_generation, initial.resize_generation);
}

/// A resize admitted behind another one compares against that one, not against the size the
/// worker has published so far: the terminal may have gone to another size and come back.
#[test]
pub(super) fn resize_back_to_the_probed_size_behind_a_queued_resize_still_fences() {
    let session = NativeSession::with_event_limit(8);
    let initial = session.terminal_observation_handle().expect("observation").expect("worker");
    let before = reply_generation(&session);
    let queued = (u16::try_from(initial.columns + 20).expect("columns"), 29);
    set_probes(&session, true, Some(queued));

    session.resize_handle(initial.columns, initial.rows).expect("resize back");
    wait_for_ready_input(&session);

    assert_eq!(reply_generation(&session), before + 1);
}
