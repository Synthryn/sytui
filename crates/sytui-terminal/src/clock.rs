//! Injected monotonic deadlines for parser, writer and animation work.

use std::collections::BTreeMap;
use std::fmt;

#[path = "animation.rs"]
pub(crate) mod animation;

/// Monotonic clock boundary owned by the caller or deterministic test.
pub trait MonotonicClock {
    /// Return the current non-decreasing tick in microseconds.
    fn now_micros(&self) -> u64;
}

/// Work category attached to a deadline.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeadlineKind {
    /// Escape-prefix ambiguity timeout.
    InputPrefix,
    /// Bounded output retry deadline.
    FrameWrite,
    /// Animation or scheduled repaint deadline.
    Animation,
}

/// A scheduled deadline returned by [`DeadlineScheduler::poll`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Deadline {
    /// Stable cancellation token.
    pub token: u64,
    /// Work category.
    pub kind: DeadlineKind,
    /// Absolute due tick.
    pub due_micros: u64,
}

/// Errors from bounded deadline admission.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeadlineError {
    /// The scheduler's resident entry bound is exhausted.
    QueueFull,
    /// The requested delay overflowed the monotonic tick domain.
    Overflow,
    /// A reschedule token is no longer resident.
    UnknownToken,
}

impl fmt::Display for DeadlineError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::QueueFull => "deadline queue is full",
            Self::Overflow => "deadline tick overflowed",
            Self::UnknownToken => "deadline token is not resident",
        })
    }
}

impl std::error::Error for DeadlineError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Entry {
    kind: DeadlineKind,
    token: u64,
}

/// Deterministic bounded deadline scheduler with injected time.
#[derive(Clone, Debug)]
pub struct DeadlineScheduler<C> {
    clock: C,
    maximum_entries: usize,
    next_token: u64,
    entries: BTreeMap<u64, Vec<Entry>>,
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

    /// Return the current resident deadline count.
    #[must_use]
    pub const fn len(&self) -> usize {
        self.length
    }

    /// Return whether no deadlines are resident.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.length == 0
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
        self.entries.values().any(|entries| entries.iter().any(|entry| entry.token == token))
    }

    /// Validate delay arithmetic and token allocation without changing state.
    ///
    /// This is useful when a caller must preflight a batch before polling or
    /// replacing several deadlines transactionally.
    ///
    /// # Errors
    ///
    /// Returns [`DeadlineError::Overflow`] when the tick or next token cannot
    /// be represented.
    pub fn validate_delay(&self, delay_micros: u64) -> Result<(), DeadlineError> {
        self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        self.next_token.checked_add(1).ok_or(DeadlineError::Overflow)?;
        Ok(())
    }

    /// Validate only the next monotonic tick without allocating a token.
    ///
    /// # Errors
    ///
    /// Returns [`DeadlineError::Overflow`] when the tick is not representable.
    pub fn validate_due(&self, delay_micros: u64) -> Result<(), DeadlineError> {
        self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        Ok(())
    }

    /// Schedule work after a relative delay.
    ///
    /// # Errors
    ///
    /// Returns an error when the scheduler has reached its resident bound.
    pub fn schedule(
        &mut self,
        delay_micros: u64,
        kind: DeadlineKind,
    ) -> Result<u64, DeadlineError> {
        if self.length >= self.maximum_entries {
            return Err(DeadlineError::QueueFull);
        }
        let due_micros =
            self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        let token = self.next_token;
        self.next_token = self.next_token.checked_add(1).ok_or(DeadlineError::Overflow)?;
        self.entries.entry(due_micros).or_default().push(Entry { kind, token });
        self.length += 1;
        Ok(token)
    }

    /// Replace one resident deadline without allocating a new cancellation token.
    ///
    /// # Errors
    ///
    /// Returns [`DeadlineError::UnknownToken`] when `token` is not resident, or
    /// [`DeadlineError::Overflow`] when the replacement tick is not representable.
    pub fn reschedule(
        &mut self,
        token: u64,
        delay_micros: u64,
        kind: DeadlineKind,
    ) -> Result<(), DeadlineError> {
        let Some(previous_due) = self.entries.iter().find_map(|(due, entries)| {
            entries.iter().any(|entry| entry.token == token).then_some(*due)
        }) else {
            return Err(DeadlineError::UnknownToken);
        };
        let due_micros =
            self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        if previous_due == due_micros {
            if let Some(entries) = self.entries.get_mut(&previous_due) {
                if let Some(entry) = entries.iter_mut().find(|entry| entry.token == token) {
                    entry.kind = kind;
                }
            }
            return Ok(());
        }
        let Some(entries) = self.entries.get_mut(&previous_due) else {
            return Err(DeadlineError::UnknownToken);
        };
        entries.retain(|entry| entry.token != token);
        if entries.is_empty() {
            self.entries.remove(&previous_due);
        }
        self.entries.entry(due_micros).or_default().push(Entry { kind, token });
        Ok(())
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
    pub fn rearm(
        &mut self,
        token: u64,
        delay_micros: u64,
        kind: DeadlineKind,
    ) -> Result<bool, DeadlineError> {
        if self.contains_token(token) {
            return Ok(false);
        }
        if self.length >= self.maximum_entries {
            return Err(DeadlineError::QueueFull);
        }
        let due_micros =
            self.clock.now_micros().checked_add(delay_micros).ok_or(DeadlineError::Overflow)?;
        self.entries.entry(due_micros).or_default().push(Entry { kind, token });
        self.length += 1;
        Ok(true)
    }

    /// Cancel one token before it becomes due.
    pub fn cancel(&mut self, token: u64) -> bool {
        let mut removed = false;
        let keys = self.entries.keys().copied().collect::<Vec<_>>();
        for due in keys {
            let Some(entries) = self.entries.get_mut(&due) else { continue };
            let before = entries.len();
            entries.retain(|entry| entry.token != token);
            if entries.len() != before {
                removed = true;
                self.length = self.length.saturating_sub(before - entries.len());
            }
            if entries.is_empty() {
                self.entries.remove(&due);
            }
            if removed {
                break;
            }
        }
        removed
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
                ready.extend(entries.into_iter().map(|entry| Deadline {
                    token: entry.token,
                    kind: entry.kind,
                    due_micros: due,
                }));
            }
        }
        ready.sort_by_key(|deadline| deadline.token);
        ready
    }
}
