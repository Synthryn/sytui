#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_protocol::{KeyPhase, Modifiers, PointerButton, PointerPhase, SessionId};
use sytui_terminal::{
    AssembledInput, CellDimensions, EventAssemblyError, InputEvent, Key, KeyEvent, MouseEncoding,
    ProbeGeneration, TerminalEventAssembler, TerminalInputEvent, TerminalSize,
    parse_mouse_with_encoding,
};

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
fn assembled_sgr_wheel_matches_the_host_direction_and_button_contract() {
    let mut assembler = assembler();
    let up = assembler.mouse(b"\x1b[<64;4;3M").expect("wheel up");
    let down = assembler.mouse(b"\x1b[<65;4;3M").expect("wheel down");

    let sytui_protocol::SemanticEvent::Pointer {
        phase: up_phase,
        button: up_button,
        delta_row: up_delta,
        ..
    } = up
    else {
        panic!("expected wheel up event")
    };
    let sytui_protocol::SemanticEvent::Pointer {
        phase: down_phase,
        button: down_button,
        delta_row: down_delta,
        ..
    } = down
    else {
        panic!("expected wheel down event")
    };

    assert_eq!((up_phase, up_button, up_delta), (PointerPhase::Wheel, PointerButton::None, -1));
    assert_eq!(
        (down_phase, down_button, down_delta),
        (PointerPhase::Wheel, PointerButton::None, 1)
    );
}

#[test]
fn pixel_mouse_assembly_converts_current_geometry_and_rejects_stale_geometry() {
    let mut event_assembler = assembler();
    event_assembler.set_mouse_geometry(
        ProbeGeneration::new(0, "0").expect("generation"),
        CellDimensions::new(8, 16),
    );
    let pixel = parse_mouse_with_encoding(b"\x1b[<0;241;129M", MouseEncoding::SgrPixels)
        .expect("pixel mouse");
    let input_result = event_assembler
        .assemble(TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Mouse(pixel),
        })
        .expect("pixel event");
    let AssembledInput::Protocol(events) = input_result else { panic!("expected protocol event") };
    assert!(matches!(
        events.as_slice(),
        [sytui_protocol::SemanticEvent::Pointer { column: 30, row: 8, .. }]
    ));

    event_assembler.resize_size(TerminalSize::new(80, 24)).expect("resize");
    let stale = event_assembler.assemble(TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Mouse(pixel),
    });
    assert_eq!(stale, Err(EventAssemblyError::PixelGeometryUnavailable));

    event_assembler.set_mouse_geometry(
        ProbeGeneration::new(1, "0").expect("resized generation"),
        CellDimensions::new(8, 16),
    );
    let resized = event_assembler.assemble(TerminalInputEvent {
        session_generation: 1,
        route_generation: String::from("0"),
        event: InputEvent::Mouse(pixel),
    });
    resized.unwrap();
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

#[test]
fn key_assembly_preserves_modifiers_and_phase() {
    let mut assembler = assembler();
    let event = assembler
        .key_event(&KeyEvent {
            key: Key::Up,
            modifiers: Modifiers::new(Modifiers::SHIFT | Modifiers::CONTROL).expect("modifiers"),
            protocol: sytui_terminal::KeyboardProtocol::Classic,
            phase: KeyPhase::Repeat,
            shifted_key: None,
            base_layout_key: None,
            keypad: false,
            text: None,
        })
        .expect("key");
    let sytui_protocol::SemanticEvent::Key { modifiers, phase, .. } = event else {
        panic!("expected key event")
    };
    assert_eq!(modifiers.bits(), Modifiers::SHIFT | Modifiers::CONTROL);
    assert_eq!(phase, KeyPhase::Repeat);
}

#[test]
fn terminal_only_records_are_retained_by_assembly() {
    let mut assembler = assembler();
    let record = TerminalInputEvent {
        session_generation: 1,
        route_generation: String::from("route-2"),
        event: InputEvent::Paste(String::from("draft")),
    };
    assert!(matches!(
        assembler.assemble(record).expect("paste record"),
        sytui_terminal::AssembledInput::Terminal { event: InputEvent::Paste(text), .. }
            if text == "draft"
    ));
}
