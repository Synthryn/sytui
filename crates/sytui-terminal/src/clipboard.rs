//! OSC 52 clipboard write encoding.

use crate::kitty::transfer::framing::encode_base64;

/// Largest UTF-8 clipboard text one write accepts.
pub const MAX_CLIPBOARD_WRITE_BYTES: usize = 1_048_576;

/// Clipboard text that cannot be encoded.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ClipboardWriteError {
    /// The text exceeds [`MAX_CLIPBOARD_WRITE_BYTES`].
    TooLarge,
}

impl std::fmt::Display for ClipboardWriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge => {
                write!(f, "clipboard text exceeds {MAX_CLIPBOARD_WRITE_BYTES} bytes")
            }
        }
    }
}

impl std::error::Error for ClipboardWriteError {}

/// Encode `text` as one OSC 52 write to the system clipboard (`c`).
///
/// The payload is base64, so terminal controls inside the text cannot escape
/// the sequence.
///
/// # Errors
///
/// Returns [`ClipboardWriteError::TooLarge`] for text over the bound.
pub fn encode_osc52_clipboard_write(text: &str) -> Result<Vec<u8>, ClipboardWriteError> {
    if text.len() > MAX_CLIPBOARD_WRITE_BYTES {
        return Err(ClipboardWriteError::TooLarge);
    }
    let mut output = Vec::with_capacity(8 + text.len().div_ceil(3) * 4);
    output.extend_from_slice(b"\x1b]52;c;");
    encode_base64(text.as_bytes(), &mut output);
    output.push(0x07);
    Ok(output)
}

/// Wrap a control sequence in the DCS passthrough tmux forwards to its outer
/// terminal: `ESC P tmux ;`, the sequence with every ESC doubled, then `ESC \`.
///
/// tmux drops the inner sequence unless its `allow-passthrough` option is on.
#[must_use]
pub fn wrap_tmux_passthrough(sequence: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(sequence.len() + 16);
    output.extend_from_slice(b"\x1bPtmux;");
    for &byte in sequence {
        if byte == 0x1b {
            output.push(0x1b);
        }
        output.push(byte);
    }
    output.extend_from_slice(b"\x1b\\");
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_base64_osc52_for_the_system_clipboard() {
        assert_eq!(
            encode_osc52_clipboard_write("hi\u{1b}").expect("encoded"),
            b"\x1b]52;c;aGkb\x07"
        );
        assert_eq!(encode_osc52_clipboard_write("").expect("empty"), b"\x1b]52;c;\x07");
    }

    #[test]
    fn rejects_text_over_the_bound() {
        let text = "a".repeat(MAX_CLIPBOARD_WRITE_BYTES + 1);
        assert_eq!(encode_osc52_clipboard_write(&text), Err(ClipboardWriteError::TooLarge));
    }

    #[test]
    fn wraps_a_sequence_in_a_tmux_passthrough_envelope_with_doubled_escapes() {
        let osc = encode_osc52_clipboard_write("hi").expect("encoded");
        assert_eq!(wrap_tmux_passthrough(&osc), b"\x1bPtmux;\x1b\x1b]52;c;aGk=\x07\x1b\\");
    }
}
