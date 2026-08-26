use std::collections::VecDeque;

use crate::{
    PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalSize,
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
    flush_error: Option<TerminalIoError>,
    maximum_write: Option<usize>,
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

    /// Configures the next flush to fail.
    pub fn fail_flush(&mut self, error: TerminalIoError) {
        self.flush_error = Some(error);
    }

    /// Restrict each write call to at most `bytes` for short-write tests.
    pub fn set_maximum_write(&mut self, bytes: usize) {
        self.maximum_write = Some(bytes);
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
        self.write_calls = self.write_calls.saturating_add(1);
        let count = self.maximum_write.unwrap_or(bytes.len()).min(bytes.len());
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
    failure: Option<(FakePlatformOperation, PlatformError)>,
}

impl Default for FakeTerminalPlatform {
    fn default() -> Self {
        Self {
            capabilities: TerminalCapabilities::supported(),
            size: TerminalSize::new(80, 24),
            calls: Vec::new(),
            failure: None,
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
        self.failure = Some((operation, error));
    }

    /// Returns platform operations in call order.
    #[must_use]
    pub fn calls(&self) -> &[FakePlatformOperation] {
        &self.calls
    }

    fn operation(&mut self, operation: FakePlatformOperation) -> Result<(), PlatformError> {
        self.calls.push(operation);
        match self.failure.take() {
            Some((expected, error)) if expected == operation => Err(error),
            Some(failure) => {
                self.failure = Some(failure);
                Ok(())
            }
            None => Ok(()),
        }
    }
}

impl TerminalPlatform for FakeTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        self.capabilities
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        if let Some((FakePlatformOperation::Size, error)) = self.failure {
            return Err(error);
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
