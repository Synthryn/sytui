use std::collections::VecDeque;

use crate::{
    InputParser, PlatformError, TerminalCapabilities, TerminalInputEvent, TerminalIo,
    TerminalIoError, TerminalPlatform, TerminalSize,
};

/// Operations that a fake platform can fail on once.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FakePlatformOperation {
    /// Size query.
    Size,
    /// Raw-mode setup.
    EnableRawMode,
    /// Raw-mode restoration.
    DisableRawMode,
    /// Alternate-screen setup.
    EnterAlternateScreen,
    /// Alternate-screen restoration.
    LeaveAlternateScreen,
}

/// A deterministic byte stream for lifecycle and parser tests.
#[derive(Debug, Default)]
pub struct FakeTerminalIo {
    input: VecDeque<u8>,
    output: Vec<u8>,
    read_error: Option<TerminalIoError>,
    write_error: Option<TerminalIoError>,
    write_results: VecDeque<Result<usize, TerminalIoError>>,
    flush_error: Option<TerminalIoError>,
    maximum_write: Option<usize>,
    failure_after: Option<(usize, TerminalIoError)>,
    write_calls: usize,
}

impl FakeTerminalIo {
    /// Appends bytes to the input queue.
    pub fn push_input(&mut self, bytes: &[u8]) {
        self.input.extend(bytes.iter().copied());
    }

    /// Returns bytes accepted by the fake output stream.
    #[must_use]
    pub fn output(&self) -> &[u8] {
        &self.output
    }

    /// Configures the next read to fail.
    pub fn fail_read(&mut self, error: TerminalIoError) {
        self.read_error = Some(error);
    }

    /// Configures the next write to fail.
    pub fn fail_write(&mut self, error: TerminalIoError) {
        self.write_error = Some(error);
    }

    /// Queues one deterministic write result before the default write behavior.
    pub fn queue_write_result(&mut self, result: Result<usize, TerminalIoError>) {
        self.write_results.push_back(result);
    }

    /// Configures the next flush to fail.
    pub fn fail_flush(&mut self, error: TerminalIoError) {
        self.flush_error = Some(error);
    }

    /// Restrict each write call to at most `bytes` for short-write tests.
    pub fn set_maximum_write(&mut self, bytes: usize) {
        self.maximum_write = Some(bytes);
    }

    /// Fail the first write that reaches `bytes` accepted output bytes.
    pub fn fail_after_bytes(&mut self, bytes: usize, error: TerminalIoError) {
        self.failure_after = Some((self.output.len().saturating_add(bytes), error));
    }

    /// Return the number of write calls made by the fake.
    #[must_use]
    pub const fn write_calls(&self) -> usize {
        self.write_calls
    }
}

impl TerminalIo for FakeTerminalIo {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        if let Some(error) = self.read_error.take() {
            return Err(error);
        }
        let count = buffer.len().min(self.input.len());
        for slot in buffer.iter_mut().take(count) {
            if let Some(byte) = self.input.pop_front() {
                *slot = byte;
            }
        }
        if count == 0 { Err(TerminalIoError::WouldBlock) } else { Ok(count) }
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        if let Some(error) = self.write_error.take() {
            return Err(error);
        }
        if let Some(result) = self.write_results.pop_front() {
            let count = result?;
            self.write_calls = self.write_calls.saturating_add(1);
            let accepted = count.min(bytes.len());
            self.output.extend_from_slice(&bytes[..accepted]);
            return Ok(count);
        }
        if let Some((boundary, error)) = self.failure_after {
            if self.output.len() >= boundary {
                self.failure_after = None;
                return Err(error);
            }
        }
        self.write_calls = self.write_calls.saturating_add(1);
        let mut count = self.maximum_write.unwrap_or(bytes.len()).min(bytes.len());
        if let Some((boundary, _)) = self.failure_after {
            count = count.min(boundary.saturating_sub(self.output.len()));
        }
        self.output.extend_from_slice(&bytes[..count]);
        Ok(count)
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        self.flush_error.take().map_or(Ok(()), Err)
    }
}

/// A deterministic platform seam with call recording and one-shot failures.
#[derive(Debug)]
pub struct FakeTerminalPlatform {
    capabilities: TerminalCapabilities,
    size: TerminalSize,
    calls: Vec<FakePlatformOperation>,
    failures: VecDeque<(FakePlatformOperation, PlatformError)>,
}

