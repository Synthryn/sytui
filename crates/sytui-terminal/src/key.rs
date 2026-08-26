use core::fmt;

/// Maximum raw bytes retained while an escape or UTF-8 record is split.
pub const MAX_INPUT_BUFFER_BYTES: usize = 64;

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

/// Incremental bounded parser for split terminal input records.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct InputParser {
    pending: Vec<u8>,
}

impl InputParser {
    /// Construct an empty parser.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Return the number of bytes retained for a split record.
    #[must_use]
    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }

    /// Return whether no split record is waiting for more bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// Discard a partial record after a timeout or cancellation.
    pub fn clear(&mut self) {
        self.pending.clear();
    }

    /// Feed raw bytes and return every complete key decoded from this chunk.
    ///
    /// A lone escape prefix or incomplete UTF-8 sequence remains buffered;
    /// malformed and oversized records fail closed without retaining bytes.
    ///
    /// # Errors
    ///
    /// Returns an error when the input is malformed or exceeds the parser bound.
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Key>, KeyParseError> {
        if self.pending.len().saturating_add(bytes.len()) > MAX_INPUT_BUFFER_BYTES {
            self.clear();
            return Err(KeyParseError::TooLong);
        }
        self.pending.extend_from_slice(bytes);
        let mut keys = Vec::new();
        loop {
            let next = match next_key(&self.pending) {
                Ok(next) => next,
                Err(error) => {
                    self.clear();
                    return Err(error);
                }
            };
            let Some((key, consumed)) = next else { break };
            self.pending.drain(..consumed);
            keys.push(key);
        }
        Ok(keys)
    }
}

fn next_key(bytes: &[u8]) -> Result<Option<(Key, usize)>, KeyParseError> {
    let Some(first) = bytes.first().copied() else { return Ok(None) };
    if first == 0x1b {
        if bytes.len() == 1 {
            return Ok(None);
        }
        if matches!(bytes[1], b'[' | b'O') {
            if bytes.len() < 3 {
                return Ok(None);
            }
            let key = parse_key(&bytes[..3])?;
            return Ok(Some((key, 3)));
        }
        return Ok(Some((Key::Escape, 1)));
    }
    if first < 0x80 {
        return Ok(Some((parse_key(&bytes[..1])?, 1)));
    }
    match core::str::from_utf8(bytes) {
        Ok(text) => {
            let character = text.chars().next().ok_or(KeyParseError::Empty)?;
            Ok(Some((Key::Character(character), character.len_utf8())))
        }
        Err(error) if error.error_len().is_none() => Ok(None),
        Err(_) => Err(KeyParseError::InvalidUtf8),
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

    #[test]
    fn incremental_parser_waits_for_split_escape_and_utf8_records() {
        let mut parser = InputParser::new();
        assert!(parser.push(b"\x1b[").expect("prefix").is_empty());
        assert_eq!(parser.push(b"A").expect("arrow"), vec![Key::Up]);
        assert!(parser.push(&"界".as_bytes()[..1]).expect("utf8 prefix").is_empty());
        assert_eq!(parser.push(&"界".as_bytes()[1..]).expect("utf8"), vec![Key::Character('界')]);
    }

    #[test]
    fn incremental_parser_handles_escape_character_pairs_and_clears_hostile_input() {
        let mut parser = InputParser::new();
        assert_eq!(
            parser.push(b"\x1bx").expect("escape plus character"),
            vec![Key::Escape, Key::Character('x')]
        );
        assert_eq!(parser.push(&[0xff]), Err(KeyParseError::InvalidUtf8));
        assert!(parser.is_empty());
        assert_eq!(parser.push(&[b'x'; MAX_INPUT_BUFFER_BYTES + 1]), Err(KeyParseError::TooLong));
        assert!(parser.is_empty());
    }
}
