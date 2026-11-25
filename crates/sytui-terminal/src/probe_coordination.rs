//! Pollable coordination for independent terminal capability probes.
//!
//! Probe admission and resource accounting remain owned by [`ProbeCoordinator`].
//! This module only adds the small amount of correlation and lifecycle state
//! needed to consume replies from a non-blocking input queue.

use core::fmt;
use std::collections::VecDeque;

use crate::{
    InputEvent, InputReplyKind, ProbeCoordinator, ProbeLimitError, ProbeLimits, ProbeMode,
    ProbeRequest, ProbeToken, TerminalInputEvent, TerminalSize,
};

mod types;
pub use types::{ProbeCoordinationError, ProbeEvent, ProbeMatcher, ProbeSpec, ProbeStart};

const MAX_GENERATION_BYTES: usize = 64;
const MAX_PROBE_NAME_BYTES: usize = 128;
const MAX_MATCHER_BYTES: usize = 128;
const DEFAULT_HISTORY: usize = 64;

/// A session and transport generation used to fence stale replies.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeGeneration {
    session: u64,
    route: String,
}

impl ProbeGeneration {
    /// Construct a bounded generation identity.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::InvalidGeneration`] when `route` is
    /// empty or exceeds the parser's route bound.
    pub fn new(session: u64, route: impl Into<String>) -> Result<Self, ProbeCoordinationError> {
        let route = route.into();
        if route.is_empty() || route.len() > MAX_GENERATION_BYTES {
            return Err(ProbeCoordinationError::InvalidGeneration);
        }
        Ok(Self { session, route })
    }

    /// Return the session generation number.
    #[must_use]
    pub const fn session(&self) -> u64 {
        self.session
    }

    /// Return the route generation attached to parser records.
    #[must_use]
    pub fn route(&self) -> &str {
        &self.route
    }

    /// Advance this generation for a parser resize record.
    ///
    /// Parser resize records carry the session and route stamp from before
    /// the parser advances its session generation. A record is admissible only
    /// when that complete stamp still names this generation; otherwise it is
    /// stale or belongs to another route and cannot rotate probe state.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::InvalidGeneration`] when the record
    /// does not carry this generation or the next session value overflows.
    pub fn next_after_resize(
        &self,
        session_generation: u64,
        route_generation: &str,
    ) -> Result<Self, ProbeCoordinationError> {
        if session_generation != self.session || route_generation != self.route {
            return Err(ProbeCoordinationError::InvalidGeneration);
        }
        let session =
            self.session.checked_add(1).ok_or(ProbeCoordinationError::InvalidGeneration)?;
        Self::new(session, self.route.clone())
    }

    /// Advance this generation for a direct resize admission.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::InvalidGeneration`] when the next
    /// session value cannot be represented.
    pub fn next_resize(&self) -> Result<Self, ProbeCoordinationError> {
        let session =
            self.session.checked_add(1).ok_or(ProbeCoordinationError::InvalidGeneration)?;
        Self::new(session, self.route.clone())
    }
}

impl Default for ProbeGeneration {
    fn default() -> Self {
        Self { session: 0, route: String::from("0") }
    }
}

#[derive(Clone, Debug)]
struct ActiveProbe {
    token: ProbeToken,
    name: String,
    matcher: Option<ProbeMatcher>,
    generation: ProbeGeneration,
    query: Vec<u8>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RetiredKind {
    Completed,
    TimedOut,
    Cancelled,
    Closed,
}

#[derive(Clone, Debug)]
struct RetiredProbe {
    token: ProbeToken,
    matcher: Option<ProbeMatcher>,
    generation: ProbeGeneration,
    kind: RetiredKind,
}

/// Synchronous, bounded, pollable coordination over terminal probe replies.
#[derive(Debug)]
pub struct AsyncProbeCoordinator {
    bounded: ProbeCoordinator,
    generation: ProbeGeneration,
    active: Vec<ActiveProbe>,
    retired: VecDeque<RetiredProbe>,
    history_limit: usize,
    last_at_ms: u64,
}

impl AsyncProbeCoordinator {
    /// Construct a coordinator for the initial terminal generation.
    ///
    /// # Errors
    ///
    /// Returns the bounded policy error when `limits` is invalid.
    pub fn new(limits: ProbeLimits) -> Result<Self, ProbeCoordinationError> {
        Ok(Self {
            bounded: ProbeCoordinator::new(limits).map_err(ProbeCoordinationError::from)?,
            generation: ProbeGeneration::default(),
            active: Vec::new(),
            retired: VecDeque::new(),
            history_limit: limits.max_outstanding_probes.saturating_mul(4).max(DEFAULT_HISTORY),
            last_at_ms: 0,
        })
    }

