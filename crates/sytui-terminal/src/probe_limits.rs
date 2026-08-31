//! Bounded admission for terminal capability probes.
//!
//! This module deliberately contains no IO or asynchronous coordination. It
//! validates untrusted sizes before they are copied, and gives the coordinator
//! one small, finite resource ledger to use for probes, retries, startup, and
//! diagnostics.

use core::fmt;
use std::collections::VecDeque;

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
pub const DEFAULT_MAX_STARTUP_BUDGET_MS: u64 = 10_000;
/// Maximum probe attempts in the startup window.
pub const DEFAULT_MAX_STARTUP_PROBES: usize = 8;
/// Maximum reply bytes consumed by the startup window.
pub const DEFAULT_MAX_STARTUP_REPLY_BYTES: usize = 32_768;

const HARD_MAX_OUTSTANDING_PROBES: usize = 64;
const HARD_MAX_QUERY_BYTES: usize = 1_048_576;
const HARD_MAX_REPLY_BYTES: usize = 1_048_576;
const HARD_MAX_REPLY_FIELDS: usize = 16_384;
const HARD_MAX_DEADLINE_MS: u64 = 60_000;
const HARD_MAX_RETRIES: usize = 64;
const HARD_MAX_IMAGE_QUERY_BYTES: usize = 4_194_304;
const HARD_MAX_DIAGNOSTIC_BYTES: usize = 65_536;
const HARD_MAX_DIAGNOSTICS: usize = 256;
const HARD_MAX_STARTUP_BUDGET_MS: u64 = 300_000;
const HARD_MAX_STARTUP_PROBES: usize = 256;
const HARD_MAX_STARTUP_REPLY_BYTES: usize = 4_194_304;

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
    /// Startup reply bytes.
    StartupReplyBytes,
}

impl fmt::Display for ProbeLimitKind {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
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
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidConfiguration { kind, value, maximum } => {
                write!(formatter, "invalid {kind} limit {value}; maximum is {maximum}")
            }
            Self::Exceeded { kind, actual, maximum } => {
                write!(formatter, "{kind} limit exceeded: {actual} > {maximum}")
            }
            Self::Outstanding => formatter.write_str("outstanding probe limit reached"),
            Self::StartupExhausted => formatter.write_str("startup probe budget exhausted"),
            Self::TimeOverflow => formatter.write_str("probe deadline overflowed"),
            Self::InvalidTimestamp => formatter.write_str("probe timestamp moved backwards"),
            Self::DeadlineExpired => formatter.write_str("probe deadline expired"),
            Self::RetryExhausted => formatter.write_str("probe retry limit reached"),
            Self::UnknownProbe => formatter.write_str("probe token is not active"),
            Self::Closed => formatter.write_str("probe coordinator is closed"),
        }
    }
}

impl std::error::Error for ProbeLimitError {}

/// Limits checked by [`ProbeCoordinator`] before admission or copying.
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

impl ProbeLimits {
    /// Default conservative limits used by a terminal coordinator.
    pub const DEFAULT: Self = Self {
        max_outstanding_probes: DEFAULT_MAX_OUTSTANDING_PROBES,
        max_query_bytes: DEFAULT_MAX_QUERY_BYTES,
        max_reply_bytes: DEFAULT_MAX_REPLY_BYTES,
        max_reply_fields: DEFAULT_MAX_REPLY_FIELDS,
        max_deadline_ms: DEFAULT_MAX_DEADLINE_MS,
        max_retries: DEFAULT_MAX_RETRIES,
        max_image_query_bytes: DEFAULT_MAX_IMAGE_QUERY_BYTES,
        max_diagnostic_bytes: DEFAULT_MAX_DIAGNOSTIC_BYTES,
        max_diagnostics: DEFAULT_MAX_DIAGNOSTICS,
        max_startup_budget_ms: DEFAULT_MAX_STARTUP_BUDGET_MS,
        max_startup_probes: DEFAULT_MAX_STARTUP_PROBES,
        max_startup_reply_bytes: DEFAULT_MAX_STARTUP_REPLY_BYTES,
    };

