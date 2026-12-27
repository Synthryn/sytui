use sytui_protocol::Modifiers;
use sytui_terminal::{
    MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, RecordParseError, parse_mouse,
    parse_mouse_with_encoding,
};

#[test]
fn sgr_mouse_preserves_primary_press_and_zero_based_coordinates() {
    let event = parse_mouse(b"\x1b[<0;12;4M").expect("SGR mouse");
    assert_eq!(event.button, MouseButton::Primary);
    assert_eq!(event.action, MouseAction::Press);
    assert_eq!((event.column, event.row), (11, 3));
    assert!(!event.motion);
    assert_eq!(event.encoding, MouseEncoding::Sgr);
    assert_eq!(event.coordinate_unit, MouseCoordinateUnit::Cell);
}

#[test]
fn pixel_mouse_requires_explicit_encoding_provenance() {
    let event = parse_mouse_with_encoding(b"\x1b[<0;240;120M", MouseEncoding::SgrPixels)
        .expect("pixel mouse");
    assert_eq!(event.encoding, MouseEncoding::SgrPixels);
    assert_eq!(event.coordinate_unit, MouseCoordinateUnit::Pixel);
}

#[test]
fn sgr_mouse_decodes_wheel_release_and_motion() {
    let wheel = parse_mouse(b"\x1b[<64;2;2M").expect("wheel up");
    assert_eq!(wheel.button, MouseButton::None);
    assert_eq!(wheel.action, MouseAction::Wheel { delta: -1, delta_column: 0 });
    let wheel = parse_mouse(b"\x1b[<65;2;2M").expect("wheel down");
    assert_eq!(wheel.button, MouseButton::None);
    assert_eq!(wheel.action, MouseAction::Wheel { delta: 1, delta_column: 0 });
    let release = parse_mouse(b"\x1b[<32;2;2m").expect("release");
    assert_eq!(release.action, MouseAction::Release);
    assert!(release.motion);
    let hover = parse_mouse(b"\x1b[<35;2;2m").expect("console host move");
    assert_eq!(hover.action, MouseAction::Motion);
    assert_eq!(hover.button, MouseButton::None);
}

#[test]
fn x10_mouse_decodes_wheel_with_the_same_direction_as_sgr() {
    let wheel_up = parse_mouse(&[0x1b, b'[', b'M', 96, 33, 34]).expect("X10 wheel up");
    assert_eq!(wheel_up.button, MouseButton::None);
    assert_eq!(wheel_up.action, MouseAction::Wheel { delta: -1, delta_column: 0 });
    let wheel_down = parse_mouse(&[0x1b, b'[', b'M', 97, 33, 34]).expect("X10 wheel down");
    assert_eq!(wheel_down.button, MouseButton::None);
    assert_eq!(wheel_down.action, MouseAction::Wheel { delta: 1, delta_column: 0 });
}

#[test]
fn wheel_left_and_right_reports_are_horizontal_in_both_encodings() {
    // A trackpad gesture mixes these into vertical scrolling; read as up/down they shake the page.
    let left = MouseAction::Wheel { delta: 0, delta_column: -1 };
    let right = MouseAction::Wheel { delta: 0, delta_column: 1 };
    assert_eq!(parse_mouse(b"\x1b[<66;2;2M").expect("wheel left").action, left);
    assert_eq!(parse_mouse(b"\x1b[<67;2;2M").expect("wheel right").action, right);
    assert_eq!(parse_mouse(&[0x1b, b'[', b'M', 98, 33, 34]).expect("X10 left").action, left);
    assert_eq!(parse_mouse(&[0x1b, b'[', b'M', 99, 33, 34]).expect("X10 right").action, right);
}

#[test]
fn sgr_mouse_preserves_report_modifiers() {
    let event = parse_mouse(b"\x1b[<28;2;2M").expect("modified mouse");
    assert!(event.modifiers.contains(Modifiers::SHIFT));
    assert!(event.modifiers.contains(Modifiers::ALT));
    assert!(event.modifiers.contains(Modifiers::CONTROL));
}

#[test]
fn legacy_mouse_records_are_bounded() {
    let legacy = parse_mouse(&[0x1b, b'[', b'M', 32, 33, 34]).expect("legacy");
    assert_eq!(legacy.button, MouseButton::Primary);
    assert_eq!((legacy.column, legacy.row), (0, 1));
}

#[test]
fn malformed_records_fail_closed_without_panicking() {
    assert_eq!(parse_mouse(b"\x1b[<0;1"), Err(RecordParseError::Unsupported));
    assert_eq!(parse_mouse(&[b'x'; 65]), Err(RecordParseError::TooLong));
}

#[test]
fn buttonless_motion_is_motion_in_every_mouse_encoding() {
    // SGR code 35 = motion bit (32) + no-button (3); the hex of the observed
    // PTY receipt was 1b5b3c33353b34303b31334d.
    let sgr = parse_mouse(b"\x1b[<35;40;13M").expect("SGR hover");
    assert_eq!(sgr.action, MouseAction::Motion);
    assert_eq!(sgr.button, MouseButton::None);
    assert!(sgr.motion);
    assert_eq!((sgr.column, sgr.row), (39, 12));

    // X10 hover reports code 35 + 32 = 67 ('C').
    let x10 = parse_mouse(b"\x1b[MC\x48\x2d").expect("X10 hover");
    assert_eq!(x10.action, MouseAction::Motion);
    assert_eq!(x10.button, MouseButton::None);
    assert!(x10.motion);
}

#[test]
fn release_encodings_stay_release() {
    let sgr_final = parse_mouse(b"\x1b[<0;40;13m").expect("SGR release");
    assert_eq!(sgr_final.action, MouseAction::Release);
    let sgr_final_motion = parse_mouse(b"\x1b[<32;40;13m").expect("SGR drag release");
    assert_eq!(sgr_final_motion.action, MouseAction::Release);
    let x10 = parse_mouse(b"\x1b[M#\x48\x2d").expect("X10 release");
    assert_eq!(x10.action, MouseAction::Release);
}

#[test]
fn streaming_parser_keeps_buttonless_motion_distinct_from_release() {
    use sytui_terminal::{InputEvent, InputParser};

    let mut parser = InputParser::new();
    let mut actions = Vec::new();
    for bytes in
        [&b"\x1b[<35;40;13M"[..], b"\x1b[<0;40;13m", b"\x1b[MC\x48\x2d", b"\x1b[M#\x48\x2d"]
    {
        for record in parser.feed(bytes, 0).events {
            let InputEvent::Mouse(mouse) = record.event else { panic!("expected mouse event") };
            actions.push(mouse.action);
        }
    }
    assert_eq!(
        actions,
        [MouseAction::Motion, MouseAction::Release, MouseAction::Motion, MouseAction::Release]
    );
}

#[test]
fn extended_buttons_do_not_decode_as_primary() {
    let event = parse_mouse(b"\x1b[<128;5;5M").expect("SGR mouse");
    assert_eq!(event.button, MouseButton::None);
}
