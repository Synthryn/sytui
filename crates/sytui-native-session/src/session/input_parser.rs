//! Synchronous terminal input parsing over caller-supplied bytes.
//!
//! Hosts that read their own stream (SSH channels, custom streams, `TERM=dumb`)
//! forward bytes here and receive the same semantic input records the native
//! session produces, so no host decodes terminal bytes itself.

#[cfg(feature = "napi")]
use napi::bindgen_prelude::Buffer;
#[cfg(feature = "napi")]
use napi_derive::napi;
use sytui_terminal::InputParserLimits;

#[cfg(not(feature = "napi"))]
type Buffer = Vec<u8>;

use super::input::{
    blank_native_input_event, parse_composition_cursor, parse_composition_phase, parse_signal,
    populate_native_input_event,
};
use super::{BindingError, BindingResult, InputParser, NativeInputEvent, TerminalInputEvent};

/// Parser construction options; absent limits keep the native defaults.
#[cfg_attr(feature = "napi", napi(object))]
#[derive(Debug)]
pub struct NativeInputParserOptions {
    /// Route generation the parser stamps on its records, as decimal text.
    pub route_generation: Option<String>,
    /// Most bytes accepted in one feed.
    pub max_input_bytes: Option<u32>,
    /// Most events produced by one feed.
    pub max_events_per_feed: Option<u32>,
    /// Most bytes in one text event.
    pub max_text_bytes: Option<u32>,
    /// Milliseconds an incomplete sequence may wait before timing out.
    pub sequence_timeout_ms: Option<u32>,
    /// Milliseconds a lone ESC may wait before it is an Escape key.
    pub standalone_escape_timeout_ms: Option<u32>,
}

/// Events from one parser operation plus the bytes the feed did not admit.
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeInputParserBatch {
    /// Events produced by the operation.
    pub events: Vec<NativeInputEvent>,
    /// Input bytes consumed.
    pub accepted: u32,
    /// Input bytes not consumed.
    pub remainder: Buffer,
}

/// Stateful input parser that is independent of any native session.
#[derive(Debug)]
pub struct NativeInputParser {
    parser: InputParser,
    sequence: u64,
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn timestamp(at_ms: i64) -> BindingResult<u64> {
    u64::try_from(at_ms)
        .map_err(|_| BindingError::invalid_input("native input timestamp must not be negative"))
}

impl NativeInputParser {
    /// Builds a parser with validated limits and an optional initial route.
    ///
    /// # Errors
    ///
    /// Returns an invalid-input error for zero or unsafe limits or a malformed route.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn new(options: NativeInputParserOptions) -> BindingResult<Self> {
        let mut limits = InputParserLimits::default();
        let size = |value: u32| {
            usize::try_from(value)
                .map_err(|_| BindingError::invalid_input("input parser limit is out of range"))
        };
        if let Some(bytes) = options.max_input_bytes {
            limits.max_input_bytes = size(bytes)?;
        }
        if let Some(events) = options.max_events_per_feed {
            limits.max_events_per_feed = size(events)?;
        }
        if let Some(bytes) = options.max_text_bytes {
            limits.max_text_bytes = size(bytes)?;
        }
        if let Some(timeout) = options.sequence_timeout_ms {
            limits.sequence_timeout_ms = u64::from(timeout);
        }
        if let Some(timeout) = options.standalone_escape_timeout_ms {
            limits.standalone_escape_timeout_ms = u64::from(timeout);
        }
        let mut parser = InputParser::with_limits(limits).map_err(|cause| {
            BindingError::invalid_input("native input parser limits are invalid")
                .with_source(&cause)
        })?;
        if let Some(route) = options.route_generation
            && !parser.begin_route(&route, 0).is_empty()
        {
            return Err(BindingError::invalid_input("native input route is invalid"));
        }
        Ok(Self { parser, sequence: 0 })
    }

    /// Maximum bytes one feed admits.
    #[must_use]
    pub fn max_input_bytes(&self) -> u32 {
        u32::try_from(self.parser.limits().max_input_bytes).unwrap_or(u32::MAX)
    }

    /// Lifetime of an incomplete (non-Escape) sequence in milliseconds.
    #[must_use]
    pub fn sequence_timeout_ms(&self) -> u32 {
        u32::try_from(self.parser.limits().sequence_timeout_ms).unwrap_or(u32::MAX)
    }

