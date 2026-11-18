//! Encoding of semantic keys, text and paste into bytes a child terminal understands.

use sytui_protocol::{KeyPhase, Modifiers};

use crate::{
    ChildVtModel, Key, KeyEvent, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding,
    MouseEvent,
};

use super::ChildPtyInputError;

const PASTE_START: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";

pub(super) fn encode_key(
    event: &KeyEvent,
    model: &ChildVtModel,
    maximum: usize,
) -> Result<Vec<u8>, ChildPtyInputError> {
    if let Some(text) = event.text.as_deref() {
        if !event.is_enhanced() || !associated_text_agrees(&event.key, text) {
            return Err(ChildPtyInputError::AssociatedTextMismatch);
        }
        if text.len() > maximum {
            return Err(ChildPtyInputError::InputLimit { actual: text.len(), maximum });
        }
    }
    if matches!(event.phase, KeyPhase::Release) {
        return Ok(Vec::new());
    }
    let mut bytes = Vec::new();
    match &event.key {
        Key::Character(character) => {
            let text = event.text.as_deref().unwrap_or("");
            if text.is_empty() {
                encode_character(*character, event.modifiers, &mut bytes)?;
            } else {
                encode_text(text.as_bytes(), event.modifiers, &mut bytes)?;
            }
        }
        Key::Control(character) => encode_control(*character, event.modifiers, &mut bytes)?,
        Key::Enter => encode_shortcut(b'\r', event.modifiers, &mut bytes),
        Key::Escape => encode_shortcut(0x1b, event.modifiers, &mut bytes),
        Key::Backspace => encode_shortcut(0x7f, event.modifiers, &mut bytes),
        Key::Tab if event.modifiers.contains(Modifiers::SHIFT) => {
            encode_csi_key(b'Z', None, event.modifiers, &mut bytes);
        }
        Key::Tab => encode_shortcut(b'\t', event.modifiers, &mut bytes),
        Key::Up => encode_cursor_key(b'A', event.modifiers, model.mode(true, 1), &mut bytes),
        Key::Down => encode_cursor_key(b'B', event.modifiers, model.mode(true, 1), &mut bytes),
        Key::Right => encode_cursor_key(b'C', event.modifiers, model.mode(true, 1), &mut bytes),
        Key::Left => encode_cursor_key(b'D', event.modifiers, model.mode(true, 1), &mut bytes),
        Key::Home => encode_cursor_key(b'H', event.modifiers, model.mode(true, 1), &mut bytes),
        Key::End => encode_cursor_key(b'F', event.modifiers, model.mode(true, 1), &mut bytes),
        Key::Insert => encode_csi_key(b'~', Some(2), event.modifiers, &mut bytes),
        Key::Delete => encode_csi_key(b'~', Some(3), event.modifiers, &mut bytes),
        Key::PageUp => encode_csi_key(b'~', Some(5), event.modifiers, &mut bytes),
        Key::PageDown => encode_csi_key(b'~', Some(6), event.modifiers, &mut bytes),
        Key::Previous => encode_csi_key(b'Z', None, event.modifiers, &mut bytes),
        Key::Function(number) => encode_function(*number, event.modifiers, &mut bytes)?,
        Key::Named(_) => return Err(ChildPtyInputError::UnsupportedKey),
    }
    bounded(bytes, maximum)
}

fn associated_text_agrees(key: &Key, text: &str) -> bool {
    match key {
        Key::Character(_) => true,
        Key::Enter => text == "\n",
        Key::Tab => text == "\t",
        _ => false,
    }
}

fn encode_text(
    text: &[u8],
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    validate_text(text)?;
    if modifiers.contains(Modifiers::CONTROL) {
        if text.len() == 1 {
            let character = char::from(text[0]);
            return encode_control(character, modifiers, bytes);
        }
        return Err(ChildPtyInputError::UnsupportedKey);
    }
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    bytes.extend_from_slice(text);
    Ok(())
}

