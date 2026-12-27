//! Parsing of CSI key reports, including Kitty and modifyOtherKeys forms.

use sytui_protocol::{KeyPhase, Modifiers};

use crate::{
    KeyboardProtocol, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent,
    MousePixels,
};

use super::model::{Key, KeyEvent};
use super::{csi_modifiers, kitty_modifiers, mouse_modifiers};

#[derive(Clone, Debug)]
pub(super) struct ParsedCsi {
    pub(super) private_marker: Option<char>,
    pub(super) parameters: Vec<Option<u32>>,
    pub(super) subparameters: Vec<Vec<Option<u32>>>,
}

pub(super) fn parse_csi(value: &str) -> Option<ParsedCsi> {
    let mut chars = value.chars();
    let first = chars.next();
    let private_marker = first.filter(|character| matches!(character, '?' | '>' | '<' | '='));
    let parameters =
        if private_marker.is_some() { chars.collect::<String>() } else { value.to_owned() };
    if parameters.is_empty() {
        return Some(ParsedCsi {
            private_marker,
            parameters: Vec::new(),
            subparameters: Vec::new(),
        });
    }
    let mut subparameters = Vec::new();
    for parameter in parameters.split(';') {
        let mut fields = Vec::new();
        for field in parameter.split(':') {
            if field.is_empty() {
                fields.push(None);
            } else {
                // A pixel mouse report may lie left of or above the window.
                let outside = private_marker == Some('<')
                    && field.strip_prefix('-').is_some_and(|rest| rest.parse::<u32>().is_ok());
                fields.push(Some(if outside { 0 } else { field.parse::<u32>().ok()? }));
            }
        }
        subparameters.push(fields);
    }
    let parameters = subparameters.iter().map(|field| field.first().copied().flatten()).collect();
    Some(ParsedCsi { private_marker, parameters, subparameters })
}

pub(super) fn csi_key(final_byte: char) -> Option<Key> {
    match final_byte {
        'A' => Some(Key::Up),
        'B' => Some(Key::Down),
        'C' => Some(Key::Right),
        'D' => Some(Key::Left),
        'H' => Some(Key::Home),
        'F' => Some(Key::End),
        'Z' => Some(Key::Tab),
        // Kitty sends F1, F2 and F4 as CSI P, Q and S; xterm sends CSI 1;5 P for Ctrl+F1. CSI R
        // is the cursor report, so F3 is read in `finish_csi_input`.
        'P' => Some(Key::Function(1)),
        'Q' => Some(Key::Function(2)),
        'S' => Some(Key::Function(4)),
        _ => None,
    }
}
pub(super) fn modify_other_keys(parsed: &ParsedCsi) -> Option<KeyEvent> {
    if parsed.parameters.len() != 3 || parsed.parameters.first().copied().flatten() != Some(27) {
        return None;
    }
    let key = key_from_codepoint(parsed.parameters[2]?)?;
    let (modifiers, phase) = csi_modifiers(parsed, false)?;
    Some(KeyEvent {
        key,
        modifiers,
        protocol: KeyboardProtocol::Classic,
        phase,
        shifted_key: None,
        base_layout_key: None,
        text: None,
        keypad: false,
    })
}

pub(super) fn kitty_key(parsed: &ParsedCsi) -> Option<KeyEvent> {
    if parsed.subparameters.is_empty() || parsed.subparameters.len() > 3 {
        return None;
    }
    let key_fields = parsed.subparameters.first()?;
    if key_fields.is_empty() || key_fields.len() > 3 {
        return None;
    }
    if key_fields.len() > 1 && key_fields.last().copied().flatten().is_none() {
        return None;
    }
    let key = key_from_codepoint(key_fields.first().copied().flatten()?)?;
    let (modifiers, phase) = if parsed.subparameters.len() > 1 {
        kitty_modifiers(parsed)?
    } else {
        (Modifiers::empty(), KeyPhase::Press)
    };
    for alternate in key_fields.iter().skip(1).flatten() {
        char_from_codepoint(*alternate)?;
    }
    let shifted_key = match key_fields.get(1).copied().flatten() {
        Some(value) => Some(char_from_codepoint(value)?),
        None => None,
    };
    if shifted_key.is_some() && !modifiers.contains(Modifiers::SHIFT) {
        return None;
    }
    let base_layout_key = match key_fields.get(2).copied().flatten() {
        Some(value) => Some(char_from_codepoint(value)?),
        None => None,
    };
    let text = match parsed.subparameters.get(2) {
        None => None,
        Some(field) if field.len() == 1 && field[0].is_none() => Some(String::new()),
        Some(field) if field.is_empty() || field.iter().any(Option::is_none) => return None,
        Some(field) => {
            field.iter().copied().flatten().map(kitty_text_char).collect::<Option<String>>()
        }
    };
    Some(KeyEvent {
        key,
        modifiers,
        protocol: KeyboardProtocol::Kitty,
        phase,
        shifted_key,
        base_layout_key,
        text,
        keypad: false,
    })
}

