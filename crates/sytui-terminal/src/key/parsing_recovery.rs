//! Recovery of the input parser after timeouts, over-limit strings and abandoned sequences.

use super::model::{
    CONTROL_STRING_TIMEOUT_MS, InputErrorClass, InputErrorCode, InputEvent, InputParserState,
    InputStringKind, Key, KeyEvent, RELEASED_ESCAPE_STRING_GATE_MS, TerminalInputEvent,
};
use super::parsing::{
    InputParser, LateGraphicsTail, PasteRecovery, ProvisionalString, ReleasedEscape,
    TimeoutRecovery,
};
use super::{PASTE_END_BYTES, completes_escape_sequence, is_prefix};
use sytui_protocol::{KeyPhase, Modifiers};

/// More than a terminal writes in one graphics answer.
const MAX_LATE_GRAPHICS_BYTES: usize = 256;
/// How long the rest of an answer is waited for, so a cut one never eats typing for good.
const LATE_GRAPHICS_MS: u64 = 10_000;

/// Whether a string body names an image, as every graphics answer does and typing does not.
fn is_graphics_answer(body: &[u8]) -> bool {
    body.starts_with(b"Gi=") || body.starts_with(b"GI=")
}

impl InputParser {
    pub(super) fn start_sequence(&mut self, state: InputParserState, timestamp: u64) {
        self.state = state;
        self.sequence_started_at = Some(timestamp);
        self.sequence_bytes = 1;
        self.sequence_kind = None;
        self.string_bytes.clear();
        self.csi_parameters.clear();
        self.csi_intermediates.clear();
        self.x10_bytes.clear();
    }
    pub(super) fn start_string(
        &mut self,
        state: InputParserState,
        kind: InputStringKind,
        timestamp: u64,
    ) {
        self.start_sequence(state, timestamp);
        self.sequence_kind = Some(kind);
    }

