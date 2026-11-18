//! Session-owned playback for compiled style transitions.
//!
//! The owner is deliberately separate from scene mutation. It samples the
//! Rust motion contract, holds one in-flight frame per generation, and waits
//! for the owning commit to be accepted before arming another wake.

use std::collections::BTreeMap;

use sytui_engine::{
    CompiledMotionProperty, DirtyFlags, MotionEasing, MotionPolicy, MotionSampleKind,
    MotionSampledValue, MotionTiming, MotionTimingSample, StyleValue,
    sample_compiled_transition_value, sample_motion_timing,
};

use crate::clock::{DeadlineError, DeadlineKind, DeadlineScheduler, MonotonicClock};

/// Maximum transition properties retained by one native motion owner.
pub const MAX_MOTION_TRANSITION_PROPERTIES: usize = sytui_engine::MAX_MOTION_PROPERTIES;
/// Maximum resident motion timelines owned by one native session.
pub const DEFAULT_MOTION_DEADLINE_ENTRIES: usize = 64;
/// Target cadence for non-terminal transition samples.
pub const MOTION_FRAME_INTERVAL_MS: u64 = 16;
const MICROS_PER_MILLISECOND: u64 = 1_000;

/// Opaque identity for one retained transition issue.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct MotionHandle {
    id: u64,
    generation: u64,
    session_epoch: u64,
}

impl MotionHandle {
    /// Reconstruct a handle from a checked native witness.
    #[must_use]
    pub const fn from_parts(id: u64, generation: u64, session_epoch: u64) -> Option<Self> {
        if id == 0 || generation == 0 || session_epoch == 0 {
            None
        } else {
            Some(Self { id, generation, session_epoch })
        }
    }

    /// Return the caller-owned transition identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id
    }

    /// Return the issue generation for this transition.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return the native session epoch that issued this transition.
    #[must_use]
    pub const fn session_epoch(self) -> u64 {
        self.session_epoch
    }
}

/// A pair of values sampled for one compiled transition property.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionTransitionValue {
    property: CompiledMotionProperty,
    from: StyleValue,
    to: StyleValue,
}

impl MotionTransitionValue {
    /// Construct one transition track from an already compiled property.
    #[must_use]
    pub fn new(property: CompiledMotionProperty, from: StyleValue, to: StyleValue) -> Self {
        Self { property, from, to }
    }

    /// Return the compiled property contract.
    #[must_use]
    pub const fn property(&self) -> &CompiledMotionProperty {
        &self.property
    }

    /// Return the initial value.
    #[must_use]
    pub const fn from(&self) -> &StyleValue {
        &self.from
    }

    /// Return the target value.
    #[must_use]
    pub const fn to(&self) -> &StyleValue {
        &self.to
    }
}

/// Typed request to play one compiled style transition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionStartRequest {
    id: u64,
    properties: Vec<MotionTransitionValue>,
    timing: MotionTiming,
    policy: MotionPolicy,
}

impl MotionStartRequest {
    /// Construct and bound one transition request.
    ///
    /// # Errors
    ///
    /// Returns [`MotionOwnerError::InvalidRequest`] for a zero identity, no
    /// properties, or too many transition tracks.
    pub fn new(
        id: u64,
        properties: Vec<MotionTransitionValue>,
        timing: MotionTiming,
        policy: MotionPolicy,
    ) -> Result<Self, MotionOwnerError> {
        if id == 0 || properties.is_empty() || properties.len() > MAX_MOTION_TRANSITION_PROPERTIES {
            return Err(MotionOwnerError::InvalidRequest);
        }
        Ok(Self { id, properties, timing, policy })
    }

    /// Return the caller-owned identity.
    #[must_use]
    pub const fn id(&self) -> u64 {
        self.id
    }

    /// Return transition tracks in declaration order.
    #[must_use]
    pub fn properties(&self) -> &[MotionTransitionValue] {
        &self.properties
    }

    /// Return the compiled timing contract.
    #[must_use]
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return the host-selected motion policy.
    #[must_use]
    pub const fn policy(&self) -> MotionPolicy {
        self.policy
    }
}

