//! Demand-driven animation frame scheduling.
//!
//! The scheduler owns time and frame admission only. Interpolation, scene
//! mutation, and terminal lowering remain with their respective phases.

use std::{collections::BTreeMap, fmt};

use sytui_engine::{
    MotionPlayState, MotionPolicy, StyleEnvironment, StyleMotionKind, StyleMotionPreference,
    StyleRouteKind,
};

use super::{DeadlineError, DeadlineKind, DeadlineScheduler, MonotonicClock};
use crate::{AnimationId, AnimationLoop, AnimationSpec, MAX_COMPOSITION_ANIMATION_FRAMES};

/// Default number of animation deadlines retained by one scheduler.
pub const DEFAULT_ANIMATION_DEADLINE_ENTRIES: usize = 64;
/// Minimum frame interval used on explicitly bandwidth-constrained routes.
pub const CONSTRAINED_ROUTE_FRAME_INTERVAL_MS: u32 = 100;
const MICROS_PER_MILLISECOND: u64 = 1_000;

/// Monotonic animation time represented in microseconds.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct AnimationTime(u64);

impl AnimationTime {
    /// Construct a time from an injected monotonic microsecond tick.
    pub const fn from_micros(micros: u64) -> Self {
        Self(micros)
    }

    /// Construct a time from milliseconds when the tick conversion is safe.
    pub const fn from_millis(millis: u64) -> Option<Self> {
        match millis.checked_mul(MICROS_PER_MILLISECOND) {
            Some(micros) => Some(Self(micros)),
            None => None,
        }
    }

    /// Return the monotonic time in microseconds.
    pub const fn micros(self) -> u64 {
        self.0
    }

    /// Return the monotonic time in milliseconds, truncating sub-millisecond time.
    pub const fn millis(self) -> u64 {
        self.0 / MICROS_PER_MILLISECOND
    }
}

/// A zero-based frame index retained by an animation request.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct AnimationFrame(u32);

impl AnimationFrame {
    /// Construct a zero-based frame index.
    pub const fn new(index: u32) -> Self {
        Self(index)
    }

    /// Return the zero-based frame index.
    pub const fn index(self) -> u32 {
        self.0
    }
}

/// Opaque animation instance handle tied to one issue generation and session.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct AnimationHandle {
    id: AnimationId,
    generation: u64,
    session_epoch: u64,
}

impl AnimationHandle {
    /// Return the authored animation identity.
    pub const fn id(self) -> AnimationId {
        self.id
    }

    /// Return the issue generation for this instance.
    pub const fn generation(self) -> u64 {
        self.generation
    }

    /// Return the session epoch that issued this instance.
    pub const fn session_epoch(self) -> u64 {
        self.session_epoch
    }

    #[cfg(test)]
    pub(crate) fn new_for_test(id: u64, generation: u64, session_epoch: u64) -> Option<Self> {
        AnimationId::new(id).ok().map(|id| Self { id, generation, session_epoch })
    }
}

/// Typed request emitted when a scheduled animation frame becomes due.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationFrameRequest {
    /// Checked animation instance handle.
    pub handle: AnimationHandle,
    /// Frame selected by the scheduler.
    pub frame: AnimationFrame,
    /// Injected monotonic time represented by this request.
    pub time: AnimationTime,
    /// Whether this is the final request for the animation.
    pub final_frame: bool,
}

/// Typed input needed to admit one animation timeline.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationStartRequest {
    /// Explicit animation frame metadata.
    pub spec: AnimationSpec,
    /// Whether the animation is decorative or required for function.
    pub motion_kind: StyleMotionKind,
    /// Host-selected motion policy.
    pub policy: MotionPolicy,
}

impl AnimationStartRequest {
    /// Construct a full-policy animation request.
    #[must_use]
    pub const fn new(spec: AnimationSpec, motion_kind: StyleMotionKind) -> Self {
        Self { spec, motion_kind, policy: MotionPolicy::Full }
    }

    /// Set the host-selected motion policy.
    #[must_use]
    pub const fn with_policy(mut self, policy: MotionPolicy) -> Self {
        self.policy = policy;
        self
    }
}

/// Errors returned while admitting or driving an animation timeline.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AnimationError {
    /// The scheduler has been closed and cannot admit more work.
    Closed,
    /// An animation identity is already active.
    Duplicate,
    /// The retained timeline bound is exhausted.
    Capacity,
    /// The animation metadata is empty or outside the bounded contract.
    InvalidSpec,
    /// A requested timeline does not exist.
    Unknown,
    /// A lifecycle operation used an old or foreign animation handle.
    StaleHandle,
    /// A new animation issue generation cannot be represented.
    GenerationOverflow,
    /// A new session epoch cannot be represented.
    SessionEpochOverflow,
    /// A session epoch must be non-zero.
    InvalidSessionEpoch,
    /// A deadline was already armed for the requested instance.
    AlreadyArmed,
    /// The shared deadline queue rejected an animation wake.
    Deadline(DeadlineError),
}

