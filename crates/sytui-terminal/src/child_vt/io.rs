//! Byte feeding of the child VT parser: controls, strings and discard recovery.

use super::model::{DiscardKind, StringKind};
use super::notices::awaits_continuation;
use super::validation::split_colons;
use super::{
    ChildVtControl, ChildVtControlFamily, ChildVtCursor, ChildVtDiagnosticKind, ChildVtFeed,
    ChildVtOperation, ChildVtParser, ChildVtParserState, ChildVtTab, FLAG_CSI_CURRENT_STARTED,
    FLAG_CSI_SAW_SEPARATOR, MAX_INTERMEDIATES,
};

impl ChildVtParser {
    pub(super) fn process_byte(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if self.utf8_len != 0 {
            // The second byte of some leads is narrower: overlong forms, surrogates and values
            // past U+10FFFF are already wrong there.
            let continuation = match (self.utf8_len, self.utf8[0]) {
                (1, 0xE0) => 0xA0..=0xBF,
                (1, 0xED) => 0x80..=0x9F,
                (1, 0xF0) => 0x90..=0xBF,
                (1, 0xF4) => 0x80..=0x8F,
                _ => 0x80..=0xBF,
            };
            if continuation.contains(&byte) {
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
                            result.diagnose(
                                ChildVtDiagnosticKind::Unsupported,
                                ChildVtControlFamily::Utf8,
                                u8::try_from(codepoint).ok(),
                            );
                        } else {
                            self.text(character, result);
                        }
                    }
                }
                return;
            }
            self.utf8_broken = self.utf8_expected.saturating_sub(self.utf8_len);
            self.utf8_len = 0;
            self.utf8_expected = 0;
            self.state = ChildVtParserState::Ground;
            self.unreadable(byte, result);
            self.process_byte(byte, result);
            return;
        }

        // What is left of a broken character is unreadable too, never the C1 control of the same
        // value, which could open a string that swallows the output. Kitty shows each byte.
        if self.utf8_broken != 0 {
            if (0x80..=0xBF).contains(&byte) {
                self.utf8_broken -= 1;
                self.unreadable(byte, result);
                return;
            }
            self.utf8_broken = 0;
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
                self.begin_csi(1);
            }
            0x9C => result.diagnose(
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::Escape,
                Some(byte),
            ),
            0x9D => self.begin_string_with_len(StringKind::Osc, 1, result),
            0x9E => self.begin_string_with_len(StringKind::Pm, 1, result),
            0x9F => self.begin_string_with_len(StringKind::Apc, 1, result),
            0x00..=0x1F => self.process_c0(byte, result),
            0x20..=0x7E => self.text(char::from(byte), result),
            0x7F => result.diagnose(
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::C0,
                Some(byte),
            ),
            0x80..=0x8F | 0x91..=0x9A => result.diagnose(
                ChildVtDiagnosticKind::MalformedUtf8,
                ChildVtControlFamily::Utf8,
                Some(byte),
            ),
            // Not a control and not the start of a character: a terminal shows that it was there.
            0xA0..=0xC1 | 0xF5..=0xFF => self.unreadable(byte, result),
            0xC2..=0xDF => self.begin_utf8(byte, 2),
            0xE0..=0xEF => self.begin_utf8(byte, 3),
            0xF0..=0xF4 => self.begin_utf8(byte, 4),
        }
    }

    fn unreadable(&mut self, byte: u8, result: &mut ChildVtFeed) {
        result.diagnose(
            ChildVtDiagnosticKind::MalformedUtf8,
            ChildVtControlFamily::Utf8,
            Some(byte),
        );
        self.text('\u{fffd}', result);
    }

    fn process_c0(&mut self, byte: u8, result: &mut ChildVtFeed) {
        if matches!(byte, 0x0E | 0x0F) {
            self.shifted = byte == 0x0E;
            return;
        }
        let control = match byte {
            0x07 => {
                result.notices.bells = result.notices.bells.saturating_add(1);
                Some(ChildVtControl::Bell)
            }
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
            result.diagnose(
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
            result.diagnose(
                ChildVtDiagnosticKind::SequenceLimit,
                ChildVtControlFamily::Escape,
                Some(byte),
            );
            self.reset_state();
            return;
        }
        if !self.sequence_byte(ChildVtControlFamily::Escape, result) {
            return;
        }
        match byte {
            0x30..=0x7E if self.escape_intermediate_len != 0 => {
                self.finish_intermediate_escape(byte, result);
            }
            b'[' => self.begin_csi(2),
            b']' => self.begin_string(StringKind::Osc, result),
            b'_' => self.begin_string(StringKind::Apc, result),
            b'P' => self.begin_string(StringKind::Dcs, result),
            b'X' => self.begin_string(StringKind::Sos, result),
            b'^' => self.begin_string(StringKind::Pm, result),
            // Executed inside a sequence, which goes on (ECMA-48, DEC).
            0x00..=0x17 | 0x19 | 0x1C..=0x1F => self.process_c0(byte, result),
            b'7' => {
                self.saved_charset = (self.line_drawing, self.shifted);
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Save), result);
                self.reset_state();
            }
            b'8' => {
                (self.line_drawing, self.shifted) = self.saved_charset;
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::Restore), result);
                self.reset_state();
            }
            b'c' => {
                self.reset_charsets();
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
            b'H' => {
                self.operation(ChildVtOperation::Tab(ChildVtTab::Set), result);
                self.reset_state();
            }
            b'M' => {
                self.operation(ChildVtOperation::Cursor(ChildVtCursor::ReverseIndex), result);
                self.reset_state();
            }
            0x18 | 0x1A => self.reset_state(),
            0x20..=0x2F => {
                if self.escape_intermediate_len == MAX_INTERMEDIATES {
                    self.mark_discard(
                        DiscardKind::Sequence(ChildVtControlFamily::Escape),
                        ChildVtDiagnosticKind::SequenceLimit,
                        ChildVtControlFamily::Escape,
                        result,
                    );
                } else {
                    self.escape_intermediates[self.escape_intermediate_len] = byte;
                    self.escape_intermediate_len += 1;
                }
            }
            0x30..=0x7E => {
                result.diagnose(
                    ChildVtDiagnosticKind::Unsupported,
                    ChildVtControlFamily::Escape,
                    Some(byte),
                );
                self.reset_state();
            }
            0x7F => {}
            _ => {
                result.diagnose(
                    ChildVtDiagnosticKind::Malformed,
                    ChildVtControlFamily::Escape,
                    Some(byte),
                );
                self.reset_state();
            }
        }
    }

    /// Ends an escape with intermediate bytes: a character set, or the alignment pattern.
    fn finish_intermediate_escape(&mut self, byte: u8, result: &mut ChildVtFeed) {
        match (&self.escape_intermediates[..self.escape_intermediate_len], byte) {
            (&[set @ (b'(' | b')')], _) => {
                self.line_drawing[usize::from(set == b')')] = byte == b'0';
            }
            (b"#", b'8') => self.operation(ChildVtOperation::AlignmentTest, result),
            _ => result.diagnose(
                ChildVtDiagnosticKind::Unsupported,
                ChildVtControlFamily::Escape,
                Some(byte),
            ),
        }
        self.reset_state();
    }

    pub(super) fn reset_charsets(&mut self) {
        self.line_drawing = [false; 2];
        self.shifted = false;
        self.saved_charset = ([false; 2], false);
    }

    fn begin_csi(&mut self, sequence_len: usize) {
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
            result.diagnose(
                ChildVtDiagnosticKind::SequenceLimit,
                ChildVtControlFamily::Csi,
                Some(byte),
            );
            self.reset_state();
            return;
        }
        if !self.sequence_byte(ChildVtControlFamily::Csi, result) {
            return;
        }
        match byte {
            0x18 | 0x1A => self.reset_state(),
            // Executed inside a sequence, which goes on (ECMA-48, DEC).
            0x00..=0x17 | 0x19 | 0x1C..=0x1F => self.process_c0(byte, result),
            b'0'..=b'9' => self.csi_digit(byte - b'0'),
            b';' | b':' => self.csi_separator(byte == b':'),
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

    fn csi_separator(&mut self, joined: bool) {
        if self.csi_intermediate_len != 0 {
            self.csi_invalid = Some(ChildVtDiagnosticKind::Malformed);
        }
        self.push_csi_param();
        self.csi_next_joined = joined;
        self.flags |= FLAG_CSI_SAW_SEPARATOR;
    }

    fn push_csi_param(&mut self) {
        if self.csi_params.len() >= self.limits.max_params {
            self.csi_invalid = Some(ChildVtDiagnosticKind::ParameterLimit);
        } else {
            self.csi_joined.push(self.csi_next_joined);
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
        let has_intermediates = self.csi_intermediate_len != 0;
        let soft_reset = private.is_none()
            && final_byte == b'p'
            && self.csi_intermediates[..self.csi_intermediate_len] == *b"!";
        let mut params = core::mem::take(&mut self.csi_params);
        let joined = core::mem::take(&mut self.csi_joined);
        let invalid = self.csi_invalid.take();
        self.reset_state();
        if let Some(kind) = invalid {
            result.diagnose(kind, ChildVtControlFamily::Csi, Some(final_byte));
            return;
        }
        if joined.contains(&true) {
            let Some(split) =
                (final_byte == b'm').then(|| split_colons(&params, &joined)).flatten()
            else {
                result.diagnose(
                    ChildVtDiagnosticKind::Unsupported,
                    ChildVtControlFamily::Csi,
                    Some(final_byte),
                );
                return;
            };
            params = split;
        }
        if soft_reset && params.is_empty() {
            self.reset_charsets();
            self.operation(ChildVtOperation::SoftReset, result);
            return;
        }
        self.dispatch_csi(private, has_intermediates, &params, final_byte, result);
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
        result.diagnose(ChildVtDiagnosticKind::Unsupported, kind.family(), None);
    }

    fn process_string(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let Some(kind) = self.string_kind else {
            self.reset_state();
            return;
        };
        let limit = self.string_limit();
        if self.string_escape {
            self.sequence_len = self.sequence_len.saturating_add(1);
            if byte == b'\\'
                || byte == 0x9C
                || (kind == StringKind::Osc && byte == 0x07)
                || matches!(byte, 0x18 | 0x1A)
            {
                if self.sequence_len > limit {
                    self.sequence_len = limit;
                    result.diagnose(ChildVtDiagnosticKind::SequenceLimit, kind.family(), None);
                } else if !matches!(byte, 0x18 | 0x1A) {
                    self.finish_string(result);
                }
                self.reset_state();
                return;
            }
            self.string_escape = byte == 0x1B;
            if self.sequence_len > limit {
                self.sequence_len = limit;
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
            if self.sequence_len > limit {
                self.sequence_len = limit;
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
            if self.sequence_len > limit {
                result.diagnose(ChildVtDiagnosticKind::SequenceLimit, kind.family(), Some(byte));
            } else {
                self.finish_string(result);
            }
            self.reset_state();
            return;
        }
        if matches!(byte, 0x18 | 0x1A) {
            self.reset_state();
            return;
        }
        // 0x9C is also a continuation byte: a title may hold U+672C, which is E6 9C AC.
        if byte == 0x9C && !awaits_continuation(&self.string) {
            self.finish_string(result);
            self.reset_state();
            return;
        }
        self.sequence_len = self.sequence_len.saturating_add(1);
        self.string_len = self.string_len.saturating_add(1);
        if self.sequence_len > limit || self.string_len > limit {
            self.sequence_len = limit;
            self.string_len = limit;
            self.mark_discard(
                DiscardKind::String(kind),
                ChildVtDiagnosticKind::SequenceLimit,
                kind.family(),
                result,
            );
        } else if kind == StringKind::Osc {
            self.string.push(byte);
        }
    }

    fn process_discard(&mut self, byte: u8, result: &mut ChildVtFeed) {
        let Some(kind) = self.discard_kind else {
            self.reset_state();
            return;
        };
        match kind {
            DiscardKind::Sequence(_) => {
                if byte == 0x1B {
                    self.begin_escape(result);
                } else if matches!(byte, 0x18 | 0x1A | 0x40..=0x7E) {
                    self.reset_state();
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

    fn sequence_byte(&mut self, family: ChildVtControlFamily, result: &mut ChildVtFeed) -> bool {
        self.sequence_len = self.sequence_len.saturating_add(1);
        if self.sequence_len <= self.limits.max_escape_bytes {
            return true;
        }
        self.sequence_len = self.limits.max_escape_bytes;
        self.mark_discard(
            DiscardKind::Sequence(family),
            ChildVtDiagnosticKind::SequenceLimit,
            family,
            result,
        );
        false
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
        result.diagnose(diagnostic_kind, family, None);
    }
}