/// One generation-checked frame produced by the native owner.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionFrame {
    handle: MotionHandle,
    sequence: u64,
    time_micros: u64,
    timing: MotionTimingSample,
    values: Vec<MotionSampledValue>,
    final_frame: bool,
}

impl MotionFrame {
    /// Return the transition issue handle.
    #[must_use]
    pub const fn handle(&self) -> MotionHandle {
        self.handle
    }

    /// Return the monotonic frame sequence within this owner.
    #[must_use]
    pub const fn sequence(&self) -> u64 {
        self.sequence
    }

    /// Return the monotonic sample timestamp in microseconds.
    #[must_use]
    pub const fn time_micros(&self) -> u64 {
        self.time_micros
    }

    /// Return timing phase and normalized progress metadata.
    #[must_use]
    pub const fn timing(&self) -> MotionTimingSample {
        self.timing
    }

    /// Return sampled values in declaration order.
    #[must_use]
    pub fn values(&self) -> &[MotionSampledValue] {
        &self.values
    }

    /// Return whether accepting this frame retires the transition.
    #[must_use]
    pub const fn is_final(&self) -> bool {
        self.final_frame
    }

    /// Return the invalidation closure for this frame.
    #[must_use]
    pub fn invalidation(&self) -> DirtyFlags {
        self.values.iter().fold(DirtyFlags::NONE, |flags, value| flags | value.dirty_flags())
    }

    /// Return whether every value was sampled continuously.
    #[must_use]
    pub fn is_interpolated(&self) -> bool {
        self.values.iter().all(|value| value.kind() == MotionSampleKind::Interpolated)
    }
}

/// Result of settling one frame's owning commit.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MotionCommitResult {
    accepted: bool,
    active: bool,
    cancelled: bool,
    next_wake_micros: Option<u64>,
}

impl MotionCommitResult {
    /// Return whether the commit was accepted by the owner.
    #[must_use]
    pub const fn accepted(self) -> bool {
        self.accepted
    }

    /// Return whether the transition remains active.
    #[must_use]
    pub const fn active(self) -> bool {
        self.active
    }

    /// Return whether rejection or cancellation retired the transition.
    #[must_use]
    pub const fn cancelled(self) -> bool {
        self.cancelled
    }

    /// Return the absolute next wake timestamp, if one is armed.
    #[must_use]
    pub const fn next_wake_micros(self) -> Option<u64> {
        self.next_wake_micros
    }
}

/// Result of admitting a transition issue.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MotionStart {
    handle: MotionHandle,
    frame: MotionFrame,
}

impl MotionStart {
    /// Return the issued generation-checked handle.
    #[must_use]
    pub const fn handle(&self) -> MotionHandle {
        self.handle
    }

    /// Return the initial frame, which must be committed before playback arms.
    #[must_use]
    pub const fn frame(&self) -> &MotionFrame {
        &self.frame
    }
}

mod error;
pub use error::MotionOwnerError;

#[derive(Clone, Debug)]
struct PendingFrame {
    sequence: u64,
    final_frame: bool,
}

#[derive(Clone, Debug)]
struct Timeline {
    handle: MotionHandle,
    request: MotionStartRequest,
    started_at_micros: u64,
    active: bool,
    pending: Option<PendingFrame>,
    token: Option<u64>,
    last_transaction: Option<u64>,
}

/// Rust-owned, per-session transition playback and commit gate.
#[derive(Debug)]
pub struct MotionOwner<C> {
    deadlines: DeadlineScheduler<C>,
    timelines: BTreeMap<u64, Timeline>,
    tokens: BTreeMap<u64, MotionHandle>,
    next_generation: u64,
    next_sequence: u64,
    session_epoch: u64,
    closed: bool,
}