impl Default for FakeTerminalPlatform {
    fn default() -> Self {
        Self {
            capabilities: TerminalCapabilities::supported(),
            size: TerminalSize::new(80, 24),
            calls: Vec::new(),
            failures: VecDeque::new(),
        }
    }
}

impl FakeTerminalPlatform {
    /// Sets the dimensions returned by subsequent size queries.
    pub fn set_size(&mut self, size: TerminalSize) {
        self.size = size;
    }

    /// Sets capabilities returned during opening.
    pub fn set_capabilities(&mut self, capabilities: TerminalCapabilities) {
        self.capabilities = capabilities;
    }

    /// Fails the next matching platform operation.
    pub fn fail_next(&mut self, operation: FakePlatformOperation, error: PlatformError) {
        self.failures.push_back((operation, error));
    }

    /// Returns platform operations in call order.
    #[must_use]
    pub fn calls(&self) -> &[FakePlatformOperation] {
        &self.calls
    }

    fn operation(&mut self, operation: FakePlatformOperation) -> Result<(), PlatformError> {
        self.calls.push(operation);
        let Some(index) = self.failures.iter().position(|(expected, _)| *expected == operation)
        else {
            return Ok(());
        };
        match self.failures.remove(index) {
            Some((_, error)) => Err(error),
            None => Ok(()),
        }
    }
}

impl TerminalPlatform for FakeTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        self.capabilities
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        if let Some((FakePlatformOperation::Size, error)) =
            self.failures.iter().find(|(operation, _)| *operation == FakePlatformOperation::Size)
        {
            return Err(*error);
        }
        Ok(self.size)
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.operation(FakePlatformOperation::EnableRawMode)
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.operation(FakePlatformOperation::DisableRawMode)
    }

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.operation(FakePlatformOperation::EnterAlternateScreen)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.operation(FakePlatformOperation::LeaveAlternateScreen)
    }
}

/// Maximum number of scripted actions resident in the fake terminal peer.
pub const DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_STEPS: usize = 64;
/// Maximum number of delayed inputs resident in the fake terminal peer.
pub const DEFAULT_FAKE_TERMINAL_MAX_PENDING_INPUTS: usize = 64;
/// Maximum number of output bytes retained by the fake terminal peer.
pub const DEFAULT_FAKE_TERMINAL_MAX_OUTPUT_BYTES: usize = 1_048_576;

/// A deterministic action performed after one output write.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FakeTerminalAction {
    /// Schedule a terminal reply. `duplicates` is the number of extra copies.
    Reply {
        /// Optional exact output bytes that must trigger this reply.
        expected: Option<Vec<u8>>,
        /// Bytes returned by the peer.
        response: Vec<u8>,
        /// Logical delay before the response becomes readable.
        delay_ms: u64,
        /// Number of extra copies of the response.
        duplicates: usize,
    },
    /// Schedule an out-of-band viewport change.
    Resize {
        /// New column count.
        columns: u16,
        /// New row count.
        rows: u16,
        /// Logical delay before the resize is observed.
        delay_ms: u64,
    },
    /// Start a new route generation without using wall-clock time.
    Reconnect {
        /// Generation attached to bytes received after reconnecting.
        generation: String,
        /// Logical delay before reconnecting.
        delay_ms: u64,
    },
    /// Close the peer after the logical delay.
    Close {
        /// Logical delay before closing.
        delay_ms: u64,
    },
    /// Fail this output write without accepting bytes.
    FailWrite(TerminalIoError),
    /// Accept this output write, then fail its next flush.
    FailFlush(TerminalIoError),
}

impl FakeTerminalAction {
    /// Schedule an immediate reply for any output bytes.
    #[must_use]
    pub fn reply(response: impl AsRef<[u8]>) -> Self {
        Self::Reply {
            expected: None,
            response: response.as_ref().to_vec(),
            delay_ms: 0,
            duplicates: 0,
        }
    }

    /// Schedule a delayed reply for any output bytes.
    #[must_use]
    pub fn reply_after(response: impl AsRef<[u8]>, delay_ms: u64) -> Self {
        Self::Reply {
            expected: None,
            response: response.as_ref().to_vec(),
            delay_ms,
            duplicates: 0,
        }
    }

    /// Schedule a reply only when the output exactly matches `expected`.
    #[must_use]
    pub fn reply_for(
        expected: impl AsRef<[u8]>,
        response: impl AsRef<[u8]>,
        delay_ms: u64,
        duplicates: usize,
    ) -> Self {
        Self::Reply {
            expected: Some(expected.as_ref().to_vec()),
            response: response.as_ref().to_vec(),
            delay_ms,
            duplicates,
        }
    }

