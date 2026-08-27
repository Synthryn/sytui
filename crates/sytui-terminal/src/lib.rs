//! Framework-neutral terminal lifecycle primitives.
//!
//! The crate deliberately does not select an operating-system implementation.
//! Callers inject byte IO and platform operations through [`TerminalIo`] and
//! [`TerminalPlatform`], which keeps lifecycle tests deterministic and keeps
//! Node and rendering concerns outside this crate.

mod capabilities;
mod clock;
mod events;
mod io;
mod key;
mod lifecycle;
mod platform;
mod records;
mod signals;

pub use capabilities::{
    CapabilityEvidence, TerminalCapabilities, TerminalCapabilityProbe, TerminalColorDepth,
    TerminalSize,
};
pub use clock::{Deadline, DeadlineError, DeadlineKind, DeadlineScheduler, MonotonicClock};
pub use events::{AssembledInput, EventAssemblyError, TerminalEventAssembler};
pub use io::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};
pub use key::{
    CompositionPhase, DEFAULT_MAX_EVENTS_PER_FEED, DEFAULT_MAX_INPUT_BYTES,
    DEFAULT_SEQUENCE_TIMEOUT_MS, InputControlKind, InputErrorClass, InputErrorCode, InputEvent,
    InputFeedResult, InputParser, InputParserError, InputParserLimits, InputParserState,
    InputReplyKind, InputStringKind, Key, KeyEvent, KeyParseError, MAX_INPUT_BUFFER_BYTES,
    TerminalInputEvent, parse_key,
};
pub use lifecycle::{
    LifecycleState, OpenError, Operation, RestoreError, RestoreIntent, RestoreOutcome,
    SessionError, TerminalSession, WritePolicy, WriteReceipt,
};
pub use platform::{
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, TerminalAdapterError,
    TerminalObservation, TerminalRoute,
};
pub use records::{
    MouseAction, MouseButton, MouseEvent, RecordParseError, parse_mouse, parse_resize,
};
pub use signals::{SignalController, SignalError, SignalState, SignalTransition, TerminalSignal};

/// Bytes read from a terminal input stream before parser interpretation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ByteInput(Vec<u8>);

impl ByteInput {
    /// Creates an input record from owned bytes.
    #[must_use]
    pub fn new(bytes: impl Into<Vec<u8>>) -> Self {
        Self(bytes.into())
    }

    /// Returns the bytes without transferring ownership.
    #[must_use]
    pub fn as_slice(&self) -> &[u8] {
        &self.0
    }

    /// Transfers ownership of the input bytes to the caller.
    #[must_use]
    pub fn into_inner(self) -> Vec<u8> {
        self.0
    }

    /// Returns whether this record contains no bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Returns the number of bytes in this record.
    #[must_use]
    pub fn len(&self) -> usize {
        self.0.len()
    }
}

/// A typed terminal resize record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Resize {
    /// Number of columns in the terminal viewport.
    pub columns: u16,
    /// Number of rows in the terminal viewport.
    pub rows: u16,
}

impl Resize {
    /// Creates a resize record.
    #[must_use]
    pub const fn new(columns: u16, rows: u16) -> Self {
        Self { columns, rows }
    }

    /// Converts this record to the platform-independent terminal size type.
    #[must_use]
    pub const fn size(self) -> TerminalSize {
        TerminalSize::new(self.columns, self.rows)
    }
}

/// Test-only injected IO implementations.
#[cfg(any(test, feature = "fake-io"))]
pub mod testing;

#[cfg(test)]
mod tests {
    use super::testing::{FakePlatformOperation, FakeTerminalIo, FakeTerminalPlatform};
    use super::{
        CapabilityEvidence, Key, LifecycleState, OpenError, PlatformError, RestoreOutcome,
        SessionError, TerminalCapabilities, TerminalCapabilityProbe, TerminalColorDepth,
        TerminalIoError, TerminalSession, TerminalSize, WritePolicy,
    };

    #[test]
    fn fake_terminal_lifecycle_reads_writes_resizes_and_restores() {
        let mut io = FakeTerminalIo::default();
        io.push_input(b"hello");
        let mut platform = FakeTerminalPlatform::default();
        platform.set_size(TerminalSize::new(100, 30));

        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        assert_eq!(session.state(), LifecycleState::Active);
        assert_eq!(session.size(), TerminalSize::new(100, 30));
        assert_eq!(session.capabilities(), TerminalCapabilities::supported());
        assert!(session.is_active());
        assert!(session.restore_intent().raw_mode);

        let mut input = [0; 5];
        assert_eq!(session.read(&mut input), Ok(5));
        assert_eq!(&input, b"hello");
        assert_eq!(session.write(b"world"), Ok(5));
        assert_eq!(session.flush(), Ok(()));
        assert_eq!(session.resize(), Ok(TerminalSize::new(100, 30)));
        assert_eq!(session.restore(), Ok(RestoreOutcome::Restored));
        assert_eq!(session.state(), LifecycleState::Restored);
        assert_eq!(session.restore(), Ok(RestoreOutcome::AlreadyRestored));
    }