impl<C: MonotonicClock> MotionOwner<C> {
    /// Construct an owner with a non-zero session epoch.
    ///
    /// # Errors
    ///
    /// Returns an error when the epoch is zero or the deadline capacity is
    /// zero.
    pub fn new(
        clock: C,
        maximum_entries: usize,
        session_epoch: u64,
    ) -> Result<Self, MotionOwnerError> {
        if session_epoch == 0 {
            return Err(MotionOwnerError::InvalidRequest);
        }
        Ok(Self {
            deadlines: DeadlineScheduler::new(clock, maximum_entries)?,
            timelines: BTreeMap::new(),
            tokens: BTreeMap::new(),
            next_generation: 1,
            next_sequence: 1,
            session_epoch,
            closed: false,
        })
    }

    /// Return the number of retained transitions, including pending commits.
    pub fn len(&self) -> usize {
        self.timelines.len()
    }

    /// Return whether no transitions are retained.
    pub fn is_empty(&self) -> bool {
        self.timelines.is_empty()
    }

    /// Return the current session epoch.
    pub const fn session_epoch(&self) -> u64 {
        self.session_epoch
    }

    /// Return the next native deadline, if a frame commit has armed playback.
    pub fn next_wake_micros(&self) -> Option<u64> {
        self.deadlines.next_due_micros()
    }

    /// Return the injected monotonic owner time.
    pub fn now_micros(&self) -> u64 {
        self.deadlines.clock().now_micros()
    }

    /// Admit a transition and return its initial frame.
    ///
    /// The returned frame is pending until [`Self::commit_frame`] receives a
    /// successful owning transaction. A rejected transaction retires the
    /// issue without arming a deadline.
    ///
    /// # Errors
    ///
    /// Returns an error for a closed owner, duplicate identity, exhausted
    /// capacity, generation overflow, or an invalid typed sample.
    pub fn start(
        &mut self,
        request: MotionStartRequest,
    ) -> Result<Option<MotionStart>, MotionOwnerError> {
        if self.closed {
            return Err(MotionOwnerError::Closed);
        }
        if self.timelines.contains_key(&request.id) {
            return Err(MotionOwnerError::Duplicate);
        }
        if matches!(request.policy, MotionPolicy::Disabled) {
            return Ok(None);
        }
        if self.timelines.len() >= self.deadlines.maximum_entries() {
            return Err(MotionOwnerError::Capacity);
        }
        let generation = self.next_generation;
        let next_generation =
            generation.checked_add(1).ok_or(MotionOwnerError::GenerationOverflow)?;
        let handle = MotionHandle { id: request.id, generation, session_epoch: self.session_epoch };
        let started_at_micros = self.now_micros();
        let reduced = matches!(request.policy, MotionPolicy::Reduced);
        let timing = if reduced { MotionTiming::new(0) } else { request.timing };
        let final_frame = reduced
            || timing.duration_ms() == 0
            || matches!(timing.repeat(), sytui_engine::MotionRepeat::Count(0));
        let sequence = self.next_sequence;
        let next_sequence = sequence.checked_add(1).ok_or(MotionOwnerError::GenerationOverflow)?;
        let frame =
            Self::sample_frame(&request, handle, started_at_micros, timing, final_frame, sequence)?;
        let pending = PendingFrame { sequence: frame.sequence, final_frame: frame.final_frame };
        self.timelines.insert(
            request.id,
            Timeline {
                handle,
                request,
                started_at_micros,
                active: false,
                pending: Some(pending),
                token: None,
                last_transaction: None,
            },
        );
        self.next_generation = next_generation;
        self.next_sequence = next_sequence;
        Ok(Some(MotionStart { handle, frame }))
    }

    /// Poll due deadlines and return at most one frame per active timeline.
    ///
    /// A frame remains pending until its owning commit is settled. This makes
    /// output publication monotonic even when the host drains multiple wakes.
    ///
    /// # Errors
    ///
    /// Returns an error when a resident deadline no longer matches its owner
    /// or the engine rejects a due sample.
    pub fn poll(&mut self) -> Result<Vec<MotionFrame>, MotionOwnerError> {
        self.poll_with_limit(usize::MAX)
    }

