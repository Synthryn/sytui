use sytui_protocol::Modifiers;

use crate::{KeyboardProtocol, MouseEvent, TerminalSize};

use super::model::{
    CompositionPhase, InputControlKind, InputErrorClass, InputErrorCode, InputEvent,
    InputParserError, InputParserState, InputReplyKind, InputStringKind, Key, KeyEvent,
    TerminalInputEvent,
};
use super::parsing::InputParser;
use super::{
    csi_key, csi_modifiers, kitty_key, kitty_text_only, modify_other_keys, parse_csi,
    parse_sgr_mouse, safe_payload, tilde_key, without_shift,
};

impl InputParser {
    #[expect(
        clippy::too_many_lines,
        reason = "CSI dispatch keeps the preserved terminal grammar in one bounded decision point"
    )]
    pub(super) fn finish_csi(
        &mut self,
        final_byte: char,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        let raw = String::from_utf8_lossy(&self.csi_parameters).to_string();
        let parsed = parse_csi(&raw);
        let intermediates = !self.csi_intermediates.is_empty();
        // DECRQM replies use `$` as an intermediate and `y` as the final
        // byte. Keep this one report family typed so capability probes can
        // correlate it without treating arbitrary CSI intermediates as input.
        let synchronized_output_reply = matches!(
            parsed.as_ref(),
            Some(parsed)
                if final_byte == 'y'
                    && self.csi_intermediates.as_slice() == [b'$']
                    && parsed.private_marker == Some('?')
                    && parsed
                        .parameters
                        .first()
                        .is_some_and(|parameter| *parameter == Some(2026))
                    && parsed.subparameters.iter().all(|field| field.len() == 1)
        );
        self.abort_pending();
        if final_byte == 't' && !intermediates && (raw.starts_with("4;") || raw.starts_with("6;")) {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: String::from("t"),
                    payload: raw,
                },
            );
            return true;
        }
        let Some(parsed) = parsed else {
            self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
            return true;
        };
        if synchronized_output_reply {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: final_byte.to_string(),
                    payload: raw.chars().skip(1).collect(),
                },
            );
            return true;
        }
        if intermediates {
            self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
            return true;
        }
        if final_byte == 'I' && parsed.parameters.is_empty() {
            self.emit_with_sequence_start(events, InputEvent::Focus(true));
            return true;
        }
        if final_byte == 'O' && parsed.parameters.is_empty() {
            self.emit_with_sequence_start(events, InputEvent::Focus(false));
            return true;
        }
        if final_byte == 't'
            && parsed.private_marker.is_none()
            && parsed.parameters.len() == 3
            && parsed.parameters[0] == Some(8)
        {
            if let (Some(rows), Some(columns)) = (parsed.parameters[1], parsed.parameters[2]) {
                if let (Ok(columns), Ok(rows)) = (u16::try_from(columns), u16::try_from(rows)) {
                    if columns > 0 && rows > 0 {
                        self.emit(events, InputEvent::Resize(TerminalSize::new(columns, rows)));
                        return true;
                    }
                }
            }
        }
        if final_byte == 'M' || final_byte == 'm' {
            if parsed.parameters.is_empty() && parsed.private_marker.is_none() && final_byte == 'M'
            {
                self.start_sequence(InputParserState::X10Mouse, self.last_timestamp);
                return true;
            }
            if parsed.private_marker == Some('<')
                && parsed.subparameters.iter().all(|field| field.len() == 1)
            {
                if let Some(mouse) =
                    parse_sgr_mouse(&parsed.parameters, final_byte == 'm', self.mouse_encoding)
                {
                    self.emit_mouse(events, mouse);
                    return true;
                }
            }
        }
        if final_byte == '~' {
            if parsed.private_marker.is_none()
                && parsed.parameters.len() == 1
                && parsed.subparameters.iter().all(|field| field.len() == 1)
            {
                if parsed.parameters[0] == Some(200) {
                    self.start_sequence(InputParserState::Paste, self.last_timestamp);
                    self.paste_bytes.clear();
                    self.paste_candidate.clear();
                    self.sequence_bytes = 6;
                    return true;
                }
                if parsed.parameters[0] == Some(201) {
                    self.emit_control(events, InputControlKind::Csi, "201~", false);
                    return true;
                }
            }
            if parsed.private_marker.is_none()
                && parsed.parameters == [Some(57427)]
                && parsed.subparameters == [vec![Some(57427)]]
            {
                self.emit_key(events, KeyEvent::plain(Key::Named(String::from("kp-begin"))));
                return true;
            }
            if let Some(key) = modify_other_keys(&parsed) {
                self.emit_key(events, key);
                return true;
            }
            if let Some(number) = parsed.parameters.first().copied().flatten() {
                if let Some(key) = tilde_key(number) {
                    if let Some((modifiers, phase)) = csi_modifiers(&parsed, true) {
                        self.emit_key(
                            events,
                            KeyEvent {
                                key,
                                modifiers,
                                protocol: KeyboardProtocol::Classic,
                                phase,
                                shifted_key: None,
                                base_layout_key: None,
                                text: None,
                            },
                        );
                        return true;
                    }
                }
            }
        }
        if final_byte == 'E'
            && parsed.private_marker.is_none()
            && parsed.parameters == [Some(1)]
            && parsed.subparameters == [vec![Some(1)]]
        {
            self.emit_key(events, KeyEvent::plain(Key::Named(String::from("kp-begin"))));
            return true;
        }
        if final_byte == 'u' && parsed.private_marker.is_none() {
            if let Some(text) = kitty_text_only(&parsed) {
                self.emit(events, InputEvent::Text(text));
                return true;
            }
            if let Some(key) = kitty_key(&parsed) {
                self.emit_key(events, key);
                return true;
            }
        }
        // Kitty keyboard capability replies use the private `?` marker and
        // carry the active enhancement flags as a decimal payload. Keep the
        // marker out of the payload so the shared probe matcher can correlate
        // the reply without mistaking it for a key report.
        if final_byte == 'u' && parsed.private_marker == Some('?') {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: String::from("u"),
                    payload: raw.chars().skip(1).collect(),
                },
            );
            return true;
        }
        if let Some(key) = csi_key(final_byte) {
            if parsed.subparameters.first().is_none_or(|field| field.len() == 1)
                && parsed.subparameters.len() <= 2
            {
                if let Some((modifiers, phase)) = csi_modifiers(&parsed, true) {
                    let previous = key == Key::Tab
                        && (parsed.parameters.is_empty() || modifiers.contains(Modifiers::SHIFT));
                    let key = if previous { Key::Previous } else { key };
                    let modifiers = if previous { without_shift(modifiers) } else { modifiers };
                    self.emit_key(
                        events,
                        KeyEvent {
                            key,
                            modifiers,
                            protocol: KeyboardProtocol::Classic,
                            phase,
                            shifted_key: None,
                            base_layout_key: None,
                            text: None,
                        },
                    );
                    return true;
                }
            }
        }
        if matches!(final_byte, 'c' | 'n' | 'R')
            && parsed.subparameters.iter().all(|field| field.len() == 1)
        {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: final_byte.to_string(),
                    payload: parsed
                        .private_marker
                        .map_or(raw.clone(), |_| raw.chars().skip(1).collect()),
                },
            );
            return true;
        }
        self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
        true
    }

    pub(super) fn finish_string(&mut self, events: &mut Vec<TerminalInputEvent>) {
        let kind = self.sequence_kind;
        let payload = safe_payload(&self.string_bytes);
        let (command, body) = payload.split_once(';').map_or((payload.as_str(), ""), |parts| parts);
        self.abort_pending();
        if let Some(kind) = kind {
            let kind = match kind {
                InputStringKind::Osc => InputReplyKind::Osc,
                InputStringKind::Dcs => InputReplyKind::Dcs,
                InputStringKind::Apc => InputReplyKind::Apc,
            };
            self.emit(
                events,
                InputEvent::Reply {
                    kind,
                    command: if command.is_empty() {
                        String::from("data")
                    } else {
                        command.to_owned()
                    },
                    payload: body.to_owned(),
                },
            );
        }
    }

    pub(super) fn emit_mouse(&mut self, events: &mut Vec<TerminalInputEvent>, mouse: MouseEvent) {
        self.flush_text(events);
        self.emit_with_sequence_start(events, InputEvent::Mouse(mouse));
    }
    pub(super) fn emit_key(&mut self, events: &mut Vec<TerminalInputEvent>, key: KeyEvent) {
        self.flush_text(events);
        self.emit_with_sequence_start(events, InputEvent::Key(key));
    }
    pub(super) fn emit_with_sequence_start(
        &mut self,
        events: &mut Vec<TerminalInputEvent>,
        event: InputEvent,
    ) {
        let index = events.len();
        self.emit(events, event);
        if events.len() > index {
            self.event_sequence_offsets
                .push((index, self.sequence_start_offset.unwrap_or(self.current_byte_offset)));
        }
    }
    pub(super) fn emit_control(
        &mut self,
        events: &mut Vec<TerminalInputEvent>,
        kind: InputControlKind,
        command: impl Into<String>,
        recognized: bool,
    ) {
        self.flush_text(events);
        self.emit(events, InputEvent::Control { kind, command: command.into(), recognized });
    }

    pub(super) fn append_text(&mut self, character: char, events: &mut Vec<TerminalInputEvent>) {
        let bytes = character.len_utf8();
        if self.text_bytes + bytes > self.limits.max_text_bytes {
            self.flush_text(events);
        }
        self.text.push(character);
        self.text_bytes += bytes;
    }

    pub(super) fn flush_text(&mut self, events: &mut Vec<TerminalInputEvent>) {
        if self.text.is_empty() {
            return;
        }
        let text = core::mem::take(&mut self.text);
        self.text_bytes = 0;
        self.emit(events, InputEvent::Text(text));
    }

    pub(super) fn emit(&self, events: &mut Vec<TerminalInputEvent>, event: InputEvent) {
        if events.len() < self.limits.max_events_per_feed {
            events.push(TerminalInputEvent {
                session_generation: self.session_generation,
                route_generation: self.route_generation.clone(),
                event,
            });
        }
    }

    pub(super) fn emit_error(
        &mut self,
        events: &mut Vec<TerminalInputEvent>,
        code: InputErrorCode,
        class: InputErrorClass,
        expected: impl Into<String>,
        received: impl Into<String>,
        remedy: impl Into<String>,
    ) {
        self.flush_text(events);
        self.emit(
            events,
            InputEvent::Error(InputParserError {
                code,
                class,
                expected: expected.into(),
                received: received.into(),
                remedy: remedy.into(),
            }),
        );
    }
    pub(super) fn emit_composition_cancel(&mut self, events: &mut Vec<TerminalInputEvent>) {
        if self.composition_active {
            self.emit(
                events,
                InputEvent::Composition {
                    phase: CompositionPhase::Cancel,
                    preedit: String::new(),
                    cursor: 0,
                },
            );
            self.composition_active = false;
        }
    }
}
