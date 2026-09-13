//! Session-owned playback for compiled style transitions.
//!
//! The owner is deliberately separate from scene mutation. It samples the
//! Rust motion contract, holds one in-flight frame per generation, and waits
//! for the owning commit to be accepted before arming another wake.

use std::{collections::BTreeMap, fmt};

use sytui_engine::{
    CompiledMotionProperty, DirtyFlags, MotionInterpolationError, MotionPolicy, MotionSampleKind,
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
    pub const fn id(self) -> u64 {
        self.id
    }

    /// Return the issue generation for this transition.
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return the native session epoch that issued this transition.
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
    pub const fn property(&self) -> &CompiledMotionProperty {
        &self.property
    }

    /// Return the initial value.
    pub const fn from(&self) -> &StyleValue {
        &self.from
    }

    /// Return the target value.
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
    pub const fn id(&self) -> u64 {
        self.id
    }

    /// Return transition tracks in declaration order.
    pub fn properties(&self) -> &[MotionTransitionValue] {
        &self.properties
    }

    /// Return the compiled timing contract.
    pub const fn timing(&self) -> MotionTiming {
        self.timing
    }

    /// Return the host-selected motion policy.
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
    pub const fn handle(&self) -> MotionHandle {
        self.handle
    }

    /// Return the monotonic frame sequence within this owner.
    pub const fn sequence(&self) -> u64 {
        self.sequence
    }

    /// Return the monotonic sample timestamp in microseconds.
    pub const fn time_micros(&self) -> u64 {
        self.time_micros
    }

    /// Return timing phase and normalized progress metadata.
    pub const fn timing(&self) -> MotionTimingSample {
        self.timing
    }

    /// Return sampled values in declaration order.
    pub fn values(&self) -> &[MotionSampledValue] {
        &self.values
    }

    /// Return whether accepting this frame retires the transition.
    pub const fn is_final(&self) -> bool {
        self.final_frame
    }

    /// Return the invalidation closure for this frame.
    pub fn invalidation(&self) -> DirtyFlags {
        self.values.iter().fold(DirtyFlags::NONE, |flags, value| flags | value.dirty_flags())
    }

    /// Return whether every value was sampled continuously.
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
    pub const fn accepted(self) -> bool {
        self.accepted
    }

    /// Return whether the transition remains active.
    pub const fn active(self) -> bool {
        self.active
    }

    /// Return whether rejection or cancellation retired the transition.
    pub const fn cancelled(self) -> bool {
        self.cancelled
    }

    /// Return the absolute next wake timestamp, if one is armed.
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
    pub const fn handle(&self) -> MotionHandle {
        self.handle
    }

    /// Return the initial frame, which must be committed before playback arms.
    pub const fn frame(&self) -> &MotionFrame {
        &self.frame
    }
}

/// Errors returned by the native transition owner.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MotionOwnerError {
    /// The owner has been closed.
    Closed,
    /// The transition identity is already retained.
    Duplicate,
    /// The owner has reached its bounded timeline capacity.
    Capacity,
    /// The transition request is empty or outside its bounds.
    InvalidRequest,
    /// The transition or session handle is stale.
    StaleHandle,
    /// The requested frame is no longer the owning in-flight frame.
    StaleFrame,
    /// The owner could not represent a new issue generation.
    GenerationOverflow,
    /// The owner could not represent a new session epoch.
    SessionEpochOverflow,
    /// A deadline queue operation failed.
    Deadline(DeadlineError),
    /// Engine sampling rejected a typed value or timing contract.
    Sampling(MotionInterpolationError),
}

