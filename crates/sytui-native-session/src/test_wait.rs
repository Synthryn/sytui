//! Load-robust waiting for background-worker conditions in tests.
//!
//! A bounded spin of `yield_now` calls finishes in microseconds on an idle
//! machine and is exhausted before a descheduled worker runs on a loaded one.
//! After a short yield phase the wait parks for a fixed interval per
//! iteration: a park never returns early by more than a spurious wakeup and a
//! loaded machine only lengthens it, so the total wall-clock time is at least
//! [`WORKER_WAIT`] before a hang is declared.

use std::time::Duration;

const PARK_INTERVAL: Duration = Duration::from_micros(100);
const YIELDS: u32 = 2_000;
/// Lower bound on the wall-clock wait for a worker to reach an expected state.
/// Generous: a satisfied wait returns immediately, only a real hang pays it.
pub(crate) const WORKER_WAIT: Duration = Duration::from_secs(60);
const PARKS: u32 = 600_000;

/// Polls `ready` until it returns true or the bounded wait is exhausted;
/// returns whether it became true.
pub(crate) fn wait_until(mut ready: impl FnMut() -> bool) -> bool {
    for _ in 0..YIELDS {
        if ready() {
            return true;
        }
        std::thread::yield_now();
    }
    for _ in 0..PARKS {
        if ready() {
            return true;
        }
        std::thread::park_timeout(PARK_INTERVAL);
    }
    ready()
}
