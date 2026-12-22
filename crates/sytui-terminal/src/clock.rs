//! Injected monotonic deadlines for parser and writer work.

use std::collections::BTreeMap;
use std::fmt;

/// Monotonic clock boundary owned by the caller or deterministic test.
pub trait MonotonicClock {
    /// Return the current non-decreasing tick in microseconds.
    fn now_micros(&self) -> u64;
}

/// A scheduled deadline returned by [`DeadlineScheduler::poll`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Deadline {
    /// Stable cancellation token.
    pub token: u64,
    /// Absolute due tick.
    pub due_micros: u64,
}

/// Errors from bounded deadline admission.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum DeadlineError {
    /// The scheduler's resident entry bound is exhausted.
    QueueFull,
    /// The requested delay overflowed the monotonic tick domain.
    Overflow,
}

impl fmt::Display for DeadlineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::QueueFull => "deadline queue is full",
            Self::Overflow => "deadline tick overflowed",
        })
    }
}

impl std::error::Error for DeadlineError {}

/// Deterministic bounded deadline scheduler with injected time.
#[derive(Clone, Debug)]
pub struct DeadlineScheduler<C> {
    clock: C,
    maximum_entries: usize,
    next_token: u64,
    entries: BTreeMap<u64, Vec<u64>>,
    length: usize,
}

impl<C: MonotonicClock> DeadlineScheduler<C> {
    /// Construct a scheduler with a non-zero resident bound.
    ///
    /// # Errors
    ///
    /// Returns an error when `maximum_entries` is zero.
    pub fn new(clock: C, maximum_entries: usize) -> Result<Self, DeadlineError> {
        if maximum_entries == 0 {
            return Err(DeadlineError::QueueFull);
        }
        Ok(Self { clock, maximum_entries, next_token: 1, entries: BTreeMap::new(), length: 0 })
    }

    /// Return the configured resident bound.
    #[must_use]
    pub const fn maximum_entries(&self) -> usize {
        self.maximum_entries
    }

    /// Borrow the injected clock for deterministic inspection or advancement.
    #[must_use]
    pub const fn clock(&self) -> &C {
        &self.clock
    }

    /// Return the earliest resident deadline without removing it.
    #[must_use]
    pub fn next_due_micros(&self) -> Option<u64> {
        self.entries.keys().next().copied()
    }

    /// Return whether one cancellation token is resident.
    #[must_use]
    pub fn contains_token(&self, token: u64) -> bool {
        self.due_of(token).is_some()
    }

    fn due_of(&self, token: u64) -> Option<u64> {
        self.entries.iter().find_map(|(due, entries)| entries.contains(&token).then_some(*due))
    }

    fn remove(&mut self, due: u64, token: u64) {
        if let Some(entries) = self.entries.get_mut(&due) {
            entries.retain(|entry| *entry != token);
            if entries.is_empty() {
                self.entries.remove(&due);
            }
        }
    }

    /// Schedule work after a relative delay.
    ///
    /// # Errors
    ///
    /// Returns an error when the scheduler has reached its resident bound.
    pub fn schedule(&mut self, delay_micros: u64) -> Result<u64, DeadlineError> {
        if self.length >= self.maximum_entries {
            return Err(DeadlineError::QueueFull);
        }
        let due_micros =
            self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        let token = self.next_token;
        self.next_token = self.next_token.checked_add(1).ok_or(DeadlineError::Overflow)?;
        self.entries.entry(due_micros).or_default().push(token);
        self.length += 1;
        Ok(token)
    }

    /// Re-arm a token removed by [`Self::poll`] without allocating a new token.
    ///
    /// Returns `Ok(false)` when the token is already resident. Queue capacity
    /// and tick overflow remain explicit errors.
    ///
    /// # Errors
    ///
    /// Returns [`DeadlineError::QueueFull`] when the resident bound is full, or
    /// [`DeadlineError::Overflow`] when the replacement tick is not representable.
    pub fn rearm(&mut self, token: u64, delay_micros: u64) -> Result<bool, DeadlineError> {
        if self.contains_token(token) {
            return Ok(false);
        }
        if self.length >= self.maximum_entries {
            return Err(DeadlineError::QueueFull);
        }
        let due_micros =
            self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        self.entries.entry(due_micros).or_default().push(token);
        self.length += 1;
        Ok(true)
    }

    /// Cancel one token before it becomes due.
    pub fn cancel(&mut self, token: u64) -> bool {
        let Some(due) = self.due_of(token) else { return false };
        self.remove(due, token);
        self.length -= 1;
        true
    }

    /// Return and remove every deadline due at the injected clock tick.
    pub fn poll(&mut self) -> Vec<Deadline> {
        let now = self.clock.now_micros();
        let due_keys =
            self.entries.keys().copied().take_while(|due| *due <= now).collect::<Vec<_>>();
        let mut ready = Vec::new();
        for due in due_keys {
            if let Some(entries) = self.entries.remove(&due) {
                self.length = self.length.saturating_sub(entries.len());
                ready.extend(entries.into_iter().map(|token| Deadline { token, due_micros: due }));
            }
        }
        ready.sort_by_key(|deadline| deadline.token);
        ready
    }
}