impl fmt::Display for MotionOwnerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => formatter.write_str("native motion owner is closed"),
            Self::Duplicate => formatter.write_str("motion identity is already active"),
            Self::Capacity => formatter.write_str("motion owner capacity is exhausted"),
            Self::InvalidRequest => formatter.write_str("motion request is invalid"),
            Self::StaleHandle => formatter.write_str("motion handle is stale"),
            Self::StaleFrame => formatter.write_str("motion frame is stale"),
            Self::GenerationOverflow => formatter.write_str("motion generation overflowed"),
            Self::SessionEpochOverflow => formatter.write_str("motion session epoch overflowed"),
            Self::Deadline(error) => error.fmt(formatter),
            Self::Sampling(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for MotionOwnerError {}

impl From<DeadlineError> for MotionOwnerError {
    fn from(error: DeadlineError) -> Self {
        Self::Deadline(error)
    }
}

impl From<MotionInterpolationError> for MotionOwnerError {
    fn from(error: MotionInterpolationError) -> Self {
        Self::Sampling(error)
    }
}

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
mod tests {
    use std::cell::Cell;

    use super::*;
    use sytui_engine::{MotionEasing, MotionRepeat, canonical_style_catalog, compile_transition};

    #[derive(Debug)]
    struct FakeClock(Cell<u64>);

    impl FakeClock {
        fn new(value: u64) -> Self {
            Self(Cell::new(value))
        }

        fn advance_millis(&self, value: u64) {
            self.0.set(self.0.get().saturating_add(value * 1_000));
        }
    }

    impl MonotonicClock for FakeClock {
        fn now_micros(&self) -> u64 {
            self.0.get()
        }
    }

    fn request(policy: MotionPolicy) -> MotionStartRequest {
        let declaration = sytui_engine::TransitionDeclaration::with_timing(
            ["opacity"],
            MotionTiming::new(100)
                .with_easing(MotionEasing::Linear)
                .with_repeat(MotionRepeat::count(1)),
        )
        .expect("transition declaration");
        let property =
            compile_transition(canonical_style_catalog().expect("catalog"), &declaration)
                .expect("compiled transition")
                .properties()[0]
                .clone();
        MotionStartRequest::new(
            1,
            vec![MotionTransitionValue::new(
                property,
                StyleValue::fixed_point(0, 3),
                StyleValue::fixed_point(1_000, 3),
            )],
            declaration.timing(),
            policy,
        )
        .expect("motion request")
    }

    #[test]
    fn initial_commit_acceptance_arms_monotonic_frames_until_final() {
        let clock = FakeClock::new(0);
        let mut owner = MotionOwner::new(clock, 4, 1).expect("owner");
        let start = owner.start(request(MotionPolicy::Full)).expect("start").expect("active");
        assert_eq!(start.frame().values()[0].value(), &StyleValue::fixed_point(0, 3));
        let initial = owner
            .commit_frame(start.handle(), start.frame().sequence(), 1, true)
            .expect("initial commit");
        assert!(initial.accepted());
        assert_eq!(initial.next_wake_micros(), Some(16_000));

        owner.deadlines.clock().advance_millis(16);
        let midpoint = owner.poll().expect("midpoint");
        assert_eq!(midpoint.len(), 1);
        assert!(midpoint[0].time_micros() >= start.frame().time_micros());
        assert!(midpoint[0].timing().progress() > 0);
        owner
            .commit_frame(midpoint[0].handle(), midpoint[0].sequence(), 2, true)
            .expect("midpoint commit");

        let mut transaction = 3_u64;
        while owner.next_wake_micros().is_some() {
            let due = owner.next_wake_micros().expect("due");
            let now = owner.now_micros();
            if due > now {
                owner.deadlines.clock().advance_millis((due - now) / 1_000);
            }
            let frames = owner.poll().expect("frame");
            for frame in frames {
                let result = owner
                    .commit_frame(frame.handle(), frame.sequence(), transaction, true)
                    .expect("frame commit");
                transaction = transaction.saturating_add(1);
                if frame.is_final() {
                    assert!(!result.active());
                }
            }
        }
        assert!(owner.is_empty());
    }

    #[test]
    fn rejected_or_stale_frames_never_rearm_the_owner() {
        let clock = FakeClock::new(0);
        let mut owner = MotionOwner::new(clock, 4, 1).expect("owner");
        let start = owner.start(request(MotionPolicy::Full)).expect("start").expect("active");
        assert_eq!(
            owner.commit_frame(start.handle(), start.frame().sequence(), 1, false),
            Ok(MotionCommitResult {
                accepted: false,
                active: false,
                cancelled: true,
                next_wake_micros: None,
            })
        );
        assert!(owner.is_empty());

        let second = owner.start(request(MotionPolicy::Full)).expect("restart").expect("active");
        assert_eq!(
            owner.commit_frame(second.handle(), second.frame().sequence() + 1, 2, true),
            Err(MotionOwnerError::StaleFrame)
        );
        assert_eq!(owner.next_wake_micros(), None);
        assert!(owner.cancel(second.handle()).expect("cancel"));
    }

    #[test]
    fn delayed_acceptance_arms_a_terminal_sample_instead_of_sticking() {
        let clock = FakeClock::new(0);
        let mut owner = MotionOwner::new(clock, 4, 1).expect("owner");
        let start = owner.start(request(MotionPolicy::Full)).expect("start").expect("active");
        owner
            .commit_frame(start.handle(), start.frame().sequence(), 1, true)
            .expect("initial commit");

        owner.deadlines.clock().advance_millis(16);
        let sampled = owner.poll().expect("sample");
        assert_eq!(sampled.len(), 1);
        let sampled = &sampled[0];
        owner.deadlines.clock().advance_millis(200);

        let settled = owner
            .commit_frame(sampled.handle(), sampled.sequence(), 2, true)
            .expect("late acceptance");
        assert!(settled.active());
        assert_eq!(settled.next_wake_micros(), Some(owner.now_micros()));

        let final_frames = owner.poll().expect("terminal sample");
        assert_eq!(final_frames.len(), 1);
        let final_frame = &final_frames[0];
        assert!(final_frame.is_final());
        assert_eq!(final_frame.values()[0].value(), &StyleValue::fixed_point(1_000, 3));
        owner
            .commit_frame(final_frame.handle(), final_frame.sequence(), 3, true)
            .expect("terminal commit");
        assert!(owner.is_empty());
    }

    #[test]
    fn reduced_and_disabled_motion_do_not_arm_wakes() {
        let clock = FakeClock::new(0);
        let mut owner = MotionOwner::new(clock, 4, 1).expect("owner");
        assert!(owner.start(request(MotionPolicy::Disabled)).expect("disabled").is_none());
        let reduced = owner.start(request(MotionPolicy::Reduced)).expect("reduced").expect("frame");
        assert!(reduced.frame().is_final());
        assert_eq!(owner.next_wake_micros(), None);
        owner
            .commit_frame(reduced.handle(), reduced.frame().sequence(), 1, true)
            .expect("reduced commit");
        assert!(owner.is_empty());
    }
}
