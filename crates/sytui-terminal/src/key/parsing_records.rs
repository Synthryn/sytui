//! Construction of parsed input records: keys, replies, controls and mouse events.

use sytui_protocol::Modifiers;

use crate::{KeyboardProtocol, MouseEvent};

use super::encoding::ParsedCsi;
use super::model::{
    CompositionPhase, InputControlKind, InputErrorClass, InputErrorCode, InputEvent,
    InputParserError, InputParserState, InputReplyKind, InputStringKind, Key, KeyEvent,
    TerminalInputEvent,
};
use super::parsing::InputParser;
use super::{
    csi_key, functional_modifiers, keypad_key, kitty_key, kitty_text_only, modify_other_keys,
    parse_csi, parse_sgr_mouse, safe_payload, tilde_key,
};
use crate::records::{MouseAction, MouseButton};

impl InputParser {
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
                    && self.csi_intermediates.as_slice() == *b"$"
                    && matches!(
                        (parsed.private_marker, parsed.parameters.first()),
                        (Some('?'), Some(Some(69 | 1016 | 1049 | 2026 | 2031 | 5522)))
                            | (None, Some(Some(8)))
                    )
                    && parsed.subparameters.iter().all(|field| field.len() == 1)
        );
        self.abort_pending();
        // Reports of a size: the window's pixels, a cell's, and the window's cells.
        if final_byte == 't'
            && !intermediates
            && ["4;", "6;", "8;"].iter().any(|report| raw.starts_with(report))
        {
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
                    payload: raw.trim_start_matches('?').to_owned(),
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
            // A release made while another window had the focus is never reported.
            self.held_buttons = 0;
            self.emit_with_sequence_start(events, InputEvent::Focus(false));
            return true;
        }
        self.finish_csi_input(final_byte, &parsed, &raw, events);
        true
    }

    fn finish_csi_input(
        &mut self,
        final_byte: char,
        parsed: &ParsedCsi,
        raw: &str,
        events: &mut Vec<TerminalInputEvent>,
    ) {
        if self.finish_csi_mouse_or_tilde(final_byte, parsed, events) {
            return;
        }
        if final_byte == 'E'
            && parsed.private_marker.is_none()
            && matches!(parsed.parameters.as_slice(), [] | [Some(1)])
        {
            self.emit_key(events, KeyEvent::plain(Key::Named(String::from("kp-begin"))));
            return;
        }
        if final_byte == 'u' && parsed.private_marker.is_none() {
            if let Some(text) = kitty_text_only(parsed) {
                self.emit(events, InputEvent::Text(text));
                return;
            }
            if let Some(key) = kitty_key(parsed) {
                self.emit_key(events, key);
                return;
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
            return;
        }
        // XTSMGRAPHICS reply. Without the `?` marker, `S` is a function key.
        if final_byte == 'S' && parsed.private_marker == Some('?') {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: final_byte.to_string(),
                    payload: raw.chars().skip(1).collect(),
                },
            );
            return;
        }
        if let Some(key) = csi_key(final_byte)
            && parsed.subparameters.first().is_none_or(|field| field.len() == 1)
            && parsed.subparameters.len() <= 2
            && let Some((modifiers, phase)) = functional_modifiers(parsed, self.keys_disambiguated)
        {
            // `CSI Z` is Shift+Tab whether or not it says so.
            let modifiers = if final_byte == 'Z' {
                Modifiers::new(modifiers.bits() | Modifiers::SHIFT)
                    .unwrap_or_else(|_| Modifiers::empty())
            } else {
                modifiers
            };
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
                    keypad: false,
                },
            );
            return;
        }
        // Every cursor query starts below row 1, so a modified report from there is xterm's
        // F3 with modifiers, not an answer.
        if final_byte == 'R'
            && parsed.private_marker.is_none()
            && parsed.parameters.len() == 2
            && parsed.parameters[0] == Some(1)
            && let Some((modifiers, phase)) = functional_modifiers(parsed, self.keys_disambiguated)
            && modifiers.bits() != 0
        {
            let mut key = KeyEvent::plain(Key::Function(3));
            key.modifiers = modifiers;
            key.phase = phase;
            self.emit_key(events, key);
            return;
        }
        if matches!(final_byte, 'c' | 'n' | 'R')
            && parsed.subparameters.iter().all(|field| field.len() == 1)
        {
            self.emit(
                events,
                InputEvent::Reply {
                    kind: InputReplyKind::Csi,
                    command: final_byte.to_string(),
                    // `>` stays: without it a secondary-attributes reply reads as DA1.
                    payload: match parsed.private_marker {
                        None | Some('>') => raw.to_owned(),
                        Some(_) => raw.chars().skip(1).collect(),
                    },
                },
            );
            return;
        }
        self.emit_control(events, InputControlKind::Csi, final_byte.to_string(), false);
    }

    /// Handle mouse reports and `~`-final sequences; `false` leaves the sequence undecided.
    fn finish_csi_mouse_or_tilde(
        &mut self,
        final_byte: char,
        parsed: &ParsedCsi,
        events: &mut Vec<TerminalInputEvent>,
    ) -> bool {
        if final_byte == 'M' || final_byte == 'm' {
            if parsed.parameters.is_empty() && parsed.private_marker.is_none() && final_byte == 'M'
            {
                self.start_sequence(InputParserState::X10Mouse, self.last_timestamp);
                return true;
            }
            if parsed.private_marker == Some('<')
                && parsed.subparameters.iter().all(|field| field.len() == 1)
                && let Some(mouse) = parse_sgr_mouse(
                    &parsed.parameters,
                    final_byte == 'm',
                    self.mouse_encoding,
                    self.mouse_pixels,
                )
            {
                // Buttons 8 to 11 (Back, Forward) have no pointer event: as button `None` they
                // would read as a press, or as the release of the button already held.
                // A window left during a drag is not the end of it: a terminal that says so also
                // goes on reporting the pointer outside, and the release.
                let left = matches!(mouse.action, MouseAction::Leave);
                match mouse.action {
                    MouseAction::Press => self.held_buttons = self.held_buttons.saturating_add(1),
                    MouseAction::Release => self.held_buttons = self.held_buttons.saturating_sub(1),
                    // A move with no button down shows that a release was lost.
                    MouseAction::Motion if mouse.button == MouseButton::None => {
                        self.held_buttons = 0;
                    }
                    _ => {}
                }
                if parsed.parameters[0].is_none_or(|code| code & 128 == 0)
                    && !(left && self.held_buttons > 0)
                {
                    self.emit_mouse(events, mouse);
                }
                return true;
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
            if let Some(key) = modify_other_keys(parsed) {
                self.emit_key(events, key);
                return true;
            }
            if let Some(number) = parsed.parameters.first().copied().flatten()
                && let Some(key) = tilde_key(number)
                && let Some((modifiers, phase)) =
                    functional_modifiers(parsed, self.keys_disambiguated)
            {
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
                        keypad: false,
                    },
                );
                return true;
            }
        }
        false
    }

    pub(super) fn finish_string(&mut self, events: &mut Vec<TerminalInputEvent>) {
        let kind = self.sequence_kind;
        let payload = safe_payload(&self.string_bytes);
        let (command, body) = payload.split_once(';').unwrap_or((payload.as_str(), ""));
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
    pub(super) fn emit_key(&mut self, events: &mut Vec<TerminalInputEvent>, mut key: KeyEvent) {
        if let Key::Named(name) = &key.key
            && let Some(main) = keypad_key(name)
        {
            let chord = Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER;
            if let Key::Character(character) = main
                && key.text.is_none()
                && key.modifiers.bits() & chord == 0
            {
                key.text = Some(character.to_string());
            }
            key.key = main;
            key.keypad = true;
        }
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

    /// Take the next `bytes` of the stream as input that waited before any question was asked: a
    /// reply that begins among them is dropped, keys and pasted text are kept.
    pub fn disown_waiting_replies(&mut self, bytes: u64) {
        self.own_replies_from = self.stream_offset.saturating_add(bytes);
    }

    /// How many of the bytes given to [`Self::disown_waiting_replies`] are still to come.
    #[must_use]
    pub const fn waiting_bytes(&self) -> u64 {
        self.own_replies_from.saturating_sub(self.stream_offset)
    }

    pub(super) fn emit(&self, events: &mut Vec<TerminalInputEvent>, event: InputEvent) {
        let disowned = matches!(event, InputEvent::Reply { .. })
            && self.sequence_start_offset.is_some_and(|start| start < self.own_replies_from);
        if !disowned && events.len() < self.limits.max_events_per_feed {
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
