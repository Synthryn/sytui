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
    let property = compile_transition(canonical_style_catalog().expect("catalog"), &declaration)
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
fn a_high_latency_route_paces_frames_at_its_own_interval() {
    let mut owner = MotionOwner::new(FakeClock::new(0), 4, 1)
        .expect("owner")
        .with_frame_interval_ms(HIGH_LATENCY_MOTION_FRAME_INTERVAL_MS);
    let start = owner.start(request(MotionPolicy::Full)).expect("start").expect("active");
    let initial = owner
        .commit_frame(start.handle(), start.frame().sequence(), 1, true)
        .expect("initial commit");
    assert_eq!(initial.next_wake_micros(), Some(HIGH_LATENCY_MOTION_FRAME_INTERVAL_MS * 1_000));
    // A 100 ms transition at 50 ms steps is a start, a midpoint and the final frame.
    owner.deadlines.clock().advance_millis(HIGH_LATENCY_MOTION_FRAME_INTERVAL_MS);
    let midpoint = owner.poll().expect("midpoint");
    assert_eq!(midpoint.len(), 1);
    assert!(!midpoint[0].is_final());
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
    owner.commit_frame(start.handle(), start.frame().sequence(), 1, true).expect("initial commit");

    owner.deadlines.clock().advance_millis(16);
    let sampled = owner.poll().expect("sample");
    assert_eq!(sampled.len(), 1);
    let sampled = &sampled[0];
    owner.deadlines.clock().advance_millis(200);

    let settled =
        owner.commit_frame(sampled.handle(), sampled.sequence(), 2, true).expect("late acceptance");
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

#[test]
fn a_late_poll_samples_the_present_instead_of_replaying_the_missed_tick() {
    let mut owner = MotionOwner::new(FakeClock::new(0), 4, 1).expect("owner");
    let start = owner.start(request(MotionPolicy::Full)).expect("start").expect("active");
    owner.commit_frame(start.handle(), start.frame().sequence(), 1, true).expect("initial commit");
    // The 16 ms tick is due, but the host polls 60 ms late: the previous frame was still in flight.
    owner.deadlines.clock().advance_millis(76);
    let frames = owner.poll().expect("late poll");
    assert_eq!(frames.len(), 1, "missed ticks collapse into one frame");
    assert_eq!(frames[0].time_micros(), 76_000);
    assert_eq!(frames[0].timing().progress(), 7_600);
}
