//! Core byte-driven state machine of the input parser.

use sytui_protocol::{KeyPhase, Modifiers};

use crate::{
    KeyboardProtocol, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent,
};

use super::model::{
    InputControlKind, InputErrorClass, InputErrorCode, InputEvent, InputParserState,
    InputStringKind, Key, KeyEvent, MAX_INPUT_BUFFER_BYTES, TerminalInputEvent,
};
use super::parsing::InputParser;
use super::{
    PASTE_END_BYTES, is_prefix, is_utf8_continuation, mouse_button, mouse_modifiers,
    utf8_expected_length,
};

impl InputParser {
    /// Konsole writes its Super key as `Ctrl+X @ s` ahead of the key. All of it arriving in one
    /// read is no typing: the key is that chord, and `Ctrl+X` is never delivered. Returns the
    /// number of bytes taken.
    pub(super) fn konsole_super(
        &mut self,
        bytes: &[u8],
        events: &mut Vec<TerminalInputEvent>,
    ) -> usize {
        if self.state != InputParserState::Ground
            || !self.utf8_bytes.is_empty()
            || !bytes.starts_with(b"\x18@s")
        {
            return 0;
        }
        self.current_byte_offset = self.stream_offset;
        // Anything but a printable key is left to be read for itself.
        let Some(&key @ 0x20..=0x7e) = bytes.get(3) else {
            return 3;
        };
        let mut chord = KeyEvent::plain(Key::Character(char::from(key)));
        chord.modifiers = Modifiers::new(Modifiers::SUPER).unwrap_or_else(|_| Modifiers::empty());
        self.emit_key(events, chord);
        4
    }

    pub(super) fn process_byte(
        &mut self,
        byte: u8,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if self.provisional.as_mut().is_some_and(|held| {
            held.bytes.push(byte);
            held.bytes.len() > MAX_INPUT_BUFFER_BYTES
        }) {
            // More than anyone types before the string's time bound: terminal output.
            self.provisional = None;
        }
        if self.consume_paste_recovery_byte(byte, timestamp, true) {
            return true;
        }
        if self.consume_timeout_recovery(byte) {
            return true;
        }
        if self.consume_late_graphics_byte(byte, timestamp) {
            return true;
        }
        if self.state == InputParserState::Paste {
            // Paste limits are idle limits: a slow link must not turn pasted text into keys.
            self.sequence_started_at = Some(timestamp);
            return self.process_paste_byte(byte, events);
        }
        if self.state == InputParserState::PasteDiscard {
            self.sequence_started_at = Some(timestamp);
            return self.process_paste_discard_byte(byte, events);
        }
        if self.state == InputParserState::X10Mouse {
            return self.process_x10_byte(byte, events);
        }
        let discarding =
            matches!(self.state, InputParserState::Discard | InputParserState::DiscardEscape);
        let in_string = matches!(
            self.state,
            InputParserState::Osc
                | InputParserState::Dcs
                | InputParserState::Apc
                | InputParserState::StringEscape
        );
        if discarding || in_string {
            self.sequence_bytes = self.sequence_bytes.saturating_add(1);
            if self.sequence_bytes > self.limits.max_sequence_bytes {
                if in_string {
                    self.emit_error(
                        events,
                        InputErrorCode::LimitExceeded,
                        InputErrorClass::ResourceLimit,
                        "bounded terminal sequence",
                        "sequence exceeds its configured limit",
                        "discard the oversized sequence and retry with bounded input",
                    );
                }
                // A string without a terminator stops swallowing here; this byte is input again.
                self.abort_pending();
            } else if discarding {
                return self.process_discard_byte(byte);
            }
        }
        if !self.utf8_bytes.is_empty() {
            if is_utf8_continuation(byte) {
                self.utf8_bytes.push(byte);
                if self.utf8_bytes.len() == self.utf8_expected {
                    self.finish_utf8(events);
                }
                return true;
            }
            self.emit_error(
                events,
                InputErrorCode::MalformedUtf8,
                InputErrorClass::InvalidInput,
                "UTF-8 continuation byte",
                "non-continuation byte",
                "replace or remove the malformed UTF-8 byte",
            );
            self.utf8_bytes.clear();
            self.utf8_expected = 0;
            self.sequence_started_at = None;
        }
        match self.state {
            InputParserState::Ground => self.process_ground(byte, timestamp, events),
            InputParserState::Escape => self.process_escape(byte, timestamp, events),
            InputParserState::Csi => self.process_csi(byte, events),
            InputParserState::Ss3 => self.process_ss3(byte, events),
            InputParserState::Osc | InputParserState::Dcs | InputParserState::Apc => {
                self.process_string(byte, events)
            }
            InputParserState::StringEscape => self.process_string_escape(byte, events),
            _ => true,
        }
    }