    /// Absolute timestamp at which pending input must be advanced, if any.
    ///
    /// # Errors
    ///
    /// Returns an internal error when the deadline exceeds the Node-API range.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn pending_deadline_at_ms(&self) -> BindingResult<Option<i64>> {
        self.parser
            .pending_deadline_at_ms()
            .map(|deadline| {
                i64::try_from(deadline)
                    .map_err(|_| BindingError::internal("native input deadline exceeds range"))
            })
            .transpose()
    }

    /// Feeds bytes, optionally validating the producer's route generation.
    ///
    /// # Errors
    ///
    /// Returns an error for a negative timestamp or an event beyond the Node-API range.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn feed(
        &mut self,
        bytes: &[u8],
        at_ms: i64,
        route_generation: Option<&str>,
    ) -> BindingResult<NativeInputParserBatch> {
        let at_ms = timestamp(at_ms)?;
        let route = route_generation.unwrap_or_else(|| self.parser.route_generation()).to_owned();
        let generation = self.parser.session_generation();
        let (result, offsets) =
            self.parser.feed_with_generation_and_offsets(bytes, at_ms, generation, &route);
        let accepted = u32::try_from(result.accepted_bytes)
            .map_err(|_| BindingError::internal("native input byte count exceeds range"))?;
        Ok(NativeInputParserBatch {
            events: self.records(&result.events, &offsets)?,
            accepted,
            remainder: Buffer::from(result.remainder),
        })
    }

    /// Advances parser time without bytes, emitting timeout records.
    ///
    /// # Errors
    ///
    /// Returns an error for a negative timestamp.
    pub fn advance(&mut self, at_ms: i64) -> BindingResult<Vec<NativeInputEvent>> {
        let (events, offsets) = self.parser.advance_with_offsets(timestamp(at_ms)?);
        self.records(&events, &offsets)
    }

    /// Ends the stream, reporting any incomplete sequence.
    ///
    /// # Errors
    ///
    /// Returns an error for a negative timestamp.
    pub fn eof(&mut self, at_ms: i64) -> BindingResult<Vec<NativeInputEvent>> {
        let events = self.parser.eof(timestamp(at_ms)?);
        self.records(&events, &[])
    }

    /// Admits a viewport resize.
    ///
    /// # Errors
    ///
    /// Returns an error for a negative timestamp or dimensions beyond `u16`.
    pub fn resize(
        &mut self,
        columns: u32,
        rows: u32,
        at_ms: i64,
    ) -> BindingResult<Vec<NativeInputEvent>> {
        let (Ok(columns), Ok(rows)) = (u16::try_from(columns), u16::try_from(rows)) else {
            return Err(BindingError::invalid_input("native resize dimensions are out of range"));
        };
        let events = self.parser.resize(columns, rows, timestamp(at_ms)?);
        self.records(&events, &[])
    }

    /// Admits one normalized process signal.
    ///
    /// # Errors
    ///
    /// Returns an error for an unsupported signal or a negative timestamp.
    pub fn signal(&mut self, signal: &str, at_ms: i64) -> BindingResult<Vec<NativeInputEvent>> {
        let events = self.parser.signal(parse_signal(signal)?, timestamp(at_ms)?);
        self.records(&events, &[])
    }

    /// Admits one IME composition phase.
    ///
    /// # Errors
    ///
    /// Returns an error for an unsupported phase, cursor, or negative timestamp.
    pub fn composition(
        &mut self,
        phase: &str,
        preedit: &str,
        cursor: u32,
        at_ms: i64,
    ) -> BindingResult<Vec<NativeInputEvent>> {
        let events = self.parser.composition(
            parse_composition_phase(phase)?,
            preedit,
            parse_composition_cursor(cursor)?,
            timestamp(at_ms)?,
        );
        self.records(&events, &[])
    }

    /// Starts a new route generation, cancelling incomplete input and active IME.
    ///
    /// # Errors
    ///
    /// Returns an error for a negative timestamp.
    pub fn begin_route(
        &mut self,
        route_generation: &str,
        at_ms: i64,
    ) -> BindingResult<Vec<NativeInputEvent>> {
        let events = self.parser.begin_route(route_generation, timestamp(at_ms)?);
        self.records(&events, &[])
    }

    /// Drops any partial record and quarantine accounting.
    pub fn reset(&mut self) {
        self.parser.reset();
    }

    fn records(
        &mut self,
        events: &[TerminalInputEvent],
        offsets: &[Option<u64>],
    ) -> BindingResult<Vec<NativeInputEvent>> {
        events
            .iter()
            .enumerate()
            .map(|(index, record)| {
                self.sequence = self.sequence.saturating_add(1);
                let offset = offsets.get(index).copied().flatten();
                let mut native =
                    blank_native_input_event(self.sequence, &record.route_generation, offset);
                populate_native_input_event(&mut native, &record.event)?;
                Ok(native)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parser(route: &str) -> NativeInputParser {
        NativeInputParser::new(NativeInputParserOptions {
            route_generation: Some(route.to_owned()),
            max_input_bytes: None,
            max_events_per_feed: None,
            max_text_bytes: None,
            sequence_timeout_ms: None,
            standalone_escape_timeout_ms: None,
        })
        .expect("default limits are valid")
    }

    #[test]
    fn decodes_native_key_names_with_offsets_and_route() {
        let mut parser = parser("r1");
        let batch = parser.feed(b"a\x1b[A", 1, None).expect("feed");
        assert_eq!(batch.accepted, 4);
        assert!(batch.remainder.is_empty());
        assert_eq!(batch.events[0].text.as_deref(), Some("a"));
        assert_eq!(batch.events[1].key.as_deref(), Some("ArrowUp"));
        assert!(batch.events.iter().all(|event| event.route_generation == "r1"));
        assert_eq!(batch.events[1].input_offset.as_deref(), Some("1"));
    }

    #[test]
    fn split_sequence_sets_deadline_and_times_out() {
        let mut parser = parser("r1");
        assert!(parser.feed(b"\x1b[", 10, None).expect("feed").events.is_empty());
        let deadline = parser.pending_deadline_at_ms().expect("range").expect("pending");
        let events = parser.advance(deadline).expect("advance");
        assert!(events.iter().any(|event| event.kind == "error"));
    }

    #[test]
    fn rejects_negative_timestamps() {
        assert!(parser("r1").feed(b"a", -1, None).is_err());
    }
}