fn encode_character(
    character: char,
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if character.is_control() {
        return Err(ChildPtyInputError::UnprovenControl);
    }
    if modifiers.contains(Modifiers::CONTROL) {
        return encode_control(character, modifiers, bytes);
    }
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    let mut encoded = [0_u8; 4];
    bytes.extend_from_slice(character.encode_utf8(&mut encoded).as_bytes());
    Ok(())
}

fn encode_control(
    character: char,
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    let Some(control) = control_byte(character) else {
        return Err(ChildPtyInputError::UnsupportedKey);
    };
    bytes.push(control);
    Ok(())
}

fn encode_shortcut(byte: u8, modifiers: Modifiers, bytes: &mut Vec<u8>) {
    if modifiers.contains(Modifiers::ALT) || modifiers.contains(Modifiers::META) {
        bytes.push(0x1b);
    }
    bytes.push(byte);
}

fn encode_cursor_key(final_byte: u8, modifiers: Modifiers, application: bool, bytes: &mut Vec<u8>) {
    if application && modifier_code(modifiers).is_none() {
        bytes.extend_from_slice(b"\x1bO");
        bytes.push(final_byte);
    } else {
        encode_csi_key(final_byte, None, modifiers, bytes);
    }
}

fn encode_csi_key(final_byte: u8, number: Option<u8>, modifiers: Modifiers, bytes: &mut Vec<u8>) {
    let modifier = modifier_code(modifiers);
    bytes.extend_from_slice(b"\x1b[");
    match (number, modifier) {
        (Some(number), Some(modifier)) => {
            bytes.extend_from_slice(number.to_string().as_bytes());
            bytes.extend_from_slice(b";");
            bytes.extend_from_slice(modifier.to_string().as_bytes());
            bytes.push(final_byte);
        }
        (Some(number), None) => {
            bytes.extend_from_slice(number.to_string().as_bytes());
            bytes.push(final_byte);
        }
        (None, Some(modifier)) => {
            bytes.extend_from_slice(b"1;");
            bytes.extend_from_slice(modifier.to_string().as_bytes());
            bytes.push(final_byte);
        }
        (None, None) => bytes.push(final_byte),
    }
}

fn encode_function(
    number: u8,
    modifiers: Modifiers,
    bytes: &mut Vec<u8>,
) -> Result<(), ChildPtyInputError> {
    if !(1..=12).contains(&number) {
        return Err(ChildPtyInputError::UnsupportedKey);
    }
    let finals = *b"PQRS";
    if let Some(final_byte) = finals.get(usize::from(number - 1)) {
        let modifier = modifier_code(modifiers);
        if let Some(modifier) = modifier {
            bytes.extend_from_slice(b"\x1b[1;");
            bytes.extend_from_slice(modifier.to_string().as_bytes());
            bytes.push(*final_byte);
        } else {
            bytes.extend_from_slice(b"\x1bO");
            bytes.push(*final_byte);
        }
        return Ok(());
    }
    let number = [15, 17, 18, 19, 20, 21, 23, 24][usize::from(number - 5)];
    encode_csi_key(b'~', Some(number), modifiers, bytes);
    Ok(())
}

fn modifier_code(modifiers: Modifiers) -> Option<u8> {
    let mut code = 1_u8;
    if modifiers.contains(Modifiers::SHIFT) {
        code = code.saturating_add(1);
    }
    if modifiers.contains(Modifiers::ALT) {
        code = code.saturating_add(2);
    }
    if modifiers.contains(Modifiers::CONTROL) {
        code = code.saturating_add(4);
    }
    if modifiers.contains(Modifiers::META) {
        code = code.saturating_add(8);
    }
    (code > 1).then_some(code)
}

fn control_byte(character: char) -> Option<u8> {
    if character.is_ascii_alphabetic() {
        let character = u8::try_from(u32::from(character)).ok()?;
        return Some(character.to_ascii_uppercase() - b'@');
    }
    match character {
        ' ' | '0' => Some(0),
        '[' => Some(0x1b),
        '\\' => Some(0x1c),
        ']' => Some(0x1d),
        '^' => Some(0x1e),
        '_' => Some(0x1f),
        '?' => Some(0x7f),
        _ => None,
    }
}

