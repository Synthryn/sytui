use std::cell::Cell;

use sytui_terminal::{DeadlineError, DeadlineKind, DeadlineScheduler, MonotonicClock};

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

#[test]
fn fake_clock_deadlines_are_ordered_cancellable_and_bounded() {
    let clock = FakeClock::new(100);
    let mut scheduler = DeadlineScheduler::new(clock, 2).expect("scheduler");
    let first = scheduler.schedule(20, DeadlineKind::InputPrefix).expect("first");
    let second = scheduler.schedule(10, DeadlineKind::FrameWrite).expect("second");
    assert_eq!(scheduler.next_due_micros(), Some(110));
    assert_eq!(scheduler.schedule(1, DeadlineKind::Animation), Err(DeadlineError::QueueFull));
    assert!(scheduler.cancel(first));
    scheduler.clock().advance(10);
    let due = scheduler.poll();
    assert_eq!(due.len(), 1);
    assert_eq!(due[0].token, second);
    assert_eq!(due[0].kind, DeadlineKind::FrameWrite);
    assert!(scheduler.is_empty());
    assert_eq!(scheduler.next_due_micros(), None);
}

#[test]
fn deadline_overflow_is_rejected_without_residency() {
    let clock = FakeClock::new(u64::MAX);
    let mut scheduler = DeadlineScheduler::new(clock, 1).expect("scheduler");
    assert_eq!(scheduler.schedule(1, DeadlineKind::Animation), Err(DeadlineError::Overflow));
    assert!(scheduler.is_empty());
}

#[test]
fn deadline_rearm_and_reschedule_preserve_tokens_transactionally() {
    let clock = FakeClock::new(100);
    let mut scheduler = DeadlineScheduler::new(clock, 1).expect("scheduler");
    let token = scheduler.schedule(10, DeadlineKind::Animation).expect("deadline");
    assert!(scheduler.contains_token(token));
    scheduler.reschedule(token, 20, DeadlineKind::Animation).expect("reschedule");
    assert_eq!(scheduler.next_due_micros(), Some(120));
    assert_eq!(scheduler.validate_due(u64::MAX), Err(DeadlineError::Overflow));
    scheduler.clock().advance(20);
    let due = scheduler.poll();
    assert_eq!(due[0].token, token);
    assert!(!scheduler.contains_token(token));
    assert_eq!(scheduler.rearm(token, 10, DeadlineKind::Animation), Ok(true));
    assert_eq!(scheduler.rearm(token, 10, DeadlineKind::Animation), Ok(false));
    assert_eq!(scheduler.len(), 1);
}
