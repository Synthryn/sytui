//! How long the screen has stood still, and how soon the terminal would show another write.

use std::cell::Cell;

/// The screen shows what the user moves at least this often, where one write gets there in time.
const STILL_MS: u64 = 100;
/// A change after a pause this long starts a movement: the time before it kept nobody waiting.
const PAUSE_MS: u64 = 1000;
/// The smallest write whose answer tells how fast pictures get there.
const TELLING_BYTES: usize = 4 * 1024;

/// When the page last moved and how long a write takes.
#[derive(Debug, Default)]
pub(in crate::terminal) struct Pace {
    /// When the page last moved on the screen, or when the first frame after a pause began to wait.
    moved_ms: Option<u64>,
    /// When the frame being written was begun.
    composed_ms: Cell<u64>,
    /// From there to its write.
    composing_ms: u64,
    /// From a write with pictures to the answer of the terminal behind it.
    answer_ms: Option<u64>,
    /// Whether that frame would keep the screen still for too long if it waited.
    overdue: Cell<bool>,
}

impl Pace {
    /// A frame is composed `now`. What is said of it here holds until it is written.
    pub(super) fn begin(&self, now: u64) {
        self.composed_ms.set(now);
        // If it waits, this write and the next have to get there before anything moves. How long
        // that takes is not known before the first answer.
        let overdue = self.answer_ms.is_none_or(|answer| {
            let still = now.saturating_sub(self.moved_lately(now).unwrap_or(now));
            still + 2 * (self.composing_ms + answer) > STILL_MS
        });
        self.overdue.set(overdue);
    }

    pub(super) const fn overdue(&self) -> bool {
        self.overdue.get()
    }

    /// The frame is written `now`. It `moves` the page, and it `waits` for its pictures or is shown.
    pub(super) fn wrote(&mut self, now: u64, moves: bool, waits: bool) {
        self.composing_ms = now.saturating_sub(self.composed_ms.get());
        if (moves && !waits) || (waits && self.moved_lately(now).is_none()) {
            self.moved_ms = Some(now);
        }
    }

    /// The terminal has answered a write of `bytes` after `elapsed_ms`.
    pub(in crate::terminal) const fn answered(&mut self, bytes: usize, elapsed_ms: u64) {
        if bytes >= TELLING_BYTES {
            self.answer_ms = Some(elapsed_ms);
        }
    }

    fn moved_lately(&self, now: u64) -> Option<u64> {
        self.moved_ms.filter(|moved| now.saturating_sub(*moved) < PAUSE_MS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn overdue(pace: &Pace, now: u64) -> bool {
        pace.begin(now);
        pace.overdue()
    }

    #[test]
    fn nothing_waits_before_the_terminal_has_shown_how_fast_it_is() {
        let mut pace = Pace::default();
        assert!(overdue(&pace, 5000));
        pace.answered(TELLING_BYTES - 1, 1);
        assert!(overdue(&pace, 5000), "a small write says nothing about pictures");
        pace.answered(TELLING_BYTES, 10);
        assert!(!overdue(&pace, 5000));
    }

    #[test]
    fn a_movement_waits_only_as_long_as_the_next_write_is_in_time() {
        let mut pace = Pace::default();
        pace.answered(TELLING_BYTES, 20);
        assert!(!overdue(&pace, 5000), "the pause before it does not count");
        pace.wrote(5000, true, true);
        assert!(!overdue(&pace, 5060));
        assert!(overdue(&pace, 5061));
        pace.wrote(5061, true, false);
        assert!(!overdue(&pace, 5061), "it moved just now");
    }

    #[test]
    fn what_does_not_move_the_page_does_not_end_its_standstill() {
        let mut pace = Pace::default();
        pace.answered(TELLING_BYTES, 20);
        pace.begin(5000);
        pace.wrote(5000, true, false);
        pace.begin(5090);
        pace.wrote(5090, false, false);
        assert!(overdue(&pace, 5091));
    }

    #[test]
    fn a_slow_link_or_a_slow_machine_makes_a_frame_overdue_at_once() {
        let mut slow_link = Pace::default();
        slow_link.answered(TELLING_BYTES, 160);
        assert!(overdue(&slow_link, 5000));

        let mut slow_machine = Pace::default();
        slow_machine.answered(TELLING_BYTES, 1);
        slow_machine.begin(5000);
        slow_machine.wrote(5600, true, false);
        assert!(overdue(&slow_machine, 5600));
    }
}
