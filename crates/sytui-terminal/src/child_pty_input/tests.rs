use super::*;

#[test]
fn route_focus_and_capture_state_release_together() {
    let mut bridge = ChildPtyInputBridge::new();
    bridge.mounted = true;
    assert_eq!(bridge.capture(1), Err(ChildPtyInputError::Unfocused));
    bridge.set_focus(true);
    for pointer in 1..=MAX_CHILD_PTY_POINTER_CAPTURES as u64 {
        bridge.capture(pointer).expect("capture");
    }
    assert_eq!(bridge.capture_count(), MAX_CHILD_PTY_POINTER_CAPTURES);
    assert_eq!(
        bridge.capture(MAX_CHILD_PTY_POINTER_CAPTURES as u64 + 1),
        Err(ChildPtyInputError::CaptureLimit {
            actual: MAX_CHILD_PTY_POINTER_CAPTURES + 1,
            maximum: MAX_CHILD_PTY_POINTER_CAPTURES,
        })
    );
    bridge.set_focus(false);
    assert!(bridge.is_mounted());
    assert!(!bridge.is_focused());
    assert_eq!(bridge.capture_count(), 0);
}

#[test]
fn stale_route_is_rejected_before_input_encoding() {
    let bridge = ChildPtyInputBridge::for_generation(2, "new");
    let record = TerminalInputEvent {
        session_generation: 2,
        route_generation: String::from("old"),
        event: InputEvent::Text(String::from("x")),
    };
    assert!(matches!(
        bridge.check_generation_values(record.session_generation, &record.route_generation),
        Err(ChildPtyInputError::StaleRoute { .. })
    ));
}
