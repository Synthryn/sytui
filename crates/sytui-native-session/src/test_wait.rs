//! A bounded spin of `yield_now` is exhausted before a descheduled worker runs on a loaded
//! machine, so after a short yield phase the wait parks.

use std::time::Duration;

const PARK_INTERVAL: Duration = Duration::from_micros(100);
const YIELDS: u32 = 2_000;
/// Lower bound on the wait; only a real hang pays it.
pub(crate) const WORKER_WAIT: Duration = Duration::from_mins(1);
const PARKS: u32 = 600_000;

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