    /// Poll due deadlines while retaining due frames beyond `maximum`.
    ///
    /// A bounded N-API drain must not consume frames it cannot return. Any
    /// unreturned due deadline is re-armed at the current tick.
    ///
    /// # Errors
    ///
    /// Returns an error when a resident deadline no longer matches its owner
    /// or the engine rejects a due sample.
    pub fn poll_with_limit(
        &mut self,
        maximum: usize,
    ) -> Result<Vec<MotionFrame>, MotionOwnerError> {
        if self.closed {
            return Ok(Vec::new());
        }
        let due = self.deadlines.poll();
        let mut frames = Vec::with_capacity(due.len());
        for deadline in due {
            let Some(handle) = self.tokens.remove(&deadline.token) else { continue };
            if frames.len() >= maximum {
                let Some(timeline) = self.timelines.get_mut(&handle.id) else { continue };
                if timeline.handle != handle {
                    return Err(MotionOwnerError::StaleHandle);
                }
                self.deadlines.rearm(deadline.token, 0, DeadlineKind::Animation)?;
                timeline.token = Some(deadline.token);
                self.tokens.insert(deadline.token, handle);
                continue;
            }
            let (request, started_at_micros) = {
                let Some(timeline) = self.timelines.get_mut(&handle.id) else { continue };
                if timeline.handle != handle {
                    return Err(MotionOwnerError::StaleHandle);
                }
                timeline.token = None;
                if !timeline.active || timeline.pending.is_some() {
                    continue;
                }
                (timeline.request.clone(), timeline.started_at_micros)
            };
            let elapsed_ms = elapsed_millis(started_at_micros, deadline.due_micros);
            let timing = request.timing;
            let timing_sample = match sample_motion_timing(timing, elapsed_ms, false) {
                Ok(sample) => sample,
                Err(error) => {
                    self.cancel_id(handle.id);
                    return Err(error.into());
                }
            };
            let final_frame = timing_sample.is_terminal();
            let sequence = match self.next_sequence() {
                Ok(sequence) => sequence,
                Err(error) => {
                    self.cancel_id(handle.id);
                    return Err(error);
                }
            };
            let values = match sample_values(&request, timing_sample.eased_progress()) {
                Ok(values) => values,
                Err(error) => {
                    self.cancel_id(handle.id);
                    return Err(error);
                }
            };
            let frame = MotionFrame {
                handle,
                sequence,
                time_micros: deadline.due_micros,
                timing: timing_sample,
                values,
                final_frame,
            };
            let Some(timeline) = self.timelines.get_mut(&handle.id) else {
                return Err(MotionOwnerError::StaleHandle);
            };
            timeline.pending = Some(PendingFrame { sequence, final_frame });
            frames.push(frame);
        }
        Ok(frames)
    }