    /// Validate all limits against non-zero and implementation hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] when a limit is zero
    /// or exceeds its hard bound.
    pub fn validate(self) -> Result<(), ProbeLimitError> {
        validate_nonzero_bounded_usize(
            ProbeLimitKind::OutstandingProbes,
            self.max_outstanding_probes,
            HARD_MAX_OUTSTANDING_PROBES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::QueryBytes,
            self.max_query_bytes,
            HARD_MAX_QUERY_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::ReplyBytes,
            self.max_reply_bytes,
            HARD_MAX_REPLY_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::ReplyFields,
            self.max_reply_fields,
            HARD_MAX_REPLY_FIELDS,
        )?;
        validate_nonzero_bounded_u64(
            ProbeLimitKind::Deadline,
            self.max_deadline_ms,
            HARD_MAX_DEADLINE_MS,
        )?;
        validate_bounded(ProbeLimitKind::Retries, self.max_retries, HARD_MAX_RETRIES)?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::ImageQueryBytes,
            self.max_image_query_bytes,
            HARD_MAX_IMAGE_QUERY_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::DiagnosticBytes,
            self.max_diagnostic_bytes,
            HARD_MAX_DIAGNOSTIC_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::Diagnostics,
            self.max_diagnostics,
            HARD_MAX_DIAGNOSTICS,
        )?;
        validate_nonzero_bounded_u64(
            ProbeLimitKind::StartupBudget,
            self.max_startup_budget_ms,
            HARD_MAX_STARTUP_BUDGET_MS,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::StartupProbes,
            self.max_startup_probes,
            HARD_MAX_STARTUP_PROBES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::StartupReplyBytes,
            self.max_startup_reply_bytes,
            HARD_MAX_STARTUP_REPLY_BYTES,
        )
    }

    /// Validate a query before its bytes are copied or encoded.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when `bytes` exceeds the query
    /// limit.
    pub fn validate_query(&self, bytes: &[u8]) -> Result<(), ProbeLimitError> {
        check(ProbeLimitKind::QueryBytes, bytes.len(), self.max_query_bytes)
    }

    /// Validate an image capability query before its payload is retained.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when the payload is too large.
    pub fn validate_image_query(&self, bytes: &[u8]) -> Result<(), ProbeLimitError> {
        check(ProbeLimitKind::ImageQueryBytes, bytes.len(), self.max_image_query_bytes)
    }

    /// Validate one untrusted reply using parser-provided field counts.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when either reply budget is over
    /// its configured maximum.
    pub fn validate_reply(&self, bytes: usize, fields: usize) -> Result<(), ProbeLimitError> {
        check(ProbeLimitKind::ReplyBytes, bytes, self.max_reply_bytes)?;
        check(ProbeLimitKind::ReplyFields, fields, self.max_reply_fields)
    }

    /// Validate one diagnostic before it is copied into retention.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when the diagnostic is too large.
    pub fn validate_diagnostic(&self, bytes: &[u8]) -> Result<(), ProbeLimitError> {
        check(ProbeLimitKind::DiagnosticBytes, bytes.len(), self.max_diagnostic_bytes)
    }

    /// Validate a probe request's scalar limits without allocating.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when a request field is outside
    /// its configured bound.
    pub fn validate_request(&self, request: ProbeRequest) -> Result<(), ProbeLimitError> {
        check(ProbeLimitKind::QueryBytes, request.query_bytes, self.max_query_bytes)?;
        if request.deadline_ms == 0 {
            return Err(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::Deadline,
                actual: 0,
                maximum: self.max_deadline_ms,
            });
        }
        check_u64(ProbeLimitKind::Deadline, request.deadline_ms, self.max_deadline_ms)?;
        check(ProbeLimitKind::Retries, request.max_retries, self.max_retries)?;
        check(
            ProbeLimitKind::ImageQueryBytes,
            request.image_query_bytes,
            self.max_image_query_bytes,
        )
    }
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
pub struct ProbeToken(u64);

