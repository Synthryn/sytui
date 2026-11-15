use std::sync::Arc;

use crate::{MouseEncoding, TerminalSignal, TerminalSize};

use super::model::{
    CONTROL_STRING_TIMEOUT_MS, CompositionPhase, InputErrorClass, InputErrorCode, InputEvent,
    InputFeedResult, InputParserLimits, InputParserState, InputStringKind, Key, KeyParseError,
    MAX_INPUT_BUFFER_BYTES, TerminalInputEvent,
};
use super::{completes_escape_sequence, valid_utf16_offset};

const PASTE_CHUNK_COALESCE_BYTES: usize = 64;

/// Incremental bounded parser for terminal input records.
#[derive(Clone, Debug)]
pub struct InputParser {
    pub(super) limits: InputParserLimits,
    pub(super) session_generation: u64,
    pub(super) route_generation: String,
    pub(super) state: InputParserState,
    pub(super) stream_offset: u64,
    pub(super) current_byte_offset: u64,
    pub(super) sequence_start_offset: Option<u64>,
    pub(super) event_sequence_offsets: Vec<(usize, u64)>,
    pub(super) sequence_started_at: Option<u64>,
    pub(super) sequence_bytes: usize,
    pub(super) sequence_kind: Option<InputStringKind>,
    pub(super) string_bytes: Vec<u8>,
    pub(super) csi_parameters: Vec<u8>,
    pub(super) csi_intermediates: Vec<u8>,
    pub(super) x10_bytes: Vec<u8>,
    pub(super) mouse_encoding: MouseEncoding,
    pub(super) paste_bytes: PasteBuffer,
    pub(super) paste_candidate: Vec<u8>,
    pub(super) utf8_bytes: Vec<u8>,
    pub(super) utf8_expected: usize,
    pub(super) text: String,
    pub(super) text_bytes: usize,
    pub(super) composition_active: bool,
    pub(super) last_timestamp: u64,
    pub(super) quarantined_bytes: usize,
    pub(super) timeout_recovery: Option<TimeoutRecovery>,
    pub(super) paste_recovery: Option<PasteRecovery>,
    /// Stream offset just past a lone ESC that was given up (Escape timeout, resize, signal).
    pub(super) released_escape_at: Option<u64>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct PasteBuffer {
    pub(super) tail: Option<Arc<PasteChunk>>,
    // `feed` seals this before returning, so parser snapshots share immutable chunks.
    pending: Vec<u8>,
    len: usize,
}

#[derive(Clone, Debug)]
pub(super) struct PasteChunk {
    previous: Option<Arc<PasteChunk>>,
    bytes: Vec<u8>,
}

impl PasteBuffer {
    pub(super) fn len(&self) -> usize {
        self.len
    }

    pub(super) fn push(&mut self, byte: u8) {
        self.pending.push(byte);
        self.len += 1;
    }

    pub(super) fn finish_feed(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let Some(tail) = self.tail.take() else {
            self.tail = Some(Arc::new(PasteChunk {
                previous: None,
                bytes: std::mem::take(&mut self.pending),
            }));
            return;
        };
        if tail.bytes.len() + self.pending.len() <= PASTE_CHUNK_COALESCE_BYTES {
            // Bound node count for tiny feeds by copying at most one small suffix.
            let mut bytes = Vec::with_capacity(tail.bytes.len() + self.pending.len());
            bytes.extend_from_slice(&tail.bytes);
            bytes.append(&mut self.pending);
            self.tail = Some(Arc::new(PasteChunk { previous: tail.previous.clone(), bytes }));
        } else {
            self.tail = Some(Arc::new(PasteChunk {
                previous: Some(tail),
                bytes: std::mem::take(&mut self.pending),
            }));
        }
    }

    pub(super) fn take_bytes(&mut self) -> Vec<u8> {
        let mut chunks = Vec::new();
        let mut chunk = self.tail.as_deref();
        while let Some(current) = chunk {
            chunks.push(current.bytes.as_slice());
            chunk = current.previous.as_deref();
        }

        let mut bytes = Vec::with_capacity(self.len);
        for chunk in chunks.into_iter().rev() {
            bytes.extend_from_slice(chunk);
        }
        bytes.extend_from_slice(&self.pending);
        self.clear();
        bytes
    }