    pub(super) fn process_ground(
        &mut self,
        byte: u8,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        self.sequence_start_offset = Some(self.current_byte_offset);
        if byte == 0x1b {
            self.flush_text(events);
            self.start_sequence(InputParserState::Escape, timestamp);
            return true;
        }
        match byte {
            0x9b => {
                self.flush_text(events);
                self.start_sequence(InputParserState::Csi, timestamp);
                return true;
            }
            0x9d | 0x90 | 0x9f => {
                self.flush_text(events);
                let (state, kind) = match byte {
                    0x9d => (InputParserState::Osc, InputStringKind::Osc),
                    0x90 => (InputParserState::Dcs, InputStringKind::Dcs),
                    _ => (InputParserState::Apc, InputStringKind::Apc),
                };
                self.start_string(state, kind, timestamp);
                return true;
            }
            0x9c => {
                self.emit_error(
                    events,
                    InputErrorCode::MalformedControl,
                    InputErrorClass::InvalidInput,
                    "string terminator inside a string",
                    "unexpected string terminator",
                    "discard the unexpected terminator",
                );
                return true;
            }
            _ => {}
        }
        if (0xc2..=0xf4).contains(&byte) {
            self.utf8_bytes.push(byte);
            self.utf8_expected = utf8_expected_length(byte);
            self.sequence_started_at = Some(timestamp);
            return true;
        }
        if byte >= 0x80 {
            self.emit_error(
                events,
                InputErrorCode::MalformedUtf8,
                InputErrorClass::InvalidInput,
                "UTF-8 leading byte",
                "malformed UTF-8",
                "replace or remove the malformed UTF-8 byte",
            );
            return true;
        }
        if (0x20..=0x7e).contains(&byte) {
            self.append_text(char::from(byte), events);
            return true;
        }
        match byte {
            0x03 => self.emit_key(events, KeyEvent::plain(Key::Control('c'))),
            0x08 | 0x7f => self.emit_key(events, KeyEvent::plain(Key::Backspace)),
            0x09 => self.emit_key(events, KeyEvent::plain(Key::Tab)),
            0x0d => self.emit_key(events, KeyEvent::plain(Key::Enter)),
            0x00..=0x1a | 0x1c..=0x1f => self.emit_key(events, Self::control_key(byte)),
            _ => self.emit_control(
                events,
                InputControlKind::C0,
                format!("control-{byte:02x}"),
                false,
            ),
        }
        true
    }

    pub(super) fn control_key(byte: u8) -> KeyEvent {
        let key = match byte {
            0x00 => ' ',
            0x1c => '\\',
            0x1d => ']',
            0x1e => '^',
            0x1f => '_',
            _ => char::from_u32(u32::from(0x60_u8.saturating_add(byte))).unwrap_or('?'),
        };
        KeyEvent {
            key: Key::Control(key),
            modifiers: Modifiers::new(Modifiers::CONTROL).unwrap_or_else(|_| Modifiers::empty()),
            protocol: KeyboardProtocol::Classic,
            phase: KeyPhase::Press,
            shifted_key: None,
            base_layout_key: None,
            text: None,
            keypad: false,
        }
    }

    /// Alt held with a printable character, which classic terminals send as ESC then the character.
    pub(super) fn alt_character(character: char) -> KeyEvent {
        KeyEvent {
            key: Key::Character(character),
            modifiers: Modifiers::new(Modifiers::ALT).unwrap_or_else(|_| Modifiers::empty()),
            protocol: KeyboardProtocol::Classic,
            phase: KeyPhase::Press,
            shifted_key: None,
            base_layout_key: None,
            text: None,
            keypad: false,
        }
    }

