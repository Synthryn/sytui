//! Byte feeding of the child VT parser: controls, strings and discard recovery.

use super::model::{DiscardKind, StringKind};
use super::{
    ChildVtControl, ChildVtControlFamily, ChildVtCursor, ChildVtDiagnosticKind, ChildVtFeed,
    ChildVtOperation, ChildVtParser, ChildVtParserState, FLAG_CSI_CURRENT_STARTED,
    FLAG_CSI_SAW_SEPARATOR, MAX_INTERMEDIATES,
};

impl ChildVtParser {
    pub(super) fn process_byte(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if self.utf8_len != 0 {
            if (0x80..=0xBF).contains(&byte) {
                self.utf8[self.utf8_len] = byte;
                self.utf8_len += 1;
                if self.utf8_len == self.utf8_expected {
                    let scalar = core::str::from_utf8(&self.utf8[..self.utf8_len])
                        .ok()
                        .and_then(|value| value.chars().next());
                    self.utf8_len = 0;
                    self.utf8_expected = 0;
                    self.state = ChildVtParserState::Ground;
                    if let Some(character) = scalar {
                        let codepoint = u32::from(character);
                        if (0x80..=0x9F).contains(&codepoint) {
                            self.diagnostic(
                                result,
                                ChildVtDiagnosticKind::Unsupported,
                                ChildVtControlFamily::Utf8,
                                u8::try_from(codepoint).ok(),
                            );
                        } else {
                            self.text(character, result);
                        }
                    } else {
                        self.diagnostic(
                            result,
                            ChildVtDiagnosticKind::MalformedUtf8,
                            ChildVtControlFamily::Utf8,
                            Some(byte),
                        );
                    }
                }
                return;
            }
            self.utf8_len = 0;
            self.utf8_expected = 0;
            self.state = ChildVtParserState::Ground;
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::MalformedUtf8,
                ChildVtControlFamily::Utf8,
                Some(byte),
            );
            self.process_byte(byte, result);
            return;
        }

