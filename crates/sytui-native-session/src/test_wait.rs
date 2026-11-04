//! Load-robust waiting for background-worker conditions in tests.
//!
//! A bounded spin of `yield_now` calls finishes in microseconds on an idle
//! machine and is exhausted before a descheduled worker runs on a loaded one,
//! so waits are bounded by wall-clock time instead of an iteration count.

use std::time::{Duration, Instant};

/// Wall-clock bound for a worker to reach an expected state. Generous: a
/// satisfied wait returns immediately, only a real hang pays it.
pub(crate) const WORKER_WAIT: Duration = Duration::from_secs(60);

/// Polls `ready` until it returns true or [`WORKER_WAIT`] elapses; returns
/// whether it became true. Yields briefly, then sleeps so a loaded machine can
/// schedule the worker being waited for.
pub(crate) fn wait_until(mut ready: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + WORKER_WAIT;
    let mut spins = 0_u32;
    loop {
        if ready() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        if spins < 2_000 {
            spins += 1;
            std::thread::yield_now();
        } else {
            std::thread::sleep(Duration::from_micros(100));
        }
    }
}