    pub(super) fn clear(&mut self) {
        self.tail = None;
        self.pending.clear();
        self.len = 0;
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TimeoutRecovery {
    pub(super) remaining_bytes: usize,
    pub(super) x10_candidate: bool,
    pub(super) x10_remaining_bytes: usize,
}

#[derive(Clone, Debug)]
pub(super) struct PasteRecovery {
    pub(super) remaining_bytes: usize,
    pub(super) candidate: Vec<u8>,
    pub(super) expires_at: u64,
}

impl Default for InputParser {
    fn default() -> Self {
        Self::new()
    }
}

impl InputParser {
    /// Construct an empty parser using native input contract limits.
    #[must_use]
    pub fn new() -> Self {
        Self {
            limits: InputParserLimits::default(),
            session_generation: 0,
            route_generation: String::from("0"),
            state: InputParserState::Ground,
            stream_offset: 0,
            current_byte_offset: 0,
            sequence_start_offset: None,
            event_sequence_offsets: Vec::new(),
            sequence_started_at: None,
            sequence_bytes: 0,
            sequence_kind: None,
            string_bytes: Vec::new(),
            csi_parameters: Vec::new(),
            csi_intermediates: Vec::new(),
            x10_bytes: Vec::new(),
            mouse_encoding: MouseEncoding::Sgr,
            paste_bytes: PasteBuffer::default(),
            paste_candidate: Vec::new(),
            utf8_bytes: Vec::new(),
            utf8_expected: 0,
            text: String::new(),
            text_bytes: 0,
            composition_active: false,
            last_timestamp: 0,
            quarantined_bytes: 0,
            timeout_recovery: None,
            paste_recovery: None,
            released_escape_at: None,
        }
    }

    /// Construct an empty parser already bound to a live route generation.
    ///
    /// Physical owners use this constructor to share their process-unique
    /// ownership epoch with the probe coordinator before either side accepts
    /// terminal bytes. The parser state is otherwise identical to [`Self::new`].
    ///
    /// # Errors
    ///
    /// Returns [`KeyParseError::InvalidConfiguration`] when the route is empty
    /// or exceeds the bounded route-generation size.
    pub fn with_generation(
        session_generation: u64,
        route_generation: impl Into<String>,
    ) -> Result<Self, KeyParseError> {
        let route_generation = route_generation.into();
        if route_generation.is_empty() || route_generation.len() > 64 {
            return Err(KeyParseError::InvalidConfiguration);
        }
        let mut parser = Self::new();
        parser.session_generation = session_generation;
        parser.route_generation = route_generation;
        Ok(parser)
    }

    /// Construct a parser with explicit bounded limits.
    ///
    /// # Errors
    ///
    /// Returns [`KeyParseError::InvalidConfiguration`] for zero or unsafe limits.
    pub fn with_limits(limits: InputParserLimits) -> Result<Self, KeyParseError> {
        let limits = limits.validate()?;
        Ok(Self {
            limits,
            session_generation: 0,
            route_generation: String::from("0"),
            state: InputParserState::Ground,
            stream_offset: 0,
            current_byte_offset: 0,
            sequence_start_offset: None,
            event_sequence_offsets: Vec::new(),
            sequence_started_at: None,
            sequence_bytes: 0,
            sequence_kind: None,
            string_bytes: Vec::new(),
            csi_parameters: Vec::new(),
            csi_intermediates: Vec::new(),
            x10_bytes: Vec::new(),
            mouse_encoding: MouseEncoding::Sgr,
            paste_bytes: PasteBuffer::default(),
            paste_candidate: Vec::new(),
            utf8_bytes: Vec::new(),
            utf8_expected: 0,
            text: String::new(),
            text_bytes: 0,
            composition_active: false,
            last_timestamp: 0,
            quarantined_bytes: 0,
            timeout_recovery: None,
            paste_recovery: None,
            released_escape_at: None,
        })
    }

    /// Return the active limits.
    #[must_use]
    pub const fn limits(&self) -> InputParserLimits {
        self.limits
    }

    /// Set the standalone Escape ambiguity window without changing sequence limits.
    ///
    /// # Errors
    ///
    /// Returns [`KeyParseError::InvalidConfiguration`] for a zero timeout.
    pub fn set_standalone_escape_timeout_ms(
        &mut self,
        timeout_ms: u64,
    ) -> Result<(), KeyParseError> {
        if timeout_ms == 0 {
            return Err(KeyParseError::InvalidConfiguration);
        }
        self.limits.standalone_escape_timeout_ms = timeout_ms;
        Ok(())
    }

    /// Return the encoding and coordinate unit assigned to parsed mouse
    /// reports.
    #[must_use]
    pub const fn mouse_encoding(&self) -> MouseEncoding {
        self.mouse_encoding
    }

    /// Assign the acknowledged terminal mouse encoding for subsequent SGR
    /// reports. Pixel units are never inferred from coordinates alone.
    pub fn set_mouse_encoding(&mut self, encoding: MouseEncoding) {
        self.mouse_encoding = encoding;
    }

    /// Return the parser's current mouse coordinate unit.
    #[must_use]
    pub const fn mouse_coordinate_unit(&self) -> crate::MouseCoordinateUnit {
        match self.mouse_encoding {
            MouseEncoding::X10 | MouseEncoding::Sgr => crate::MouseCoordinateUnit::Cell,
            MouseEncoding::SgrPixels => crate::MouseCoordinateUnit::Pixel,
            MouseEncoding::Unknown => crate::MouseCoordinateUnit::Unknown,
        }
    }

    /// Return the active route generation.
    #[must_use]
    pub fn route_generation(&self) -> &str {
        &self.route_generation
    }

    /// Return the session generation attached to emitted records.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the current parser state.
    #[must_use]
    pub const fn state(&self) -> InputParserState {
        self.state
    }

    /// Return bytes quarantined after malformed or timed-out input.
    #[must_use]
    pub const fn quarantined_bytes(&self) -> usize {
        self.quarantined_bytes
    }

    /// Return bytes retained for an incomplete record.
    #[must_use]
    pub fn pending_len(&self) -> usize {
        self.sequence_bytes.max(self.utf8_bytes.len())
    }

    /// Return the timeout deadline for the current split record, if any.
    #[must_use]
    pub fn pending_deadline_at_ms(&self) -> Option<u64> {
        self.sequence_started_at.map(|started| started.saturating_add(self.pending_timeout_ms()))
    }

    /// Return the ambiguity window or incomplete-sequence lifetime for the current state.
    #[must_use]
    pub fn pending_timeout_ms(&self) -> u64 {
        match self.state {
            InputParserState::Escape if self.sequence_bytes == 1 => {
                self.limits.standalone_escape_timeout_ms
            }
            InputParserState::Osc
            | InputParserState::Dcs
            | InputParserState::Apc
            | InputParserState::StringEscape
            | InputParserState::Discard
            | InputParserState::DiscardEscape => {
                self.limits.sequence_timeout_ms.min(CONTROL_STRING_TIMEOUT_MS)
            }
            _ => self.limits.sequence_timeout_ms,
        }
    }

    /// Return the parser timestamp after the last admitted operation.
    #[must_use]
    pub const fn last_timestamp(&self) -> u64 {
        self.last_timestamp
    }

    /// Return whether no split record is waiting for more bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.state == InputParserState::Ground && self.utf8_bytes.is_empty() && self.text.is_empty()
    }

    /// Discard a partial record after cancellation.
    pub fn clear(&mut self) {
        self.abort_pending_with_recovery(self.last_timestamp);
        self.timeout_recovery = None;
        self.sequence_start_offset = None;
        self.text.clear();
        self.text_bytes = 0;
    }

    /// Feed bytes at a monotonic timestamp and return semantic records.
    ///
    /// Timestamp failures are represented as typed error events. No malformed
    /// terminal bytes are silently discarded.
    pub fn feed(&mut self, bytes: &[u8], at_ms: u64) -> InputFeedResult {
        self.feed_with_offsets(bytes, at_ms).0
    }

    /// Feed bytes with per-event offsets aligned with the returned events.
    /// Only key, mouse, and focus events have an offset; all other entries are
    /// `None`. Offsets count accepted bytes in the active route stream.
    #[doc(hidden)]
    pub fn feed_with_generation_and_offsets(
        &mut self,
        bytes: &[u8],
        at_ms: u64,
        session_generation: u64,
        route_generation: &str,
    ) -> (InputFeedResult, Vec<Option<u64>>) {
        if session_generation != self.session_generation
            || route_generation != self.route_generation
        {
            self.event_sequence_offsets.clear();
            let mut events = Vec::new();
            self.consume_paste_recovery_bytes(bytes, at_ms, false);
            self.quarantined_bytes =
                self.quarantined_bytes.saturating_add(bytes.len().min(self.limits.max_input_bytes));
            self.emit_error(
                &mut events,
                InputErrorCode::RouteTailQuarantined,
                InputErrorClass::StaleGeneration,
                "current route generation",
                "stale route tail",
                "drop bytes from the previous route and feed them after relabeling",
            );
            let offsets = vec![None; events.len()];
            return (InputFeedResult { events, accepted_bytes: 0, remainder: Vec::new() }, offsets);
        }

        self.feed_with_offsets(bytes, at_ms)
    }

    fn feed_with_offsets(
        &mut self,
        bytes: &[u8],
        at_ms: u64,
    ) -> (InputFeedResult, Vec<Option<u64>>) {
        self.event_sequence_offsets.clear();
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            let offsets = self.take_event_sequence_offsets(events.len());
            return (
                InputFeedResult { events, accepted_bytes: 0, remainder: bytes.to_vec() },
                offsets,
            );
        }
        self.last_timestamp = at_ms;
        // An ESC whose window elapsed is still the introducer of a control sequence that this
        // read completes: a terminal reply cut right after its ESC must not be typed as text.
        let lone_escape = self.state == InputParserState::Escape && self.sequence_bytes == 1;
        if (lone_escape || self.released_escape_at == Some(self.stream_offset))
            && completes_escape_sequence(bytes)
        {
            self.sequence_start_offset = Some(self.stream_offset.saturating_sub(1));
            self.start_sequence(InputParserState::Escape, at_ms);
        } else {
            self.check_timeout(at_ms, &mut events);
        }
        let admitted = bytes.len().min(self.limits.max_input_bytes);
        let mut offset = 0;
        let mut stream_offset_exhausted = false;
        while offset < admitted {
            if events.len() + 1 >= self.limits.max_events_per_feed {
                break;
            }
            let Some(next_stream_offset) = self.stream_offset.checked_add(1) else {
                self.emit_error(
                    &mut events,
                    InputErrorCode::LimitExceeded,
                    InputErrorClass::ResourceLimit,
                    "bounded cumulative input stream",
                    "input byte offset exhausted",
                    "start a new route before feeding more bytes",
                );
                stream_offset_exhausted = true;
                break;
            };
            self.current_byte_offset = self.stream_offset;
            let keep_going = self.process_byte(bytes[offset], at_ms, &mut events);
            self.stream_offset = next_stream_offset;
            offset += 1;
            if !keep_going {
                break;
            }
        }
        self.paste_bytes.finish_feed();
        self.flush_text(&mut events);
        if !stream_offset_exhausted && (bytes.len() > admitted || offset < admitted) {
            self.emit_error(
                &mut events,
                InputErrorCode::LimitExceeded,
                InputErrorClass::ResourceLimit,
                "bounded input chunk",
                "input or event budget exhausted",
                "feed the returned remainder after this bounded chunk",
            );
        }
        let offsets = self.take_event_sequence_offsets(events.len());
        (
            InputFeedResult { events, accepted_bytes: offset, remainder: bytes[offset..].to_vec() },
            offsets,
        )
    }