impl ProbeToken {
    /// Return the stable token value for diagnostics or correlation.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ActiveProbe {
    token: ProbeToken,
    timeout_ms: u64,
    deadline_ms: u64,
    max_retries: usize,
    retries: usize,
}

/// Bounded global startup accounting shared by all probe attempts.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StartupBudget {
    maximum_ms: u64,
    maximum_probes: usize,
    maximum_reply_bytes: usize,
    started_at_ms: Option<u64>,
    last_at_ms: u64,
    probes: usize,
    reply_bytes: usize,
    cancelled: bool,
    closed: bool,
}

impl StartupBudget {
    /// Construct a validated startup budget.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] for zero or
    /// over-sized startup limits.
    pub fn new(
        maximum_ms: u64,
        maximum_probes: usize,
        maximum_reply_bytes: usize,
    ) -> Result<Self, ProbeLimitError> {
        validate_nonzero_bounded_u64(
            ProbeLimitKind::StartupBudget,
            maximum_ms,
            HARD_MAX_STARTUP_BUDGET_MS,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::StartupProbes,
            maximum_probes,
            HARD_MAX_STARTUP_PROBES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::StartupReplyBytes,
            maximum_reply_bytes,
            HARD_MAX_STARTUP_REPLY_BYTES,
        )?;
        Ok(Self {
            maximum_ms,
            maximum_probes,
            maximum_reply_bytes,
            started_at_ms: None,
            last_at_ms: 0,
            probes: 0,
            reply_bytes: 0,
            cancelled: false,
            closed: false,
        })
    }

    /// Construct the startup budget from a complete probe policy.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] when `limits` is not
    /// valid.
    pub fn from_limits(limits: ProbeLimits) -> Result<Self, ProbeLimitError> {
        match limits.validate() {
            Ok(()) => Self::new(
                limits.max_startup_budget_ms,
                limits.max_startup_probes,
                limits.max_startup_reply_bytes,
            ),
            Err(error) => Err(error),
        }
    }

    /// Return the configured startup duration.
    #[must_use]
    pub const fn maximum_ms(self) -> u64 {
        self.maximum_ms
    }

    /// Return the configured startup attempt limit.
    #[must_use]
    pub const fn maximum_probes(self) -> usize {
        self.maximum_probes
    }

    /// Return the number of attempts consumed so far.
    #[must_use]
    pub const fn probes(self) -> usize {
        self.probes
    }

    /// Return total reply bytes consumed so far.
    #[must_use]
    pub const fn reply_bytes(self) -> usize {
        self.reply_bytes
    }

    /// Return whether cancellation was requested.
    #[must_use]
    pub const fn is_cancelled(self) -> bool {
        self.cancelled
    }

    /// Return whether the startup budget is closed.
    #[must_use]
    pub const fn is_closed(self) -> bool {
        self.closed
    }