    /// Schedule an out-of-band resize.
    #[must_use]
    pub const fn resize(columns: u16, rows: u16, delay_ms: u64) -> Self {
        Self::Resize { columns, rows, delay_ms }
    }

    /// Schedule a route-generation transition.
    #[must_use]
    pub fn reconnect(generation: impl Into<String>, delay_ms: u64) -> Self {
        Self::Reconnect { generation: generation.into(), delay_ms }
    }

    /// Schedule a close.
    #[must_use]
    pub const fn close(delay_ms: u64) -> Self {
        Self::Close { delay_ms }
    }

    /// Fail one output write.
    #[must_use]
    pub const fn fail_write(error: TerminalIoError) -> Self {
        Self::FailWrite(error)
    }

    /// Fail the flush following one output write.
    #[must_use]
    pub const fn fail_flush(error: TerminalIoError) -> Self {
        Self::FailFlush(error)
    }
}

/// Errors from configuring or advancing a fake terminal peer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FakeTerminalError {
    /// A configured bound is zero or below current residency.
    InvalidLimit,
    /// The scripted-action bound is exhausted.
    ScriptFull,
    /// The delayed-input bound is exhausted.
    InputFull,
    /// A logical timestamp would overflow.
    TimeOverflow,
}

/// The result and evidence for one consumed scripted action.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FakeTerminalExchange {
    /// Monotonic exchange number within this peer.
    pub sequence: u64,
    /// Logical time at which the output was accepted.
    pub at_ms: u64,
    /// Bytes supplied to the peer sink.
    pub request: Vec<u8>,
    /// Script action consumed by this write.
    pub action: FakeTerminalAction,
    /// Number of output bytes accepted by the sink.
    pub accepted_bytes: usize,
    /// Sink error, if the write failed.
    pub error: Option<TerminalIoError>,
    /// Number of input records scheduled by the action.
    pub scheduled: usize,
    /// Number of those input records delivered by [`FakeTerminalPeer::poll_events`].
    pub delivered: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum ScheduledInputKind {
    Bytes(Vec<u8>),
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

/// A bounded, logical-time terminal peer for parser and writer tests.
#[derive(Clone, Debug)]
pub struct FakeTerminalPeer {
    parser: InputParser,
    now_ms: u64,
    route_generation: String,
    script: VecDeque<FakeTerminalAction>,
    pending: Vec<ScheduledInput>,
    exchanges: Vec<FakeTerminalExchange>,
    output: Vec<u8>,
    maximum_script_steps: usize,
    maximum_pending_inputs: usize,
    maximum_output_bytes: usize,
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
            route_generation: String::from("0"),
            script: VecDeque::new(),
            pending: Vec::new(),
            exchanges: Vec::new(),
            output: Vec::new(),
            maximum_script_steps: DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_STEPS,
            maximum_pending_inputs: DEFAULT_FAKE_TERMINAL_MAX_PENDING_INPUTS,
            maximum_output_bytes: DEFAULT_FAKE_TERMINAL_MAX_OUTPUT_BYTES,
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
        Self { route_generation: parser.route_generation().to_owned(), parser, ..Self::default() }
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
        self.script.push_back(action);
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
        let bytes = bytes.as_ref().to_vec();
        for _ in 0..count {
            let order = self.next_order();
            self.pending.push(ScheduledInput {
                due_ms,
                order,
                exchange: None,
                kind: ScheduledInputKind::Bytes(bytes.clone()),
                offset: 0,
            });
        }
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
        &self.route_generation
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

    /// Return every output exchange in write order.
    #[must_use]
    pub fn exchanges(&self) -> &[FakeTerminalExchange] {
        &self.exchanges
    }

    /// Return bytes accepted by the output sink.
    #[must_use]
    pub fn output(&self) -> &[u8] {
        &self.output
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

    /// Fail the next flush.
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
        loop {
            let Some(first) = self.pending.first() else { break };
            if first.due_ms > self.now_ms {
                break;
            }
            let input = self.pending.remove(0);
            if self.closed && !matches!(input.kind, ScheduledInputKind::Reconnect(_)) {
                continue;
            }
            self.mark_delivered(input.exchange);
            match input.kind {
                ScheduledInputKind::Bytes(bytes) => {
                    let result = self.parser.feed(&bytes, self.now_ms);
                    events.extend(result.events);
                    if !result.remainder.is_empty() {
                        let mut remainder = result.remainder;
                        for _ in 0..DEFAULT_FAKE_TERMINAL_MAX_PENDING_INPUTS {
                            if remainder.is_empty() {
                                break;
                            }
                            let next = self.parser.feed(&remainder, self.now_ms);
                            events.extend(next.events);
                            if next.remainder.len() >= remainder.len() {
                                break;
                            }
                            remainder = next.remainder;
                        }
                    }
                }
                ScheduledInputKind::Resize(size) => {
                    events.extend(self.parser.resize(size.columns, size.rows, self.now_ms));
                }
                ScheduledInputKind::Reconnect(generation) => {
                    self.route_generation.clone_from(&generation);
                    self.closed = false;
                    self.eof_emitted = false;
                    events.extend(self.parser.begin_route(&generation, self.now_ms));
                }
                ScheduledInputKind::Close => {
                    self.closed = true;
                    if !self.eof_emitted {
                        events.extend(self.parser.eof(self.now_ms));
                        self.eof_emitted = true;
                    }
                }
            }
        }
        if !self.closed {
            events.extend(self.parser.advance(self.now_ms));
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

    fn schedule_action(
        &mut self,
        exchange: u64,
        action: &FakeTerminalAction,
    ) -> Result<usize, FakeTerminalError> {
        let (count, delay_ms) = match action {
            FakeTerminalAction::Reply { duplicates, delay_ms, .. } => {
                (duplicates.saturating_add(1), *delay_ms)
            }
            FakeTerminalAction::Resize { delay_ms, .. }
            | FakeTerminalAction::Reconnect { delay_ms, .. }
            | FakeTerminalAction::Close { delay_ms } => (1, *delay_ms),
            FakeTerminalAction::FailWrite(_) | FakeTerminalAction::FailFlush(_) => return Ok(0),
        };
        self.ensure_pending(count)?;
        let due_ms = self.due_at(delay_ms)?;
        for _ in 0..count {
            let kind = match action {
                FakeTerminalAction::Reply { response, .. } => {
                    ScheduledInputKind::Bytes(response.clone())
                }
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
                due_ms,
                order,
                exchange: Some(exchange),
                kind,
                offset: 0,
            });
        }
        self.sort_pending();
        Ok(count)
    }

    fn push_exchange(&mut self, exchange: FakeTerminalExchange) {
        self.exchanges.push(exchange);
    }
}

impl TerminalIo for FakeTerminalPeer {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        if self.closed {
            return Err(TerminalIoError::Closed);
        }
        let Some(first) = self.pending.first_mut() else {
            return Err(TerminalIoError::WouldBlock);
        };
        if first.due_ms > self.now_ms {
            return Err(TerminalIoError::WouldBlock);
        }
        let ScheduledInputKind::Bytes(bytes) = &first.kind else {
            return Err(TerminalIoError::WouldBlock);
        };
        let available = bytes.len().saturating_sub(first.offset);
        let count = available.min(buffer.len());
        if count == 0 {
            return Err(TerminalIoError::WouldBlock);
        }
        buffer[..count].copy_from_slice(&bytes[first.offset..first.offset + count]);
        first.offset += count;
        if first.offset == bytes.len() {
            let exchange = first.exchange;
            self.pending.remove(0);
            self.mark_delivered(exchange);
        }
        Ok(count)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        if self.closed {
            return Err(TerminalIoError::Closed);
        }
        let Some(action) = self.script.pop_front() else {
            if let Some(error) = self.write_error.take() {
                return Err(error);
            }
            if self.output.len().saturating_add(bytes.len()) > self.maximum_output_bytes {
                return Err(TerminalIoError::Failed);
            }
            self.output.extend_from_slice(bytes);
            return Ok(bytes.len());
        };
        let sequence = self.next_exchange;
        self.next_exchange = self.next_exchange.saturating_add(1);
        let mut exchange = FakeTerminalExchange {
            sequence,
            at_ms: self.now_ms,
            request: bytes.to_vec(),
            action: action.clone(),
            accepted_bytes: 0,
            error: None,
            scheduled: 0,
            delivered: 0,
        };
        let expected = match &action {
            FakeTerminalAction::Reply { expected, .. } => expected.as_deref(),
            _ => None,
        };
        if expected.is_some_and(|expected| expected != bytes) {
            exchange.error = Some(TerminalIoError::Failed);
            self.push_exchange(exchange);
            return Err(TerminalIoError::Failed);
        }
        if let Some(error) = self.write_error.take() {
            exchange.error = Some(error);
            self.push_exchange(exchange);
            return Err(error);
        }
        if let FakeTerminalAction::FailWrite(error) = action {
            exchange.error = Some(error);
            self.push_exchange(exchange);
            return Err(error);
        }
        if self.output.len().saturating_add(bytes.len()) > self.maximum_output_bytes {
            exchange.error = Some(TerminalIoError::Failed);
            self.push_exchange(exchange);
            return Err(TerminalIoError::Failed);
        }
        self.output.extend_from_slice(bytes);
        exchange.accepted_bytes = bytes.len();
        if let FakeTerminalAction::FailFlush(error) = action {
            self.flush_error = Some(error);
        }
        match self.schedule_action(sequence, &exchange.action) {
            Ok(scheduled) => exchange.scheduled = scheduled,
            Err(_error) => {
                exchange.error = Some(TerminalIoError::Failed);
                self.push_exchange(exchange);
                return Err(TerminalIoError::Failed);
            }
        }
        self.push_exchange(exchange);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        if let Some(error) = self.flush_error.take() {
            return Err(error);
        }
        if self.closed { Err(TerminalIoError::Closed) } else { Ok(()) }
    }
}

/// Output categories retained by [`FakeTerminalPeer::output_envelopes`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FakeTerminalOutputEnvelope {
    /// Printable cell bytes in the ground state.
    Cell(Vec<u8>),
    /// A complete CSI sequence, including `ESC [`.
    Csi(Vec<u8>),
    /// A complete OSC sequence, including its terminator.
    Osc(Vec<u8>),
    /// A complete DCS sequence, including its terminator.
    Dcs(Vec<u8>),
    /// A complete APC sequence, including its terminator.
    Apc(Vec<u8>),
    /// An unknown or unterminated escape envelope.
    Raw(Vec<u8>),
}