    /// Return the bounded coordinator policy.
    #[must_use]
    pub const fn limits(&self) -> ProbeLimits {
        self.bounded.limits()
    }

    /// Return the generation of the route the coordinator serves.
    #[must_use]
    pub fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the conservative or enhanced output mode.
    #[must_use]
    pub const fn mode(&self) -> ProbeMode {
        self.bounded.mode()
    }

    /// Return the current active-probe count.
    #[must_use]
    pub fn outstanding(&self) -> usize {
        self.bounded.outstanding()
    }

    /// Return whether no probe is active.
    #[must_use]
    pub fn is_idle(&self) -> bool {
        self.bounded.is_idle()
    }

    pub(crate) const fn last_at_ms(&self) -> u64 {
        self.last_at_ms
    }

    /// Return whether no new work can be admitted.
    #[must_use]
    pub const fn is_closed(&self) -> bool {
        self.bounded.is_closed()
    }

    /// Mark validated evidence eligible for optional output.
    pub fn mark_enhanced(&mut self) {
        self.bounded.mark_enhanced();
    }

    /// Force conservative output after a failed or stale probe operation.
    pub fn use_cell_mode(&mut self) {
        self.bounded.use_cell_mode();
    }

    /// Admit one query without waiting for any reply.
    ///
    /// The returned query is bounded and can be queued alongside the first
    /// cell frame. A reply is consumed later through [`Self::receive`].
    ///
    /// # Errors
    ///
    /// Returns an error when the timestamp, query, probe limits, or matcher
    /// admission is invalid.
    pub fn start(
        &mut self,
        spec: ProbeSpec,
        query: &[u8],
        at_ms: u64,
    ) -> Result<ProbeStart, ProbeCoordinationError> {
        self.ensure_time(at_ms)?;
        if self.is_closed() {
            return Err(ProbeCoordinationError::Closed);
        }
        if self.active.iter().any(|probe| {
            probe.matcher.as_ref().is_some_and(|matcher| matcher.overlaps(&spec.matcher))
        }) || self.retired.iter().any(|probe| {
            probe.generation == self.generation
                && probe.matcher.as_ref().is_some_and(|matcher| matcher.overlaps(&spec.matcher))
        }) {
            return Err(ProbeCoordinationError::DuplicateMatcher);
        }
        self.limits().validate_query(query).map_err(ProbeCoordinationError::from)?;
        let token =
            self.bounded.admit(spec.request, at_ms).map_err(ProbeCoordinationError::from)?;
        if let Err(error) = self.bounded.admit_query(token, query) {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.bounded.cancel(token);
            return Err(ProbeCoordinationError::from(error));
        }
        let query = query.to_vec();
        let start = ProbeStart {
            token,
            name: spec.name.clone(),
            generation: self.generation.clone(),
            query: query.clone(),
        };
        self.active.push(ActiveProbe {
            token,
            name: spec.name,
            matcher: Some(spec.matcher),
            generation: self.generation.clone(),
            query,
        });
        Ok(start)
    }

    /// Return a retry query after consuming one bounded retry allowance.
    ///
    /// # Errors
    ///
    /// Returns an error when the token is stale, the timestamp is invalid, or
    /// the bounded retry/startup policy is exhausted.
    pub fn retry(
        &mut self,
        token: ProbeToken,
        at_ms: u64,
    ) -> Result<ProbeStart, ProbeCoordinationError> {
        self.ensure_time(at_ms)?;
        if !self.active.iter().any(|probe| probe.token == token) {
            return Err(ProbeCoordinationError::UnknownProbe);
        }
        self.bounded.retry(token, at_ms).map_err(ProbeCoordinationError::from)?;
        let Some(probe) = self.active.iter().find(|probe| probe.token == token) else {
            return Err(ProbeCoordinationError::UnknownProbe);
        };
        Ok(ProbeStart {
            token,
            name: probe.name.clone(),
            generation: probe.generation.clone(),
            query: probe.query.clone(),
        })
    }