    /// Advance parser time without admitting bytes, emitting timeout records.
    pub fn advance(&mut self, at_ms: u64) -> Vec<TerminalInputEvent> {
        self.advance_with_offsets(at_ms).0
    }

    /// Advance parser time with per-event offsets aligned with the returned events.
    #[doc(hidden)]
    pub fn advance_with_offsets(
        &mut self,
        at_ms: u64,
    ) -> (Vec<TerminalInputEvent>, Vec<Option<u64>>) {
        self.event_sequence_offsets.clear();
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            let offsets = self.take_event_sequence_offsets(events.len());
            return (events, offsets);
        }
        self.last_timestamp = at_ms;
        self.check_timeout(at_ms, &mut events);
        let offsets = self.take_event_sequence_offsets(events.len());
        (events, offsets)
    }

    fn take_event_sequence_offsets(&mut self, event_count: usize) -> Vec<Option<u64>> {
        let mut offsets = vec![None; event_count];
        for (index, offset) in self.event_sequence_offsets.drain(..) {
            if let Some(event_offset) = offsets.get_mut(index) {
                *event_offset = Some(offset);
            }
        }
        offsets
    }

    /// Feed bytes while validating the producer's route generation. Stale
    /// tails are quarantined with bounded accounting and never reach the
    /// current parser state.
    pub fn feed_with_route(
        &mut self,
        bytes: &[u8],
        at_ms: u64,
        route_generation: &str,
    ) -> InputFeedResult {
        self.feed_with_generation(bytes, at_ms, self.session_generation, route_generation)
    }

