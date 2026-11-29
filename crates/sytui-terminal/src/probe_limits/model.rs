//! Probe limit kinds, defaults and errors.

use core::fmt;

/// Maximum simultaneous probes admitted by the default policy.
pub const DEFAULT_MAX_OUTSTANDING_PROBES: usize = 1;
/// Maximum encoded bytes in one probe query.
pub const DEFAULT_MAX_QUERY_BYTES: usize = 4_096;
/// Maximum encoded bytes in one probe reply.
pub const DEFAULT_MAX_REPLY_BYTES: usize = 4_096;
/// Maximum parsed fields in one probe reply.
pub const DEFAULT_MAX_REPLY_FIELDS: usize = 64;
/// Maximum lifetime of one probe.
pub const DEFAULT_MAX_DEADLINE_MS: u64 = 5_000;
/// Maximum retries after the initial probe attempt.
pub const DEFAULT_MAX_RETRIES: usize = 3;
/// Maximum bytes in an image capability query payload.
pub const DEFAULT_MAX_IMAGE_QUERY_BYTES: usize = 1_048_576;
/// Maximum bytes retained by one diagnostic.
pub const DEFAULT_MAX_DIAGNOSTIC_BYTES: usize = 16_384;
/// Maximum retained diagnostics.
pub const DEFAULT_MAX_DIAGNOSTICS: usize = 64;
/// Maximum duration of the startup probe window.
///
/// Long enough for the serial startup chain over a link that takes seconds per round trip.
pub const DEFAULT_MAX_STARTUP_BUDGET_MS: u64 = 60_000;
/// Maximum probe attempts in the startup window.
pub const DEFAULT_MAX_STARTUP_PROBES: usize = 32;
/// Maximum reply bytes consumed by the startup window.
pub const DEFAULT_MAX_STARTUP_REPLY_BYTES: usize = 32_768;

pub(super) const HARD_MAX_OUTSTANDING_PROBES: usize = 64;
pub(super) const HARD_MAX_QUERY_BYTES: usize = 1_048_576;
pub(super) const HARD_MAX_REPLY_BYTES: usize = 1_048_576;
pub(super) const HARD_MAX_REPLY_FIELDS: usize = 16_384;
pub(super) const HARD_MAX_DEADLINE_MS: u64 = 60_000;
pub(super) const HARD_MAX_RETRIES: usize = 64;
pub(super) const HARD_MAX_IMAGE_QUERY_BYTES: usize = 4_194_304;
pub(super) const HARD_MAX_DIAGNOSTIC_BYTES: usize = 65_536;
pub(super) const HARD_MAX_DIAGNOSTICS: usize = 256;
pub(super) const HARD_MAX_STARTUP_BUDGET_MS: u64 = 300_000;
pub(super) const HARD_MAX_STARTUP_PROBES: usize = 256;
pub(super) const HARD_MAX_STARTUP_REPLY_BYTES: usize = 4_194_304;

/// Resource named by a limit error.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProbeLimitKind {
    /// Number of simultaneously active probes.
    OutstandingProbes,
    /// Encoded query bytes.
    QueryBytes,
    /// Encoded reply bytes.
    ReplyBytes,
    /// Parsed reply fields.
    ReplyFields,
    /// One probe's deadline.
    Deadline,
    /// One probe's retry count.
    Retries,
    /// Encoded image-query bytes.
    ImageQueryBytes,
    /// Bytes in one retained diagnostic.
    DiagnosticBytes,
    /// Number of retained diagnostics.
    Diagnostics,
    /// Startup probe-window duration.
    StartupBudget,
    /// Startup probe attempts.
    StartupProbes,
    /// Bytes of replies accepted during startup.
    StartupReplyBytes,
}

impl fmt::Display for ProbeLimitKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::OutstandingProbes => "outstanding probes",
            Self::QueryBytes => "probe query bytes",
            Self::ReplyBytes => "probe reply bytes",
            Self::ReplyFields => "probe reply fields",
            Self::Deadline => "probe deadline",
            Self::Retries => "probe retries",
            Self::ImageQueryBytes => "image query bytes",
            Self::DiagnosticBytes => "diagnostic bytes",
            Self::Diagnostics => "diagnostics",
            Self::StartupBudget => "startup budget",
            Self::StartupProbes => "startup probes",
            Self::StartupReplyBytes => "startup reply bytes",
        })
    }
}