    /// Poll deadlines and return timeout events. This method never sleeps.
    ///
    /// # Errors
    ///
    /// Returns an error when the timestamp moves backwards or bounded probe
    /// state is closed.
    pub fn poll(&mut self, at_ms: u64) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        self.ensure_time(at_ms)?;
        let expired = self.bounded.expire(at_ms).map_err(ProbeCoordinationError::from)?;
        let mut events = Vec::with_capacity(expired.len());
        for token in expired {
            if let Some(probe) = self.remove_active(token) {
                self.retire(&probe, RetiredKind::TimedOut);
                events.push(ProbeEvent::TimedOut {
                    token,
                    name: probe.name,
                    generation: probe.generation,
                });
            }
        }
        Ok(events)
    }

    /// Consume one queued terminal event and correlate replies without parsing
    /// or allocating another copy of the raw input. A current resize record
    /// rotates the generation and retires probes from the prior viewport;
    /// stale resize records are rejected.
    ///
    /// # Errors
    ///
    /// Returns an error when the timestamp or bounded probe state is invalid.
    pub fn receive(
        &mut self,
        record: TerminalInputEvent,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let received_generation =
            ProbeGeneration::new(record.session_generation, record.route_generation.clone())?;
        let mut events = self.poll(at_ms)?;
        if matches!(&record.event, InputEvent::Resize(_)) {
            events.extend(self.resize_record(&record, at_ms)?);
            return Ok(events);
        }
        let InputEvent::Reply { kind, command, payload } = record.event else {
            return Ok(events);
        };
        let matches = |probe: &ActiveProbe| {
            probe.matcher.as_ref().is_some_and(|matcher| matcher.matches(kind, &command, &payload))
        };
        let active = self
            .active
            .iter()
            .position(|probe| probe.generation == received_generation && matches(probe));
        let retired = self.retired.iter().rev().find(|probe| {
            probe.generation == received_generation
                && probe
                    .matcher
                    .as_ref()
                    .is_some_and(|matcher| matcher.matches(kind, &command, &payload))
        });
        let Some(index) = active else {
            if let Some(probe) = retired {
                let event = match probe.kind {
                    RetiredKind::Completed => ProbeEvent::Duplicate {
                        token: probe.token,
                        generation: received_generation,
                    },
                    RetiredKind::TimedOut | RetiredKind::Cancelled | RetiredKind::Closed => {
                        ProbeEvent::Late {
                            token: probe.token,
                            generation: received_generation,
                            payload,
                        }
                    }
                };
                events.push(event);
                return Ok(events);
            }
            if let Some(probe) = self.active.iter().find(|probe| matches(probe)) {
                events.push(ProbeEvent::StaleGeneration {
                    token: probe.token,
                    expected: probe.generation.clone(),
                    received: received_generation,
                });
            } else if let Some(probe) = self.retired.iter().rev().find(|probe| {
                probe
                    .matcher
                    .as_ref()
                    .is_some_and(|matcher| matcher.matches(kind, &command, &payload))
            }) {
                events.push(ProbeEvent::Late {
                    token: probe.token,
                    generation: received_generation,
                    payload,
                });
            }
            return Ok(events);
        };
        let token = self.active[index].token;
        if let Err(error) = self.bounded.admit_reply(token, payload.len(), 1, at_ms) {
            self.bounded.cancel(token).map_err(ProbeCoordinationError::from)?;
            let Some(probe) = self.remove_active(token) else {
                return Err(ProbeCoordinationError::UnknownProbe);
            };
            self.retire(&probe, RetiredKind::Cancelled);
            events.push(ProbeEvent::Rejected { token, error });
            return Ok(events);
        }
        self.bounded.complete(token).map_err(ProbeCoordinationError::from)?;
        let Some(probe) = self.remove_active(token) else {
            return Err(ProbeCoordinationError::UnknownProbe);
        };
        self.retire(&probe, RetiredKind::Completed);
        events.push(ProbeEvent::Completed {
            token,
            name: probe.name,
            generation: probe.generation,
            payload,
        });
        Ok(events)
    }

