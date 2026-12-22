use core::fmt;

use super::model::{InputEvent, Key, KeyParseError};
use super::parsing::InputParser;

impl fmt::Display for KeyParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Empty => "terminal key input is empty",
            Self::TooLong => "terminal key input exceeds the bounded record size",
            Self::InvalidUtf8 => "terminal key input is not valid UTF-8",
            Self::UnsupportedSequence => "terminal key escape sequence is unsupported",
            Self::InvalidConfiguration => "terminal input parser limits are invalid",
        })
    }
}

impl std::error::Error for KeyParseError {}

/// The longest record [`parse_key`] accepts: one key sequence, not a stream.
const MAX_KEY_RECORD_BYTES: usize = 8;

/// Parse one bounded key record from raw terminal bytes.
///
/// # Errors
///
/// Returns [`KeyParseError`] when the record is empty, exceeds the bounded
/// input size, is not valid UTF-8, or uses an unsupported escape sequence.
pub fn parse_key(bytes: &[u8]) -> Result<Key, KeyParseError> {
    if bytes.is_empty() {
        return Err(KeyParseError::Empty);
    }
    if bytes.len() > MAX_KEY_RECORD_BYTES {
        return Err(KeyParseError::TooLong);
    }
    if bytes == [0x1b] {
        return Ok(Key::Escape);
    }
    let mut parser = InputParser::new();
    let result = parser.feed(bytes, 0);
    if result.remainder.is_empty() && result.events.len() == 1 {
        match &result.events[0].event {
            InputEvent::Key(event) => return Ok(event.key.clone()),
            InputEvent::Text(text) => {
                let mut characters = text.chars();
                if let (Some(character), None) = (characters.next(), characters.next()) {
                    return Ok(Key::Character(character));
                }
            }
            _ => {}
        }
    }
    if bytes.iter().any(|byte| *byte >= 0x80) && core::str::from_utf8(bytes).is_err() {
        return Err(KeyParseError::InvalidUtf8);
    }
    Err(KeyParseError::UnsupportedSequence)
}

pub(super) fn utf8_expected_length(byte: u8) -> usize {
    if (0xc2..=0xdf).contains(&byte) {
        2
    } else if (0xe0..=0xef).contains(&byte) {
        3
    } else if (0xf0..=0xf4).contains(&byte) {
        4
    } else {
        0
    }
}

pub(super) fn is_utf8_continuation(byte: u8) -> bool {
    (0x80..=0xbf).contains(&byte)
}

pub(super) fn is_prefix(candidate: &[u8], pattern: &[u8]) -> bool {
    candidate.len() <= pattern.len()
        && candidate.iter().zip(pattern).all(|(left, right)| left == right)
}

/// Whether `bytes` start with the rest of an escape sequence whose ESC was read earlier and
/// that ends inside `bytes`: a terminated APC, DCS or OSC string, or a CSI sequence with
/// parameters. Typing after an Escape key press has neither shape.
pub(super) fn completes_escape_sequence(bytes: &[u8]) -> bool {
    let Some((introducer, rest)) = bytes.split_first() else { return false };
    match introducer {
        b'_' | b'P' | b']' => {
            // As the parser reads it: an ESC not followed by `\` stays inside the string.
            let mut escaped = false;
            rest.iter().any(|byte| {
                let terminated = if escaped {
                    *byte == b'\\'
                } else {
                    *byte == 0x9c || (*byte == 0x07 && *introducer == b']')
                };
                escaped = !escaped && *byte == 0x1b;
                terminated
            })
        }
        b'[' => {
            let parameters = rest.iter().take_while(|byte| (0x30..=0x3f).contains(*byte)).count();
            let final_byte = rest[parameters..].iter().find(|byte| !(0x20..=0x2f).contains(*byte));
            parameters > 0 && final_byte.is_some_and(|byte| (0x40..=0x7e).contains(byte))
        }
        _ => false,
    }
}

pub(super) fn valid_utf16_offset(text: &str, offset: usize) -> bool {
    if offset == 0 {
        return true;
    }
    let mut utf16 = 0;
    for character in text.chars() {
        utf16 += character.len_utf16();
        if utf16 == offset {
            return true;
        }
        if utf16 > offset {
            return false;
        }
    }
    false
}

pub(super) fn safe_payload(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&byte| match byte {
            0x20..=0x7e => char::from(byte).to_string(),
            0x09 => "\\t".to_owned(),
            _ => format!("\\x{byte:02x}"),
        })
        .collect()
}
