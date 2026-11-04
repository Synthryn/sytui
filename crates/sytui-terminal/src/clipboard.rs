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

/// How the OSC 52 sequence reaches the outer terminal.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ClipboardWriteRoute {
    /// The terminal reads the sequence directly.
    Direct,
    /// tmux receives the sequence and forwards it only inside a DCS
    /// passthrough envelope (`allow-passthrough`).
    TmuxPassthrough,
}

/// Encode `text` as one OSC 52 write to the system clipboard (`c`).
///
/// The payload is base64, so terminal controls inside the text cannot escape
/// the sequence. [`ClipboardWriteRoute::TmuxPassthrough`] wraps the sequence in
/// `ESC P tmux ;` with every inner ESC doubled, closed by `ESC \`.
///
/// # Errors
///
/// Returns [`ClipboardWriteError::TooLarge`] for text over the bound.
pub fn encode_osc52_clipboard_write(
    text: &str,
    route: ClipboardWriteRoute,
) -> Result<Vec<u8>, ClipboardWriteError> {
    if text.len() > MAX_CLIPBOARD_WRITE_BYTES {
        return Err(ClipboardWriteError::TooLarge);
    }
    let mut output = Vec::with_capacity(16 + text.len().div_ceil(3) * 4);
    match route {
        ClipboardWriteRoute::Direct => output.extend_from_slice(b"\x1b]52;c;"),
        ClipboardWriteRoute::TmuxPassthrough => {
            output.extend_from_slice(b"\x1bPtmux;\x1b\x1b]52;c;")
        }
    }
    encode_base64(text.as_bytes(), &mut output);
    output.push(0x07);
    if route == ClipboardWriteRoute::TmuxPassthrough {
        output.extend_from_slice(b"\x1b\\");
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_base64_osc52_for_the_system_clipboard() {
        assert_eq!(
            encode_osc52_clipboard_write("hi\u{1b}", ClipboardWriteRoute::Direct).expect("encoded"),
            b"\x1b]52;c;aGkb\x07"
        );
        assert_eq!(
            encode_osc52_clipboard_write("", ClipboardWriteRoute::Direct).expect("empty"),
            b"\x1b]52;c;\x07"
        );
    }

    #[test]
    fn wraps_the_sequence_in_a_tmux_passthrough_envelope_with_doubled_escapes() {
        assert_eq!(
            encode_osc52_clipboard_write("hi\u{1b}", ClipboardWriteRoute::TmuxPassthrough)
                .expect("encoded"),
            b"\x1bPtmux;\x1b\x1b]52;c;aGkb\x07\x1b\\"
        );
    }

    #[test]
    fn rejects_text_over_the_bound() {
        let text = "a".repeat(MAX_CLIPBOARD_WRITE_BYTES + 1);
        assert_eq!(
            encode_osc52_clipboard_write(&text, ClipboardWriteRoute::Direct),
            Err(ClipboardWriteError::TooLarge)
        );
    }
}