    /// Complete one probe from an input observation rather than a reply.
    ///
    /// Input capability probes are enabled temporarily and settle when the
    /// parser accepts the corresponding focus, paste, or mouse record. The
    /// observation itself is delivered to the passive adapter separately, so
    /// the completion carries an empty payload and cannot retain user text.
    ///
    /// # Errors
    ///
    /// Returns an error when the timestamp is invalid or `token` is not an
    /// active probe.
    pub fn complete_observation(
        &mut self,
        token: ProbeToken,
        at_ms: u64,
    ) -> Result<ProbeEvent, ProbeCoordinationError> {
        self.ensure_time(at_ms)?;
        let Some(index) = self.active.iter().position(|probe| probe.token == token) else {
            return Err(ProbeCoordinationError::UnknownProbe);
        };
        self.bounded.complete(token).map_err(ProbeCoordinationError::from)?;
        let probe = self.active.swap_remove(index);
        self.retire(&probe, RetiredKind::Completed);
        Ok(ProbeEvent::Completed {
            token,
            name: probe.name,
            generation: probe.generation,
            payload: String::new(),
        })
    }

    /// Cancel one active probe.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::UnknownProbe`] when the token is not
    /// active.
    pub fn cancel(&mut self, token: ProbeToken) -> Result<ProbeEvent, ProbeCoordinationError> {
        let Some(index) = self.active.iter().position(|probe| probe.token == token) else {
            return Err(ProbeCoordinationError::UnknownProbe);
        };
        self.bounded.cancel(token).map_err(ProbeCoordinationError::from)?;
        let probe = self.active.swap_remove(index);
        self.retire(&probe, RetiredKind::Cancelled);
        Ok(ProbeEvent::Cancelled { token, name: probe.name, generation: probe.generation })
    }

    /// Change route/session generation and cancel only work owned by the old
    /// generation. Late records remain observable but cannot complete work.
    /// The new generation gets a fresh startup probe window.
    ///
    /// # Errors
    ///
    /// Returns an error when the timestamp moves backwards or the coordinator
    /// is already closed.
    pub fn reconnect(
        &mut self,
        generation: ProbeGeneration,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        self.ensure_time(at_ms)?;
        if self.is_closed() {
            return Err(ProbeCoordinationError::Closed);
        }
        if generation.session() < self.generation.session() {
            return Err(ProbeCoordinationError::InvalidGeneration);
        }
        self.bounded.use_cell_mode();
        let mut events = Vec::with_capacity(self.active.len());
        while let Some(token) = self.active.last().map(|probe| probe.token) {
            self.bounded.cancel(token).map_err(ProbeCoordinationError::from)?;
            let Some(probe) = self.active.pop() else {
                return Err(ProbeCoordinationError::UnknownProbe);
            };
            self.retire(&probe, RetiredKind::Cancelled);
            events.push(ProbeEvent::Cancelled {
                token: probe.token,
                name: probe.name,
                generation: probe.generation,
            });
        }
        self.bounded.restart_startup_window();
        self.generation = generation;
        Ok(events)
    }

    /// Close and cancel all outstanding work, returning one event per probe.
    pub fn close_with_events(&mut self) -> Vec<ProbeEvent> {
        let active = core::mem::take(&mut self.active);
        let mut events = Vec::with_capacity(active.len());
        self.bounded.close();
        for probe in active {
            self.retire(&probe, RetiredKind::Closed);
            events.push(ProbeEvent::Closed {
                token: probe.token,
                name: probe.name,
                generation: probe.generation,
            });
        }
        events
    }

    /// Close the bounded coordinator and return the number of cancelled probes.
    pub fn close(&mut self) -> usize {
        let count = self.active.len();
        let _ = self.close_with_events();
        count
    }

    // Synchronous admission used by TerminalSession's bounded probe
    // methods. These remain synchronous and do not enter correlation history.
    pub(crate) fn admit(
        &mut self,
        request: ProbeRequest,
        at_ms: u64,
    ) -> Result<ProbeToken, ProbeLimitError> {
        let token = self.bounded.admit(request, at_ms)?;
        self.active.push(ActiveProbe {
            token,
            name: String::from("legacy"),
            matcher: None,
            generation: self.generation.clone(),
            query: Vec::new(),
        });
        Ok(token)
    }