pub(super) fn kitty_text_only(parsed: &ParsedCsi) -> Option<String> {
    if parsed.subparameters.len() != 3
        || parsed.subparameters[0] != [Some(0)]
        || parsed.subparameters[1] != [None]
    {
        return None;
    }
    let text = parsed.subparameters[2]
        .iter()
        .copied()
        .map(|code| kitty_text_char(code?))
        .collect::<Option<String>>()?;
    (!text.is_empty()).then_some(text)
}

pub(super) fn key_from_codepoint(code: u32) -> Option<Key> {
    match code {
        8 | 127 => Some(Key::Backspace),
        9 => Some(Key::Tab),
        13 => Some(Key::Enter),
        27 => Some(Key::Escape),
        57358 => Some(Key::Named(String::from("caps-lock"))),
        57359 => Some(Key::Named(String::from("scroll-lock"))),
        57360 => Some(Key::Named(String::from("num-lock"))),
        57361 => Some(Key::Named(String::from("print-screen"))),
        57362 => Some(Key::Named(String::from("pause"))),
        57363 => Some(Key::Named(String::from("menu"))),
        57376..=57398 => Some(Key::Function(u8::try_from(code - 57376 + 13).ok()?)),
        57399..=57427 => {
            const KEYPAD_KEYS: [&str; 29] = [
                "kp-0",
                "kp-1",
                "kp-2",
                "kp-3",
                "kp-4",
                "kp-5",
                "kp-6",
                "kp-7",
                "kp-8",
                "kp-9",
                "kp-decimal",
                "kp-divide",
                "kp-multiply",
                "kp-subtract",
                "kp-add",
                "kp-enter",
                "kp-equal",
                "kp-separator",
                "kp-left",
                "kp-right",
                "kp-up",
                "kp-down",
                "kp-pageup",
                "kp-pagedown",
                "kp-home",
                "kp-end",
                "kp-insert",
                "kp-delete",
                "kp-begin",
            ];
            let index = usize::try_from(code - 57399).ok()?;
            Some(Key::Named(String::from(KEYPAD_KEYS[index])))
        }
        57428..=57440 => {
            const MEDIA_KEYS: [&str; 13] = [
                "media-play",
                "media-pause",
                "media-play-pause",
                "media-reverse",
                "media-stop",
                "media-fast-forward",
                "media-rewind",
                "media-next",
                "media-previous",
                "media-record",
                "volume-down",
                "volume-up",
                "mute",
            ];
            let index = usize::try_from(code - 57428).ok()?;
            Some(Key::Named(String::from(MEDIA_KEYS[index])))
        }
        _ if (0x20..=0x10_ffff).contains(&code)
            && !(0xd800..=0xdfff).contains(&code)
            && !is_private_use_scalar(code) =>
        {
            char::from_u32(code).map(Key::Character)
        }
        _ => None,
    }
}

pub(super) fn char_from_codepoint(code: u32) -> Option<char> {
    if !(0x20..=0x10_ffff).contains(&code)
        || (0xd800..=0xdfff).contains(&code)
        || code == 0x7f
        || (0x80..=0x9f).contains(&code)
        || is_private_use_scalar(code)
    {
        None
    } else {
        char::from_u32(code)
    }
}

pub(super) fn is_private_use_scalar(code: u32) -> bool {
    (0xe000..=0xf8ff).contains(&code)
        || (0xf0000..=0xffffd).contains(&code)
        || (0x0010_0000..=0x0010_fffd).contains(&code)
}

