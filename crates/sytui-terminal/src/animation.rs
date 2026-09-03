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

/// Typed request emitted when a scheduled animation frame becomes due.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationFrameRequest {
    /// Animation identity.
    pub id: AnimationId,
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
    /// The animation metadata is empty or outside the bounded contract.
    InvalidSpec,
    /// A requested timeline does not exist.
    Unknown,
    /// The shared deadline queue rejected an animation wake.
    Deadline(DeadlineError),
}

impl fmt::Display for AnimationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => formatter.write_str("animation scheduler is closed"),
            Self::Duplicate => formatter.write_str("animation is already active"),
            Self::InvalidSpec => formatter.write_str("animation metadata is invalid"),
            Self::Unknown => formatter.write_str("animation is not active"),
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
    request: AnimationStartRequest,
    effective_policy: Option<EffectivePolicy>,
    frame: u32,
    reverse: bool,
    paused: bool,
    hidden: bool,
    token: Option<u64>,
}

impl Timeline {
    const fn new(request: AnimationStartRequest, effective_policy: EffectivePolicy) -> Self {
        let frame = match effective_policy {
            EffectivePolicy::Full => 0,
            EffectivePolicy::Reduced => request.spec.frame_count.saturating_sub(1),
        };
        Self {
            request,
            effective_policy: Some(effective_policy),
            frame,
            reverse: false,
            paused: false,
            hidden: false,
            token: None,
        }
    }

