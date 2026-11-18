//! Global startup accounting and diagnostic retention shared by probe attempts.

use std::collections::VecDeque;

use super::{
    model::{
        DEFAULT_MAX_DIAGNOSTIC_BYTES, DEFAULT_MAX_DIAGNOSTICS, DEFAULT_MAX_STARTUP_BUDGET_MS,
        DEFAULT_MAX_STARTUP_PROBES, DEFAULT_MAX_STARTUP_REPLY_BYTES, HARD_MAX_DIAGNOSTIC_BYTES,
        HARD_MAX_DIAGNOSTICS, HARD_MAX_STARTUP_BUDGET_MS, HARD_MAX_STARTUP_PROBES,
        HARD_MAX_STARTUP_REPLY_BYTES, ProbeLimitError, ProbeLimitKind, ProbeLimits,
    },
    validation::{as_u64, check, validate_nonzero_bounded_u64, validate_nonzero_bounded_usize},
};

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

    pub(super) fn clear(&mut self) {
        self.entries.clear();
        self.bytes = 0;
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
