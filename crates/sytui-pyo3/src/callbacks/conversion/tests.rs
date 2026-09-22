use super::*;
#[test]
fn event_view_supports_attributes_and_mapping_access() {
    Python::initialize();
    Python::attach(|py| {
        let event = CallbackEvent::from_semantic(SemanticEvent::Key {
            sequence: EventSequence::new(3).expect("sequence"),
            target: None,
            token: Some(sytui_protocol::CallbackToken::new(9).expect("token")),
            key: sytui_protocol::BoundedText::try_from_str("Enter", sytui_protocol::MAX_TEXT_BYTES)
                .expect("key"),
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        });
        assert_eq!(event.kind, "key");
        assert_eq!(event.sequence, 3);
        let value = event.__getitem__("key", py).expect("key");
        assert_eq!(value.extract::<String>(py).expect("text"), "Enter");
    });
}
