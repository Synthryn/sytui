use core::fmt;

/// One bounded terminal key after escape-sequence interpretation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Key {
    Character(char),
    Enter,
    Escape,
    Backspace,
    Up,
    Down,
    Left,
    Right,
    Control(char),
}

/// Errors returned when one input record is not exactly one supported key.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KeyParseError {
    Empty,
    TooLong,
    InvalidUtf8,
    UnsupportedSequence,
}

impl fmt::Display for KeyParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::Empty => "terminal key input is empty",
            Self::TooLong => "terminal key input exceeds the bounded record size",
            Self::InvalidUtf8 => "terminal key input is not valid UTF-8",
            Self::UnsupportedSequence => "terminal key escape sequence is unsupported",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for KeyParseError {}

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
    if bytes.len() > 8 {
        return Err(KeyParseError::TooLong);
    }
    match bytes {
        [b'\r' | b'\n'] => Ok(Key::Enter),
        [0x1b] => Ok(Key::Escape),
        [0x7f | 0x08] => Ok(Key::Backspace),
        [0x03] => Ok(Key::Control('c')),
        [0x1b, b'[' | b'O', b'A'] => Ok(Key::Up),
        [0x1b, b'[' | b'O', b'B'] => Ok(Key::Down),
        [0x1b, b'[' | b'O', b'C'] => Ok(Key::Right),
        [0x1b, b'[' | b'O', b'D'] => Ok(Key::Left),
        [0x00..=0x1f] => Err(KeyParseError::UnsupportedSequence),
        _ => {
            let text = core::str::from_utf8(bytes).map_err(|_| KeyParseError::InvalidUtf8)?;
            let mut characters = text.chars();
            let Some(character) = characters.next() else {
                return Err(KeyParseError::Empty);
            };
            if characters.next().is_some() {
                return Err(KeyParseError::UnsupportedSequence);
            }
            Ok(Key::Character(character))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_control_and_arrow_keys() {
        assert_eq!(parse_key(b"\x1b[A"), Ok(Key::Up));
        assert_eq!(parse_key(b"\x1bOB"), Ok(Key::Down));
        assert_eq!(parse_key(b"\r"), Ok(Key::Enter));
        assert_eq!(parse_key(b"\x03"), Ok(Key::Control('c')));
    }

    #[test]
    fn parses_one_unicode_character() {
        assert_eq!(parse_key("界".as_bytes()), Ok(Key::Character('界')));
        assert_eq!(parse_key("界a".as_bytes()), Err(KeyParseError::UnsupportedSequence));
    }

    #[test]
    fn rejects_unbounded_or_malformed_input() {
        assert_eq!(parse_key(&[]), Err(KeyParseError::Empty));
        assert_eq!(parse_key(&[0xff]), Err(KeyParseError::InvalidUtf8));
        assert_eq!(parse_key(&[b'x'; 9]), Err(KeyParseError::TooLong));
    }
}