pub(super) fn text_char_from_codepoint(code: u32) -> Option<char> {
    if !(0x20..=0x10_ffff).contains(&code)
        || (0xd800..=0xdfff).contains(&code)
        || code == 0x7f
        || (0x80..=0x9f).contains(&code)
    {
        None
    } else {
        char::from_u32(code)
    }
}

pub(super) fn kitty_text_char(code: u32) -> Option<char> {
    if code == 0x09 { Some('\t') } else { text_char_from_codepoint(code) }
}
/// The main key behind a numeric-keypad name; `kp-begin` has none.
pub(super) fn keypad_key(name: &str) -> Option<Key> {
    Some(match name.strip_prefix("kp-")? {
        "enter" => Key::Enter,
        "left" => Key::Left,
        "right" => Key::Right,
        "up" => Key::Up,
        "down" => Key::Down,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        "home" => Key::Home,
        "end" => Key::End,
        "insert" => Key::Insert,
        "delete" => Key::Delete,
        "decimal" => Key::Character('.'),
        "divide" => Key::Character('/'),
        "multiply" => Key::Character('*'),
        "subtract" => Key::Character('-'),
        "add" => Key::Character('+'),
        "equal" => Key::Character('='),
        "separator" => Key::Character(','),
        digit => Key::Character(digit.chars().next().filter(char::is_ascii_digit)?),
    })
}

pub(super) fn tilde_key(value: u32) -> Option<Key> {
    match value {
        1 | 7 => Some(Key::Home),
        2 => Some(Key::Insert),
        3 => Some(Key::Delete),
        4 | 8 => Some(Key::End),
        5 => Some(Key::PageUp),
        6 => Some(Key::PageDown),
        11..=15 => Some(Key::Function(u8::try_from(value - 10).ok()?)),
        17..=21 => Some(Key::Function(u8::try_from(value - 11).ok()?)),
        23 | 24 => Some(Key::Function(u8::try_from(value - 12).ok()?)),
        29 => Some(Key::Named(String::from("menu"))),
        _ => None,
    }
}

pub(super) fn parse_sgr_mouse(
    parameters: &[Option<u32>],
    release: bool,
    encoding: MouseEncoding,
    pixels: Option<MousePixels>,
) -> Option<MouseEvent> {
    if parameters.len() != 3 {
        return None;
    }
    let code = parameters[0]?;
    let ((column, offset_column), (row, offset_row)) = match pixels {
        Some(pixels) => (
            pixels.cell(parameters[1]?, pixels.cell_width)?,
            pixels.cell(parameters[2]?, pixels.cell_height)?,
        ),
        None => (
            (u16::try_from(parameters[1]?.checked_sub(1)?).ok()?, 0),
            (u16::try_from(parameters[2]?.checked_sub(1)?).ok()?, 0),
        ),
    };
    let encoding = if pixels.is_some() { MouseEncoding::SgrPixels } else { encoding };
    let action = if code & 256 != 0 {
        MouseAction::Leave
    } else if code & 64 != 0 {
        MouseAction::wheel(code)
    } else if code & 32 != 0 && (!release || code & 3 == 3) {
        // The Windows console host ends a move with no button held in `m`.
        MouseAction::Motion
    } else if release || code & 3 == 3 {
        MouseAction::Release
    } else {
        MouseAction::Press
    };
    Some(MouseEvent {
        button: if code & 64 != 0 { MouseButton::None } else { mouse_button(code) },
        action,
        column,
        row,
        motion: code & 32 != 0,
        modifiers: mouse_modifiers(code),
        encoding,
        coordinate_unit: if pixels.is_none() && encoding.is_pixel() {
            MouseCoordinateUnit::Pixel
        } else if pixels.is_some() || encoding.is_cell() {
            MouseCoordinateUnit::Cell
        } else {
            MouseCoordinateUnit::Unknown
        },
        offset_column,
        offset_row,
    })
}
pub(crate) fn mouse_button(code: u32) -> MouseButton {
    // Buttons 8 to 11 set bit 128 over the same two low bits.
    if code & 128 != 0 {
        return MouseButton::None;
    }
    match code & 3 {
        0 => MouseButton::Primary,
        1 => MouseButton::Middle,
        2 => MouseButton::Secondary,
        _ => MouseButton::None,
    }
}
