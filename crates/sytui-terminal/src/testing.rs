//! Deterministic test doubles for terminal IO, input scheduling and platform behavior.

use std::collections::VecDeque;

use crate::{
    InputEvent, InputParser, PlatformError, TerminalCapabilities, TerminalInputEvent, TerminalIo,
    TerminalIoError, TerminalPlatform, TerminalSize,
};

mod action;
mod fake_io;
mod output;
mod peer_io;
pub use action::{
    DEFAULT_FAKE_TERMINAL_MAX_EXCHANGE_BYTES, DEFAULT_FAKE_TERMINAL_MAX_EXCHANGES,
    DEFAULT_FAKE_TERMINAL_MAX_OUTPUT_BYTES, DEFAULT_FAKE_TERMINAL_MAX_PENDING_BYTES,
    DEFAULT_FAKE_TERMINAL_MAX_PENDING_INPUTS, DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_BYTES,
    DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_STEPS, FakeTerminalAction, FakeTerminalError,
    FakeTerminalExchange,
};
pub use fake_io::{FakePlatformOperation, FakeTerminalIo, FakeTerminalPlatform};
pub use output::FakeTerminalOutputEnvelope;
use output::decode_output;

#[derive(Clone, Debug, Eq, PartialEq)]
enum ScheduledInputKind {
    Bytes { bytes: Vec<u8>, session_generation: u64, route_generation: String },
    Resize(TerminalSize),
    Reconnect(String),
    Close,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ScheduledInput {
    due_ms: u64,
    order: u64,
    exchange: Option<u64>,
    kind: ScheduledInputKind,
    offset: usize,
}

impl ScheduledInput {
    fn resident_bytes(&self) -> usize {
        match &self.kind {
            ScheduledInputKind::Bytes { bytes, route_generation, .. } => {
                bytes.len().saturating_add(route_generation.len())
            }
            ScheduledInputKind::Reconnect(generation) => generation.len(),
            ScheduledInputKind::Resize(_) | ScheduledInputKind::Close => 0,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct SchedulePlan {
    count: usize,
    due_ms: u64,
    pending_bytes: usize,
}

impl SchedulePlan {
    const fn empty() -> Self {
        Self { count: 0, due_ms: 0, pending_bytes: 0 }
    }
}

fn action_resident_bytes(action: &FakeTerminalAction) -> usize {
    match action {
        FakeTerminalAction::Reply { expected, response, .. } => {
            expected.as_ref().map_or(0, Vec::len).saturating_add(response.len())
        }
        FakeTerminalAction::Reconnect { generation, .. } => generation.len(),
        FakeTerminalAction::Resize { .. }
        | FakeTerminalAction::Close { .. }
        | FakeTerminalAction::FailWrite(_)
        | FakeTerminalAction::FailFlush(_) => 0,
    }
}

/// A bounded, logical-time terminal peer for parser and writer tests.
#[derive(Clone, Debug)]
pub struct FakeTerminalPeer {
    parser: InputParser,
    now_ms: u64,
    script: VecDeque<FakeTerminalAction>,
    pending: Vec<ScheduledInput>,
    exchanges: Vec<FakeTerminalExchange>,
    output: Vec<u8>,
    maximum_script_steps: usize,
    maximum_script_bytes: usize,
    maximum_pending_inputs: usize,
    maximum_pending_bytes: usize,
    maximum_exchanges: usize,
    maximum_exchange_bytes: usize,
    maximum_output_bytes: usize,
    script_bytes: usize,
    pending_bytes: usize,
    exchange_bytes: usize,
    next_exchange: u64,
    next_order: u64,
    write_error: Option<TerminalIoError>,
    flush_error: Option<TerminalIoError>,
    closed: bool,
    eof_emitted: bool,
}

impl Default for FakeTerminalPeer {
    fn default() -> Self {
        Self {
            parser: InputParser::default(),
            now_ms: 0,
            script: VecDeque::new(),
            pending: Vec::new(),
            exchanges: Vec::new(),
            output: Vec::new(),
            maximum_script_steps: DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_STEPS,
            maximum_script_bytes: DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_BYTES,
            maximum_pending_inputs: DEFAULT_FAKE_TERMINAL_MAX_PENDING_INPUTS,
            maximum_pending_bytes: DEFAULT_FAKE_TERMINAL_MAX_PENDING_BYTES,
            maximum_exchanges: DEFAULT_FAKE_TERMINAL_MAX_EXCHANGES,
            maximum_exchange_bytes: DEFAULT_FAKE_TERMINAL_MAX_EXCHANGE_BYTES,
            maximum_output_bytes: DEFAULT_FAKE_TERMINAL_MAX_OUTPUT_BYTES,
            script_bytes: 0,
            pending_bytes: 0,
            exchange_bytes: 0,
            next_exchange: 1,
            next_order: 1,
            write_error: None,
            flush_error: None,
            closed: false,
            eof_emitted: false,
        }
    }
}

impl FakeTerminalPeer {
    /// Construct a peer with an injected parser.
    #[must_use]
    pub fn with_parser(parser: InputParser) -> Self {
        Self { parser, ..Self::default() }
    }

    /// Construct a peer and load a bounded script.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::ScriptFull`] when the script exceeds its bound.
    pub fn with_script(
        script: impl IntoIterator<Item = FakeTerminalAction>,
    ) -> Result<Self, FakeTerminalError> {
        let mut peer = Self::default();
        for action in script {
            peer.push_script(action)?;
        }
        Ok(peer)
    }

    /// Append one action to the bounded script.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::ScriptFull`] when the script bound is exhausted.
    pub fn push_script(&mut self, action: FakeTerminalAction) -> Result<(), FakeTerminalError> {
        if self.script.len() >= self.maximum_script_steps {
            return Err(FakeTerminalError::ScriptFull);
        }
        let bytes = action_resident_bytes(&action);
        let total = self.script_bytes.checked_add(bytes).ok_or(FakeTerminalError::ScriptFull)?;
        if total > self.maximum_script_bytes {
            return Err(FakeTerminalError::ScriptFull);
        }
        self.script.push_back(action);
        self.script_bytes = total;
        Ok(())
    }

    /// Set the maximum number of scripted actions.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] for zero or a bound below current residency.
    pub fn set_maximum_script_steps(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum == 0 || maximum < self.script.len() {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_script_steps = maximum;
        Ok(())
    }

    /// Set the maximum payload bytes resident in the scripted action queue.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] when the bound is below
    /// current residency.
    pub fn set_maximum_script_bytes(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum < self.script_bytes {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_script_bytes = maximum;
        Ok(())
    }

    /// Set the maximum number of delayed input records.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] for zero or a bound below current residency.
    pub fn set_maximum_pending_inputs(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum == 0 || maximum < self.pending.len() {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_pending_inputs = maximum;
        Ok(())
    }

    /// Set the maximum payload bytes resident in delayed inputs.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] when the bound is zero or
    /// below current residency.
    pub fn set_maximum_pending_bytes(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum == 0 || maximum < self.pending_bytes {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_pending_bytes = maximum;
        Ok(())
    }

    /// Set the maximum number of retained output exchanges.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] when the bound is zero or
    /// below current history.
    pub fn set_maximum_exchanges(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum == 0 || maximum < self.exchanges.len() {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_exchanges = maximum;
        Ok(())
    }

    /// Set the maximum payload bytes retained by output exchange history.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] when the bound is below
    /// current residency.
    pub fn set_maximum_exchange_bytes(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum < self.exchange_bytes {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_exchange_bytes = maximum;
        Ok(())
    }

    /// Set the output sink byte bound.
    ///
    /// # Errors
    ///
    /// Returns [`FakeTerminalError::InvalidLimit`] when the bound is below captured output.
    pub fn set_maximum_output_bytes(&mut self, maximum: usize) -> Result<(), FakeTerminalError> {
        if maximum < self.output.len() {
            return Err(FakeTerminalError::InvalidLimit);
        }
        self.maximum_output_bytes = maximum;
        Ok(())
    }

    /// Schedule raw bytes independent of an output write.
    ///
    /// # Errors
    ///
    /// Returns an error when the pending-input or logical-time bound is exhausted.
    pub fn schedule_bytes(
        &mut self,
        bytes: impl AsRef<[u8]>,
        delay_ms: u64,
        duplicates: usize,
    ) -> Result<(), FakeTerminalError> {
        let count = duplicates.saturating_add(1);
        self.ensure_pending(count)?;
        let due_ms = self.due_at(delay_ms)?;
        let bytes = bytes.as_ref();
        let session_generation = self.parser.session_generation();
        let route_generation = self.parser.route_generation().to_owned();
        let resident = bytes
            .len()
            .checked_add(route_generation.len())
            .ok_or(FakeTerminalError::InputFull)?
            .checked_mul(count)
            .ok_or(FakeTerminalError::InputFull)?;
        self.ensure_pending_bytes(resident)?;
        for _ in 0..count {
            let order = self.next_order();
            self.pending.push(ScheduledInput {
                due_ms,
                order,
                exchange: None,
                kind: ScheduledInputKind::Bytes {
                    bytes: bytes.to_vec(),
                    session_generation,
                    route_generation: route_generation.clone(),
                },
                offset: 0,
            });
        }
        self.pending_bytes = self.pending_bytes.saturating_add(resident);
        self.sort_pending();
        Ok(())
    }

    /// Advance logical time. This never sleeps.
    pub fn advance(&mut self, milliseconds: u64) {
        self.now_ms = self.now_ms.saturating_add(milliseconds);
    }

    /// Return the current logical time.
    #[must_use]
    pub const fn now_ms(&self) -> u64 {
        self.now_ms
    }

    /// Return the active route generation.
    #[must_use]
    pub fn route_generation(&self) -> &str {
        self.parser.route_generation()
    }

    /// Return the active session generation used for scheduled input.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.parser.session_generation()
    }

    /// Return the parser used to interpret scheduled input.
    #[must_use]
    pub const fn parser(&self) -> &InputParser {
        &self.parser
    }

    /// Return the number of delayed inputs still resident.
    #[must_use]
    pub fn pending_inputs(&self) -> usize {
        self.pending.len()
    }

    /// Return payload bytes resident in delayed inputs.
    #[must_use]
    pub const fn pending_bytes(&self) -> usize {
        self.pending_bytes
    }

    /// Return payload bytes resident in the scripted action queue.
    #[must_use]
    pub const fn script_bytes(&self) -> usize {
        self.script_bytes
    }

    /// Return every output exchange in write order.
    #[must_use]
    pub fn exchanges(&self) -> &[FakeTerminalExchange] {
        &self.exchanges
    }

    /// Return payload bytes retained by output exchange history.
    #[must_use]
    pub const fn exchange_bytes(&self) -> usize {
        self.exchange_bytes
    }

    /// Remove and return all retained output exchanges.
    pub fn drain_exchanges(&mut self) -> Vec<FakeTerminalExchange> {
        self.exchange_bytes = 0;
        std::mem::take(&mut self.exchanges)
    }

    /// Return bytes accepted by the output sink.
    #[must_use]
    pub fn output(&self) -> &[u8] {
        &self.output
    }

    /// Remove and return all captured output bytes.
    pub fn drain_output(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.output)
    }

    /// Decode accepted output into bounded, distinguishable envelopes.
    #[must_use]
    pub fn output_envelopes(&self) -> Vec<FakeTerminalOutputEnvelope> {
        decode_output(&self.output)
    }

    /// Fail the next output write.
    pub fn fail_next_write(&mut self, error: TerminalIoError) {
        self.write_error = Some(error);
    }

    /// Make the next flush return `error`.
    pub fn fail_next_flush(&mut self, error: TerminalIoError) {
        self.flush_error = Some(error);
    }

    /// Return whether the peer has closed.
    #[must_use]
    pub const fn is_closed(&self) -> bool {
        self.closed
    }

    /// Parse every input record whose logical delivery time has arrived.
    ///
    /// The parser is advanced at the current logical time after delivery, so a
    /// delayed incomplete sequence produces a timeout without a wall-clock wait.
    pub fn poll_events(&mut self) -> Vec<TerminalInputEvent> {
        let mut events = Vec::new();
        let mut deferred = Vec::new();
        while let Some(first) = self.pending.first() {
            if first.due_ms > self.now_ms {
                break;
            }
            let input = self.pending.remove(0);
            let resident_bytes = input.resident_bytes();
            self.pending_bytes = self.pending_bytes.saturating_sub(resident_bytes);
            if self.closed && !matches!(input.kind, ScheduledInputKind::Reconnect(_)) {
                self.mark_delivered(input.exchange);
                continue;
            }
            match input.kind {
                ScheduledInputKind::Bytes { bytes, session_generation, route_generation } => {
                    let start = input.offset.min(bytes.len());
                    let result = self.parser.feed_with_generation(
                        &bytes[start..],
                        self.now_ms,
                        session_generation,
                        &route_generation,
                    );
                    events.extend(result.events);
                    if result.remainder.is_empty() {
                        self.mark_delivered(input.exchange);
                    } else {
                        let offset = start
                            .saturating_add(result.accepted_bytes.min(bytes.len() - start))
                            .min(bytes.len());
                        let input = ScheduledInput {
                            due_ms: self.now_ms,
                            order: input.order,
                            exchange: input.exchange,
                            kind: ScheduledInputKind::Bytes {
                                bytes,
                                session_generation,
                                route_generation,
                            },
                            offset,
                        };
                        self.pending_bytes = self.pending_bytes.saturating_add(resident_bytes);
                        deferred.push(input);
                    }
                }
                ScheduledInputKind::Resize(size) => {
                    events.extend(self.parser.resize(size.columns, size.rows, self.now_ms));
                    self.mark_delivered(input.exchange);
                }
                ScheduledInputKind::Reconnect(generation) => {
                    let reconnect_events = self.parser.begin_route(&generation, self.now_ms);
                    let accepted = self.parser.route_generation() == generation
                        && !reconnect_events
                            .iter()
                            .any(|event| matches!(event.event, InputEvent::Error(_)));
                    if accepted {
                        self.closed = false;
                        self.eof_emitted = false;
                    }
                    events.extend(reconnect_events);
                    self.mark_delivered(input.exchange);
                }
                ScheduledInputKind::Close => {
                    self.closed = true;
                    if !self.eof_emitted {
                        events.extend(self.parser.eof(self.now_ms));
                        self.eof_emitted = true;
                    }
                    self.mark_delivered(input.exchange);
                }
            }
        }
        self.pending.extend(deferred);
        self.sort_pending();
        if !self.closed {
            events.extend(self.parser.advance(self.now_ms));
        } else if !self.eof_emitted {
            // Deliver due records in script order before EOF. This preserves
            // an immediate reply that shares a tick with a close action.
            events.extend(self.parser.eof(self.now_ms));
            self.eof_emitted = true;
        }
        events
    }

    /// Close immediately; the parser emits EOF on the next [`Self::poll_events`].
    pub fn close(&mut self) {
        self.closed = true;
    }

    fn due_at(&self, delay_ms: u64) -> Result<u64, FakeTerminalError> {
        self.now_ms.checked_add(delay_ms).ok_or(FakeTerminalError::TimeOverflow)
    }

    fn ensure_pending(&self, count: usize) -> Result<(), FakeTerminalError> {
        let available = self.maximum_pending_inputs.saturating_sub(self.pending.len());
        if count > available { Err(FakeTerminalError::InputFull) } else { Ok(()) }
    }

    fn ensure_pending_bytes(&self, bytes: usize) -> Result<(), FakeTerminalError> {
        let total = self.pending_bytes.checked_add(bytes).ok_or(FakeTerminalError::InputFull)?;
        if total > self.maximum_pending_bytes { Err(FakeTerminalError::InputFull) } else { Ok(()) }
    }

    fn ensure_exchange(&self, bytes: usize) -> Result<(), FakeTerminalError> {
        let total =
            self.exchange_bytes.checked_add(bytes).ok_or(FakeTerminalError::ExchangeFull)?;
        if self.exchanges.len() >= self.maximum_exchanges || total > self.maximum_exchange_bytes {
            Err(FakeTerminalError::ExchangeFull)
        } else {
            Ok(())
        }
    }

    fn next_order(&mut self) -> u64 {
        let order = self.next_order;
        self.next_order = self.next_order.saturating_add(1);
        order
    }

    fn sort_pending(&mut self) {
        self.pending.sort_unstable_by_key(|input| (input.due_ms, input.order));
    }

    fn mark_delivered(&mut self, exchange: Option<u64>) {
        let Some(exchange) = exchange else { return };
        if let Some(record) = self.exchanges.iter_mut().find(|item| item.sequence == exchange) {
            record.delivered = record.delivered.saturating_add(1);
        }
    }

    fn preflight_action(
        &self,
        action: &FakeTerminalAction,
    ) -> Result<SchedulePlan, FakeTerminalError> {
        let (count, delay_ms) = match action {
            FakeTerminalAction::Reply { duplicates, delay_ms, .. } => {
                (duplicates.saturating_add(1), *delay_ms)
            }
            FakeTerminalAction::Resize { delay_ms, .. }
            | FakeTerminalAction::Reconnect { delay_ms, .. }
            | FakeTerminalAction::Close { delay_ms } => (1, *delay_ms),
            FakeTerminalAction::FailWrite(_) | FakeTerminalAction::FailFlush(_) => {
                return Ok(SchedulePlan::empty());
            }
        };
        self.ensure_pending(count)?;
        let due_ms = self.due_at(delay_ms)?;
        let pending_bytes = match action {
            FakeTerminalAction::Reply { response, .. } => response
                .len()
                .checked_add(self.parser.route_generation().len())
                .and_then(|bytes| bytes.checked_mul(count))
                .ok_or(FakeTerminalError::InputFull)?,
            FakeTerminalAction::Reconnect { generation, .. } => generation.len(),
            FakeTerminalAction::Resize { .. }
            | FakeTerminalAction::Close { .. }
            | FakeTerminalAction::FailWrite(_)
            | FakeTerminalAction::FailFlush(_) => 0,
        };
        self.ensure_pending_bytes(pending_bytes)?;
        Ok(SchedulePlan { count, due_ms, pending_bytes })
    }

    fn schedule_action(
        &mut self,
        exchange: u64,
        action: &FakeTerminalAction,
        session_generation: u64,
        route_generation: &str,
        plan: SchedulePlan,
    ) {
        if plan.count == 0 {
            return;
        }
        for _ in 0..plan.count {
            let kind = match action {
                FakeTerminalAction::Reply { response, .. } => ScheduledInputKind::Bytes {
                    bytes: response.clone(),
                    session_generation,
                    route_generation: route_generation.to_owned(),
                },
                FakeTerminalAction::Resize { columns, rows, .. } => {
                    ScheduledInputKind::Resize(TerminalSize::new(*columns, *rows))
                }
                FakeTerminalAction::Reconnect { generation, .. } => {
                    ScheduledInputKind::Reconnect(generation.clone())
                }
                FakeTerminalAction::Close { .. } => ScheduledInputKind::Close,
                FakeTerminalAction::FailWrite(_) | FakeTerminalAction::FailFlush(_) => continue,
            };
            let order = self.next_order();
            self.pending.push(ScheduledInput {
                due_ms: plan.due_ms,
                order,
                exchange: Some(exchange),
                kind,
                offset: 0,
            });
        }
        self.pending_bytes = self.pending_bytes.saturating_add(plan.pending_bytes);
        self.sort_pending();
    }

    fn push_exchange(&mut self, exchange: FakeTerminalExchange, resident_bytes: usize) {
        self.exchange_bytes = self.exchange_bytes.saturating_add(resident_bytes);
        self.exchanges.push(exchange);
    }

    fn take_script_action(&mut self) -> Option<FakeTerminalAction> {
        let action = self.script.pop_front()?;
        self.script_bytes = self.script_bytes.saturating_sub(action_resident_bytes(&action));
        Some(action)
    }
}