    /// Admit one attempt at a monotonic timestamp and reserve its deadline.
    ///
    /// # Errors
    ///
    /// Returns an error when the budget is closed, time moves backwards, the
    /// deadline overflows, or the startup budget is exhausted.
    pub fn admit_attempt(&mut self, at_ms: u64, deadline_ms: u64) -> Result<(), ProbeLimitError> {
        self.ensure_open()?;
        if deadline_ms == 0 {
            return Err(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::Deadline,
                actual: 0,
                maximum: self.maximum_ms,
            });
        }
        if at_ms < self.last_at_ms {
            return Err(ProbeLimitError::InvalidTimestamp);
        }
        let started_at_ms = self.started_at_ms.unwrap_or(at_ms);
        let elapsed = at_ms.saturating_sub(started_at_ms);
        if elapsed > self.maximum_ms {
            return Err(ProbeLimitError::StartupExhausted);
        }
        let end = at_ms.checked_add(deadline_ms).ok_or(ProbeLimitError::TimeOverflow)?;
        let startup_end =
            started_at_ms.checked_add(self.maximum_ms).ok_or(ProbeLimitError::TimeOverflow)?;
        if end > startup_end || self.probes >= self.maximum_probes {
            return Err(ProbeLimitError::StartupExhausted);
        }
        self.last_at_ms = at_ms;
        self.started_at_ms = Some(started_at_ms);
        self.probes += 1;
        Ok(())
    }

    /// Record reply bytes after the per-reply bound has passed.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when the global startup reply
    /// budget would be exceeded.
    pub fn record_reply(&mut self, bytes: usize) -> Result<(), ProbeLimitError> {
        self.ensure_open()?;
        let total = self.reply_bytes.checked_add(bytes).ok_or(ProbeLimitError::StartupExhausted)?;
        if total > self.maximum_reply_bytes {
            return Err(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::StartupReplyBytes,
                actual: as_u64(total),
                maximum: as_u64(self.maximum_reply_bytes),
            });
        }
        self.reply_bytes = total;
        Ok(())
    }

    /// Cancel future startup work without making a failed probe retry forever.
    pub fn cancel(&mut self) {
        self.cancelled = true;
    }

    /// Close the budget permanently.
    pub fn close(&mut self) {
        self.closed = true;
        self.cancelled = true;
    }

    fn ensure_open(&self) -> Result<(), ProbeLimitError> {
        if self.closed || self.cancelled { Err(ProbeLimitError::Closed) } else { Ok(()) }
    }
}

impl Default for StartupBudget {
    fn default() -> Self {
        Self::new(
            DEFAULT_MAX_STARTUP_BUDGET_MS,
            DEFAULT_MAX_STARTUP_PROBES,
            DEFAULT_MAX_STARTUP_REPLY_BYTES,
        )
        .unwrap_or(Self {
            maximum_ms: DEFAULT_MAX_STARTUP_BUDGET_MS,
            maximum_probes: DEFAULT_MAX_STARTUP_PROBES,
            maximum_reply_bytes: DEFAULT_MAX_STARTUP_REPLY_BYTES,
            started_at_ms: None,
            last_at_ms: 0,
            probes: 0,
            reply_bytes: 0,
            cancelled: false,
            closed: false,
        })
    }
}

/// Bounded diagnostic retention for repeated malformed or stale replies.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DiagnosticRetention {
    maximum_entries: usize,
    maximum_bytes: usize,
    entries: VecDeque<Vec<u8>>,
    bytes: usize,
}

impl DiagnosticRetention {
    /// Construct validated diagnostic retention.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] for zero or
    /// over-sized retention limits.
    pub fn new(maximum_entries: usize, maximum_bytes: usize) -> Result<Self, ProbeLimitError> {
        validate_nonzero_bounded_usize(
            ProbeLimitKind::Diagnostics,
            maximum_entries,
            HARD_MAX_DIAGNOSTICS,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::DiagnosticBytes,
            maximum_bytes,
            HARD_MAX_DIAGNOSTIC_BYTES,
        )?;
        Ok(Self { maximum_entries, maximum_bytes, entries: VecDeque::new(), bytes: 0 })
    }

    /// Construct retention from a complete probe policy.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] when `limits` is not
    /// valid.
    pub fn from_limits(limits: ProbeLimits) -> Result<Self, ProbeLimitError> {
        match limits.validate() {
            Ok(()) => Self::new(limits.max_diagnostics, limits.max_diagnostic_bytes),
            Err(error) => Err(error),
        }
    }

    /// Return the number of retained diagnostics.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return retained diagnostic bytes.
    #[must_use]
    pub const fn bytes(&self) -> usize {
        self.bytes
    }