    pub(super) fn process_escape(
        &mut self,
        byte: u8,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if core::mem::take(&mut self.terminator_owed) && byte == b'\\' {
            self.abort_pending();
            return true;
        }
        match byte {
            b'[' => {
                self.start_sequence(InputParserState::Csi, timestamp);
                true
            }
            b']' | b'P' | b'_' => {
                // The string's time and byte bounds run from its ESC, not from this byte.
                (self.state, self.sequence_kind) = match byte {
                    b']' => (InputParserState::Osc, Some(InputStringKind::Osc)),
                    b'P' => (InputParserState::Dcs, Some(InputStringKind::Dcs)),
                    _ => (InputParserState::Apc, Some(InputStringKind::Apc)),
                };
                true
            }
            b'O' => {
                self.state = InputParserState::Ss3;
                true
            }
            0x1b => {
                self.emit_key(events, KeyEvent::plain(Key::Escape));
                self.sequence_start_offset = Some(self.current_byte_offset);
                self.start_sequence(InputParserState::Escape, timestamp);
                true
            }
            0x20..=0x7e => {
                self.abort_pending();
                self.emit_key(events, Self::alt_character(char::from(byte)));
                true
            }
            // A busy app reads Escape and the Ctrl+C after it as one: the interrupt must not be lost.
            0x03 => {
                self.emit_key(events, KeyEvent::plain(Key::Escape));
                self.abort_pending();
                self.sequence_start_offset = Some(self.current_byte_offset);
                self.emit_key(events, KeyEvent::plain(Key::Control('c')));
                true
            }
            // The classic form of Alt with Backspace, Tab, Enter or a control letter.
            0x01..=0x1a | 0x7f => {
                self.abort_pending();
                let mut key = match byte {
                    0x08 | 0x7f => KeyEvent::plain(Key::Backspace),
                    0x09 => KeyEvent::plain(Key::Tab),
                    0x0d => KeyEvent::plain(Key::Enter),
                    _ => Self::control_key(byte),
                };
                key.modifiers = Modifiers::new(key.modifiers.bits() | Modifiers::ALT)
                    .unwrap_or_else(|_| Modifiers::empty());
                self.emit_key(events, key);
                true
            }
            _ => {
                self.emit_control(
                    events,
                    InputControlKind::C0,
                    format!("escape-{byte:02x}"),
                    false,
                );
                self.abort_pending();
                true
            }
        }
    }

