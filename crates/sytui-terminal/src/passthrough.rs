//! DCS passthrough for control sequences that cross tmux.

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
    fn wraps_a_sequence_in_a_tmux_passthrough_envelope_with_doubled_escapes() {
        assert_eq!(
            wrap_tmux_passthrough(b"\x1b]52;c;aGk=\x07"),
            b"\x1bPtmux;\x1b\x1b]52;c;aGk=\x07\x1b\\"
        );
    }
}
