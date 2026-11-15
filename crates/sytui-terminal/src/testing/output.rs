/// Output categories retained by [`FakeTerminalPeer::output_envelopes`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FakeTerminalOutputEnvelope {
    /// Printable cell bytes in the ground state.
    Cell(Vec<u8>),
    /// A complete CSI sequence, including `ESC [`.
    Csi(Vec<u8>),
    /// A complete OSC sequence, including its terminator.
    Osc(Vec<u8>),
    /// A complete DCS sequence, including its terminator.
    Dcs(Vec<u8>),
    /// A complete APC sequence, including its terminator.
    Apc(Vec<u8>),
    /// An unknown or unterminated escape envelope.
    Raw(Vec<u8>),
}

pub(super) fn decode_output(bytes: &[u8]) -> Vec<FakeTerminalOutputEnvelope> {
    const ESC: u8 = 0x1b;
    const BEL: u8 = 0x07;
    let mut envelopes = Vec::new();
    let mut offset = 0;
    while offset < bytes.len() {
        if bytes[offset] != ESC {
            let start = offset;
            while offset < bytes.len() && bytes[offset] != ESC {
                offset += 1;
            }
            envelopes.push(FakeTerminalOutputEnvelope::Cell(bytes[start..offset].to_vec()));
            continue;
        }
        if offset + 1 >= bytes.len() {
            envelopes.push(FakeTerminalOutputEnvelope::Raw(bytes[offset..].to_vec()));
            break;
        }
        let kind = bytes[offset + 1];
        if kind == b'[' {
            let end = bytes[offset + 2..]
                .iter()
                .position(|byte| (0x40..=0x7e).contains(byte))
                .map_or(bytes.len(), |position| offset + 3 + position);
            if end == bytes.len()
                && !bytes[offset + 2..].iter().any(|byte| (0x40..=0x7e).contains(byte))
            {
                envelopes.push(FakeTerminalOutputEnvelope::Raw(bytes[offset..].to_vec()));
                break;
            }
            envelopes.push(FakeTerminalOutputEnvelope::Csi(bytes[offset..end].to_vec()));
            offset = end;
            continue;
        }
        let Some(string_kind) = (match kind {
            b']' | b'P' | b'_' => Some(kind),
            _ => None,
        }) else {
            envelopes.push(FakeTerminalOutputEnvelope::Raw(vec![ESC, kind]));
            offset += 2;
            continue;
        };
        let mut end = None;
        let mut cursor = offset + 2;
        while cursor < bytes.len() {
            if (kind == b']' && bytes[cursor] == BEL)
                || (bytes[cursor] == ESC && cursor + 1 < bytes.len() && bytes[cursor + 1] == b'\\')
            {
                end = Some(if bytes[cursor] == BEL { cursor + 1 } else { cursor + 2 });
                break;
            }
            cursor += 1;
        }
        let Some(end) = end else {
            envelopes.push(FakeTerminalOutputEnvelope::Raw(bytes[offset..].to_vec()));
            break;
        };
        let raw = bytes[offset..end].to_vec();
        envelopes.push(match string_kind {
            b']' => FakeTerminalOutputEnvelope::Osc(raw),
            b'P' => FakeTerminalOutputEnvelope::Dcs(raw),
            b'_' => FakeTerminalOutputEnvelope::Apc(raw),
            _ => FakeTerminalOutputEnvelope::Raw(raw),
        });
        offset = end;
    }
    envelopes
}