    const fn final_frame(self) -> bool {
        matches!(self.effective_policy, Some(EffectivePolicy::Reduced))
            || (matches!(self.request.spec.loop_mode, AnimationLoop::Once)
                && self.frame + 1 >= self.request.spec.frame_count)
    }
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
    tokens: BTreeMap<u64, AnimationId>,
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
        Ok(Self {
            deadlines: DeadlineScheduler::new(clock, maximum_entries)?,
            environment,
            timelines: BTreeMap::new(),
            tokens: BTreeMap::new(),
            closed: false,
        })
    }

    /// Return the number of active timelines.
    pub fn len(&self) -> usize {
        self.timelines.len()
    }

    /// Return whether no animation can currently produce a frame request.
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

    /// Admit one animation timeline and arm its first wake when allowed.
    ///
    /// Returns `Ok(false)` when policy suppresses the timeline. Suppression
    /// does not mutate application state and does not leave a wake behind.
    ///
    /// # Errors
    ///
    /// Returns an error when the scheduler is closed, the identity is already
    /// active, the metadata is invalid, or the deadline queue is full.
    pub fn start(&mut self, request: AnimationStartRequest) -> Result<bool, AnimationError> {
        if self.closed {
            return Err(AnimationError::Closed);
        }
        validate_spec(request.spec)?;
        if self.timelines.contains_key(&request.spec.id) {
            return Err(AnimationError::Duplicate);
        }
        let Some(effective_policy) = effective_policy(request, self.environment) else {
            return Ok(false);
        };
        self.timelines.insert(request.spec.id, Timeline::new(request, effective_policy));
        if let Err(error) = self.arm(request.spec.id) {
            self.timelines.remove(&request.spec.id);
            return Err(error);
        }
        Ok(true)
    }

    /// Alias for [`Self::start`] using scheduler terminology.
    ///
    /// # Errors
    ///
    /// Propagates the errors returned by [`Self::start`].
    pub fn schedule(&mut self, request: AnimationStartRequest) -> Result<bool, AnimationError> {
        self.start(request)
    }

    /// Pause one timeline while retaining its current frame position.
    pub fn pause(&mut self, id: AnimationId) -> bool {
        if !self.timelines.contains_key(&id) {
            return false;
        }
        self.cancel_deadline(id);
        if let Some(timeline) = self.timelines.get_mut(&id) {
            timeline.paused = true;
            true
        } else {
            false
        }
    }

    /// Apply the typed motion play state without changing application values.
    pub fn set_play_state(&mut self, id: AnimationId, state: MotionPlayState) -> bool {
        match state {
            MotionPlayState::Running => self.resume(id),
            MotionPlayState::Paused => self.pause(id),
        }
    }

    /// Resume one visible timeline and arm its next wake.
    pub fn resume(&mut self, id: AnimationId) -> bool {
        let Some(timeline) = self.timelines.get_mut(&id) else { return false };
        timeline.paused = false;
        if timeline.hidden || timeline.token.is_some() || self.closed {
            return true;
        }
        self.arm(id).is_ok()
    }

    /// Stop and remove one timeline, including its pending wake.
    pub fn cancel(&mut self, id: AnimationId) -> bool {
        if !self.timelines.contains_key(&id) {
            return false;
        }
        self.cancel_deadline(id);
        self.timelines.remove(&id).is_some()
    }

    /// Alias for cancellation used by retained-node lifecycle owners.
    pub fn unmount(&mut self, id: AnimationId) -> bool {
        self.cancel(id)
    }

    /// Hide one timeline and disarm its wake without losing position.
    pub fn hide(&mut self, id: AnimationId) -> bool {
        if !self.timelines.contains_key(&id) {
            return false;
        }
        self.cancel_deadline(id);
        if let Some(timeline) = self.timelines.get_mut(&id) {
            timeline.hidden = true;
            true
        } else {
            false
        }
    }

    /// Show one timeline and arm its next wake when it is not paused.
    pub fn show(&mut self, id: AnimationId) -> bool {
        let Some(timeline) = self.timelines.get_mut(&id) else { return false };
        timeline.hidden = false;
        if timeline.paused || timeline.token.is_some() || self.closed {
            return true;
        }
        self.arm(id).is_ok()
    }

    /// Close the scheduler and cancel every active timeline.
    pub fn close(&mut self) {
        let ids = self.timelines.keys().copied().collect::<Vec<_>>();
        for id in ids {
            self.cancel(id);
        }
        self.closed = true;
    }

    /// Reset a closed or active session without reviving old timelines.
    pub fn reset_session(&mut self) {
        let ids = self.timelines.keys().copied().collect::<Vec<_>>();
        for id in ids {
            self.cancel(id);
        }
        self.closed = false;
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
        self.environment = environment;
        let ids = self.timelines.keys().copied().collect::<Vec<_>>();
        for id in ids {
            self.cancel_deadline(id);
            let Some(timeline) = self.timelines.get_mut(&id) else { continue };
            let Some(policy) = effective_policy(timeline.request, environment) else {
                self.timelines.remove(&id);
                continue;
            };
            if timeline.effective_policy != Some(policy) {
                timeline.effective_policy = Some(policy);
                if matches!(policy, EffectivePolicy::Reduced) {
                    timeline.frame = timeline.request.spec.frame_count.saturating_sub(1);
                    timeline.reverse = false;
                }
            }
            if !timeline.paused && !timeline.hidden && !self.closed {
                self.arm(id)?;
            }
        }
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
        let due = self.deadlines.poll();
        let mut requests = Vec::with_capacity(due.len());
        for deadline in due {
            let Some(id) = self.tokens.remove(&deadline.token) else { continue };
            let Some(timeline) = self.timelines.get_mut(&id) else { continue };
            timeline.token = None;
            if self.closed || timeline.paused || timeline.hidden {
                continue;
            }
            let final_frame = timeline.final_frame();
            let request = AnimationFrameRequest {
                id,
                frame: AnimationFrame::new(timeline.frame),
                time: AnimationTime::from_micros(deadline.due_micros),
                final_frame,
            };
            requests.push(request);
            if final_frame {
                self.timelines.remove(&id);
                continue;
            }
            advance_frame(timeline);
            self.arm(id)?;
        }
        Ok(requests)
    }

    fn arm(&mut self, id: AnimationId) -> Result<(), AnimationError> {
        let Some(timeline) = self.timelines.get(&id) else { return Err(AnimationError::Unknown) };
        let delay_micros = match timeline.effective_policy {
            Some(EffectivePolicy::Reduced) => 0,
            Some(EffectivePolicy::Full) => cadence_micros(timeline.request.spec, self.environment)?,
            None => return Err(AnimationError::Unknown),
        };
        let token = self.deadlines.schedule(delay_micros, DeadlineKind::Animation)?;
        let Some(timeline) = self.timelines.get_mut(&id) else {
            self.deadlines.cancel(token);
            return Err(AnimationError::Unknown);
        };
        timeline.token = Some(token);
        self.tokens.insert(token, id);
        Ok(())
    }

    fn cancel_deadline(&mut self, id: AnimationId) {
        let Some(timeline) = self.timelines.get_mut(&id) else { return };
        if let Some(token) = timeline.token.take() {
            self.deadlines.cancel(token);
            self.tokens.remove(&token);
        }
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

fn cadence_micros(
    spec: AnimationSpec,
    environment: StyleEnvironment,
) -> Result<u64, AnimationError> {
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
        assert!(scheduler.start(request(1, AnimationLoop::Once)).expect("start"));
        assert_eq!(scheduler.next_wake(), Some(AnimationTime::from_micros(10_100)));
        scheduler.deadlines.clock().advance(10_000);
        let first = scheduler.poll().expect("first frame");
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
        assert!(scheduler.start(request(1, AnimationLoop::Repeat)).expect("start"));
        assert!(scheduler.pause(animation_id(1)));
        assert_eq!(scheduler.next_wake(), None);
        assert!(scheduler.resume(animation_id(1)));
        assert!(scheduler.cancel(animation_id(1)));
        assert!(scheduler.next_wake().is_none());
        assert!(!scheduler.unmount(animation_id(1)));
        scheduler.close();
        assert_eq!(scheduler.start(request(2, AnimationLoop::Repeat)), Err(AnimationError::Closed));
        scheduler.reset_session();
        assert!(scheduler.start(request(2, AnimationLoop::Repeat)).expect("restart"));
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
        assert!(reduced.start(decorative).expect("full start"));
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
        assert!(constrained.start(request(2, AnimationLoop::Repeat)).expect("start"));
        assert_eq!(constrained.next_wake(), Some(AnimationTime::from_micros(100_000)));
        assert_eq!(constrained.len(), 1);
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
        assert!(!scheduler.start(decorative).expect("suppressed start"));
        assert!(scheduler.is_empty());
        assert_eq!(scheduler.next_wake(), None);

        let functional = request(2, AnimationLoop::Repeat).with_policy(MotionPolicy::Disabled);
        assert!(!scheduler.start(functional).expect("disabled start"));
        assert!(scheduler.is_empty());

        assert!(scheduler.start(request(3, AnimationLoop::Repeat)).expect("functional start"));
        assert!(scheduler.hide(animation_id(3)));
        assert_eq!(scheduler.next_wake(), None);
        assert!(scheduler.show(animation_id(3)));
        assert!(scheduler.next_wake().is_some());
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