    /// Return whether no diagnostics are retained.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Copy one diagnostic only after count and byte bounds pass.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when the diagnostic cannot fit in
    /// the bounded retention store.
    pub fn retain(&mut self, diagnostic: &[u8]) -> Result<(), ProbeLimitError> {
        check(ProbeLimitKind::DiagnosticBytes, diagnostic.len(), self.maximum_bytes)?;
        if self.entries.len() >= self.maximum_entries {
            return Err(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::Diagnostics,
                actual: self.entries.len().saturating_add(1) as u64,
                maximum: self.maximum_entries as u64,
            });
        }
        let total = self.bytes.checked_add(diagnostic.len()).ok_or(ProbeLimitError::Exceeded {
            kind: ProbeLimitKind::DiagnosticBytes,
            actual: u64::MAX,
            maximum: as_u64(self.maximum_bytes),
        })?;
        if total > self.maximum_bytes {
            return Err(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::DiagnosticBytes,
                actual: as_u64(total),
                maximum: as_u64(self.maximum_bytes),
            });
        }
        self.entries.push_back(diagnostic.to_vec());
        self.bytes = total;
        Ok(())
    }

    /// Remove all retained diagnostics and release their bounded storage.
    pub fn drain(&mut self) -> Vec<Vec<u8>> {
        self.bytes = 0;
        self.entries.drain(..).collect()
    }
}

impl Default for DiagnosticRetention {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_DIAGNOSTICS, DEFAULT_MAX_DIAGNOSTIC_BYTES).unwrap_or_else(|_| Self {
            maximum_entries: DEFAULT_MAX_DIAGNOSTICS,
            maximum_bytes: DEFAULT_MAX_DIAGNOSTIC_BYTES,
            entries: VecDeque::new(),
            bytes: 0,
        })
    }
}

/// Synchronous, bounded resource coordinator for capability probes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeCoordinator {
    limits: ProbeLimits,
    startup: StartupBudget,
    diagnostics: DiagnosticRetention,
    active: Vec<ActiveProbe>,
    next_token: u64,
    last_at_ms: u64,
    closed: bool,
}

impl ProbeCoordinator {
    /// Construct a coordinator from validated limits.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] when any limit is
    /// invalid.
    pub fn new(limits: ProbeLimits) -> Result<Self, ProbeLimitError> {
        limits.validate()?;
        Ok(Self {
            startup: StartupBudget::from_limits(limits)?,
            diagnostics: DiagnosticRetention::from_limits(limits)?,
            limits,
            active: Vec::new(),
            next_token: 1,
            last_at_ms: 0,
            closed: false,
        })
    }

    /// Return the policy used by this coordinator.
    #[must_use]
    pub const fn limits(&self) -> ProbeLimits {
        self.limits
    }

    /// Return startup accounting without exposing mutable coordinator state.
    #[must_use]
    pub const fn startup(&self) -> StartupBudget {
        self.startup
    }

    /// Return the number of active probes.
    #[must_use]
    pub fn outstanding(&self) -> usize {
        self.active.len()
    }

    /// Return whether no probe is active.
    #[must_use]
    pub fn is_idle(&self) -> bool {
        self.active.is_empty()
    }

    /// Return whether no further work can be admitted.
    #[must_use]
    pub const fn is_closed(&self) -> bool {
        self.closed
    }