    pub(super) fn process_csi(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if (0x40..=0x7e).contains(&byte) {
            return self.finish_csi(char::from(byte), events);
        }
        if (0x30..=0x3f).contains(&byte)
            || (byte == b'-' && self.csi_parameters.first() == Some(&b'<'))
        {
            self.csi_parameters.push(byte);
            if self.csi_parameters.len() <= self.limits.max_csi_bytes {
                return true;
            }
        } else if (0x20..=0x2f).contains(&byte) {
            self.csi_intermediates.push(byte);
            if self.csi_intermediates.len() <= self.limits.max_csi_bytes {
                return true;
            }
        } else {
            self.emit_error(
                events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "CSI parameter, intermediate, or final byte",
                "invalid CSI byte",
                "discard the malformed CSI sequence",
            );
            self.abort_pending();
            return true;
        }
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded CSI parameters",
            "CSI sequence exceeds its configured limit",
            "discard the oversized CSI sequence and retry with bounded input",
        );
        self.abort_pending();
        false
    }

    pub(super) fn process_ss3(&mut self, byte: u8, events: &mut Vec<TerminalInputEvent>) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if !(0x40..=0x7e).contains(&byte) {
            self.emit_error(
                events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "SS3 final byte",
                "invalid SS3 byte",
                "discard the malformed SS3 sequence",
            );
            self.abort_pending();
            return true;
        }
        // The keypad's Enter in application keypad mode.
        if byte == b'M' {
            self.abort_pending();
            let mut key = KeyEvent::plain(Key::Enter);
            key.keypad = true;
            self.emit_key(events, key);
            return true;
        }
        let key = match byte {
            b'A' => Some(Key::Up),
            b'B' => Some(Key::Down),
            b'C' => Some(Key::Right),
            b'D' => Some(Key::Left),
            b'F' => Some(Key::End),
            b'H' => Some(Key::Home),
            b'P' => Some(Key::Function(1)),
            b'Q' => Some(Key::Function(2)),
            b'R' => Some(Key::Function(3)),
            b'S' => Some(Key::Function(4)),
            _ => None,
        };
        self.abort_pending();
        if let Some(key) = key {
            self.emit_key(events, KeyEvent::plain(key));
        } else {
            self.emit_control(events, InputControlKind::Ss3, char::from(byte).to_string(), false);
        }
        true
    }

    pub(super) fn process_string(
        &mut self,
        byte: u8,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if self.string_exceeds_limit(events) {
            return self.process_discard_byte(byte);
        }
        if byte == 0x1b {
            self.state = InputParserState::StringEscape;
            return true;
        }
        if byte == 0x9c || (self.sequence_kind == Some(InputStringKind::Osc) && byte == 0x07) {
            self.finish_string(events);
            return true;
        }
        if !self.append_string_byte(byte) {
            self.discard_oversized_string(events);
        }
        true
    }

    pub(super) fn process_string_escape(
        &mut self,
        byte: u8,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if self.string_exceeds_limit(events) {
            return self.process_discard_byte(byte);
        }
        if byte == b'\\' {
            self.finish_string(events);
            return true;
        }
        let kind = self.sequence_kind;
        self.state = match kind {
            Some(InputStringKind::Osc) => InputParserState::Osc,
            Some(InputStringKind::Dcs) => InputParserState::Dcs,
            Some(InputStringKind::Apc) => InputParserState::Apc,
            None => InputParserState::Ground,
        };
        if !self.append_string_byte(0x1b) || !self.append_string_byte(byte) {
            self.discard_oversized_string(events);
        }
        true
    }

    fn discard_oversized_string(&mut self, events: &mut Vec<TerminalInputEvent>) {
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded string payload",
            "string payload exceeds its configured limit",
            "discard the oversized control and retry with bounded data",
        );
        self.state = InputParserState::Discard;
    }

    pub(super) fn process_x10_byte(
        &mut self,
        byte: u8,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if !self.record_sequence_byte(events) {
            return false;
        }
        if byte < 0x20 {
            self.emit_error(
                events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "X10 mouse payload bytes",
                "control byte",
                "discard the malformed X10 mouse report",
            );
            self.abort_pending();
            return true;
        }
        self.x10_bytes.push(byte);
        if self.x10_bytes.len() < 3 {
            return true;
        }
        let bytes = self.x10_bytes.clone();
        self.abort_pending();
        let code = bytes[0].saturating_sub(0x20);
        let column = bytes[1].saturating_sub(0x20);
        let row = bytes[2].saturating_sub(0x20);
        if column == 0 || row == 0 {
            self.emit_control(events, InputControlKind::Csi, "M", false);
            return true;
        }
        if code & 128 != 0 {
            return true;
        }
        let action = if code & 64 != 0 {
            MouseAction::wheel(u32::from(code))
        } else if code & 32 != 0 {
            MouseAction::Motion
        } else if code & 3 == 3 {
            MouseAction::Release
        } else {
            MouseAction::Press
        };
        self.emit_mouse(
            events,
            MouseEvent {
                button: if code & 64 != 0 {
                    MouseButton::None
                } else {
                    mouse_button(u32::from(code))
                },
                action,
                column: u16::from(column - 1),
                row: u16::from(row - 1),
                motion: code & 32 != 0,
                modifiers: mouse_modifiers(u32::from(code)),
                encoding: MouseEncoding::X10,
                coordinate_unit: MouseCoordinateUnit::Cell,
                offset_column: 0,
                offset_row: 0,
            },
        );
        true
    }

    pub(super) fn process_paste_byte(
        &mut self,
        byte: u8,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        self.paste_candidate.push(byte);
        if self.paste_candidate == PASTE_END_BYTES {
            let bytes = self.paste_bytes.take_bytes();
            self.abort_pending();
            // A stray byte must not cost the whole paste: it arrives as U+FFFD.
            let text = String::from_utf8(bytes)
                .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned());
            self.emit(events, InputEvent::Paste(text));
            return true;
        }
        if is_prefix(&self.paste_candidate, PASTE_END_BYTES) {
            return true;
        }
        while !self.paste_candidate.is_empty() && !is_prefix(&self.paste_candidate, PASTE_END_BYTES)
        {
            let byte = self.paste_candidate.remove(0);
            if self.paste_bytes.len() >= self.limits.max_paste_bytes {
                self.paste_dropped = self.paste_bytes.len() + 1;
                self.paste_bytes.clear();
                self.state = InputParserState::PasteDiscard;
                self.discard_paste_prefix();
                return true;
            }
            self.paste_bytes.push(byte);
        }
        true
    }

    pub(super) fn process_paste_discard_byte(
        &mut self,
        byte: u8,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        self.paste_candidate.push(byte);
        if self.paste_candidate == PASTE_END_BYTES {
            self.report_dropped_paste(events);
            self.abort_pending();
            return true;
        }
        self.discard_paste_prefix();
        true
    }

    /// Count and drop leading bytes that cannot start the end marker.
    fn discard_paste_prefix(&mut self) {
        while !self.paste_candidate.is_empty() && !is_prefix(&self.paste_candidate, PASTE_END_BYTES)
        {
            self.paste_candidate.remove(0);
            self.paste_dropped = self.paste_dropped.saturating_add(1);
        }
    }

    /// Say once that an over-limit paste was dropped, with its size as far as it was read.
    pub(super) fn report_dropped_paste(&mut self, events: &mut Vec<TerminalInputEvent>) {
        let size = std::mem::take(&mut self.paste_dropped);
        if size == 0 {
            return;
        }
        let limit = self.limits.max_paste_bytes;
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded paste payload",
            format!("paste of {size} bytes exceeds the {limit} byte limit"),
            "discard the paste and retry with a smaller payload",
        );
    }

    pub(super) fn process_discard_byte(&mut self, byte: u8) -> bool {
        if self.state == InputParserState::DiscardEscape {
            if byte == b'\\' {
                self.abort_pending();
            } else if byte != 0x1b {
                self.state = InputParserState::Discard;
            }
            return true;
        }
        if byte == 0x9c || (self.sequence_kind == Some(InputStringKind::Osc) && byte == 0x07) {
            self.abort_pending();
        } else if byte == 0x1b {
            self.state = InputParserState::DiscardEscape;
        }
        true
    }
}