    /// Feed bytes while validating the complete producer generation.
    pub fn feed_with_generation(
        &mut self,
        bytes: &[u8],
        at_ms: u64,
        session_generation: u64,
        route_generation: &str,
    ) -> InputFeedResult {
        self.feed_with_generation_and_offsets(bytes, at_ms, session_generation, route_generation).0
    }

    /// Compatibility wrapper returning only ordinary key records. Rich
    /// terminal records should use [`Self::feed`] instead.
    ///
    /// # Errors
    ///
    /// Returns an error when bytes exceed the compatibility buffer, are
    /// malformed UTF-8, or encode a rich record that cannot be represented as
    /// a plain key.
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Key>, KeyParseError> {
        if self.pending_len().saturating_add(bytes.len()) > MAX_INPUT_BUFFER_BYTES {
            self.clear();
            return Err(KeyParseError::TooLong);
        }
        let result = self.feed(bytes, self.last_timestamp);
        let mut keys = Vec::new();
        for record in result.events {
            match record.event {
                InputEvent::Key(event) => keys.push(event.key),
                InputEvent::Text(text) => keys.extend(text.chars().map(Key::Character)),
                InputEvent::Error(error) => {
                    self.clear();
                    return Err(match error.code {
                        InputErrorCode::MalformedUtf8 => KeyParseError::InvalidUtf8,
                        InputErrorCode::LimitExceeded => KeyParseError::TooLong,
                        _ => KeyParseError::UnsupportedSequence,
                    });
                }
                _ => {
                    self.clear();
                    return Err(KeyParseError::UnsupportedSequence);
                }
            }
        }
        if !result.remainder.is_empty() {
            return Err(KeyParseError::TooLong);
        }
        Ok(keys)
    }