    /// Admit one probe after checking every scalar and startup bound.
    ///
    /// # Errors
    ///
    /// Returns an error when the request is invalid, no outstanding slot is
    /// available, time overflows, or startup accounting is exhausted.
    pub fn admit(
        &mut self,
        request: ProbeRequest,
        at_ms: u64,
    ) -> Result<ProbeToken, ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.limits.validate_request(request)?;
        if self.active.len() >= self.limits.max_outstanding_probes {
            return Err(ProbeLimitError::Outstanding);
        }
        self.observe_time(at_ms)?;
        let deadline_ms =
            at_ms.checked_add(request.deadline_ms).ok_or(ProbeLimitError::TimeOverflow)?;
        self.startup.admit_attempt(at_ms, request.deadline_ms)?;
        let token = ProbeToken(self.next_token);
        self.next_token = self.next_token.checked_add(1).ok_or(ProbeLimitError::TimeOverflow)?;
        self.active.push(ActiveProbe {
            token,
            timeout_ms: request.deadline_ms,
            deadline_ms,
            max_retries: request.max_retries,
            retries: 0,
        });
        Ok(token)
    }

    /// Validate and account for one reply before the caller parses or copies it.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closed, the token is stale,
    /// the reply is oversized, the deadline passed, or startup bytes are full.
    pub fn admit_reply(
        &mut self,
        token: ProbeToken,
        reply_bytes: usize,
        reply_fields: usize,
        at_ms: u64,
    ) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.limits.validate_reply(reply_bytes, reply_fields)?;
        self.observe_time(at_ms)?;
        let Some(active) = self.active.iter().find(|active| active.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        if at_ms > active.deadline_ms {
            return Err(ProbeLimitError::DeadlineExpired);
        }
        self.startup.record_reply(reply_bytes)
    }

    /// Validate an image query before retaining or encoding its payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closed or the payload exceeds
    /// the image-query bound.
    pub fn admit_image_query(&self, payload: &[u8]) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.limits.validate_image_query(payload)
    }

    /// Retain a bounded diagnostic; rejected diagnostics are never copied.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closed or retention is full.
    pub fn retain_diagnostic(&mut self, diagnostic: &[u8]) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.limits.validate_diagnostic(diagnostic)?;
        self.diagnostics.retain(diagnostic)
    }

    /// Retry an active probe once, consuming one finite retry allowance.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closed, the token is stale,
    /// time overflows, retries are exhausted, or startup accounting is full.
    pub fn retry(&mut self, token: ProbeToken, at_ms: u64) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.observe_time(at_ms)?;
        let Some(index) = self.active.iter().position(|active| active.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        let active = self.active[index];
        if active.retries >= active.max_retries {
            return Err(ProbeLimitError::RetryExhausted);
        }
        let deadline_ms =
            at_ms.checked_add(active.timeout_ms).ok_or(ProbeLimitError::TimeOverflow)?;
        self.startup.admit_attempt(at_ms, active.timeout_ms)?;
        self.active[index].deadline_ms = deadline_ms;
        self.active[index].retries += 1;
        Ok(())
    }

    /// Complete an active probe and release its outstanding slot.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::UnknownProbe`] for a stale or already
    /// completed token.
    pub fn complete(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        self.remove(token)
    }

    /// Cancel an active probe and release its outstanding slot.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::UnknownProbe`] for a stale or already
    /// cancelled token.
    pub fn cancel(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        self.remove(token)
    }

    /// Expire every probe whose deadline has passed and return its tokens.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Closed`] when the coordinator is closed or
    /// [`ProbeLimitError::InvalidTimestamp`] when time moves backwards.
    pub fn expire(&mut self, at_ms: u64) -> Result<Vec<ProbeToken>, ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.observe_time(at_ms)?;
        let mut expired = Vec::new();
        let mut retained = Vec::with_capacity(self.active.len());
        for active in self.active.drain(..) {
            if active.deadline_ms < at_ms {
                expired.push(active.token);
            } else {
                retained.push(active);
            }
        }
        self.active = retained;
        Ok(expired)
    }

    /// Close the coordinator and cancel all active probes.
    pub fn close(&mut self) -> usize {
        self.closed = true;
        self.startup.close();
        self.diagnostics.entries.clear();
        self.diagnostics.bytes = 0;
        self.active.drain(..).count()
    }

    /// Drain retained diagnostics after a caller has persisted or displayed them.
    pub fn drain_diagnostics(&mut self) -> Vec<Vec<u8>> {
        self.diagnostics.drain()
    }

    /// Return diagnostic retention state without exposing its buffers.
    #[must_use]
    pub fn diagnostic_count(&self) -> usize {
        self.diagnostics.len()
    }

    /// Return retained diagnostic bytes.
    #[must_use]
    pub const fn diagnostic_bytes(&self) -> usize {
        self.diagnostics.bytes()
    }

    fn observe_time(&mut self, at_ms: u64) -> Result<(), ProbeLimitError> {
        if at_ms < self.last_at_ms {
            return Err(ProbeLimitError::InvalidTimestamp);
        }
        self.last_at_ms = at_ms;
        Ok(())
    }

    fn remove(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        let Some(index) = self.active.iter().position(|active| active.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        self.active.swap_remove(index);
        Ok(())
    }
}

