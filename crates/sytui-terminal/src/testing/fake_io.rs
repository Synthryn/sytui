//! Fake terminal IO and platform that can fail chosen operations.

use super::{
    PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalSize, VecDeque,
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
    pub(super) input: VecDeque<u8>,
    pub(super) output: Vec<u8>,
    pub(super) read_error: Option<TerminalIoError>,
    pub(super) write_error: Option<TerminalIoError>,
    pub(super) write_results: VecDeque<Result<usize, TerminalIoError>>,
    pub(super) flush_error: Option<TerminalIoError>,
    pub(super) maximum_write: Option<usize>,
    pub(super) failure_after: Option<(usize, TerminalIoError)>,
    pub(super) write_calls: usize,
    pub(super) observes_writability: bool,
    pub(super) writable_waits: usize,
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

    /// Make the fake report that it waits for output readiness itself.
    pub fn observe_writability(&mut self) {
        self.observes_writability = true;
    }

    /// Return the number of readiness waits the session asked for.
    #[must_use]
    pub const fn writable_waits(&self) -> usize {
        self.writable_waits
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
        if let Some((boundary, error)) = self.failure_after
            && self.output.len() >= boundary
        {
            self.failure_after = None;
            return Err(error);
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

    fn wait_writable(&mut self, _timeout: std::time::Duration) -> bool {
        if self.observes_writability {
            self.writable_waits = self.writable_waits.saturating_add(1);
        }
        self.observes_writability
    }
}

/// A deterministic platform seam with call recording and one-shot failures.
#[derive(Debug)]
pub struct FakeTerminalPlatform {
    pub(super) capabilities: TerminalCapabilities,
    pub(super) size: TerminalSize,
    pub(super) calls: Vec<FakePlatformOperation>,
    pub(super) failures: VecDeque<(FakePlatformOperation, PlatformError)>,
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

    pub(super) fn operation(
        &mut self,
        operation: FakePlatformOperation,
    ) -> Result<(), PlatformError> {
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