    pub(crate) fn admit_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), ProbeLimitError> {
        self.bounded.admit_query(token, payload)
    }

    pub(crate) fn admit_image_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), ProbeLimitError> {
        self.bounded.admit_image_query(token, payload)
    }

    pub(crate) fn admit_reply(
        &mut self,
        token: ProbeToken,
        reply_bytes: usize,
        reply_fields: usize,
        at_ms: u64,
    ) -> Result<(), ProbeLimitError> {
        self.bounded.admit_reply(token, reply_bytes, reply_fields, at_ms)
    }

    pub(crate) fn admit_reply_field(
        &mut self,
        token: ProbeToken,
        field_bytes: usize,
        at_ms: u64,
    ) -> Result<(), ProbeLimitError> {
        self.bounded.admit_reply_field(token, field_bytes, at_ms)
    }

    pub(crate) fn retry_bounded(
        &mut self,
        token: ProbeToken,
        at_ms: u64,
    ) -> Result<(), ProbeLimitError> {
        if !self.active.iter().any(|probe| probe.token == token) {
            return Err(ProbeLimitError::UnknownProbe);
        }
        self.bounded.retry(token, at_ms)
    }

    pub(crate) fn complete_bounded(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        let Some(index) = self.active.iter().position(|probe| probe.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        self.bounded.complete(token)?;
        let probe = self.active.swap_remove(index);
        self.retire(&probe, RetiredKind::Completed);
        Ok(())
    }

    pub(crate) fn cancel_bounded(&mut self, token: ProbeToken) -> Result<(), ProbeLimitError> {
        let Some(index) = self.active.iter().position(|probe| probe.token == token) else {
            return Err(ProbeLimitError::UnknownProbe);
        };
        self.bounded.cancel(token)?;
        let probe = self.active.swap_remove(index);
        self.retire(&probe, RetiredKind::Cancelled);
        Ok(())
    }

    pub(crate) fn expire_bounded(
        &mut self,
        at_ms: u64,
    ) -> Result<Vec<ProbeToken>, ProbeLimitError> {
        let expired = self.bounded.expire(at_ms)?;
        for token in &expired {
            if let Some(probe) = self.remove_active(*token) {
                self.retire(&probe, RetiredKind::TimedOut);
            }
        }
        Ok(expired)
    }

    pub(crate) fn retain_diagnostic(&mut self, diagnostic: &[u8]) -> Result<(), ProbeLimitError> {
        self.bounded.retain_diagnostic(diagnostic)
    }

    pub(crate) fn drain_diagnostics(&mut self) -> Vec<Vec<u8>> {
        self.bounded.drain_diagnostics()
    }

    fn ensure_time(&mut self, at_ms: u64) -> Result<(), ProbeCoordinationError> {
        if at_ms < self.last_at_ms {
            return Err(ProbeCoordinationError::InvalidTimestamp);
        }
        self.last_at_ms = at_ms;
        Ok(())
    }

    pub(crate) fn resize(&mut self, at_ms: u64) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let generation = self.generation.next_resize()?;
        self.reconnect(generation, at_ms)
    }

    pub(crate) fn resize_record(
        &mut self,
        record: &TerminalInputEvent,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let InputEvent::Resize(size) = &record.event else {
            return Err(ProbeCoordinationError::InvalidGeneration);
        };
        if !size.is_valid() {
            return Err(ProbeCoordinationError::InvalidSize(*size));
        }
        let generation = self
            .generation
            .next_after_resize(record.session_generation, &record.route_generation)?;
        self.reconnect(generation, at_ms)
    }

    fn remove_active(&mut self, token: ProbeToken) -> Option<ActiveProbe> {
        self.active
            .iter()
            .position(|probe| probe.token == token)
            .map(|index| self.active.swap_remove(index))
    }

    fn retire(&mut self, probe: &ActiveProbe, kind: RetiredKind) {
        self.retired.push_back(RetiredProbe {
            token: probe.token,
            matcher: probe.matcher.clone(),
            generation: probe.generation.clone(),
            kind,
        });
        while self.retired.len() > self.history_limit {
            let _ = self.retired.pop_front();
        }
    }
}

impl Default for AsyncProbeCoordinator {
    fn default() -> Self {
        match Self::new(ProbeLimits::DEFAULT) {
            Ok(coordinator) => coordinator,
            Err(_) => Self {
                bounded: ProbeCoordinator::default(),
                generation: ProbeGeneration::default(),
                active: Vec::new(),
                retired: VecDeque::new(),
                history_limit: DEFAULT_HISTORY,
                last_at_ms: 0,
            },
        }
    }
}

#[cfg(test)]
mod tests;