impl Default for ProbeCoordinator {
    fn default() -> Self {
        Self::new(ProbeLimits::DEFAULT).unwrap_or_else(|_| Self {
            limits: ProbeLimits::DEFAULT,
            startup: StartupBudget::default(),
            diagnostics: DiagnosticRetention::default(),
            active: Vec::new(),
            next_token: 1,
            last_at_ms: 0,
            closed: false,
        })
    }
}

fn validate_bounded(
    kind: ProbeLimitKind,
    value: usize,
    maximum: usize,
) -> Result<(), ProbeLimitError> {
    if value > maximum {
        return Err(ProbeLimitError::InvalidConfiguration {
            kind,
            value: as_u64(value),
            maximum: as_u64(maximum),
        });
    }
    Ok(())
}

fn validate_nonzero_bounded_u64(
    kind: ProbeLimitKind,
    value: u64,
    maximum: u64,
) -> Result<(), ProbeLimitError> {
    if value == 0 || value > maximum {
        return Err(ProbeLimitError::InvalidConfiguration { kind, value, maximum });
    }
    Ok(())
}

fn validate_nonzero_bounded_usize(
    kind: ProbeLimitKind,
    value: usize,
    maximum: usize,
) -> Result<(), ProbeLimitError> {
    if value == 0 || value > maximum {
        return Err(ProbeLimitError::InvalidConfiguration {
            kind,
            value: as_u64(value),
            maximum: as_u64(maximum),
        });
    }
    Ok(())
}

fn check(kind: ProbeLimitKind, actual: usize, maximum: usize) -> Result<(), ProbeLimitError> {
    if actual > maximum {
        return Err(ProbeLimitError::Exceeded {
            kind,
            actual: as_u64(actual),
            maximum: as_u64(maximum),
        });
    }
    Ok(())
}

fn check_u64(kind: ProbeLimitKind, actual: u64, maximum: u64) -> Result<(), ProbeLimitError> {
    if actual > maximum {
        return Err(ProbeLimitError::Exceeded { kind, actual, maximum });
    }
    Ok(())
}

