//! Global startup accounting shared by probe attempts.

use super::{
    model::{
        DEFAULT_MAX_STARTUP_BUDGET_MS, DEFAULT_MAX_STARTUP_PROBES, DEFAULT_MAX_STARTUP_REPLY_BYTES,
        HARD_MAX_STARTUP_BUDGET_MS, HARD_MAX_STARTUP_PROBES, HARD_MAX_STARTUP_REPLY_BYTES,
        ProbeLimitError, ProbeLimitKind, ProbeLimits,
    },
    validation::{as_u64, validate_nonzero_bounded_u64, validate_nonzero_bounded_usize},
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

    /// Close the budget permanently.
    pub fn close(&mut self) {
        self.closed = true;
    }

    fn ensure_open(&self) -> Result<(), ProbeLimitError> {
        if self.closed { Err(ProbeLimitError::Closed) } else { Ok(()) }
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
            closed: false,
        })
    }
}