pub(super) fn validate_text(text: &[u8]) -> Result<(), ChildPtyInputError> {
    if text.iter().any(|byte| *byte < 0x20 || *byte == 0x7f || *byte == 0x1b) {
        return Err(ChildPtyInputError::UnprovenControl);
    }
    Ok(())
}

pub(super) fn encode_paste(text: &str, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    if text.as_bytes().windows(PASTE_END.len()).any(|window| window == PASTE_END) {
        return Err(ChildPtyInputError::PasteDelimiter);
    }
    let Some(length) = PASTE_START
        .len()
        .checked_add(text.len())
        .and_then(|length| length.checked_add(PASTE_END.len()))
    else {
        return Err(ChildPtyInputError::InputLimit { actual: usize::MAX, maximum });
    };
    if length > maximum {
        return Err(ChildPtyInputError::InputLimit { actual: length, maximum });
    }
    let mut bytes = Vec::with_capacity(length);
    bytes.extend_from_slice(PASTE_START);
    bytes.extend_from_slice(text.as_bytes());
    bytes.extend_from_slice(PASTE_END);
    Ok(bytes)
}

pub(super) fn encode_mouse(
    event: &MouseEvent,
    model: &ChildVtModel,
    maximum: usize,
) -> Result<Vec<u8>, ChildPtyInputError> {
    if matches!(event.coordinate_unit, MouseCoordinateUnit::Pixel)
        || matches!(event.encoding, MouseEncoding::SgrPixels)
    {
        return Err(ChildPtyInputError::UnsupportedMouseCoordinates);
    }
    if matches!(event.coordinate_unit, MouseCoordinateUnit::Unknown)
        || matches!(event.encoding, MouseEncoding::Unknown)
    {
        return Err(ChildPtyInputError::UnsupportedMouseCoordinates);
    }
    let motion = matches!(event.action, MouseAction::Motion) || event.motion;
    let tracking = if motion {
        model.mode(true, 1003)
            || (model.mode(true, 1002) && !matches!(event.button, MouseButton::None))
    } else {
        model.mode(true, 1000) || model.mode(true, 1002) || model.mode(true, 1003)
    };
    if !tracking {
        return Err(ChildPtyInputError::MouseUnavailable);
    }
    if model.mode(true, 1016) {
        return Err(ChildPtyInputError::UnsupportedMouseEncoding);
    }
    if model.mode(true, 1015) && !model.mode(true, 1006) {
        return Err(ChildPtyInputError::UnsupportedMouseEncoding);
    }
    if model.mode(true, 1006) {
        encode_sgr_mouse(event, maximum)
    } else {
        encode_x10_mouse(event, maximum)
    }
}

