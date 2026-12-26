#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_protocol::{KeyPhase, Modifiers, PointerButton, PointerPhase, SessionId};
use sytui_terminal::{
    EventAssemblyError, InputEvent, InputParser, Key, KeyEvent, MouseAction, MousePixels,
    TerminalEventAssembler, TerminalInputEvent, TerminalSize,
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
fn pixel_reports_become_cells_and_offsets() {
    let mut parser = InputParser::with_generation(1, "r1").expect("parser");
    parser.set_mouse_pixels(Some(MousePixels { cell_width: 8, cell_height: 16, origin: 1 }));
    let mut pointers = |bytes: &[u8]| -> Vec<(MouseAction, u16, u16, u8, u8)> {
        parser
            .feed(bytes, 0)
            .events
            .into_iter()
            .map(|record| match record.event {
                InputEvent::Mouse(mouse) => {
                    (mouse.action, mouse.column, mouse.row, mouse.offset_column, mouse.offset_row)
                }
                other => panic!("expected a mouse record, got {other:?}"),
            })
            .collect()
    };

    // Pixel (13, 25) counted from 1 is 4 px into cell 1 and 8 px into row 1.
    assert_eq!(pointers(b"\x1b[<0;13;25M"), [(MouseAction::Press, 1, 1, 144, 136)]);
    // Left of and above the window is its first pixel, and leaving during a drag says nothing.
    assert_eq!(pointers(b"\x1b[<32;-30;-2M"), [(MouseAction::Motion, 0, 0, 16, 8)]);
    assert_eq!(pointers(b"\x1b[<288;-30;-2M"), []);
    assert_eq!(pointers(b"\x1b[<0;-30;-2m"), [(MouseAction::Release, 0, 0, 16, 8)]);
    assert_eq!(pointers(b"\x1b[<291;1;1M"), [(MouseAction::Leave, 0, 0, 16, 8)]);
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
