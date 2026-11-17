use super::{TerminalIo, TerminalIoError, TerminalPlatform};

/// Maximum number of scripted actions resident in the fake terminal peer.
pub const DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_STEPS: usize = 64;
/// Maximum payload bytes resident in the scripted action queue.
pub const DEFAULT_FAKE_TERMINAL_MAX_SCRIPT_BYTES: usize = 1_048_576;
/// Maximum number of delayed inputs resident in the fake terminal peer.
pub const DEFAULT_FAKE_TERMINAL_MAX_PENDING_INPUTS: usize = 64;
/// Maximum payload bytes resident in the delayed input queue.
pub const DEFAULT_FAKE_TERMINAL_MAX_PENDING_BYTES: usize = 1_048_576;
/// Maximum number of retained output exchanges.
pub const DEFAULT_FAKE_TERMINAL_MAX_EXCHANGES: usize = 64;
/// Maximum payload bytes retained by output exchange history.
pub const DEFAULT_FAKE_TERMINAL_MAX_EXCHANGE_BYTES: usize = 1_048_576;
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
    /// The retained exchange-history bound is exhausted.
    ExchangeFull,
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
