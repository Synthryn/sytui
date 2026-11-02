//! OSC 52 clipboard write encoding.

use crate::kitty::transfer::framing::encode_base64;

/// Largest UTF-8 clipboard text one write accepts.
pub const MAX_CLIPBOARD_WRITE_BYTES: usize = 1_048_576;

/// Clipboard text that cannot be encoded.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ClipboardWriteError {
    /// The text exceeds [`MAX_CLIPBOARD_WRITE_BYTES`].
    TooLarge,
}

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
}