fn decode_output(bytes: &[u8]) -> Vec<FakeTerminalOutputEnvelope> {
    const ESC: u8 = 0x1b;
    const BEL: u8 = 0x07;
    let mut envelopes = Vec::new();
    let mut offset = 0;
    while offset < bytes.len() {
        if bytes[offset] != ESC {
            let start = offset;
            while offset < bytes.len() && bytes[offset] != ESC {
                offset += 1;
            }
            envelopes.push(FakeTerminalOutputEnvelope::Cell(bytes[start..offset].to_vec()));
            continue;
        }
        if offset + 1 >= bytes.len() {
            envelopes.push(FakeTerminalOutputEnvelope::Raw(bytes[offset..].to_vec()));
            break;
        }
        let kind = bytes[offset + 1];
        if kind == b'[' {
            let end = bytes[offset + 2..]
                .iter()
                .position(|byte| (0x40..=0x7e).contains(byte))
                .map_or(bytes.len(), |position| offset + 3 + position);
            if end == bytes.len()
                && !bytes[offset + 2..].iter().any(|byte| (0x40..=0x7e).contains(byte))
            {
                envelopes.push(FakeTerminalOutputEnvelope::Raw(bytes[offset..].to_vec()));
                break;
            }
            envelopes.push(FakeTerminalOutputEnvelope::Csi(bytes[offset..end].to_vec()));
            offset = end;
            continue;
        }
        let Some(string_kind) = (match kind {
            b']' | b'P' | b'_' => Some(kind),
            _ => None,
        }) else {
            envelopes.push(FakeTerminalOutputEnvelope::Raw(vec![ESC, kind]));
            offset += 2;
            continue;
        };
        let mut end = None;
        let mut cursor = offset + 2;
        while cursor < bytes.len() {
            if (kind == b']' && bytes[cursor] == BEL)
                || (bytes[cursor] == ESC && cursor + 1 < bytes.len() && bytes[cursor + 1] == b'\\')
            {
                end = Some(if bytes[cursor] == BEL { cursor + 1 } else { cursor + 2 });
                break;
            }
            cursor += 1;
        }
        let Some(end) = end else {
            envelopes.push(FakeTerminalOutputEnvelope::Raw(bytes[offset..].to_vec()));
            break;
        };
        let raw = bytes[offset..end].to_vec();
        envelopes.push(match string_kind {
            b']' => FakeTerminalOutputEnvelope::Osc(raw),
            b'P' => FakeTerminalOutputEnvelope::Dcs(raw),
            b'_' => FakeTerminalOutputEnvelope::Apc(raw),
            _ => FakeTerminalOutputEnvelope::Raw(raw),
        });
        offset = end;
    }
    envelopes
}
