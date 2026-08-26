#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_protocol::{PointerPhase, SessionId};
use sytui_terminal::{EventAssemblyError, Key, TerminalEventAssembler, TerminalSize};

fn assembler() -> TerminalEventAssembler {
    TerminalEventAssembler::new(SessionId::new(1).expect("session")).expect("assembler")
}

#[test]
fn keys_become_bounded_ordered_protocol_events() {
    let mut assembler = assembler();
    let key = assembler.key(Key::Character('界')).expect("key");
    assert_eq!(key.sequence().get(), 1);
    let sytui_protocol::SemanticEvent::Key { key, text, .. } = key else {
        panic!("expected key event")
    };
    assert_eq!(key.as_str(), "界");
    assert_eq!(text.expect("text").as_str(), "界");
}

#[test]
fn mouse_and_resize_events_preserve_order_and_contact_semantics() {
    let mut assembler = assembler();
    let mouse = assembler.mouse(b"\x1b[<0;4;3M").expect("mouse");
    let resize = assembler.resize_size(TerminalSize::new(80, 24)).expect("resize");
    assert_eq!(mouse.sequence().get(), 1);
    assert_eq!(resize.sequence().get(), 2);
    let sytui_protocol::SemanticEvent::Pointer { phase, .. } = mouse else {
        panic!("expected pointer event")
    };
    assert_eq!(phase, PointerPhase::Press);
}

#[test]
fn event_batch_codec_round_trips_without_routing_callbacks() {
    let mut assembler = assembler();
    let events = vec![
        assembler.key(Key::Enter).expect("enter"),
        assembler.mouse(b"\x1b[<65;2;2M").expect("wheel"),
    ];
    let batch = assembler.batch(events).expect("batch");
    let decoded =
        sytui_protocol::EventBatch::decode(&batch.encode().expect("encode")).expect("decode");
    assert_eq!(decoded.events().len(), 2);
    assert!(matches!(
        decoded.events()[1],
        sytui_protocol::SemanticEvent::Pointer { phase: PointerPhase::Wheel, .. }
    ));
}

#[test]
fn malformed_terminal_records_are_reported_at_the_boundary() {
    let mut assembler = assembler();
    assert!(matches!(assembler.mouse(b"bad"), Err(EventAssemblyError::Record(_))));
}
