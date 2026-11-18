//! Synchronous, bounded admission of capability probes.

use std::sync::atomic::{AtomicU64, Ordering};

use super::{
    accounting::{DiagnosticRetention, StartupBudget},
    model::{ProbeLimitError, ProbeLimitKind, ProbeLimits, ProbeMode, ProbeRequest, ProbeToken},
    validation::{as_u64, check},
};

static NEXT_COORDINATOR_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ActiveProbe {
    token: ProbeToken,
    max_query_bytes: usize,
    max_image_query_bytes: usize,
    timeout_ms: u64,
    deadline_ms: u64,
    max_retries: usize,
    retries: usize,
    reply_bytes: usize,
    reply_fields: usize,
}

/// Synchronous, bounded resource coordinator for capability probes.
#[derive(Debug, Eq, PartialEq)]
pub struct ProbeCoordinator {
    owner: u64,
    limits: ProbeLimits,
    startup: StartupBudget,
    diagnostics: DiagnosticRetention,
    active: Vec<ActiveProbe>,
    next_token: u64,
    last_at_ms: u64,
    mode: ProbeMode,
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
            owner: NEXT_COORDINATOR_ID.fetch_add(1, Ordering::Relaxed),
            startup: StartupBudget::from_limits(limits)?,
            diagnostics: DiagnosticRetention::from_limits(limits)?,
            limits,
            active: Vec::new(),
            next_token: 1,
            last_at_ms: 0,
            mode: ProbeMode::Cell,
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

    /// Return the conservative or enhanced output mode selected by the
    /// coordinator.
    #[must_use]
    pub const fn mode(&self) -> ProbeMode {
        self.mode
    }

    /// Permit optional output after the caller has validated capability
    /// evidence. Any later admission failure returns to cell mode.
    pub fn mark_enhanced(&mut self) {
        if !self.closed {
            self.mode = ProbeMode::Enhanced;
        }
    }

    /// Force conservative cell output after a malformed, stale, or failed
    /// probe operation.
    pub fn use_cell_mode(&mut self) {
        self.mode = ProbeMode::Cell;
    }

    /// Open a fresh startup window for a new route or resize generation.
    ///
    /// The startup budget bounds one generation's probe burst, not the session
    /// lifetime: a geometry change must be able to re-probe. A closed
    /// coordinator stays closed.
    pub fn restart_startup_window(&mut self) {
        if self.closed {
            return;
        }
        if let Ok(startup) = StartupBudget::from_limits(self.limits) {
            self.startup = startup;
        }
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
        let result = self.admit_checked(request, at_ms);
        self.fail_to_cell(result)
    }

    fn admit_checked(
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
        if at_ms < self.last_at_ms {
            return Err(ProbeLimitError::InvalidTimestamp);
        }
        let deadline_ms =
            at_ms.checked_add(request.deadline_ms).ok_or(ProbeLimitError::TimeOverflow)?;
        let next_token = self.next_token.checked_add(1).ok_or(ProbeLimitError::TimeOverflow)?;
        self.startup.admit_attempt(at_ms, request.deadline_ms)?;
        let token = ProbeToken { owner: self.owner, sequence: self.next_token };
        self.next_token = next_token;
        self.active.push(ActiveProbe {
            token,
            max_query_bytes: request.query_bytes,
            max_image_query_bytes: request.image_query_bytes,
            timeout_ms: request.deadline_ms,
            deadline_ms,
            max_retries: request.max_retries,
            retries: 0,
            reply_bytes: 0,
            reply_fields: 0,
        });
        self.last_at_ms = at_ms;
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
        let result = self.admit_reply_checked(token, reply_bytes, reply_fields, at_ms);
        self.fail_to_cell(result)
    }