    /// Change route generation, cancelling incomplete controls and active IME.
    pub fn begin_route(&mut self, route_generation: &str, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        if route_generation.is_empty() || route_generation.len() > 64 {
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "bounded non-empty route generation",
                "invalid route generation",
                "provide a bounded route generation",
            );
            return events;
        }
        self.flush_text(&mut events);
        self.abort_pending_with_recovery(at_ms);
        self.timeout_recovery = None;
        self.emit_composition_cancel(&mut events);
        self.session_generation = self.session_generation.saturating_add(1);
        route_generation.clone_into(&mut self.route_generation);
        self.stream_offset = 0;
        self.released_escape_at = None;
        self.current_byte_offset = 0;
        self.sequence_start_offset = None;
        self.mouse_encoding = MouseEncoding::Sgr;
        events
    }

    /// Admit a native viewport resize event.
    ///
    /// The resize record keeps the generation that observed the event; the
    /// parser advances before accepting any following terminal replies.
    pub fn resize(&mut self, columns: u16, rows: u16, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
        } else if columns == 0 || rows == 0 {
            self.last_timestamp = at_ms;
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "positive terminal dimensions",
                "invalid resize",
                "provide positive terminal dimensions",
            );
        } else {
            self.last_timestamp = at_ms;
            self.flush_text(&mut events);
            self.abort_pending_in_stream(at_ms);
            self.emit(&mut events, InputEvent::Resize(TerminalSize::new(columns, rows)));
            // Keep the resize record's provenance, then fence replies emitted
            // after the viewport changes under the next generation.
            self.session_generation = self.session_generation.saturating_add(1);
            self.mouse_encoding = MouseEncoding::Sgr;
        }
        events
    }

    /// Admit one normalized process signal.
    pub fn signal(&mut self, signal: TerminalSignal, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        self.flush_text(&mut events);
        self.abort_pending_in_stream(at_ms);
        if signal == TerminalSignal::Suspend {
            self.emit_composition_cancel(&mut events);
        }
        self.emit(&mut events, InputEvent::Signal(signal));
        events
    }

    /// Admit one native IME composition phase without fabricating keyboard bytes.
    pub fn composition(
        &mut self,
        phase: CompositionPhase,
        preedit: &str,
        cursor: usize,
        at_ms: u64,
    ) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        if !valid_utf16_offset(preedit, cursor) {
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "UTF-8 composition cursor boundary",
                "invalid composition cursor",
                "provide a bounded cursor on a character boundary",
            );
            return events;
        }
        if preedit.len() > self.limits.max_text_bytes {
            self.emit_error(
                &mut events,
                InputErrorCode::LimitExceeded,
                InputErrorClass::ResourceLimit,
                "bounded composition text",
                "composition text exceeds max_text_bytes",
                "split the composition commit into bounded input chunks",
            );
            return events;
        }
        if phase == CompositionPhase::Start && self.composition_active {
            self.emit_error(
                &mut events,
                InputErrorCode::MalformedControl,
                InputErrorClass::InvalidInput,
                "no active native composition",
                "active native composition",
                "end or cancel the active composition before starting another",
            );
            return events;
        }
        self.flush_text(&mut events);
        self.abort_pending_in_stream(at_ms);
        self.timeout_recovery = None;
        self.emit(
            &mut events,
            InputEvent::Composition { phase, preedit: preedit.to_owned(), cursor },
        );
        self.composition_active =
            !matches!(phase, CompositionPhase::End | CompositionPhase::Cancel);
        events
    }

    /// Finish a stream, reporting and clearing any incomplete sequence.
    pub fn eof(&mut self, at_ms: u64) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        if at_ms < self.last_timestamp {
            self.emit_error(
                &mut events,
                InputErrorCode::InvalidTimestamp,
                InputErrorClass::InvalidInput,
                "monotonic timestamp",
                "timestamp moved backwards",
                "provide a finite timestamp that does not move backwards",
            );
            return events;
        }
        self.last_timestamp = at_ms;
        if self.has_pending() {
            self.emit_error(
                &mut events,
                InputErrorCode::Truncated,
                InputErrorClass::InvalidInput,
                "complete control sequence",
                "end of input",
                "discard the incomplete sequence and send a complete input frame",
            );
            self.abort_pending();
        }
        self.flush_text(&mut events);
        self.emit_composition_cancel(&mut events);
        self.emit(&mut events, InputEvent::Eof);
        events
    }

    /// Reset parser state and quarantine accounting.
    pub fn reset(&mut self) {
        self.abort_pending_with_recovery(self.last_timestamp);
        self.text.clear();
        self.text_bytes = 0;
        self.quarantined_bytes = 0;
        self.timeout_recovery = None;
        self.composition_active = false;
        self.stream_offset = 0;
        self.released_escape_at = None;
        self.current_byte_offset = 0;
        self.sequence_start_offset = None;
        self.mouse_encoding = MouseEncoding::Sgr;
    }
}
