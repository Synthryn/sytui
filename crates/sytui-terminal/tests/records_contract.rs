use sytui_protocol::Modifiers;
use sytui_terminal::{
    MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, RecordParseError, TerminalSize,
    parse_mouse, parse_mouse_with_encoding, parse_resize,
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
    assert_eq!(wheel.action, MouseAction::Wheel { delta: -1 });
    let wheel = parse_mouse(b"\x1b[<65;2;2M").expect("wheel down");
    assert_eq!(wheel.button, MouseButton::None);
    assert_eq!(wheel.action, MouseAction::Wheel { delta: 1 });
    let release = parse_mouse(b"\x1b[<35;2;2m").expect("release");
    assert_eq!(release.action, MouseAction::Release);
    assert!(release.motion);
}

#[test]
fn x10_mouse_decodes_wheel_with_the_same_direction_as_sgr() {
    let wheel_up = parse_mouse(&[0x1b, b'[', b'M', 96, 33, 34]).expect("X10 wheel up");
    assert_eq!(wheel_up.button, MouseButton::None);
    assert_eq!(wheel_up.action, MouseAction::Wheel { delta: -1 });
    let wheel_down = parse_mouse(&[0x1b, b'[', b'M', 97, 33, 34]).expect("X10 wheel down");
    assert_eq!(wheel_down.button, MouseButton::None);
    assert_eq!(wheel_down.action, MouseAction::Wheel { delta: 1 });
}

#[test]
fn sgr_mouse_preserves_report_modifiers() {
    let event = parse_mouse(b"\x1b[<28;2;2M").expect("modified mouse");
    assert!(event.modifiers.contains(Modifiers::SHIFT));
    assert!(event.modifiers.contains(Modifiers::ALT));
    assert!(event.modifiers.contains(Modifiers::CONTROL));
}

#[test]
fn legacy_mouse_and_resize_records_are_bounded() {
    let legacy = parse_mouse(&[0x1b, b'[', b'M', 32, 33, 34]).expect("legacy");
    assert_eq!(legacy.button, MouseButton::Primary);
    assert_eq!((legacy.column, legacy.row), (0, 1));
    assert_eq!(parse_resize(b"\x1b[8;24;80t"), Ok(TerminalSize::new(80, 24)));
    assert_eq!(parse_resize(b"\x1b[8;0;80t"), Err(RecordParseError::InvalidValue));
}

#[test]
fn malformed_records_fail_closed_without_panicking() {
    assert_eq!(parse_mouse(b"\x1b[<0;1"), Err(RecordParseError::Unsupported));
    assert_eq!(parse_resize(b"\x1b[8;24t"), Err(RecordParseError::InvalidValue));
    assert_eq!(parse_mouse(&[b'x'; 65]), Err(RecordParseError::TooLong));
}