    pub(super) fn record_sequence_byte(&mut self, events: &mut Vec<TerminalInputEvent>) -> bool {
        self.sequence_bytes = self.sequence_bytes.saturating_add(1);
        let limit = match self.state {
            InputParserState::Csi => self.limits.max_csi_bytes.min(self.limits.max_sequence_bytes),
            _ => self.limits.max_sequence_bytes,
        };
        if self.sequence_bytes <= limit {
            return true;
        }
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded terminal sequence",
            "sequence exceeds its configured limit",
            "discard the oversized sequence and retry with bounded input",
        );
        self.abort_pending();
        false
    }

    /// Whether a control string outgrew the limit of its kind. It is then discarded up to its
    /// terminator, `max_sequence_bytes` or the string timeout, so none of it is read as typing.
    pub(super) fn string_exceeds_limit(&mut self, events: &mut Vec<TerminalInputEvent>) -> bool {
        let limit = match self.sequence_kind {
            Some(InputStringKind::Osc) => self.limits.max_osc_bytes,
            Some(InputStringKind::Dcs) => self.limits.max_dcs_bytes,
            Some(InputStringKind::Apc) => self.limits.max_apc_bytes,
            None => self.limits.max_sequence_bytes,
        };
        if self.sequence_bytes <= limit {
            return false;
        }
        self.emit_error(
            events,
            InputErrorCode::LimitExceeded,
            InputErrorClass::ResourceLimit,
            "bounded terminal sequence",
            "sequence exceeds its configured limit",
            "discard the oversized sequence and retry with bounded input",
        );
        self.string_bytes.clear();
        self.state = if self.state == InputParserState::StringEscape {
            InputParserState::DiscardEscape
        } else {
            InputParserState::Discard
        };
        true
    }

    pub(super) fn append_string_byte(&mut self, byte: u8) -> bool {
        let limit = match self.sequence_kind {
            Some(InputStringKind::Osc) => self.limits.max_osc_bytes,
            Some(InputStringKind::Dcs) => self.limits.max_dcs_bytes,
            Some(InputStringKind::Apc) => self.limits.max_apc_bytes,
            None => 0,
        };
        if self.string_bytes.len() >= limit {
            return false;
        }
        self.string_bytes.push(byte);
        true
    }

    pub(super) fn finish_utf8(&mut self, events: &mut Vec<TerminalInputEvent>) {
        let bytes = core::mem::take(&mut self.utf8_bytes);
        let length = bytes.len();
        self.utf8_expected = 0;
        self.sequence_started_at = None;
        if let Ok(text) = String::from_utf8(bytes) {
            text.chars().for_each(|character| self.append_text(character, events));
        } else {
            let end = self.current_byte_offset.saturating_add(1);
            self.emit_malformed_utf8(events, length, end);
        }
    }

    /// Report the `length` malformed bytes before the stream offset `end`. Bytes that follow other
    /// malformed ones belong to the same error: a pasted binary file is one mistake, not thousands.
    pub(super) fn emit_malformed_utf8(
        &mut self,
        events: &mut Vec<TerminalInputEvent>,
        length: usize,
        end: u64,
    ) {
        let start = end.saturating_sub(length as u64);
        if self.malformed_until.replace(end) == Some(start) {
            return;
        }
        self.emit_error(
            events,
            InputErrorCode::MalformedUtf8,
            InputErrorClass::InvalidInput,
            "well-formed UTF-8",
            "malformed UTF-8",
            "replace or remove the malformed UTF-8 bytes",
        );
    }

    pub(super) fn has_pending(&self) -> bool {
        self.state != InputParserState::Ground || !self.utf8_bytes.is_empty()
    }
    pub(super) fn abort_pending(&mut self) {
        self.state = InputParserState::Ground;
        self.sequence_started_at = None;
        self.sequence_bytes = 0;
        self.sequence_kind = None;
        self.string_bytes.clear();
        self.csi_parameters.clear();
        self.csi_intermediates.clear();
        self.x10_bytes.clear();
        self.paste_bytes.clear();
        self.paste_candidate.clear();
        self.utf8_bytes.clear();
        self.utf8_expected = 0;
        self.provisional = None;
        self.terminator_owed = false;
    }

    pub(super) fn released_escape_here(&self) -> Option<ReleasedEscape> {
        self.released_escape.filter(|escape| escape.offset == self.stream_offset)
    }

    fn release_escape(&mut self, at_ms: u64) {
        let escape_at = self.sequence_started_at.unwrap_or(at_ms);
        self.abort_pending();
        self.released_escape = Some(ReleasedEscape {
            offset: self.stream_offset,
            escape_at,
            string_gate_until: Some(at_ms.saturating_add(RELEASED_ESCAPE_STRING_GATE_MS)),
        });
    }

    /// Join a read to the ESC that ended an earlier read, so that no timeout is taken first.
    ///
    /// A control sequence this read completes always joins: the event loop was late, not the
    /// terminal. A read that begins a control string without ending it joins provisionally,
    /// while the ESC is still pending or within the gate after its Escape key was flushed.
    pub(super) fn continue_lone_escape(&mut self, bytes: &[u8], at_ms: u64) -> bool {
        let pending = self.state == InputParserState::Escape && self.sequence_bytes == 1;
        let (escape_at, gate_open) = match (pending, self.released_escape_here()) {
            (true, _) => (self.sequence_started_at.unwrap_or(at_ms), true),
            (false, Some(escape)) => {
                (escape.escape_at, escape.string_gate_until.is_some_and(|until| at_ms < until))
            }
            (false, None) => return false,
        };
        let complete = completes_escape_sequence(bytes);
        if !complete {
            let string_ends_at = escape_at
                .saturating_add(self.limits.sequence_timeout_ms.min(CONTROL_STRING_TIMEOUT_MS));
            // No one types this, so a late graphics answer needs no gate.
            let answer = bytes.strip_prefix(b"_").is_some_and(is_graphics_answer);
            if !(gate_open || answer)
                || !matches!(bytes.first(), Some(b'_' | b'P' | b']'))
                || (at_ms >= string_ends_at && !answer)
                || self.paste_recovery.is_some()
                || self.timeout_recovery.is_some()
            {
                return false;
            }
        }
        self.sequence_start_offset = Some(self.stream_offset.saturating_sub(1));
        // A provisional string keeps its ESC's clock: its bounds run from there.
        self.start_sequence(InputParserState::Escape, if complete { at_ms } else { escape_at });
        if !complete {
            self.provisional = Some(ProvisionalString {
                first_offset: self.stream_offset,
                bytes: Vec::new(),
                escape_owed: pending,
            });
        }
        true
    }

    /// A provisional string reached its time bound without a terminator. A terminal writes a
    /// reply in one piece, so only typing is this slow: the Escape key and the held bytes are
    /// read as the ordinary input they were.
    pub(super) fn reread_provisional(
        &mut self,
        held: ProvisionalString,
        timestamp: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) {
        self.abort_pending();
        if held.escape_owed {
            self.sequence_start_offset = Some(held.first_offset.saturating_sub(1));
            self.emit_key(events, KeyEvent::plain(Key::Escape));
        }
        let mut offset = held.first_offset;
        for byte in held.bytes {
            self.current_byte_offset = offset;
            self.process_byte(byte, timestamp, events);
            offset = offset.saturating_add(1);
        }
        self.flush_text(events);
    }

    pub(super) fn check_timeout(&mut self, timestamp: u64, events: &mut Vec<TerminalInputEvent>) {
        self.expire_paste_recovery(timestamp);
        let Some(deadline) = self.pending_deadline_at_ms() else { return };
        if timestamp < deadline {
            return;
        }
        if self.sequence_started_at.is_none() {
            if let Some(escape) = self.released_escape.as_mut() {
                escape.string_gate_until = None;
            }
            return;
        }
        if let Some(held) = self.provisional.take()
            && !is_graphics_answer(&self.string_bytes)
        {
            self.reread_provisional(held, timestamp, events);
            return;
        }
        if self.state == InputParserState::Escape && self.sequence_bytes == 1 {
            self.release_escape(timestamp);
            self.emit_key(events, KeyEvent::plain(Key::Escape));
            return;
        }
        if self.state == InputParserState::Ss3 && self.sequence_bytes == 2 {
            self.abort_pending();
            self.emit_key(events, Self::alt_character('O'));
            return;
        }
        let timed_out_state = self.state;
        let x10_candidate = timed_out_state == InputParserState::Csi
            && self.csi_parameters.is_empty()
            && self.csi_intermediates.is_empty();
        self.emit_error(
            events,
            InputErrorCode::SequenceTimeout,
            InputErrorClass::ResourceLimit,
            "complete terminal sequence before timeout",
            format!("{:?}", self.state),
            "discard the stale sequence and retry the input",
        );
        self.report_dropped_paste(events);
        let paste = matches!(self.state, InputParserState::Paste | InputParserState::PasteDiscard);
        // A cut answer may have got no further than `G`.
        let late_graphics = (self.sequence_kind == Some(InputStringKind::Apc)
            && (is_graphics_answer(&self.string_bytes)
                || (self.string_bytes.starts_with(b"G")
                    && b"Gi=".starts_with(&self.string_bytes))))
        .then(|| LateGraphicsTail {
            remaining: MAX_LATE_GRAPHICS_BYTES,
            expires_at: timestamp.saturating_add(LATE_GRAPHICS_MS),
            after_escape: matches!(
                self.state,
                InputParserState::StringEscape | InputParserState::DiscardEscape
            ),
        });
        self.abort_pending();
        self.late_graphics = late_graphics;
        if paste {
            self.paste_recovery = Some(PasteRecovery {
                remaining_bytes: self.limits.max_paste_bytes.saturating_add(PASTE_END_BYTES.len()),
                candidate: Vec::new(),
                expires_at: timestamp.saturating_add(self.limits.sequence_timeout_ms),
            });
        }
        if timed_out_state == InputParserState::Csi {
            self.timeout_recovery = Some(TimeoutRecovery {
                remaining_bytes: self.limits.max_sequence_bytes.min(self.limits.max_csi_bytes),
                x10_candidate,
                x10_remaining_bytes: 0,
            });
        }
    }

    /// Drop what is left of a graphics answer that outlived its string deadline. It ends at its
    /// terminator, at a control byte, which is input again, or after `MAX_LATE_GRAPHICS_BYTES`.
    pub(super) fn consume_late_graphics_byte(&mut self, byte: u8, timestamp: u64) -> bool {
        let Some(mut tail) = self.late_graphics.take() else { return false };
        if timestamp >= tail.expires_at {
            return false;
        }
        if tail.after_escape {
            return byte == b'\\';
        }
        match byte {
            0x07 => return true,
            0x1b => {
                self.sequence_start_offset = Some(self.current_byte_offset);
                self.start_sequence(InputParserState::Escape, timestamp);
                self.terminator_owed = true;
                return true;
            }
            0x20..=0x7e => {}
            _ => return false,
        }
        tail.remaining -= 1;
        self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
        self.late_graphics = (tail.remaining > 0).then_some(tail);
        true
    }

    pub(super) fn consume_timeout_recovery(&mut self, byte: u8) -> bool {
        let Some(mut recovery) = self.timeout_recovery else { return false };
        if recovery.x10_remaining_bytes > 0 {
            if byte < 0x20 {
                self.timeout_recovery = None;
                return false;
            }
            recovery.x10_remaining_bytes -= 1;
            recovery.remaining_bytes = recovery.remaining_bytes.saturating_sub(1);
            self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
            self.timeout_recovery = (recovery.x10_remaining_bytes > 0
                && recovery.remaining_bytes > 0)
                .then_some(recovery);
            return true;
        }
        if !(0x20..=0x7e).contains(&byte) {
            self.timeout_recovery = None;
            return false;
        }
        if recovery.x10_candidate {
            if byte != b'M' || recovery.remaining_bytes == 0 {
                self.timeout_recovery = None;
                return false;
            }
            recovery.remaining_bytes -= 1;
            self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
            recovery.x10_candidate = false;
            recovery.x10_remaining_bytes = recovery.remaining_bytes.min(3);
            self.timeout_recovery = (recovery.x10_remaining_bytes > 0).then_some(recovery);
            return true;
        }
        recovery.remaining_bytes = recovery.remaining_bytes.saturating_sub(1);
        self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
        self.timeout_recovery = (byte < 0x40 && recovery.remaining_bytes > 0).then_some(recovery);
        true
    }

    pub(super) fn abort_pending_with_recovery(&mut self, at_ms: u64) {
        let paste = matches!(self.state, InputParserState::Paste | InputParserState::PasteDiscard);
        self.abort_pending();
        if paste {
            self.paste_recovery = Some(PasteRecovery {
                remaining_bytes: self.limits.max_paste_bytes.saturating_add(PASTE_END_BYTES.len()),
                candidate: Vec::new(),
                expires_at: at_ms.saturating_add(self.limits.sequence_timeout_ms),
            });
        }
    }

    /// Abort a partial record at a resize, signal or composition. The terminal's byte stream is
    /// not cut there: the rest of a control string is still discarded up to its terminator. A
    /// lone ESC stays pending: it may be the Escape key, so its own window decides, and the read
    /// after it may still complete its sequence.
    pub(super) fn abort_pending_in_stream(
        &mut self,
        at_ms: u64,
        events: &mut Vec<TerminalInputEvent>,
    ) {
        if self.state == InputParserState::Escape && self.sequence_bytes == 1 {
            return;
        }
        let string_tail = match self.state {
            InputParserState::Osc
            | InputParserState::Dcs
            | InputParserState::Apc
            | InputParserState::Discard => Some(InputParserState::Discard),
            InputParserState::StringEscape | InputParserState::DiscardEscape => {
                Some(InputParserState::DiscardEscape)
            }
            _ => None,
        };
        self.report_dropped_paste(events);
        let (kind, started_at, bytes) =
            (self.sequence_kind, self.sequence_started_at, self.sequence_bytes);
        let provisional = self.provisional.take();
        let body = core::mem::take(&mut self.string_bytes);
        self.abort_pending_with_recovery(at_ms);
        if let Some(state) = string_tail {
            self.state = state;
            self.string_bytes = body;
            self.sequence_kind = kind;
            self.sequence_started_at = started_at;
            self.sequence_bytes = bytes;
            self.provisional = provisional;
        }
    }

    /// A broken paste is discarded until the input falls silent, which typing never does: a read
    /// that is only Ctrl+C ends the discard and is then read as that key.
    pub(super) fn end_paste_discard_on_interrupt(
        &mut self,
        bytes: &[u8],
        events: &mut Vec<TerminalInputEvent>,
    ) {
        let discarding = self.state == InputParserState::PasteDiscard;
        if (self.paste_recovery.is_none() && !discarding) || !is_lone_interrupt(bytes) {
            return;
        }
        self.paste_recovery = None;
        if discarding {
            self.report_dropped_paste(events);
            self.abort_pending();
        }
    }

    pub(super) fn expire_paste_recovery(&mut self, timestamp: u64) {
        if self.paste_recovery.as_ref().is_some_and(|recovery| timestamp >= recovery.expires_at) {
            self.paste_recovery = None;
        }
    }

    pub(super) fn consume_paste_recovery_byte(
        &mut self,
        byte: u8,
        timestamp: u64,
        account: bool,
    ) -> bool {
        self.expire_paste_recovery(timestamp);
        if self.paste_recovery.is_none() {
            return false;
        }
        if account {
            self.quarantined_bytes = self.quarantined_bytes.saturating_add(1);
        }
        let Some(recovery) = self.paste_recovery.as_mut() else { return false };
        recovery.expires_at = timestamp.saturating_add(self.limits.sequence_timeout_ms);
        recovery.remaining_bytes = recovery.remaining_bytes.saturating_sub(1);
        recovery.candidate.push(byte);
        if recovery.candidate == PASTE_END_BYTES {
            self.paste_recovery = None;
            return true;
        }
        while !recovery.candidate.is_empty() && !is_prefix(&recovery.candidate, PASTE_END_BYTES) {
            recovery.candidate.remove(0);
        }
        if recovery.remaining_bytes == 0 {
            self.paste_recovery = None;
        }
        true
    }

    pub(super) fn consume_paste_recovery_bytes(
        &mut self,
        bytes: &[u8],
        timestamp: u64,
        account: bool,
    ) {
        for byte in bytes.iter().take(self.limits.max_input_bytes) {
            if !self.consume_paste_recovery_byte(*byte, timestamp, account) {
                break;
            }
        }
    }
}

/// Whether one read is exactly one Ctrl+C press, in any keyboard encoding.
fn is_lone_interrupt(bytes: &[u8]) -> bool {
    // The longest report of one key is well under this; a bigger read is paste content.
    if bytes.len() > 32 {
        return false;
    }
    let events = InputParser::new().feed(bytes, 0).events;
    let [TerminalInputEvent { event: InputEvent::Key(key), .. }] = events.as_slice() else {
        return false;
    };
    // Lock keys add bits of their own, so only the real modifiers are compared.
    let held = key.modifiers.bits()
        & (Modifiers::SHIFT
            | Modifiers::ALT
            | Modifiers::CONTROL
            | Modifiers::META
            | Modifiers::SUPER
            | Modifiers::HYPER);
    // The classic byte names its modifier in the key itself and carries no bits.
    key.phase == KeyPhase::Press
        && match key.key {
            Key::Control('c') => true,
            Key::Character('c') => held == Modifiers::CONTROL,
            _ => false,
        }
}