    /// Settle the owning commit for one generation-checked frame.
    ///
    /// `accepted` must be the result of the same native commit admission that
    /// carries the frame. Rejection cancels the issue; acceptance of a final
    /// frame retires it; acceptance of any other frame arms its next wake.
    ///
    /// # Errors
    ///
    /// Returns [`MotionOwnerError::StaleHandle`] or
    /// [`MotionOwnerError::StaleFrame`] when the callback belongs to an old
    /// issue. A zero transaction is rejected as an invalid commit witness.
    pub fn commit_frame(
        &mut self,
        handle: MotionHandle,
        sequence: u64,
        transaction: u64,
        accepted: bool,
    ) -> Result<MotionCommitResult, MotionOwnerError> {
        if transaction == 0 {
            return Err(MotionOwnerError::InvalidRequest);
        }
        self.validate_handle(handle)?;
        let Some(timeline) = self.timelines.get(&handle.id) else {
            return Err(MotionOwnerError::StaleHandle);
        };
        if timeline.pending.as_ref().map(|pending| pending.sequence) != Some(sequence) {
            return Err(MotionOwnerError::StaleFrame);
        }
        if !accepted {
            self.cancel_id(handle.id);
            return Ok(MotionCommitResult {
                accepted: false,
                active: false,
                cancelled: true,
                next_wake_micros: None,
            });
        }
        if timeline.last_transaction.is_some_and(|last| transaction <= last) {
            return Err(MotionOwnerError::StaleFrame);
        }
        let final_frame = timeline.pending.as_ref().is_some_and(|pending| pending.final_frame);
        if final_frame {
            if let Some(timeline) = self.timelines.get_mut(&handle.id) {
                timeline.last_transaction = Some(transaction);
            }
            self.cancel_id(handle.id);
            return Ok(MotionCommitResult {
                accepted: true,
                active: false,
                cancelled: false,
                next_wake_micros: None,
            });
        }
        let started_at_micros = timeline.started_at_micros;
        let timing = timeline.request.timing;
        if matches!(timing.play_state(), sytui_engine::MotionPlayState::Paused) {
            let Some(timeline) = self.timelines.get_mut(&handle.id) else {
                return Err(MotionOwnerError::StaleHandle);
            };
            timeline.pending = None;
            timeline.active = true;
            timeline.last_transaction = Some(transaction);
            return Ok(MotionCommitResult {
                accepted: true,
                active: true,
                cancelled: false,
                next_wake_micros: None,
            });
        }
        let now = self.now_micros();
        let delay = next_delay_micros(timing, started_at_micros, now)?;
        let token = self.deadlines.schedule(delay, DeadlineKind::Animation)?;
        let Some(timeline) = self.timelines.get_mut(&handle.id) else {
            self.deadlines.cancel(token);
            return Err(MotionOwnerError::StaleHandle);
        };
        timeline.pending = None;
        timeline.active = true;
        timeline.token = Some(token);
        timeline.last_transaction = Some(transaction);
        self.tokens.insert(token, handle);
        Ok(MotionCommitResult {
            accepted: true,
            active: true,
            cancelled: false,
            next_wake_micros: self.next_wake_micros(),
        })
    }

    /// Cancel a transition issue and its pending deadline.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale or unknown.
    pub fn cancel(&mut self, handle: MotionHandle) -> Result<bool, MotionOwnerError> {
        self.validate_handle(handle)?;
        Ok(self.cancel_id(handle.id))
    }

    /// Cancel every transition owned by this session.
    pub fn cancel_all(&mut self) {
        let ids = self.timelines.keys().copied().collect::<Vec<_>>();
        for id in ids {
            self.cancel_id(id);
        }
    }

    /// Close the owner and cancel all pending motion wakes.
    pub fn close(&mut self) {
        self.cancel_all();
        self.closed = true;
    }

    /// Reset the session epoch without reviving old transitions.
    ///
    /// # Errors
    ///
    /// Returns [`MotionOwnerError::SessionEpochOverflow`] when the epoch
    /// cannot advance.
    pub fn reset_session(&mut self) -> Result<(), MotionOwnerError> {
        let next_epoch =
            self.session_epoch.checked_add(1).ok_or(MotionOwnerError::SessionEpochOverflow)?;
        self.cancel_all();
        self.tokens.clear();
        self.session_epoch = next_epoch;
        self.next_generation = 1;
        self.next_sequence = 1;
        self.closed = false;
        Ok(())
    }

    fn next_sequence(&mut self) -> Result<u64, MotionOwnerError> {
        let sequence = self.next_sequence;
        self.next_sequence = sequence.checked_add(1).ok_or(MotionOwnerError::GenerationOverflow)?;
        Ok(sequence)
    }

    fn sample_frame(
        request: &MotionStartRequest,
        handle: MotionHandle,
        time_micros: u64,
        timing: MotionTiming,
        final_frame: bool,
        sequence: u64,
    ) -> Result<MotionFrame, MotionOwnerError> {
        let timing_sample = if final_frame {
            sample_motion_timing(MotionTiming::new(0), 0, false)?
        } else {
            sample_motion_timing(timing, 0, false)?
        };
        let progress = timing_sample.eased_progress();
        let values = sample_values(request, progress)?;
        Ok(MotionFrame {
            handle,
            sequence,
            time_micros,
            timing: timing_sample,
            values,
            final_frame,
        })
    }

