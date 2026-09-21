use super::model::{
    InputErrorClass, InputErrorCode, InputParserState, InputStringKind, Key, KeyEvent,
    TerminalInputEvent,
};
use super::parsing::{InputParser, PasteRecovery, TimeoutRecovery};
use super::{PASTE_END_BYTES, is_prefix};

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
            InputParserState::Osc => self.limits.max_osc_bytes.min(self.limits.max_sequence_bytes),
            InputParserState::Dcs => self.limits.max_dcs_bytes.min(self.limits.max_sequence_bytes),
            InputParserState::Apc => self.limits.max_apc_bytes.min(self.limits.max_sequence_bytes),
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
        self.utf8_expected = 0;
        self.sequence_started_at = None;
        match String::from_utf8(bytes) {
            Ok(text) => text.chars().for_each(|character| self.append_text(character, events)),
            Err(_) => self.emit_error(
                events,
                InputErrorCode::MalformedUtf8,
                InputErrorClass::InvalidInput,
                "well-formed UTF-8",
                "malformed UTF-8",
                "replace or remove the malformed UTF-8 sequence",
            ),
        }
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
    }
    pub(super) fn check_timeout(&mut self, timestamp: u64, events: &mut Vec<TerminalInputEvent>) {
        self.expire_paste_recovery(timestamp);
        let Some(started) = self.sequence_started_at else { return };
        if timestamp.saturating_sub(started) < self.limits.sequence_timeout_ms {
            return;
        }
        if self.state == InputParserState::Escape && self.sequence_bytes == 1 {
            self.abort_pending();
            self.emit_key(events, KeyEvent::plain(Key::Escape));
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
        let paste = matches!(self.state, InputParserState::Paste | InputParserState::PasteDiscard);
        self.abort_pending();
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
