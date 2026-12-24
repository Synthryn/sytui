//! Node-API wrapper for the synchronous input parser.

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

use super::{NativeInputEvent, NativeInputParserBatch, NativeInputParserOptions, core};

/// Parses terminal bytes supplied by the host into semantic input records.
///
/// Its `&mut self` methods are sound only because napi registers every receiver borrow at run time
/// and none of them calls back into JavaScript. Keep both true.
#[napi]
#[derive(Debug)]
pub struct NativeInputParser {
    inner: core::NativeInputParser,
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Node-API methods own generated Buffer and String arguments at the host boundary."
)]
impl NativeInputParser {
    /// Builds a parser; limits and route default to the native contract.
    #[napi(constructor, catch_unwind)]
    pub fn new(options: Option<NativeInputParserOptions>) -> napi::Result<Self> {
        let options = options.unwrap_or(NativeInputParserOptions {
            route_generation: None,
            max_input_bytes: None,
            max_events_per_feed: None,
            max_text_bytes: None,
            sequence_timeout_ms: None,
            standalone_escape_timeout_ms: None,
        });
        Ok(Self { inner: core::NativeInputParser::new(options)? })
    }

    /// Maximum bytes one feed admits.
    #[napi(getter, catch_unwind)]
    #[must_use]
    pub fn max_input_bytes(&self) -> u32 {
        self.inner.max_input_bytes()
    }

    /// Lifetime of an incomplete sequence in milliseconds.
    #[napi(getter, catch_unwind)]
    #[must_use]
    pub fn sequence_timeout_ms(&self) -> u32 {
        self.inner.sequence_timeout_ms()
    }

    /// Timestamp at which pending input must be advanced, if any.
    #[napi(catch_unwind)]
    pub fn pending_deadline_at_ms(&self) -> napi::Result<Option<i64>> {
        self.inner.pending_deadline_at_ms().map_err(Into::into)
    }

    /// Feeds bytes and returns events, accepted byte count and the unadmitted remainder.
    #[napi(catch_unwind)]
    pub fn feed(
        &mut self,
        bytes: Buffer,
        at_ms: i64,
        route_generation: Option<String>,
    ) -> napi::Result<NativeInputParserBatch> {
        self.inner.feed(bytes.as_ref(), at_ms, route_generation.as_deref()).map_err(Into::into)
    }

    /// Advances parser time without bytes.
    #[napi(catch_unwind)]
    pub fn advance(&mut self, at_ms: i64) -> napi::Result<Vec<NativeInputEvent>> {
        self.inner.advance(at_ms).map_err(Into::into)
    }

    /// Ends the stream.
    #[napi(catch_unwind)]
    pub fn eof(&mut self, at_ms: i64) -> napi::Result<Vec<NativeInputEvent>> {
        self.inner.eof(at_ms).map_err(Into::into)
    }

    /// Admits a viewport resize.
    #[napi(catch_unwind)]
    pub fn resize(
        &mut self,
        columns: u32,
        rows: u32,
        at_ms: i64,
    ) -> napi::Result<Vec<NativeInputEvent>> {
        self.inner.resize(columns, rows, at_ms).map_err(Into::into)
    }

    /// Admits a normalized process signal.
    #[napi(catch_unwind)]
    pub fn signal(&mut self, signal: String, at_ms: i64) -> napi::Result<Vec<NativeInputEvent>> {
        self.inner.signal(&signal, at_ms).map_err(Into::into)
    }

    /// Admits one IME composition phase.
    #[napi(catch_unwind)]
    pub fn composition(
        &mut self,
        phase: String,
        preedit: String,
        cursor: u32,
        at_ms: i64,
    ) -> napi::Result<Vec<NativeInputEvent>> {
        self.inner.composition(&phase, &preedit, cursor, at_ms).map_err(Into::into)
    }

    /// Starts a new route generation.
    #[napi(catch_unwind)]
    pub fn begin_route(
        &mut self,
        route_generation: String,
        at_ms: i64,
    ) -> napi::Result<Vec<NativeInputEvent>> {
        self.inner.begin_route(&route_generation, at_ms).map_err(Into::into)
    }

    /// Drops any partial record.
    #[napi(catch_unwind)]
    pub fn reset(&mut self) {
        self.inner.reset();
    }
}