    fn admit_reply_checked(
        &mut self,
        token: ProbeToken,
        reply_bytes: usize,
        reply_fields: usize,
        at_ms: u64,
    ) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        let Some(index) = self.active.iter().position(|active| active.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        self.limits.validate_reply(reply_bytes, reply_fields)?;
        if at_ms < self.last_at_ms {
            return Err(ProbeLimitError::InvalidTimestamp);
        }
        let active = self.active[index];
        if at_ms > active.deadline_ms {
            return Err(ProbeLimitError::DeadlineExpired);
        }
        let total_bytes =
            active.reply_bytes.checked_add(reply_bytes).ok_or(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::ReplyBytes,
                actual: u64::MAX,
                maximum: as_u64(self.limits.max_reply_bytes),
            })?;
        let total_fields =
            active.reply_fields.checked_add(reply_fields).ok_or(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::ReplyFields,
                actual: u64::MAX,
                maximum: as_u64(self.limits.max_reply_fields),
            })?;
        check(ProbeLimitKind::ReplyBytes, total_bytes, self.limits.max_reply_bytes)?;
        check(ProbeLimitKind::ReplyFields, total_fields, self.limits.max_reply_fields)?;
        self.startup.record_reply(reply_bytes)?;
        self.active[index].reply_bytes = total_bytes;
        self.active[index].reply_fields = total_fields;
        self.last_at_ms = at_ms;
        Ok(())
    }

    /// Admit one parsed reply field before the parser appends it to a reply.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is stale, the field exceeds a reply
    /// or startup bound, the deadline passed, or time moved backwards.
    pub fn admit_reply_field(
        &mut self,
        token: ProbeToken,
        field_bytes: usize,
        at_ms: u64,
    ) -> Result<(), ProbeLimitError> {
        self.admit_reply(token, field_bytes, 1, at_ms)
    }

    /// Validate a query for an active probe before encoding its payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is stale, the coordinator is closed, or
    /// the payload exceeds the query bound.
    pub fn admit_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), ProbeLimitError> {
        let result = self.admit_query_checked(token, payload);
        self.fail_to_cell(result)
    }

    fn admit_query_checked(
        &self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.ensure_token(token)?;
        self.limits.validate_query(payload)?;
        let active = self.active.iter().find(|active| active.token == token);
        let maximum = active.map_or(0, |active| active.max_query_bytes);
        check(ProbeLimitKind::QueryBytes, payload.len(), maximum)
    }

    /// Validate an image query for an active probe before retaining or
    /// encoding its payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is stale, the coordinator is closed, or
    /// the payload exceeds the image-query bound.
    pub fn admit_image_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), ProbeLimitError> {
        let result = self.admit_image_query_checked(token, payload);
        self.fail_to_cell(result)
    }

    fn admit_image_query_checked(
        &self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.ensure_token(token)?;
        self.limits.validate_image_query(payload)?;
        let active = self.active.iter().find(|active| active.token == token);
        let maximum = active.map_or(0, |active| active.max_image_query_bytes);
        check(ProbeLimitKind::ImageQueryBytes, payload.len(), maximum)
    }

    /// Retain a bounded diagnostic; rejected diagnostics are never copied.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closed or retention is full.
    pub fn retain_diagnostic(&mut self, diagnostic: &[u8]) -> Result<(), ProbeLimitError> {
        let result = self.retain_diagnostic_checked(diagnostic);
        self.fail_to_cell(result)
    }

    fn retain_diagnostic_checked(&mut self, diagnostic: &[u8]) -> Result<(), ProbeLimitError> {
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
        let result = self.retry_checked(token, at_ms);
        self.fail_to_cell(result)
    }

    fn retry_checked(&mut self, token: ProbeToken, at_ms: u64) -> Result<(), ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.limits.validate()?;
        let Some(index) = self.active.iter().position(|active| active.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        let active = self.active[index];
        if active.retries >= active.max_retries {
            return Err(ProbeLimitError::RetryExhausted);
        }
        if at_ms < self.last_at_ms {
            return Err(ProbeLimitError::InvalidTimestamp);
        }
        let deadline_ms =
            at_ms.checked_add(active.timeout_ms).ok_or(ProbeLimitError::TimeOverflow)?;
        self.startup.admit_attempt(at_ms, active.timeout_ms)?;
        self.active[index].deadline_ms = deadline_ms;
        self.active[index].retries += 1;
        self.last_at_ms = at_ms;
        Ok(())
    }

    /// Complete an active probe and release its outstanding slot.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::UnknownProbe`] for a stale or already
    /// completed token.
    pub fn complete(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        let result = self.remove(token);
        self.fail_to_cell(result)
    }

    /// Cancel an active probe and release its outstanding slot.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::UnknownProbe`] for a stale or already
    /// cancelled token.
    pub fn cancel(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        let result = self.remove(token);
        self.fail_to_cell(result)
    }

    /// Expire every probe whose deadline has passed and return its tokens.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Closed`] when the coordinator is closed or
    /// [`ProbeLimitError::InvalidTimestamp`] when time moves backwards.
    pub fn expire(&mut self, at_ms: u64) -> Result<Vec<ProbeToken>, ProbeLimitError> {
        let result = self.expire_checked(at_ms);
        if result.as_ref().is_ok_and(|expired| !expired.is_empty()) {
            self.use_cell_mode();
        }
        self.fail_to_cell(result)
    }

    fn expire_checked(&mut self, at_ms: u64) -> Result<Vec<ProbeToken>, ProbeLimitError> {
        if self.closed {
            return Err(ProbeLimitError::Closed);
        }
        self.check_time(at_ms)?;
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
        self.last_at_ms = at_ms;
        Ok(expired)
    }

    /// Close the coordinator and cancel all active probes.
    pub fn close(&mut self) -> usize {
        self.closed = true;
        self.startup.close();
        self.mode = ProbeMode::Cell;
        self.diagnostics.clear();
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

    fn check_time(&self, at_ms: u64) -> Result<(), ProbeLimitError> {
        if at_ms < self.last_at_ms {
            return Err(ProbeLimitError::InvalidTimestamp);
        }
        Ok(())
    }

    fn ensure_token(&self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        if token.owner == self.owner && self.active.iter().any(|active| active.token == token) {
            Ok(())
        } else {
            Err(ProbeLimitError::UnknownProbe)
        }
    }

    fn fail_to_cell<T>(
        &mut self,
        result: Result<T, ProbeLimitError>,
    ) -> Result<T, ProbeLimitError> {
        if result.is_err() {
            self.use_cell_mode();
        }
        result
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
            owner: NEXT_COORDINATOR_ID.fetch_add(1, Ordering::Relaxed),
            startup: StartupBudget::default(),
            diagnostics: DiagnosticRetention::default(),
            active: Vec::new(),
            next_token: 1,
            last_at_ms: 0,
            mode: ProbeMode::Cell,
            closed: false,
        })
    }
}