    #[test]
    fn unknown_probe_evidence_never_guesses_optional_support() {
        let capabilities = TerminalCapabilities::from_probe(TerminalCapabilityProbe::unknown());
        assert_eq!(capabilities, TerminalCapabilities::unavailable());
    }

    #[test]
    fn explicit_probe_evidence_preserves_color_depth_and_features() {
        let capabilities = TerminalCapabilities::from_probe(TerminalCapabilityProbe {
            color_depth: Some(TerminalColorDepth::Ansi256),
            unicode: CapabilityEvidence::Supported,
            keyboard: CapabilityEvidence::Supported,
            cursor: CapabilityEvidence::Supported,
            mouse: CapabilityEvidence::Unsupported,
            bracketed_paste: CapabilityEvidence::Unknown,
            synchronized_output: CapabilityEvidence::Supported,
            alternate_screen: CapabilityEvidence::Supported,
            raw_mode: CapabilityEvidence::Supported,
        });
        assert!(capabilities.color);
        assert_eq!(capabilities.color_depth, TerminalColorDepth::Ansi256);
        assert!(capabilities.unicode);
        assert!(capabilities.keyboard);
        assert!(!capabilities.mouse);
        assert!(!capabilities.bracketed_paste);
    }

    #[test]
    fn zero_terminal_dimensions_fail_before_mode_acquisition() {
        let io = FakeTerminalIo::default();
        let mut platform = FakeTerminalPlatform::default();
        platform.set_size(TerminalSize::new(0, 24));
        let error = match TerminalSession::open(io, platform) {
            Ok(_) => panic!("zero width is unavailable"),
            Err(error) => error,
        };
        assert!(matches!(error, OpenError::InvalidSize(TerminalSize { columns: 0, rows: 24 })));
    }

    #[test]
    fn failed_restore_is_explicit_and_retryable() {
        let io = FakeTerminalIo::default();
        let mut platform = FakeTerminalPlatform::default();
        platform.fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);

        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let error = session.restore().expect_err("restore failure is visible");
        assert!(error.remaining().alternate_screen);
        assert_eq!(session.state(), LifecycleState::RestorePending);
        assert_eq!(session.restore(), Ok(RestoreOutcome::Restored));
        assert_eq!(session.state(), LifecycleState::Restored);
    }

    #[test]
    fn session_operations_are_rejected_after_restore() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.restore().expect("restore succeeds");

        let error = session.write(b"late output").expect_err("closed output is rejected");
        assert_eq!(
            error,
            SessionError::InvalidState {
                operation: super::Operation::Write,
                state: LifecycleState::Restored,
            }
        );
    }

    #[test]
    fn fake_terminal_writes_frame_and_parses_one_key() {
        let mut io = FakeTerminalIo::default();
        io.push_input(b"\x1b[A");
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write_frame(b"\x1b[2J\x1b[Hframe\r\n").expect("frame writes");
        assert_eq!(session.read_key(), Ok(Key::Up));
        session.restore().expect("restore succeeds");
    }

    #[test]
    fn bounded_writer_handles_short_writes_and_reports_budget_exhaustion() {
        let mut io = FakeTerminalIo::default();
        io.set_maximum_write(2);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let receipt = session
            .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 4))
            .expect("short writes complete");
        assert_eq!(receipt.bytes, 6);
        assert_eq!(receipt.writes, 3);
        assert_eq!(session.io().write_calls(), 3);
        let error = session
            .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 2))
            .expect_err("write budget");
        assert!(matches!(error, SessionError::WriteLimitExceeded { bytes: 4, writes: 2 }));
    }

    #[test]
    fn restore_closes_synchronized_output_and_shows_a_hidden_cursor() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.set_synchronized_output(true).expect("sync output");
        session.set_cursor_visible(false).expect("hide cursor");
        session.restore().expect("restore succeeds");
        assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?25l\x1b[?2026l\x1b[?25h");
        assert_eq!(session.restore_intent(), super::RestoreIntent::default());
    }

    #[test]
    fn failed_output_cleanup_remains_retryable_and_visible() {
        let mut io = FakeTerminalIo::default();
        io.fail_write(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.set_synchronized_output(true).expect_err("first write fails");
        session.set_synchronized_output(true).expect("retry sync output");
        session.io_mut_for_test().fail_write(TerminalIoError::Failed);
        let error = session.restore().expect_err("cleanup failure is visible");
        assert_eq!(error.output(), Some(TerminalIoError::Failed));
        assert!(error.remaining().synchronized_output);
        session.restore().expect("cleanup retries");
    }
}