    fn validate_handle(&self, handle: MotionHandle) -> Result<(), MotionOwnerError> {
        if handle.session_epoch != self.session_epoch {
            return Err(MotionOwnerError::StaleHandle);
        }
        let Some(timeline) = self.timelines.get(&handle.id) else {
            return Err(MotionOwnerError::StaleHandle);
        };
        if timeline.handle != handle {
            return Err(MotionOwnerError::StaleHandle);
        }
        Ok(())
    }

    fn cancel_id(&mut self, id: u64) -> bool {
        let Some(timeline) = self.timelines.remove(&id) else { return false };
        if let Some(token) = timeline.token {
            self.deadlines.cancel(token);
            self.tokens.remove(&token);
        }
        true
    }
}

fn sample_values(
    request: &MotionStartRequest,
    progress: u16,
) -> Result<Vec<MotionSampledValue>, MotionOwnerError> {
    request
        .properties
        .iter()
        .map(|track| {
            Ok(sample_compiled_transition_value(&track.property, &track.from, &track.to, progress)?)
        })
        .collect()
}

fn elapsed_millis(started_at_micros: u64, now_micros: u64) -> u64 {
    now_micros
        .saturating_sub(started_at_micros)
        .checked_div(MICROS_PER_MILLISECOND)
        .unwrap_or(u64::MAX)
}

/// Time to the next jump of an endlessly repeating `steps()` timeline: between jumps nothing
/// changes, so waking every frame interval only re-renders the same picture.
fn next_step_boundary_micros(
    timing: MotionTiming,
    started_at_micros: u64,
    now_micros: u64,
) -> Option<u64> {
    let MotionEasing::Steps { count, .. } = timing.easing() else {
        return None;
    };
    let step_micros =
        u64::from(timing.duration_ms()).checked_mul(MICROS_PER_MILLISECOND)? / u64::from(count);
    if step_micros == 0 {
        return None;
    }
    let active = now_micros
        .saturating_sub(started_at_micros)
        .saturating_sub(u64::from(timing.delay_ms()).checked_mul(MICROS_PER_MILLISECOND)?);
    Some(step_micros - active % step_micros)
}

fn next_delay_micros(
    timing: MotionTiming,
    started_at_micros: u64,
    now_micros: u64,
) -> Result<u64, MotionOwnerError> {
    let elapsed_ms = elapsed_millis(started_at_micros, now_micros);
    let delay = u64::from(timing.delay_ms());
    if elapsed_ms < delay {
        return delay
            .saturating_sub(elapsed_ms)
            .checked_mul(MICROS_PER_MILLISECOND)
            .ok_or(MotionOwnerError::Deadline(DeadlineError::Overflow));
    }
    let interval = MOTION_FRAME_INTERVAL_MS;
    let Some(repeat) = timing.repeat().count_value().map(u64::from) else {
        if let Some(wait) = next_step_boundary_micros(timing, started_at_micros, now_micros) {
            return Ok(wait);
        }
        return interval
            .checked_mul(MICROS_PER_MILLISECOND)
            .ok_or(MotionOwnerError::Deadline(DeadlineError::Overflow));
    };
    let duration = u64::from(timing.duration_ms());
    if duration == 0 || repeat == 0 {
        return Ok(0);
    }
    let total =
        duration.checked_mul(repeat).ok_or(MotionOwnerError::Deadline(DeadlineError::Overflow))?;
    let active_ms = elapsed_ms.saturating_sub(delay);
    if active_ms >= total {
        // The owner may receive an acceptance after the sampled frame's
        // original deadline. Queue a same-tick terminal sample instead of
        // leaving the timeline active without a wake.
        return Ok(0);
    }
    total
        .saturating_sub(active_ms)
        .min(interval)
        .max(1)
        .checked_mul(MICROS_PER_MILLISECOND)
        .ok_or(MotionOwnerError::Deadline(DeadlineError::Overflow))
}

#[cfg(test)]
mod tests;
