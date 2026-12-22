use super::*;

#[test]
fn native_deadline_reports_rust_selected_escape_and_sequence_windows() {
    let session = NativeSession::new_headless_handle();
    assert!(session.set_standalone_escape_timeout_handle(0).is_err());
    session.set_standalone_escape_timeout_handle(125).expect("configure timeout");
    {
        let mut state = session.state.lock().expect("state");
        assert_eq!(
            state.input_parser.feed(b"\x1b", 100).events,
            [] as [sytui_terminal::TerminalInputEvent; 0]
        );
    };
    let escape = session.pending_input_deadline_handle().expect("escape deadline");
    assert!(escape.pending);
    assert_eq!(escape.timeout_ms, 125);
    assert_eq!(escape.origin, 100);
    {
        let mut state = session.state.lock().expect("state");
        assert_eq!(
            state.input_parser.feed(b"[", 200).events,
            [] as [sytui_terminal::TerminalInputEvent; 0]
        );
    };
    let sequence = session.pending_input_deadline_handle().expect("sequence deadline");
    assert!(sequence.pending);
    assert_eq!(sequence.timeout_ms, 5_000);
    assert_eq!(sequence.origin, 200);
    {
        let mut state = session.state.lock().expect("state");
        let events = state.input_parser.feed(b"A\x1b", 1_000).events;
        assert_eq!(events.len(), 1);
    };
    let fresh = session.pending_input_deadline_handle().expect("fresh escape deadline");
    assert!(fresh.pending);
    assert_eq!(fresh.origin, 1_000);
    assert_eq!(fresh.timeout_ms, 125);
    {
        let mut state = session.state.lock().expect("state");
        let events = state.input_parser.feed(b"x", 1_050).events;
        assert_eq!(events.len(), 1);
        assert!(matches!(
            &events[0].event,
            InputEvent::Key(key) if key.key == sytui_terminal::Key::Character('x')
                && key.modifiers.bits() == sytui_protocol::Modifiers::ALT
        ));
    };
    session.dispose_handle().expect("dispose");
}

#[test]
fn an_escape_read_before_a_resize_is_delivered_when_its_window_ends() {
    let session = NativeSession::new_headless_handle();
    assert_eq!(session.feed_input_handle(b"\x1b").expect("escape"), 0);
    session.resize_handle(150, 44).expect("resize");
    let deadline = session.pending_input_deadline_handle().expect("deadline");
    assert!(deadline.pending, "the resize must not drop the pending Escape");
    let flushed = session.advance_input_handle(&deadline.generation.to_string()).expect("advance");
    assert_eq!(flushed.count, 1, "the Escape key is delivered");
}

#[test]
fn a_paste_window_restarts_per_read_and_a_stalled_paste_releases_the_keyboard() {
    let session = NativeSession::new_headless_handle();
    assert_eq!(session.feed_input_handle(b"\x1b[200~head").expect("paste"), 0);
    let first = session.pending_input_deadline_handle().expect("paste deadline");
    assert_eq!(session.feed_input_handle(b"more").expect("chunk"), 0);
    let second = session.pending_input_deadline_handle().expect("paste deadline");
    assert!(second.origin > first.origin, "each read restarts the window");
    session.advance_input_handle(&second.generation.to_string()).expect("abort");
    let recovery = session.pending_input_deadline_handle().expect("recovery deadline");
    assert!(recovery.pending, "the discard needs a timer: session time only moves with reads");
    assert_eq!(recovery.timeout_ms, 5_000);
    session.advance_input_handle(&recovery.generation.to_string()).expect("expire");
    assert!(!session.pending_input_deadline_handle().expect("idle").pending);
    assert_eq!(session.feed_input_handle(b"x").expect("typing"), 1);
    session.dispose_handle().expect("dispose");
}
