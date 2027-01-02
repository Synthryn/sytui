//! What the terminal did not take of the bytes written to give it back.

use std::sync::atomic::{AtomicBool, Ordering};

/// A control sequence was dropped, or cut, since [`output_refused_bytes`] was last asked.
static CONTROLS_DROPPED: AtomicBool = AtomicBool::new(false);

pub(super) fn note_dropped_controls() {
    CONTROLS_DROPPED.store(true, Ordering::Release);
}

/// Whether the terminal took not all that was written to it: a control sequence was dropped since
/// the last call, or standard output takes nothing now.
#[must_use]
pub fn output_refused_bytes() -> bool {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};

    let dropped = CONTROLS_DROPPED.swap(false, Ordering::AcqRel);
    let output = rustix::stdio::stdout();
    let mut descriptors = [PollFd::new(&output, PollFlags::OUT)];
    let now = Timespec { tv_sec: 0, tv_nsec: 0 };
    dropped || matches!(poll(&mut descriptors, Some(&now)), Ok(0))
}