impl fmt::Display for AnimationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => formatter.write_str("animation scheduler is closed"),
            Self::Duplicate => formatter.write_str("animation is already active"),
            Self::Capacity => formatter.write_str("animation timeline capacity is exhausted"),
            Self::InvalidSpec => formatter.write_str("animation metadata is invalid"),
            Self::Unknown => formatter.write_str("animation is not active"),
            Self::StaleHandle => formatter.write_str("animation handle is stale"),
            Self::GenerationOverflow => {
                formatter.write_str("animation issue generation overflowed")
            }
            Self::SessionEpochOverflow => formatter.write_str("animation session epoch overflowed"),
            Self::InvalidSessionEpoch => {
                formatter.write_str("animation session epoch must be non-zero")
            }
            Self::AlreadyArmed => formatter.write_str("animation wake is already armed"),
            Self::Deadline(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for AnimationError {}

impl From<DeadlineError> for AnimationError {
    fn from(error: DeadlineError) -> Self {
        Self::Deadline(error)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum EffectivePolicy {
    Full,
    Reduced,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Timeline {
    handle: AnimationHandle,
    request: AnimationStartRequest,
    effective_policy: EffectivePolicy,
    frame: u32,
    reverse: bool,
    paused: bool,
    hidden: bool,
    token: Option<u64>,
}

impl Timeline {
    const fn new(
        handle: AnimationHandle,
        request: AnimationStartRequest,
        effective_policy: EffectivePolicy,
    ) -> Self {
        let frame = match effective_policy {
            EffectivePolicy::Full => 0,
            EffectivePolicy::Reduced => request.spec.frame_count.saturating_sub(1),
        };
        Self {
            handle,
            request,
            effective_policy,
            frame,
            reverse: false,
            paused: false,
            hidden: false,
            token: None,
        }
    }

    const fn final_frame(self) -> bool {
        matches!(self.effective_policy, EffectivePolicy::Reduced)
            || (matches!(self.request.spec.loop_mode, AnimationLoop::Once)
                && self.frame + 1 >= self.request.spec.frame_count)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ReconfigurePlan {
    handle: AnimationHandle,
    policy: Option<EffectivePolicy>,
    frame: u32,
    reverse: bool,
    token: Option<u64>,
    delay_micros: Option<u64>,
}

/// Bounded animation scheduler backed by the terminal deadline queue.
///
/// A scheduler keeps at most one deadline per active animation. Callers wake
/// their event loop at [`Self::next_wake`] and then drain [`Self::poll`]; no
/// polling thread or output is created while the queue is idle.
#[derive(Debug)]
pub struct AnimationScheduler<C> {
    deadlines: DeadlineScheduler<C>,
    environment: StyleEnvironment,
    timelines: BTreeMap<AnimationId, Timeline>,
    tokens: BTreeMap<u64, AnimationHandle>,
    next_generation: u64,
    session_epoch: u64,
    closed: bool,
}

impl<C: MonotonicClock> AnimationScheduler<C> {
    /// Construct an animation scheduler with unknown environment evidence.
    ///
    /// Decorative motion remains suppressed until current motion evidence is
    /// supplied; functional requests remain eligible.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationError::Deadline`] when `maximum_entries` is zero.
    pub fn new(clock: C, maximum_entries: usize) -> Result<Self, AnimationError> {
        Self::with_environment(clock, maximum_entries, StyleEnvironment::unknown(0))
    }

    /// Construct an animation scheduler with explicit environment evidence.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationError::Deadline`] when `maximum_entries` is zero.
    pub fn with_environment(
        clock: C,
        maximum_entries: usize,
        environment: StyleEnvironment,
    ) -> Result<Self, AnimationError> {
        Self::with_session_epoch(clock, maximum_entries, environment, 1)
    }

    /// Construct a scheduler with an explicit session epoch.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationError::InvalidSessionEpoch`] for zero, or
    /// [`AnimationError::Deadline`] when `maximum_entries` is zero.
    pub fn with_session_epoch(
        clock: C,
        maximum_entries: usize,
        environment: StyleEnvironment,
        session_epoch: u64,
    ) -> Result<Self, AnimationError> {
        if session_epoch == 0 {
            return Err(AnimationError::InvalidSessionEpoch);
        }
        Ok(Self {
            deadlines: DeadlineScheduler::new(clock, maximum_entries)?,
            environment,
            timelines: BTreeMap::new(),
            tokens: BTreeMap::new(),
            next_generation: 1,
            session_epoch,
            closed: false,
        })
    }

    /// Return the number of active timelines.
    pub fn len(&self) -> usize {
        self.timelines.len()
    }

    /// Return whether no animation timeline is retained.
    pub fn is_empty(&self) -> bool {
        self.timelines.is_empty()
    }

    /// Return the next demand-driven wake time, if one is armed.
    pub fn next_wake(&self) -> Option<AnimationTime> {
        self.deadlines.next_due_micros().map(AnimationTime::from_micros)
    }

    /// Return the current injected monotonic time.
    pub fn now(&self) -> AnimationTime {
        AnimationTime::from_micros(self.deadlines.clock().now_micros())
    }

    /// Return the active environment snapshot.
    pub const fn environment(&self) -> StyleEnvironment {
        self.environment
    }

    /// Return the current session epoch.
    pub const fn session_epoch(&self) -> u64 {
        self.session_epoch
    }

    /// Admit one animation timeline and arm its first wake when allowed.
    ///
    /// Returns `Ok(None)` when policy suppresses the timeline. Suppression
    /// does not mutate application state and does not leave a wake behind.
    ///
    /// # Errors
    ///
    /// Returns an error when the scheduler is closed, the identity is already
    /// active, the metadata is invalid, the timeline bound is full, or the
    /// issue generation cannot be represented.
    pub fn start(
        &mut self,
        request: AnimationStartRequest,
    ) -> Result<Option<AnimationHandle>, AnimationError> {
        if self.closed {
            return Err(AnimationError::Closed);
        }
        validate_spec(request.spec)?;
        if self.timelines.contains_key(&request.spec.id) {
            return Err(AnimationError::Duplicate);
        }
        let Some(effective_policy) = effective_policy(request, self.environment) else {
            return Ok(None);
        };
        if self.timelines.len() >= self.deadlines.maximum_entries() {
            return Err(AnimationError::Capacity);
        }
        let generation = self.next_generation;
        let Some(next_generation) = generation.checked_add(1) else {
            return Err(AnimationError::GenerationOverflow);
        };
        let handle =
            AnimationHandle { id: request.spec.id, generation, session_epoch: self.session_epoch };
        self.timelines.insert(request.spec.id, Timeline::new(handle, request, effective_policy));
        if let Err(error) = self.arm(handle) {
            self.timelines.remove(&request.spec.id);
            return Err(error);
        }
        self.next_generation = next_generation;
        Ok(Some(handle))
    }

    /// Alias for [`Self::start`] using scheduler terminology.
    ///
    /// # Errors
    ///
    /// Propagates the errors returned by [`Self::start`].
    pub fn schedule(
        &mut self,
        request: AnimationStartRequest,
    ) -> Result<Option<AnimationHandle>, AnimationError> {
        self.start(request)
    }

    /// Pause one timeline while retaining its current frame position.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationError::StaleHandle`] or [`AnimationError::Unknown`]
    /// when `handle` is not the currently retained instance.
    pub fn pause(&mut self, handle: AnimationHandle) -> Result<bool, AnimationError> {
        self.validate_handle(handle)?;
        if self.timelines.get(&handle.id).is_some_and(|timeline| timeline.paused) {
            return Ok(false);
        }
        self.cancel_deadline(handle);
        let timeline = self.timeline_mut(handle)?;
        timeline.paused = true;
        Ok(true)
    }

    /// Apply the typed motion play state without changing application values.
    ///
    /// # Errors
    ///
    /// Propagates the lifecycle errors from [`Self::pause`] or [`Self::resume`].
    pub fn set_play_state(
        &mut self,
        handle: AnimationHandle,
        state: MotionPlayState,
    ) -> Result<bool, AnimationError> {
        match state {
            MotionPlayState::Running => self.resume(handle),
            MotionPlayState::Paused => self.pause(handle),
        }
    }

    /// Resume one visible timeline and arm its next wake.
    ///
    /// # Errors
    ///
    /// Returns a lifecycle error when `handle` is stale or a replacement wake
    /// cannot be admitted. The timeline remains paused on wake failure.
    pub fn resume(&mut self, handle: AnimationHandle) -> Result<bool, AnimationError> {
        self.validate_handle(handle)?;
        let Some(timeline) = self.timelines.get(&handle.id) else {
            return Err(AnimationError::Unknown);
        };
        if !timeline.paused {
            return Ok(false);
        }
        if timeline.hidden || self.closed {
            self.timeline_mut(handle)?.paused = false;
            return Ok(true);
        }
        self.arm(handle)?;
        self.timeline_mut(handle)?.paused = false;
        Ok(true)
    }

    /// Stop and remove one timeline, including its pending wake.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale or no longer retained.
    pub fn cancel(&mut self, handle: AnimationHandle) -> Result<bool, AnimationError> {
        self.validate_handle(handle)?;
        self.cancel_deadline(handle);
        Ok(self.timelines.remove(&handle.id).is_some())
    }

    /// Alias for cancellation used by retained-node lifecycle owners.
    ///
    /// # Errors
    ///
    /// Propagates the errors returned by [`Self::cancel`].
    pub fn unmount(&mut self, handle: AnimationHandle) -> Result<bool, AnimationError> {
        self.cancel(handle)
    }

    /// Hide one timeline and disarm its wake without losing position.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale or no longer retained.
    pub fn hide(&mut self, handle: AnimationHandle) -> Result<bool, AnimationError> {
        self.validate_handle(handle)?;
        if self.timelines.get(&handle.id).is_some_and(|timeline| timeline.hidden) {
            return Ok(false);
        }
        self.cancel_deadline(handle);
        self.timeline_mut(handle)?.hidden = true;
        Ok(true)
    }

    /// Show one timeline and arm its next wake when it is not paused.
    ///
    /// # Errors
    ///
    /// Returns a lifecycle error when `handle` is stale or a replacement wake
    /// cannot be admitted. The timeline remains hidden on wake failure.
    pub fn show(&mut self, handle: AnimationHandle) -> Result<bool, AnimationError> {
        self.validate_handle(handle)?;
        let Some(timeline) = self.timelines.get(&handle.id) else {
            return Err(AnimationError::Unknown);
        };
        if !timeline.hidden {
            return Ok(false);
        }
        if timeline.paused || self.closed {
            self.timeline_mut(handle)?.hidden = false;
            return Ok(true);
        }
        self.arm(handle)?;
        self.timeline_mut(handle)?.hidden = false;
        Ok(true)
    }

    /// Close the scheduler and cancel every active timeline.
    pub fn close(&mut self) {
        let ids = self.timelines.keys().copied().collect::<Vec<_>>();
        for id in ids {
            self.cancel_id(id);
        }
        self.closed = true;
    }

    /// Reset a closed or active session without reviving old timelines.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationError::SessionEpochOverflow`] without changing the
    /// scheduler when the next session epoch cannot be represented.
    pub fn reset_session(&mut self) -> Result<(), AnimationError> {
        let next_epoch =
            self.session_epoch.checked_add(1).ok_or(AnimationError::SessionEpochOverflow)?;
        let ids = self.timelines.keys().copied().collect::<Vec<_>>();
        for id in ids {
            self.cancel_id(id);
        }
        self.tokens.clear();
        self.session_epoch = next_epoch;
        self.next_generation = 1;
        self.closed = false;
        Ok(())
    }

    /// Replace environment evidence and reapply cadence/effect policy.
    ///
    /// Existing frame positions are retained for full-policy timelines. A
    /// newly reduced timeline emits one final frame; a suppressed timeline is
    /// removed without producing output.
    ///
    /// # Errors
    ///
    /// Returns an error when a replacement wake cannot be admitted.
    pub fn downgrade(&mut self, environment: StyleEnvironment) -> Result<(), AnimationError> {
        let plans = self.plan_reconfigure(environment)?;
        self.apply_reconfigure(environment, &plans)?;
        Ok(())
    }

    /// Alias for [`Self::downgrade`] when evidence changes without a known direction.
    ///
    /// # Errors
    ///
    /// Propagates the errors returned by [`Self::downgrade`].
    pub fn update_environment(
        &mut self,
        environment: StyleEnvironment,
    ) -> Result<(), AnimationError> {
        self.downgrade(environment)
    }

    /// Poll due deadlines and return typed frame requests.
    ///
    /// # Errors
    ///
    /// Returns an error when a recurring timeline cannot re-arm its next wake.
    pub fn poll(&mut self) -> Result<Vec<AnimationFrameRequest>, AnimationError> {
        let now = self.now().micros();
        let Some(next_due) = self.deadlines.next_due_micros() else { return Ok(Vec::new()) };
        if next_due > now {
            return Ok(Vec::new());
        }
        for timeline in self.timelines.values() {
            if let Some(token) = timeline.token {
                if self.tokens.get(&token) != Some(&timeline.handle)
                    || !self.deadlines.contains_token(token)
                {
                    return Err(AnimationError::Unknown);
                }
            }
            if timeline.token.is_some() && !timeline.final_frame() {
                let delay = policy_delay(
                    timeline.effective_policy,
                    timeline.request.spec,
                    self.environment,
                )?;
                self.deadlines.validate_due(delay)?;
            }
        }
        let due = self.deadlines.poll();
        let mut requests = Vec::with_capacity(due.len());
        for deadline in due {
            let Some(handle) = self.tokens.remove(&deadline.token) else { continue };
            let Some(timeline) = self.timelines.get(&handle.id) else { continue };
            if timeline.handle != handle {
                return Err(AnimationError::StaleHandle);
            }
            let final_frame = timeline.final_frame();
            let request = AnimationFrameRequest {
                handle,
                frame: AnimationFrame::new(timeline.frame),
                time: AnimationTime::from_micros(deadline.due_micros),
                final_frame,
            };
            if final_frame {
                self.timelines.remove(&handle.id);
                requests.push(request);
                continue;
            }
            let mut next = *timeline;
            next.token = None;
            advance_frame(&mut next);
            let delay = policy_delay(next.effective_policy, next.request.spec, self.environment)?;
            if !self.deadlines.rearm(deadline.token, delay, DeadlineKind::Animation)? {
                return Err(AnimationError::AlreadyArmed);
            }
            next.token = Some(deadline.token);
            self.timelines.insert(handle.id, next);
            self.tokens.insert(deadline.token, handle);
            requests.push(request);
        }
        Ok(requests)
    }

    fn arm(&mut self, handle: AnimationHandle) -> Result<(), AnimationError> {
        self.validate_handle(handle)?;
        let Some(timeline) = self.timelines.get(&handle.id) else {
            return Err(AnimationError::Unknown);
        };
        if timeline.token.is_some() {
            return Err(AnimationError::AlreadyArmed);
        }
        let delay_micros =
            policy_delay(timeline.effective_policy, timeline.request.spec, self.environment)?;
        self.deadlines.validate_delay(delay_micros)?;
        let token = self.deadlines.schedule(delay_micros, DeadlineKind::Animation)?;
        let Some(timeline) = self.timelines.get_mut(&handle.id) else {
            self.deadlines.cancel(token);
            return Err(AnimationError::Unknown);
        };
        if timeline.handle != handle || timeline.token.is_some() {
            self.deadlines.cancel(token);
            return Err(AnimationError::StaleHandle);
        }
        timeline.token = Some(token);
        self.tokens.insert(token, handle);
        Ok(())
    }

    fn cancel_deadline(&mut self, handle: AnimationHandle) {
        let Some(timeline) = self.timelines.get_mut(&handle.id) else { return };
        if timeline.handle != handle {
            return;
        }
        if let Some(token) = timeline.token.take() {
            self.deadlines.cancel(token);
            self.tokens.remove(&token);
        }
    }

    fn cancel_id(&mut self, id: AnimationId) {
        let Some(timeline) = self.timelines.get(&id).copied() else { return };
        self.cancel_deadline(timeline.handle);
        self.timelines.remove(&id);
    }

    fn validate_handle(&self, handle: AnimationHandle) -> Result<(), AnimationError> {
        if handle.session_epoch != self.session_epoch {
            return Err(AnimationError::StaleHandle);
        }
        let Some(timeline) = self.timelines.get(&handle.id) else {
            return Err(if handle.generation < self.next_generation {
                AnimationError::StaleHandle
            } else {
                AnimationError::Unknown
            });
        };
        if timeline.handle.generation != handle.generation {
            return Err(AnimationError::StaleHandle);
        }
        Ok(())
    }

    fn timeline_mut(&mut self, handle: AnimationHandle) -> Result<&mut Timeline, AnimationError> {
        self.validate_handle(handle)?;
        self.timelines.get_mut(&handle.id).ok_or(AnimationError::Unknown)
    }

    fn plan_reconfigure(
        &self,
        environment: StyleEnvironment,
    ) -> Result<Vec<ReconfigurePlan>, AnimationError> {
        let mut plans = Vec::with_capacity(self.timelines.len());
        for timeline in self.timelines.values() {
            if let Some(token) = timeline.token {
                if self.tokens.get(&token) != Some(&timeline.handle)
                    || !self.deadlines.contains_token(token)
                {
                    return Err(AnimationError::Unknown);
                }
            }
            let policy = effective_policy(timeline.request, environment);
            let (frame, reverse) = match policy {
                Some(EffectivePolicy::Reduced)
                    if timeline.effective_policy != EffectivePolicy::Reduced =>
                {
                    (timeline.request.spec.frame_count.saturating_sub(1), false)
                }
                _ => (timeline.frame, timeline.reverse),
            };
            let delay_micros = policy.and_then(|policy| {
                (!timeline.paused && !timeline.hidden && !self.closed)
                    .then(|| policy_delay(policy, timeline.request.spec, environment))
            });
            let delay_micros = match delay_micros {
                Some(Ok(delay)) => {
                    self.deadlines.validate_due(delay)?;
                    if timeline.token.is_none() {
                        return Err(AnimationError::Unknown);
                    }
                    Some(delay)
                }
                Some(Err(error)) => return Err(error),
                None => None,
            };
            plans.push(ReconfigurePlan {
                handle: timeline.handle,
                policy,
                frame,
                reverse,
                token: timeline.token,
                delay_micros,
            });
        }
        Ok(plans)
    }

    fn apply_reconfigure(
        &mut self,
        environment: StyleEnvironment,
        plans: &[ReconfigurePlan],
    ) -> Result<(), AnimationError> {
        for plan in plans {
            let Some(policy) = plan.policy else {
                self.cancel_deadline(plan.handle);
                self.timelines.remove(&plan.handle.id);
                continue;
            };
            match (plan.token, plan.delay_micros) {
                (Some(token), Some(delay)) => {
                    self.deadlines.reschedule(token, delay, DeadlineKind::Animation)?;
                }
                (Some(token), None) => {
                    self.deadlines.cancel(token);
                    self.tokens.remove(&token);
                }
                (None, Some(_)) => return Err(AnimationError::Unknown),
                (None, None) => {}
            }
            let timeline = self.timeline_mut(plan.handle)?;
            timeline.effective_policy = policy;
            timeline.frame = plan.frame;
            timeline.reverse = plan.reverse;
            timeline.token = plan.token.filter(|_| plan.delay_micros.is_some());
        }
        self.environment = environment;
        Ok(())
    }
}

fn validate_spec(spec: AnimationSpec) -> Result<(), AnimationError> {
    if spec.frame_count == 0
        || spec.frame_count > MAX_COMPOSITION_ANIMATION_FRAMES
        || spec.frame_duration_ms == 0
    {
        return Err(AnimationError::InvalidSpec);
    }
    Ok(())
}

fn effective_policy(
    request: AnimationStartRequest,
    environment: StyleEnvironment,
) -> Option<EffectivePolicy> {
    match request.policy {
        MotionPolicy::Disabled => None,
        MotionPolicy::Reduced => Some(EffectivePolicy::Reduced),
        MotionPolicy::Full => {
            if environment.allows_motion(request.motion_kind) {
                Some(EffectivePolicy::Full)
            } else if request.motion_kind == StyleMotionKind::Decorative
                && environment.motion().preference() == StyleMotionPreference::Reduced
                && environment.motion().is_current(environment.generations().motion())
            {
                Some(EffectivePolicy::Reduced)
            } else {
                None
            }
        }
    }
}

fn policy_delay(
    policy: EffectivePolicy,
    spec: AnimationSpec,
    environment: StyleEnvironment,
) -> Result<u64, AnimationError> {
    if matches!(policy, EffectivePolicy::Reduced) {
        return Ok(0);
    }
    let route_is_constrained = environment.route().is_current(environment.generations().route())
        && environment.route().kind() == StyleRouteKind::BandwidthConstrained;
    let minimum = if route_is_constrained { CONSTRAINED_ROUTE_FRAME_INTERVAL_MS } else { 1 };
    let milliseconds = spec.frame_duration_ms.max(minimum);
    AnimationTime::from_millis(u64::from(milliseconds))
        .map(AnimationTime::micros)
        .ok_or(AnimationError::InvalidSpec)
}

fn advance_frame(timeline: &mut Timeline) {
    let last = timeline.request.spec.frame_count.saturating_sub(1);
    match timeline.request.spec.loop_mode {
        AnimationLoop::Once => timeline.frame = timeline.frame.saturating_add(1),
        AnimationLoop::Repeat => {
            timeline.frame = if timeline.frame >= last { 0 } else { timeline.frame + 1 };
        }
        AnimationLoop::PingPong => {
            if last == 0 {
                return;
            }
            if timeline.reverse {
                if timeline.frame == 0 {
                    timeline.reverse = false;
                    timeline.frame = 1;
                } else {
                    timeline.frame -= 1;
                }
            } else if timeline.frame >= last {
                timeline.reverse = true;
                timeline.frame = last - 1;
            } else {
                timeline.frame += 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::*;
    use crate::MAX_COMPOSITION_ANIMATION_FRAMES;

    #[derive(Debug)]
    struct FakeClock(Cell<u64>);

    impl FakeClock {
        fn new(value: u64) -> Self {
            Self(Cell::new(value))
        }

        fn advance(&self, value: u64) {
            self.0.set(self.0.get().saturating_add(value));
        }

        fn set(&self, value: u64) {
            self.0.set(value);
        }
    }

    impl MonotonicClock for FakeClock {
        fn now_micros(&self) -> u64 {
            self.0.get()
        }
    }

    fn animation_id(value: u64) -> AnimationId {
        AnimationId::new(value).expect("non-zero animation identity")
    }

    fn environment(route: StyleRouteKind, preference: StyleMotionPreference) -> StyleEnvironment {
        let generation = 9;
        let capabilities = sytui_engine::StyleCapabilityEvidence::new(
            sytui_engine::StyleCapabilityTier::Cell,
            generation,
        );
        StyleEnvironment::for_generation(
            generation,
            capabilities,
            sytui_engine::StyleRouteEvidence::new(route, generation),
            sytui_engine::StyleMotionEvidence::new(preference, generation),
        )
    }

    fn request(id: u64, loop_mode: AnimationLoop) -> AnimationStartRequest {
        AnimationStartRequest::new(
            AnimationSpec::new(animation_id(id), 3, 10, loop_mode),
            StyleMotionKind::Functional,
        )
    }

    #[test]
    fn injected_time_produces_ordered_typed_requests_and_demand_wakes() {
        let clock = FakeClock::new(100);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            4,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let handle =
            scheduler.start(request(1, AnimationLoop::Once)).expect("start").expect("admitted");
        assert_eq!(scheduler.next_wake(), Some(AnimationTime::from_micros(10_100)));
        scheduler.deadlines.clock().advance(10_000);
        let first = scheduler.poll().expect("first frame");
        assert_eq!(first[0].handle, handle);
        assert_eq!(first[0].frame.index(), 0);
        assert_eq!(first[0].time.micros(), 10_100);
        assert!(!first[0].final_frame);
        assert_eq!(scheduler.len(), 1);
        scheduler.deadlines.clock().advance(10_000);
        let second = scheduler.poll().expect("second frame");
        assert_eq!(second[0].frame.index(), 1);
        scheduler.deadlines.clock().advance(10_000);
        let third = scheduler.poll().expect("final frame");
        assert_eq!(third[0].frame.index(), 2);
        assert!(third[0].final_frame);
        assert!(scheduler.is_empty());
        assert_eq!(scheduler.next_wake(), None);
    }

    #[test]
    fn pause_cancel_unmount_close_and_reset_leave_no_wake() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            4,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let handle =
            scheduler.start(request(1, AnimationLoop::Repeat)).expect("start").expect("admitted");
        assert!(scheduler.pause(handle).expect("pause"));
        assert_eq!(scheduler.next_wake(), None);
        assert!(scheduler.resume(handle).expect("resume"));
        assert!(scheduler.cancel(handle).expect("cancel"));
        assert!(scheduler.next_wake().is_none());
        assert_eq!(scheduler.unmount(handle), Err(AnimationError::StaleHandle));
        scheduler.close();
        assert_eq!(scheduler.start(request(2, AnimationLoop::Repeat)), Err(AnimationError::Closed));
        scheduler.reset_session().expect("reset");
        let _handle =
            scheduler.start(request(2, AnimationLoop::Repeat)).expect("restart").expect("admitted");
        scheduler.close();
        assert_eq!(scheduler.poll().expect("closed poll"), Vec::new());
    }

    #[test]
    fn reduced_motion_and_constrained_route_change_effect_without_state_mutation() {
        let clock = FakeClock::new(0);
        let mut reduced = AnimationScheduler::with_environment(
            clock,
            4,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let decorative = AnimationStartRequest::new(
            AnimationSpec::new(animation_id(1), 4, 10, AnimationLoop::Repeat),
            StyleMotionKind::Decorative,
        );
        let _handle = reduced.start(decorative).expect("full start").expect("admitted");
        assert_eq!(reduced.next_wake(), Some(AnimationTime::from_micros(10_000)));
        reduced
            .downgrade(environment(StyleRouteKind::Local, StyleMotionPreference::Reduced))
            .expect("motion downgrade");
        assert_eq!(reduced.next_wake(), Some(AnimationTime::from_micros(0)));
        let reduced_requests = reduced.poll().expect("reduced frame");
        assert_eq!(reduced_requests[0].frame.index(), 3);
        assert!(reduced_requests[0].final_frame);
        assert!(reduced.is_empty());

        let constrained_clock = FakeClock::new(0);
        let mut constrained = AnimationScheduler::with_environment(
            constrained_clock,
            4,
            environment(StyleRouteKind::BandwidthConstrained, StyleMotionPreference::Standard),
        )
        .expect("constrained scheduler");
        let _handle =
            constrained.start(request(2, AnimationLoop::Repeat)).expect("start").expect("admitted");
        assert_eq!(constrained.next_wake(), Some(AnimationTime::from_micros(100_000)));
        assert_eq!(constrained.len(), 1);

        let mut constrained_decorative = AnimationScheduler::with_environment(
            FakeClock::new(0),
            4,
            environment(StyleRouteKind::BandwidthConstrained, StyleMotionPreference::Standard),
        )
        .expect("constrained decorative scheduler");
        assert_eq!(
            constrained_decorative
                .start(AnimationStartRequest::new(
                    AnimationSpec::new(animation_id(4), 4, 10, AnimationLoop::Repeat),
                    StyleMotionKind::Decorative,
                ))
                .expect("suppressed constrained decoration"),
            None
        );
        assert!(constrained_decorative.is_empty());
        assert_eq!(constrained_decorative.next_wake(), None);
    }

    #[test]
    fn hidden_and_policy_suppressed_timelines_are_idle() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            4,
            environment(StyleRouteKind::Local, StyleMotionPreference::Unknown),
        )
        .expect("scheduler");
        let decorative = AnimationStartRequest::new(
            AnimationSpec::new(animation_id(1), 2, 10, AnimationLoop::Repeat),
            StyleMotionKind::Decorative,
        );
        assert_eq!(scheduler.start(decorative).expect("suppressed start"), None);
        assert!(scheduler.is_empty());
        assert_eq!(scheduler.next_wake(), None);

        let functional = request(2, AnimationLoop::Repeat).with_policy(MotionPolicy::Disabled);
        assert_eq!(scheduler.start(functional).expect("disabled start"), None);
        assert!(scheduler.is_empty());

        let handle = scheduler
            .start(request(3, AnimationLoop::Repeat))
            .expect("functional start")
            .expect("admitted");
        assert!(scheduler.hide(handle).expect("hide"));
        assert_eq!(scheduler.next_wake(), None);
        assert!(scheduler.show(handle).expect("show"));
        assert!(scheduler.next_wake().is_some());
    }

    #[test]
    fn paused_and_hidden_timelines_consume_the_retained_capacity_bound() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            1,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let first =
            scheduler.start(request(1, AnimationLoop::Repeat)).expect("start").expect("admitted");
        assert!(scheduler.pause(first).expect("pause"));
        assert_eq!(
            scheduler.start(request(2, AnimationLoop::Repeat)),
            Err(AnimationError::Capacity)
        );
        assert!(scheduler.resume(first).expect("resume"));
        assert!(scheduler.hide(first).expect("hide"));
        assert_eq!(
            scheduler.start(request(2, AnimationLoop::Repeat)),
            Err(AnimationError::Capacity)
        );
        assert!(scheduler.show(first).expect("show"));
        assert!(scheduler.cancel(first).expect("cancel"));
        assert!(scheduler.start(request(2, AnimationLoop::Repeat)).expect("restart").is_some());
    }

    #[test]
    fn stale_reused_and_reset_handles_cannot_control_new_instances() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            2,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let first = scheduler
            .start(request(1, AnimationLoop::Repeat))
            .expect("first start")
            .expect("first admitted");
        assert!(scheduler.cancel(first).expect("first cancel"));
        let second = scheduler
            .start(request(1, AnimationLoop::Repeat))
            .expect("reused start")
            .expect("reused admitted");
        assert_ne!(first.generation(), second.generation());
        assert_eq!(scheduler.pause(first), Err(AnimationError::StaleHandle));
        assert!(scheduler.pause(second).expect("second pause"));
        scheduler.reset_session().expect("session reset");
        assert_eq!(scheduler.resume(second), Err(AnimationError::StaleHandle));
        let third = scheduler
            .start(request(1, AnimationLoop::Repeat))
            .expect("new session start")
            .expect("new session admitted");
        assert_ne!(second.session_epoch(), third.session_epoch());
    }

    #[test]
    fn wake_failures_preserve_lifecycle_state_and_due_requests() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            1,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let handle =
            scheduler.start(request(1, AnimationLoop::Repeat)).expect("start").expect("admitted");
        assert!(scheduler.pause(handle).expect("pause"));
        scheduler.deadlines.clock().set(u64::MAX);
        assert_eq!(
            scheduler.resume(handle),
            Err(AnimationError::Deadline(DeadlineError::Overflow))
        );
        assert_eq!(scheduler.pause(handle), Ok(false));
        assert_eq!(scheduler.next_wake(), None);

        scheduler.deadlines.clock().set(0);
        assert!(scheduler.resume(handle).expect("resume"));
        scheduler.deadlines.clock().set(u64::MAX - 1_000);
        assert_eq!(scheduler.poll(), Err(AnimationError::Deadline(DeadlineError::Overflow)));
        assert!(scheduler.next_wake().is_some());
        assert_eq!(scheduler.len(), 1);
    }

    #[test]
    fn session_and_generation_overflow_are_rejected_without_mutation() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_session_epoch(
            clock,
            1,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
            u64::MAX,
        )
        .expect("max epoch scheduler");
        let handle =
            scheduler.start(request(1, AnimationLoop::Repeat)).expect("start").expect("admitted");
        assert_eq!(scheduler.reset_session(), Err(AnimationError::SessionEpochOverflow));
        assert_eq!(scheduler.session_epoch(), u64::MAX);
        assert_eq!(scheduler.len(), 1);

        let mut generations = AnimationScheduler::with_environment(
            FakeClock::new(0),
            1,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("generation scheduler");
        generations.next_generation = u64::MAX;
        assert_eq!(
            generations.start(request(2, AnimationLoop::Repeat)),
            Err(AnimationError::GenerationOverflow)
        );
        assert_eq!(generations.len(), 0);
        assert_eq!(generations.next_wake(), None);
        assert!(handle.session_epoch() > 0);
    }

    #[test]
    fn malformed_specs_are_rejected_before_deadline_admission() {
        let clock = FakeClock::new(0);
        let mut scheduler = AnimationScheduler::with_environment(
            clock,
            1,
            environment(StyleRouteKind::Local, StyleMotionPreference::Standard),
        )
        .expect("scheduler");
        let invalid = AnimationStartRequest::new(
            AnimationSpec::new(
                animation_id(1),
                MAX_COMPOSITION_ANIMATION_FRAMES + 1,
                10,
                AnimationLoop::Once,
            ),
            StyleMotionKind::Functional,
        );
        assert_eq!(scheduler.start(invalid), Err(AnimationError::InvalidSpec));
        assert!(scheduler.is_empty());
        assert_eq!(scheduler.next_wake(), None);
    }
}