        match self.state {
            ChildVtParserState::Ground => self.process_ground(byte, result),
            ChildVtParserState::Escape => self.process_escape(byte, result),
            ChildVtParserState::Csi => self.process_csi(byte, result),
            ChildVtParserState::Osc | ChildVtParserState::Apc | ChildVtParserState::Dcs => {
                self.process_string(byte, result);
            }
            ChildVtParserState::Discard => self.process_discard(byte, result),
            ChildVtParserState::Utf8 => {}
        }
    }

    fn process_ground(&mut self, byte: u8, result: &mut ChildVtFeed) {
        match byte {
            0x1B => self.begin_escape(result),
            0x90 => self.begin_string_with_len(StringKind::Dcs, 1, result),
            0x98 => self.begin_string_with_len(StringKind::Sos, 1, result),
            0x9B => {
                self.flush_text(result);
                self.begin_csi_with_len(1);
            }
            0x9C => self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::Escape,
                Some(byte),
            ),
            0x9D => self.begin_string_with_len(StringKind::Osc, 1, result),
            0x9E => self.begin_string_with_len(StringKind::Pm, 1, result),
            0x9F => self.begin_string_with_len(StringKind::Apc, 1, result),
            0x00..=0x1F => self.process_c0(byte, result),
            0x20..=0x7E => self.text(char::from(byte), result),
            0x7F => self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::C0,
                Some(byte),
            ),
            0x80..=0x8F | 0x91..=0x9A | 0x9C..=0xC1 | 0xF5..=0xFF => self.diagnostic(
                result,
                ChildVtDiagnosticKind::MalformedUtf8,
                ChildVtControlFamily::Utf8,
                Some(byte),
            ),
            0xC2..=0xDF => self.begin_utf8(byte, 2),
            0xE0..=0xEF => self.begin_utf8(byte, 3),
            0xF0..=0xF4 => self.begin_utf8(byte, 4),
        }
    }

    fn process_c0(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let control = match byte {
            0x07 => Some(ChildVtControl::Bell),
            0x08 => Some(ChildVtControl::Backspace),
            0x09 => Some(ChildVtControl::HorizontalTab),
            0x0A => Some(ChildVtControl::LineFeed),
            0x0B => Some(ChildVtControl::VerticalTab),
            0x0C => Some(ChildVtControl::FormFeed),
            0x0D => Some(ChildVtControl::CarriageReturn),
            _ => None,
        };
        if let Some(control) = control {
            self.flush_text(result);
            self.operation(ChildVtOperation::Control(control), result);
        } else {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::C0,
                Some(byte),
            );
        }
    }

    fn begin_utf8(&mut self, byte: u8, expected: usize) {
        self.utf8[0] = byte;
        self.utf8_len = 1;
        self.utf8_expected = expected;
        self.state = ChildVtParserState::Utf8;
    }

    fn begin_escape(&mut self, result: &mut ChildVtFeed) {
        self.flush_text(result);
        self.reset_sequence_fields();
        self.state = ChildVtParserState::Escape;
        self.sequence_len = 1;
    }

    fn process_escape(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if byte == 0x1B {
            self.begin_escape(result);
            return;
        }
        if self.sequence_len == self.limits.max_escape_bytes && (0x30..=0x7E).contains(&byte) {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::SequenceLimit,
                ChildVtControlFamily::Escape,
                Some(byte),
            );
            self.reset_state();
            return;
        }
        if !self.sequence_byte(byte, ChildVtControlFamily::Escape, result) {
            return;
        }
        match byte {
            b'[' => self.begin_csi(),
            b']' => self.begin_string(StringKind::Osc, result),
            b'_' => self.begin_string(StringKind::Apc, result),
            b'P' => self.begin_string(StringKind::Dcs, result),
            b'X' => self.begin_string(StringKind::Sos, result),
            b'^' => self.begin_string(StringKind::Pm, result),
            b'7' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Save), result);
                self.reset_state();
            }
            b'8' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Restore), result);
                self.reset_state();
            }
            b'c' => {
                self.operation(ChildVtOperation::Reset, result);
                self.reset_state();
            }
            b'D' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Index), result);
                self.reset_state();
            }
            b'E' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::NextLine(1)), result);
                self.reset_state();
            }
            b'M' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::ReverseIndex), result);
                self.reset_state();
            }
            0x18 | 0x1A => self.reset_state(),
            0x20..=0x2F => {
                if self.escape_intermediate_len == MAX_INTERMEDIATES {
                    self.invalid_sequence(
                        ChildVtControlFamily::Escape,
                        ChildVtDiagnosticKind::SequenceLimit,
                        result,
                    );
                } else {
                    self.escape_intermediates[self.escape_intermediate_len] = byte;
                    self.escape_intermediate_len += 1;
                }
            }
            0x30..=0x7E => {
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::Unsupported,
                    ChildVtControlFamily::Escape,
                    Some(byte),
                );
                self.reset_state();
            }
            0x7F => {}
            _ => {
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::Malformed,
                    ChildVtControlFamily::Escape,
                    Some(byte),
                );
                self.reset_state();
            }
        }
    }

    fn begin_csi(&mut self) {
        self.begin_csi_with_len(2);
    }

    fn begin_csi_with_len(&mut self, sequence_len: usize) {
        self.reset_sequence_fields();
        self.state = ChildVtParserState::Csi;
        self.sequence_len = sequence_len;
    }

    fn process_csi(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if byte == 0x1B {
            self.begin_escape(result);
            return;
        }
        if self.sequence_len == self.limits.max_escape_bytes && (0x40..=0x7E).contains(&byte) {
            self.diagnostic(
                result,
                ChildVtDiagnosticKind::SequenceLimit,
                ChildVtControlFamily::Csi,
                Some(byte),
            );
            self.reset_state();
            return;
        }
        if !self.sequence_byte(byte, ChildVtControlFamily::Csi, result) {
            return;
        }
        match byte {
            0x18 | 0x1A => self.reset_state(),
            b'0'..=b'9' => self.csi_digit(byte - b'0'),
            b';' => self.csi_separator(),
            0x3C..=0x3F => {
                if self.csi_private.is_some()
                    || self.flags & FLAG_CSI_CURRENT_STARTED != 0
                    || !self.csi_params.is_empty()
                    || self.flags & FLAG_CSI_SAW_SEPARATOR != 0
                {
                    self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed);
                } else {
                    self.csi_private = Some(byte);
                }
            }
            0x20..=0x2F => {
                if self.csi_intermediate_len == MAX_INTERMEDIATES {
                    self.csi_invalid = Some(ChildVtDiagnosticKind::SequenceLimit);
                } else {
                    self.csi_intermediates[self.csi_intermediate_len] = byte;
                    self.csi_intermediate_len += 1;
                }
            }
            0x40..=0x7E => self.finish_csi(byte, result),
            0x7F => {}
            _ => self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed),
        }
    }

    fn csi_digit(&mut self, digit: u8) {
        self.flags |= FLAG_CSI_CURRENT_STARTED;
        let value =
            self.csi_current.checked_mul(10).and_then(|value| value.checked_add(u32::from(digit)));
        match value {
            Some(value) if value <= self.limits.max_param_value => self.csi_current = value,
            _ => {
                self.csi_current = self.limits.max_param_value;
                self.csi_invalid = Some(ChildVtDiagnosticKind::ParameterValueLimit);
            }
        }
    }

    fn csi_separator(&mut self) {
        if self.csi_intermediate_len != 0 {
            self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed);
        }
        self.push_csi_param();
        self.flags |= FLAG_CSI_SAW_SEPARATOR;
    }

    fn push_csi_param(&mut self) {
        if self.csi_params.len() >= self.limits.max_params {
            self.csi_invalid = Some(ChildVtDiagnosticKind::ParameterLimit);
        } else {
            self.csi_params.push(if self.flags & FLAG_CSI_CURRENT_STARTED != 0 {
                self.csi_current
            } else {
                0
            });
        }
        self.csi_current = 0;
        self.flags &= !FLAG_CSI_CURRENT_STARTED;
    }

    fn finish_csi(&mut self, final_byte: u8, result: &mut ChildVtFeed) {
        if self.flags & FLAG_CSI_CURRENT_STARTED != 0 || self.flags & FLAG_CSI_SAW_SEPARATOR != 0 {
            self.push_csi_param();
        }
        let private = self.csi_private;
        let intermediates = self.csi_intermediates[..self.csi_intermediate_len].to_vec();
        let params = core::mem::take(&mut self.csi_params);
        let invalid = self.csi_invalid.take();
        self.reset_state();
        if let Some(kind) = invalid {
            self.diagnostic(result, kind, ChildVtControlFamily::Csi, Some(final_byte));
            return;
        }
        self.dispatch_csi(private, &intermediates, &params, final_byte, result);
    }

    fn begin_string(&mut self, kind: StringKind, result: &mut ChildVtFeed) {
        self.begin_string_with_len(kind, 2, result);
    }

    fn begin_string_with_len(
        &mut self,
        kind: StringKind,
        sequence_len: usize,
        result: &mut ChildVtFeed,
    ) {
        self.flush_text(result);
        self.reset_sequence_fields();
        self.state = kind.state();
        self.string_kind = Some(kind);
        self.discard_kind = match kind.state() {
            ChildVtParserState::Discard => Some(DiscardKind::String(kind)),
            _ => None,
        };
        self.sequence_len = sequence_len;
        self.diagnostic(result, ChildVtDiagnosticKind::Unsupported, kind.family(), None);
    }

    fn process_string(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let Some(kind) = self.string_kind else {
            self.reset_state();
            return;
        };
        if self.string_escape {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if byte == b'\\'
                || byte == 0x9C
                || (kind == StringKind::Osc && byte == 0x07)
                || matches!(byte, 0x18 | 0x1A)
            {
                if self.sequence_len > self.limits.max_escape_bytes {
                    self.sequence_len = self.limits.max_escape_bytes;
                    self.diagnostic(
                        result,
                        ChildVtDiagnosticKind::SequenceLimit,
                        kind.family(),
                        None,
                    );
                }
                self.reset_state();
                return;
            }
            self.string_escape = byte == 0x1B;
            if self.sequence_len > self.limits.max_escape_bytes {
                self.sequence_len = self.limits.max_escape_bytes;
                self.mark_discard(
                    DiscardKind::String(kind),
                    ChildVtDiagnosticKind::SequenceLimit,
                    kind.family(),
                    result,
                );
                return;
            }
            if self.string_escape {
                return;
            }
        } else if byte == 0x1B {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if self.sequence_len > self.limits.max_escape_bytes {
                self.sequence_len = self.limits.max_escape_bytes;
                self.mark_discard(
                    DiscardKind::String(kind),
                    ChildVtDiagnosticKind::SequenceLimit,
                    kind.family(),
                    result,
                );
                self.string_escape = true;
                return;
            }
            self.string_escape = true;
            return;
        }
        if kind == StringKind::Osc && byte == 0x07 {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if self.sequence_len > self.limits.max_escape_bytes {
                self.diagnostic(
                    result,
                    ChildVtDiagnosticKind::SequenceLimit,
                    kind.family(),
                    Some(byte),
                );
            }
            self.reset_state();
            return;
        }
        if byte == 0x9C {
            self.reset_state();
            return;
        }
        if matches!(byte, 0x18 | 0x1A) {
            self.reset_state();
            return;
        }
        self.sequence_len = self.sequence_len.saturating_add(1);
        self.string_len = self.string_len.saturating_add(1);
        if self.sequence_len > self.limits.max_escape_bytes
            || self.string_len > self.limits.max_escape_bytes
        {
            self.sequence_len = self.limits.max_escape_bytes;
            self.string_len = self.limits.max_escape_bytes;
            self.mark_discard(
                DiscardKind::String(kind),
                ChildVtDiagnosticKind::SequenceLimit,
                kind.family(),
                result,
            );
        }
    }

    fn process_discard(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let Some(kind) = self.discard_kind else {
            self.reset_state();
            return;
        };
        match kind {
            DiscardKind::Sequence(family) => {
                if matches!(byte, 0x18 | 0x1A) {
                    self.reset_state();
                } else if byte == 0x1B {
                    self.begin_escape(result);
                } else if (0x40..=0x7E).contains(&byte) {
                    self.reset_state();
                } else {
                    let _ = family;
                }
            }
            DiscardKind::String(string_kind) => {
                if byte == 0x9C
                    || matches!(byte, 0x18 | 0x1A)
                    || (string_kind == StringKind::Osc && byte == 0x07)
                {
                    self.reset_state();
                } else if self.string_escape {
                    self.string_escape = false;
                    if byte == b'\\' {
                        self.reset_state();
                    } else if byte == 0x1B {
                        self.string_escape = true;
                    }
                } else if byte == 0x1B {
                    self.string_escape = true;
                }
            }
        }
    }

    fn sequence_byte(
        &mut self,
        byte: u8,
        family: ChildVtControlFamily,
        result: &mut ChildVtFeed,
    ) -> bool {
        self.sequence_len = self.sequence_len.saturating_add(1);
        if self.sequence_len > self.limits.max_escape_bytes {
            self.sequence_len = self.limits.max_escape_bytes;
            self.mark_discard(
                DiscardKind::Sequence(family),
                ChildVtDiagnosticKind::SequenceLimit,
                family,
                result,
            );
            false
        } else {
            let _ = byte;
            true
        }
    }

    fn invalid_sequence(
        &mut self,
        family: ChildVtControlFamily,
        kind: ChildVtDiagnosticKind,
        result: &mut ChildVtFeed,
    ) {
        self.mark_discard(DiscardKind::Sequence(family), kind, family, result);
    }

    fn mark_discard(
        &mut self,
        kind: DiscardKind,
        diagnostic_kind: ChildVtDiagnosticKind,
        family: ChildVtControlFamily,
        result: &mut ChildVtFeed,
    ) {
        self.state = ChildVtParserState::Discard;
        self.discard_kind = Some(kind);
        self.string_kind = match kind {
            DiscardKind::String(string_kind) => Some(string_kind),
            DiscardKind::Sequence(_) => None,
        };
        self.diagnostic(result, diagnostic_kind, family, None);
    }
}