fn encode_sgr_mouse(event: &MouseEvent, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    let column = event.column.checked_add(1).ok_or(ChildPtyInputError::MouseCoordinateLimit)?;
    let row = event.row.checked_add(1).ok_or(ChildPtyInputError::MouseCoordinateLimit)?;
    let code = mouse_code(event, button_code(event.button));
    let final_byte = if matches!(event.action, MouseAction::Release) { 'm' } else { 'M' };
    let encoded = format!("\x1b[<{code};{column};{row}{final_byte}");
    bounded(encoded.into_bytes(), maximum)
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn encode_x10_mouse(event: &MouseEvent, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    if event.column > 222 || event.row > 222 {
        return Err(ChildPtyInputError::MouseCoordinateLimit);
    }
    let code = mouse_code(event, 3);
    let Some(code) = code.checked_add(32) else {
        return Err(ChildPtyInputError::MouseCoordinateLimit);
    };
    let code = u8::try_from(code).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?;
    let mut encoded = Vec::with_capacity(6);
    encoded.extend_from_slice(b"\x1b[M");
    encoded.push(code);
    encoded.push(
        u8::try_from(event.column + 33).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?,
    );
    encoded
        .push(u8::try_from(event.row + 33).map_err(|_| ChildPtyInputError::MouseCoordinateLimit)?);
    bounded(encoded, maximum)
}

fn mouse_code(event: &MouseEvent, release_code: u16) -> u16 {
    let mut code = match event.action {
        MouseAction::Wheel { delta_column, .. } if delta_column != 0 => {
            0x42 | u16::from(delta_column > 0)
        }
        MouseAction::Wheel { delta, .. } => 0x40 | u16::from(delta > 0),
        MouseAction::Release => release_code,
        _ => button_code(event.button),
    };
    if matches!(event.action, MouseAction::Motion) || event.motion {
        code |= 32;
    }
    if event.modifiers.contains(Modifiers::SHIFT) {
        code |= 4;
    }
    if event.modifiers.contains(Modifiers::ALT) || event.modifiers.contains(Modifiers::META) {
        code |= 8;
    }
    if event.modifiers.contains(Modifiers::CONTROL) {
        code |= 16;
    }
    code
}

fn button_code(button: MouseButton) -> u16 {
    match button {
        MouseButton::Primary => 0,
        MouseButton::Middle => 1,
        MouseButton::Secondary => 2,
        MouseButton::None => 3,
    }
}

fn bounded(bytes: Vec<u8>, maximum: usize) -> Result<Vec<u8>, ChildPtyInputError> {
    if bytes.len() > maximum {
        return Err(ChildPtyInputError::InputLimit { actual: bytes.len(), maximum });
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ChildVtMode, ChildVtOperation};

    fn key(key: Key) -> KeyEvent {
        KeyEvent {
            key,
            modifiers: Modifiers::empty(),
            protocol: crate::KeyboardProtocol::Classic,
            phase: KeyPhase::Press,
            shifted_key: None,
            base_layout_key: None,
            text: None,
        }
    }

    fn mouse(action: MouseAction) -> MouseEvent {
        MouseEvent {
            button: MouseButton::Primary,
            action,
            column: 4,
            row: 2,
            motion: false,
            modifiers: Modifiers::empty(),
            encoding: MouseEncoding::Sgr,
            coordinate_unit: MouseCoordinateUnit::Cell,
        }
    }

    #[test]
    fn key_encoding_uses_child_vt_sequences_and_modifiers() {
        let model = ChildVtModel::new(20, 4).expect("model");
        assert_eq!(encode_key(&key(Key::Enter), &model, 64).expect("enter"), b"\r");
        assert_eq!(encode_key(&key(Key::Up), &model, 64).expect("up"), b"\x1b[A");
        let mut modified = key(Key::Up);
        modified.modifiers =
            Modifiers::new(Modifiers::SHIFT | Modifiers::CONTROL).expect("known modifiers");
        assert_eq!(encode_key(&modified, &model, 64).expect("modified up"), b"\x1b[1;6A");
    }

    #[test]
    fn key_encoding_requires_kitty_associated_text_and_honors_application_cursor() {
        let model = ChildVtModel::new(20, 4).expect("model");
        let mut classic = key(Key::Character('a'));
        classic.text = Some(String::from("a"));
        assert_eq!(
            encode_key(&classic, &model, 64),
            Err(ChildPtyInputError::AssociatedTextMismatch)
        );
        let mut kitty = key(Key::Character('a'));
        kitty.text = Some(String::from("a"));
        kitty.protocol = crate::KeyboardProtocol::Kitty;
        assert_eq!(encode_key(&kitty, &model, 64).expect("kitty text"), b"a");

        let mut app_model = model.clone();
        app_model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1, enabled: true }))
            .expect("application cursor mode");
        assert_eq!(encode_key(&key(Key::Up), &app_model, 64).expect("application up"), b"\x1bOA");

        let control = key(Key::Character('\u{1b}'));
        assert_eq!(encode_key(&control, &model, 64), Err(ChildPtyInputError::UnprovenControl));
    }

    #[test]
    fn paste_encoding_is_bracketed_and_bounded() {
        assert_eq!(encode_paste("draft", 64).expect("paste"), b"\x1b[200~draft\x1b[201~");
        assert!(matches!(encode_paste("draft", 10), Err(ChildPtyInputError::InputLimit { .. })));
        assert_eq!(
            encode_paste("bad\x1b[201~payload", 64),
            Err(ChildPtyInputError::PasteDelimiter)
        );
    }

    #[test]
    fn mouse_encoding_requires_child_tracking_modes() {
        let mut model = ChildVtModel::new(20, 4).expect("model");
        let event = mouse(MouseAction::Press);
        assert_eq!(encode_mouse(&event, &model, 64), Err(ChildPtyInputError::MouseUnavailable));
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1000, enabled: true }))
            .expect("tracking mode");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1006, enabled: true }))
            .expect("sgr mode");
        assert_eq!(encode_mouse(&event, &model, 64).expect("mouse"), b"\x1b[<0;5;3M");
    }

    #[test]
    fn a_wheel_report_reaches_the_child_in_the_direction_it_arrived() {
        let mut model = ChildVtModel::new(20, 4).expect("model");
        for mode in [1000, 1006] {
            model
                .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode, enabled: true }))
                .expect("mode");
        }
        // 64 is wheel up, 65 down, 66 left and 67 right on the wire.
        for code in [64_u16, 65, 66, 67] {
            let event = mouse(MouseAction::wheel(u32::from(code)));
            assert_eq!(
                encode_mouse(&event, &model, 64).expect("wheel"),
                format!("\x1b[<{code};5;3M").into_bytes(),
            );
        }
    }

    #[test]
    fn mouse_encoding_rejects_urxvt_mode_and_uses_x10_release_code_three() {
        let mut model = ChildVtModel::new(20, 4).expect("model");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1000, enabled: true }))
            .expect("tracking mode");
        let mut release = mouse(MouseAction::Release);
        release.encoding = MouseEncoding::X10;
        for button in [MouseButton::Primary, MouseButton::Middle, MouseButton::Secondary] {
            release.button = button;
            assert_eq!(encode_mouse(&release, &model, 64).expect("release"), b"\x1b[M#%#");
        }
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1015, enabled: true }))
            .expect("urxvt mode");
        assert_eq!(
            encode_mouse(&release, &model, 64),
            Err(ChildPtyInputError::UnsupportedMouseEncoding)
        );
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1016, enabled: true }))
            .expect("pixel mode");
        assert_eq!(
            encode_mouse(&release, &model, 64),
            Err(ChildPtyInputError::UnsupportedMouseEncoding)
        );
    }

    #[test]
    fn mouse_encoding_preserves_sgr_release_button_and_modifiers() {
        let mut model = ChildVtModel::new(20, 4).expect("model");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1000, enabled: true }))
            .expect("tracking mode");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1006, enabled: true }))
            .expect("sgr mode");
        let modifiers = Modifiers::new(Modifiers::SHIFT | Modifiers::ALT | Modifiers::CONTROL)
            .expect("known modifiers");
        for (button, code) in
            [(MouseButton::Primary, 0), (MouseButton::Middle, 1), (MouseButton::Secondary, 2)]
        {
            let mut release = mouse(MouseAction::Release);
            release.button = button;
            release.modifiers = modifiers;
            assert_eq!(
                encode_mouse(&release, &model, 64).expect("sgr release"),
                format!("\x1b[<{};5;3m", code + 28).into_bytes()
            );
        }
    }

    #[test]
    fn mouse_motion_modes_distinguish_pressed_motion_from_hover() {
        let mut model = ChildVtModel::new(20, 4).expect("model");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1002, enabled: true }))
            .expect("button motion mode");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1006, enabled: true }))
            .expect("sgr mode");

        let mut hover = mouse(MouseAction::Motion);
        hover.button = MouseButton::None;
        hover.motion = true;
        assert_eq!(encode_mouse(&hover, &model, 64), Err(ChildPtyInputError::MouseUnavailable));

        let pressed_motion = mouse(MouseAction::Motion);
        assert_eq!(
            encode_mouse(&pressed_motion, &model, 64).expect("pressed motion"),
            b"\x1b[<32;5;3M"
        );

        model
            .apply(ChildVtOperation::Mode(ChildVtMode {
                private: true,
                mode: 1002,
                enabled: false,
            }))
            .expect("disable button motion mode");
        model
            .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1003, enabled: true }))
            .expect("all motion mode");
        assert_eq!(encode_mouse(&hover, &model, 64).expect("hover motion"), b"\x1b[<35;5;3M");
    }

    /// Encoded input must parse back to the key that was encoded. `PROPTEST_CASES=20000 cargo test
    /// -p sytui-terminal child_pty_input::encoding` runs a longer search than the default.
    mod round_trip {
        use proptest::prelude::*;

        use super::*;
        use crate::{InputEvent, InputParser};

        fn parsed(bytes: &[u8]) -> Vec<InputEvent> {
            let mut parser = InputParser::new();
            let mut events = parser.feed(bytes, 0).events;
            events.extend(parser.advance(10_000));
            events.into_iter().map(|record| record.event).collect()
        }

        /// Shift, Alt and Control. A classic report of Meta shares its bit with Kitty's super, so the
        /// parser refuses it on purpose (`reject_ambiguous_kitty_super`).
        fn modifiers() -> impl Strategy<Value = Modifiers> {
            (0_u16..8).prop_map(|bits| Modifiers::new(bits).expect("legacy modifier bits"))
        }

        fn modified_key() -> impl Strategy<Value = Key> {
            prop_oneof![
                Just(Key::Up),
                Just(Key::Down),
                Just(Key::Left),
                Just(Key::Right),
                Just(Key::Home),
                Just(Key::End),
                Just(Key::Insert),
                Just(Key::Delete),
                Just(Key::PageUp),
                Just(Key::PageDown),
                (5_u8..=12).prop_map(Key::Function),
            ]
        }

        proptest! {
            /// Modified F1 to F4 are left out: they encode as `CSI 1;<m> P/Q/R/S`, which the parser
            /// reports as an unrecognized control (and `R` is also the cursor-position reply).
            #[test]
            fn an_unmodified_function_key_parses_back(number in 1_u8..=12) {
                let model = ChildVtModel::new(20, 4).expect("model");
                let bytes = encode_key(&super::key(Key::Function(number)), &model, 64)
                    .expect("encodes");
                prop_assert!(
                    matches!(
                        parsed(&bytes).as_slice(),
                        [InputEvent::Key(parsed)] if parsed.key == Key::Function(number)
                    ),
                    "{bytes:?}",
                );
            }

            #[test]
            fn a_modified_navigation_or_function_key_parses_back(
                key in modified_key(),
                modifiers in modifiers(),
            ) {
                let model = ChildVtModel::new(20, 4).expect("model");
                let mut event = super::key(key.clone());
                event.modifiers = modifiers;
                let bytes = encode_key(&event, &model, 64).expect("encodes");
                let events = parsed(&bytes);
                prop_assert!(
                    matches!(
                        events.as_slice(),
                        [InputEvent::Key(parsed)] if parsed.key == key && parsed.modifiers == modifiers
                    ),
                    "{bytes:?} parsed as {events:?}",
                );
            }

            #[test]
            fn a_printable_character_parses_back_as_text(
                character in any::<char>().prop_filter("printable", |c| !c.is_control()),
            ) {
                let model = ChildVtModel::new(20, 4).expect("model");
                let bytes = encode_key(&super::key(Key::Character(character)), &model, 64)
                    .expect("encodes");
                prop_assert_eq!(parsed(&bytes), [InputEvent::Text(character.to_string())]);
            }

            #[test]
            fn pasted_text_parses_back_unchanged(
                text in any::<String>().prop_filter("no control or delimiter", |text| {
                    !text.chars().any(char::is_control)
                }),
            ) {
                let bytes = encode_paste(&text, 4096).expect("encodes");
                prop_assert_eq!(parsed(&bytes), [InputEvent::Paste(text)]);
            }
        }
    }
}