/// Errors returned before a probe resource can grow.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ProbeLimitError {
    /// A configured limit is zero or exceeds this implementation's hard cap.
    InvalidConfiguration {
        /// Resource whose configuration is invalid.
        kind: ProbeLimitKind,
        /// Supplied value.
        value: u64,
        /// Largest accepted value.
        maximum: u64,
    },
    /// An input exceeded its configured limit.
    Exceeded {
        /// Resource that was exceeded.
        kind: ProbeLimitKind,
        /// Supplied or observed value.
        actual: u64,
        /// Configured maximum.
        maximum: u64,
    },
    /// Another probe already occupies every admission slot.
    Outstanding,
    /// The startup window has elapsed or consumed all of its attempts.
    StartupExhausted,
    /// A timestamp or deadline could not be represented.
    TimeOverflow,
    /// A timestamp moved backwards.
    InvalidTimestamp,
    /// A reply arrived after its probe deadline.
    DeadlineExpired,
    /// The requested probe has no remaining retries.
    RetryExhausted,
    /// The token does not identify an active probe.
    UnknownProbe,
    /// The coordinator was closed and cannot admit new work.
    Closed,
}

impl fmt::Display for ProbeLimitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfiguration { kind, value, maximum } => {
                write!(f, "invalid {kind} limit {value}; maximum is {maximum}")
            }
            Self::Exceeded { kind, actual, maximum } => {
                write!(f, "{kind} limit exceeded: {actual} > {maximum}")
            }
            Self::Outstanding => f.write_str("outstanding probe limit reached"),
            Self::StartupExhausted => f.write_str("startup probe budget exhausted"),
            Self::TimeOverflow => f.write_str("probe deadline overflowed"),
            Self::InvalidTimestamp => f.write_str("probe timestamp moved backwards"),
            Self::DeadlineExpired => f.write_str("probe deadline expired"),
            Self::RetryExhausted => f.write_str("probe retry limit reached"),
            Self::UnknownProbe => f.write_str("probe token is not active"),
            Self::Closed => f.write_str("probe coordinator is closed"),
        }
    }
}

impl std::error::Error for ProbeLimitError {}

/// Limits checked by [`super::ProbeCoordinator`] before admission or copying.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProbeLimits {
    /// Maximum simultaneous probes.
    pub max_outstanding_probes: usize,
    /// Maximum encoded query bytes.
    pub max_query_bytes: usize,
    /// Maximum encoded reply bytes.
    pub max_reply_bytes: usize,
    /// Maximum parsed fields in one reply.
    pub max_reply_fields: usize,
    /// Maximum duration of one probe.
    pub max_deadline_ms: u64,
    /// Maximum retries after the initial attempt.
    pub max_retries: usize,
    /// Maximum encoded image-query bytes.
    pub max_image_query_bytes: usize,
    /// Maximum bytes in one retained diagnostic.
    pub max_diagnostic_bytes: usize,
    /// Maximum retained diagnostics.
    pub max_diagnostics: usize,
    /// Maximum duration of the global startup window.
    pub max_startup_budget_ms: u64,
    /// Maximum startup attempts, including retries.
    pub max_startup_probes: usize,
    /// Maximum startup reply bytes across all attempts.
    pub max_startup_reply_bytes: usize,
}

impl Default for ProbeLimits {
    fn default() -> Self {
        Self::DEFAULT
    }
}

/// Scalar input needed to admit one probe.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ProbeRequest {
    /// Encoded query size.
    pub query_bytes: usize,
    /// Relative deadline from the attempt timestamp.
    pub deadline_ms: u64,
    /// Retry allowance after the initial attempt.
    pub max_retries: usize,
    /// Encoded image query size, or zero for non-image probes.
    pub image_query_bytes: usize,
}

/// Opaque identity for an admitted probe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProbeToken {
    pub(super) owner: u64,
    pub(super) sequence: u64,
}

impl ProbeToken {
    /// Return the stable token value for diagnostics or correlation.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.sequence
    }
}

/// Output mode selected by capability evidence.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ProbeMode {
    /// Conservative cell output; optional image features are disabled.
    #[default]
    Cell,
    /// A validated capability result may enable optional output features.
    Enhanced,
}
