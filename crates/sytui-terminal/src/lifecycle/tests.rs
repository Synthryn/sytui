use std::sync::{Arc, Mutex};

use crate::testing::{FakePlatformOperation, FakeTerminalIo, FakeTerminalPlatform};
use crate::{
    CapabilityEvidence, Key, LifecycleState, OpenError, PlatformError, ProbeMode, ProbeRequest,
    RestoreOutcome, SessionError, TerminalCapabilities, TerminalCapabilityProbe,
    TerminalColorDepth, TerminalIoError, TerminalPlatform, TerminalScreenMode, TerminalSession,
    TerminalSize, WritePolicy, WriteReceipt,
};

mod mouse;
mod output_cleanup;
mod restore_patience;
mod session;
#[cfg(unix)]
mod stalled_reader;
#[cfg(unix)]
mod starved_writer;
mod suspend;
mod writer;

#[derive(Debug)]
struct RecordingPlatform {
    inner: FakeTerminalPlatform,
    calls: Arc<Mutex<Vec<FakePlatformOperation>>>,
    hung_up: bool,
    /// What the session has to write to enter the alternate screen.
    entry: &'static [u8],
}

impl RecordingPlatform {
    fn new(calls: Arc<Mutex<Vec<FakePlatformOperation>>>) -> Self {
        Self { inner: FakeTerminalPlatform::default(), calls, hung_up: false, entry: &[] }
    }

    fn record(&self, operation: FakePlatformOperation) {
        if let Ok(mut calls) = self.calls.lock() {
            calls.push(operation);
        }
    }
}

impl TerminalPlatform for RecordingPlatform {
    fn hung_up(&self) -> bool {
        self.hung_up
    }

    fn capabilities(&self) -> TerminalCapabilities {
        self.inner.capabilities()
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        self.inner.size()
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::EnableRawMode);
        self.inner.enable_raw_mode()
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::DisableRawMode);
        self.inner.disable_raw_mode()
    }

    fn enter_alternate_screen(&mut self) -> Result<&'static [u8], PlatformError> {
        self.record(FakePlatformOperation::EnterAlternateScreen);
        self.inner.enter_alternate_screen().map(|_| self.entry)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.record(FakePlatformOperation::LeaveAlternateScreen);
        if self.hung_up {
            return Err(PlatformError::Failed);
        }
        self.inner.leave_alternate_screen()
    }
}