fn as_u64(value: usize) -> u64 {
    u64::try_from(value).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::{
        DEFAULT_MAX_DIAGNOSTIC_BYTES, ProbeCoordinator, ProbeLimitError, ProbeLimitKind,
        ProbeLimits, ProbeRequest,
    };

    fn request() -> ProbeRequest {
        ProbeRequest { query_bytes: 4, deadline_ms: 10, max_retries: 1, image_query_bytes: 0 }
    }

    #[test]
    fn limits_reject_zero_and_hostile_configuration() {
        let invalid = ProbeLimits { max_reply_bytes: 0, ..ProbeLimits::DEFAULT };
        assert!(matches!(
            invalid.validate(),
            Err(ProbeLimitError::InvalidConfiguration { kind: ProbeLimitKind::ReplyBytes, .. })
        ));
        let hostile = ProbeLimits { max_reply_bytes: usize::MAX, ..ProbeLimits::DEFAULT };
        assert!(hostile.validate().is_err());
        let invalid_request = ProbeRequest { deadline_ms: 0, ..request() };
        assert!(ProbeLimits::DEFAULT.validate_request(invalid_request).is_err());
    }

    #[test]
    fn untrusted_sizes_are_rejected_before_reply_or_image_admission() {
        let mut coordinator = ProbeCoordinator::default();
        let token = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("admit"));
        assert!(matches!(
            coordinator.admit_reply(token, usize::MAX, 0, 1),
            Err(ProbeLimitError::Exceeded { kind: ProbeLimitKind::ReplyBytes, .. })
        ));
        assert!(
            coordinator
                .admit_image_query(&vec![0; ProbeLimits::DEFAULT.max_image_query_bytes + 1])
                .is_err()
        );
        assert_eq!(coordinator.startup().reply_bytes(), 0);
    }

    #[test]
    fn outstanding_slots_cancel_and_close_without_growth() {
        let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
        let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
        let first = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("first"));
        let second = coordinator.admit(request(), 1).unwrap_or_else(|_| panic!("second"));
        assert!(matches!(coordinator.admit(request(), 2), Err(ProbeLimitError::Outstanding)));
        assert_eq!(coordinator.cancel(first), Ok(()));
        let third = coordinator.admit(request(), 3).unwrap_or_else(|_| panic!("third"));
        assert_eq!(coordinator.complete(second), Ok(()));
        assert_eq!(coordinator.retain_diagnostic(b"closed"), Ok(()));
        assert_eq!(coordinator.close(), 1);
        assert!(coordinator.is_closed());
        assert_eq!(coordinator.diagnostic_count(), 0);
        assert!(matches!(coordinator.complete(third), Err(ProbeLimitError::UnknownProbe)));
        assert!(matches!(coordinator.admit(request(), 4), Err(ProbeLimitError::Closed)));
    }

    #[test]
    fn deadlines_retries_and_startup_attempts_are_finite() {
        let limits = ProbeLimits { max_startup_probes: 2, max_retries: 1, ..ProbeLimits::DEFAULT };
        let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
        let token = coordinator.admit(request(), 10).unwrap_or_else(|_| panic!("admit"));
        assert_eq!(coordinator.retry(token, 12), Ok(()));
        assert_eq!(coordinator.retry(token, 13), Err(ProbeLimitError::RetryExhausted));
        assert_eq!(coordinator.expire(23).unwrap_or_default(), vec![token]);
        assert_eq!(coordinator.startup().probes(), 2);
        assert!(matches!(coordinator.admit(request(), 24), Err(ProbeLimitError::StartupExhausted)));
    }

    #[test]
    fn diagnostics_are_bounded_and_replenish_after_drain() {
        let limits =
            ProbeLimits { max_diagnostics: 2, max_diagnostic_bytes: 4, ..ProbeLimits::DEFAULT };
        let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
        assert_eq!(coordinator.retain_diagnostic(b"123"), Ok(()));
        assert!(coordinator.retain_diagnostic(b"12345").is_err());
        assert_eq!(coordinator.retain_diagnostic(b"4"), Ok(()));
        assert!(coordinator.retain_diagnostic(b"x").is_err());
        assert_eq!(coordinator.diagnostic_count(), 2);
        assert_eq!(coordinator.diagnostic_bytes(), 4);
        assert_eq!(coordinator.drain_diagnostics(), vec![b"123".to_vec(), b"4".to_vec()]);
        assert_eq!(coordinator.retain_diagnostic(b"new"), Ok(()));
        assert_eq!(coordinator.diagnostic_count(), 1);
    }

    #[test]
    fn repeated_malformed_replies_never_consume_startup_or_diagnostic_budget() {
        let mut coordinator = ProbeCoordinator::default();
        let token = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("admit"));
        for _ in 0..128 {
            assert!(coordinator.admit_reply(token, usize::MAX, usize::MAX, 1).is_err());
            assert!(
                coordinator.retain_diagnostic(&vec![0; DEFAULT_MAX_DIAGNOSTIC_BYTES + 1]).is_err()
            );
        }
        assert_eq!(coordinator.startup().reply_bytes(), 0);
        assert_eq!(coordinator.diagnostic_count(), 0);
        assert!(coordinator.outstanding() <= ProbeLimits::DEFAULT.max_outstanding_probes);
    }

    #[test]
    fn bounded_random_sizes_preserve_all_residency_invariants() {
        let mut coordinator = ProbeCoordinator::default();
        let token = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("admit"));
        let mut state = 0xfeed_u64;
        for _ in 0..256 {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            let bytes = usize::try_from(state).unwrap_or(usize::MAX);
            let _ = coordinator.admit_reply(token, bytes, bytes, 1);
            assert!(
                coordinator.startup().reply_bytes() <= ProbeLimits::DEFAULT.max_startup_reply_bytes
            );
            assert!(coordinator.diagnostic_bytes() <= ProbeLimits::DEFAULT.max_diagnostic_bytes);
            assert!(coordinator.outstanding() <= ProbeLimits::DEFAULT.max_outstanding_probes);
        }
    }
}
