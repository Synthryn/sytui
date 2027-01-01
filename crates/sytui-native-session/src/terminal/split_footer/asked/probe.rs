//! A question behind a frame of a tall footer that nothing waits for.
//!
//! Its answer only tells that the pane has another size than the app was told. The doubt starts then,
//! and the writes after that ask as they do for a resize.

use super::super::{Reflow, SplitFooter};
use super::{ANSWER_WAIT_MS, Answers, LOOK_AGAIN_MS, QUESTION, Size, SizeCheck};

/// How long after a probe the next one may go out.
const PROBE_EVERY_MS: u64 = 100;

/// One whose answer is still to come.
#[derive(Clone, Copy, Debug)]
pub(super) struct Probe {
    at_ms: u64,
    /// The size the app was told by then.
    told: Size,
}

impl SizeCheck {
    /// An answer that has not come by now is lost, and the next one is for another question.
    pub(super) fn forget_lost_probe(&mut self, now_ms: u64) {
        self.probe = self.probe.filter(|probe| now_ms.saturating_sub(probe.at_ms) < ANSWER_WAIT_MS);
    }
}

impl SplitFooter {
    /// Have `frame`, if it is one of a tall footer that asks nothing, probe a pane of `rows` rows. Each
    /// one drawn on a pane that got shorter leaves rows of the footer in the scrollback, until tmux
    /// tells of that.
    pub(in super::super) fn probe(
        &mut self,
        frame: &mut Vec<u8>,
        rows: u16,
        told: Size,
        now_ms: u64,
    ) {
        self.check.forget_lost_probe(now_ms);
        let check = &self.check;
        let quiet = check.asked.is_none() && check.probe.is_none() && check.owed == 0;
        if frame.is_empty()
            || !quiet
            || now_ms < check.probe_due_ms
            || check.answers != Answers::Now
            || self.reflow != Reflow::Tmux
            || !self.is_tall(rows)
            || !self.may_ask()
        {
            return;
        }
        frame.extend_from_slice(QUESTION);
        self.check.unanswered_since_ms.get_or_insert(now_ms);
        self.check.probe = Some(Probe { at_ms: now_ms, told });
        self.check.probe_due_ms = now_ms.saturating_add(PROBE_EVERY_MS);
    }

    /// `probe` was read by a pane of `size`, and the app has been told `told` now. What has been written
    /// since is not known to be where a pane of that size shows it.
    pub(super) fn probed(&mut self, probe: Probe, size: Size, told: Size, now_ms: u64) {
        self.check.note_answer_time(now_ms.saturating_sub(probe.at_ms));
        // Questions that went out since tell more, and so does a resize the app has heard of.
        if probe.told != told
            || self.check.asked.is_some()
            || self.check.believed(size, told, now_ms) == told
        {
            return;
        }
        self.check.pane = Some((size, told));
        self.check.look_again_ms = Some(now_ms.saturating_add(LOOK_AGAIN_MS));
        self.check.note_move();
        self.since.add(size);
        if let Some(overlay) = &mut self.overlay {
            overlay.main.since.add(size);
        }
    }
}
