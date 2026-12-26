//! Status queries (`CSI 5 n`) on the wire, and what their answers say about a slow link.

use std::collections::VecDeque;
use std::time::Duration;

use sytui_terminal::ProbeGeneration;

use super::{NativeTerminal, RUNTIME_KITTY_GIVE_UP_MS};

/// How much later than the quickest answer seen an answer may be before animation frames wait.
const ANSWER_SLACK_MS: u64 = 200;
/// The longest that leaving raw mode waits for answers still on the way.
const EXIT_REPLY_LIMIT_MS: u64 = 1_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum StatusQueryOwner {
    /// Follows the placements of a tracked graphics frame.
    Graphics,
    /// Follows an animation frame drawn with cells.
    Cells,
    /// Belongs to a graphics frame that tracking has dropped.
    Superseded,
}

#[derive(Clone, Debug)]
struct StatusQuery {
    owner: StatusQueryOwner,
    generation: ProbeGeneration,
    submitted_at: u64,
}

/// While animation frames wait for the terminal, on the clock of `monotonic_now_ms`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct MotionHold {
    from_ms: u64,
    until_ms: u64,
}

impl MotionHold {
    pub(crate) const fn holds_at(self, now_ms: u64) -> bool {
        self.from_ms < now_ms && now_ms < self.until_ms
    }
}

/// Every unanswered query in the order sent. Answers carry no id, so each one belongs to the
/// oldest entry; an entry therefore stays when its frame is dropped.
#[derive(Debug, Default)]
pub(super) struct StatusQueries {
    open: VecDeque<StatusQuery>,
    quickest_answer_ms: Option<u64>,
    /// Queries given up on whose answers may still come. Until as many answers were left over,
    /// each answer may belong to an earlier query than the one it settles, so none is timed.
    given_up: usize,
    /// No answer ever came within the give-up time: cell frames stop asking for good.
    silent: bool,
}

impl StatusQueries {
    pub(super) fn sent(
        &mut self,
        owner: StatusQueryOwner,
        generation: ProbeGeneration,
        now_ms: u64,
    ) {
        self.expire(now_ms);
        self.open.push_back(StatusQuery { owner, generation, submitted_at: now_ms });
    }

    /// Settles the oldest query. An answer read before the last resize or route change settles
    /// only a query from before it.
    pub(super) fn answered(
        &mut self,
        answer: &ProbeGeneration,
        current: &ProbeGeneration,
        now_ms: u64,
    ) -> Option<StatusQueryOwner> {
        let settles = self
            .open
            .front()
            .is_some_and(|oldest| answer == current || oldest.generation != *current);
        if !settles {
            self.given_up = self.given_up.saturating_sub(1);
            return None;
        }
        let query = self.open.pop_front()?;
        if self.given_up == 0 {
            let took = now_ms.saturating_sub(query.submitted_at);
            self.quickest_answer_ms =
                Some(self.quickest_answer_ms.map_or(took, |quickest| quickest.min(took)));
        }
        Some(query.owner)
    }

    /// The graphics frames were dropped, but the answers to their queries still arrive.
    pub(super) fn supersede_graphics(&mut self) {
        for query in &mut self.open {
            if query.owner == StatusQueryOwner::Graphics {
                query.owner = StatusQueryOwner::Superseded;
            }
        }
    }

    /// The terminal is taken not to answer what it was sent.
    pub(super) fn give_up(&mut self) {
        self.given_up = self.given_up.saturating_add(self.open.len());
        self.open.clear();
    }

    /// Suspending discards unread input, and with it every answer.
    pub(super) fn answers_discarded(&mut self) {
        self.given_up = 0;
        self.open.clear();
    }

    fn expire(&mut self, now_ms: u64) {
        let before = self.open.len();
        self.open.retain(|query| {
            query.owner == StatusQueryOwner::Graphics
                || now_ms.saturating_sub(query.submitted_at) < RUNTIME_KITTY_GIVE_UP_MS
        });
        let expired = before.saturating_sub(self.open.len());
        self.given_up = self.given_up.saturating_add(expired);
        if expired > 0 && self.quickest_answer_ms.is_none() {
            self.silent = true;
        }
    }

    fn hold(&self) -> Option<MotionHold> {
        let limit = self.quickest_answer_ms?.saturating_add(ANSWER_SLACK_MS);
        Some(MotionHold {
            from_ms: self.open.front()?.submitted_at.saturating_add(limit),
            until_ms: self.open.back()?.submitted_at.saturating_add(RUNTIME_KITTY_GIVE_UP_MS),
        })
    }

    fn exit_wait(&self, now_ms: u64) -> Option<Duration> {
        let answer_ms = self.quickest_answer_ms.unwrap_or(0).saturating_add(ANSWER_SLACK_MS);
        let due = self.open.back()?.submitted_at.saturating_add(answer_ms);
        let wait = due.saturating_sub(now_ms).min(EXIT_REPLY_LIMIT_MS);
        (wait > 0).then(|| Duration::from_millis(wait))
    }
}

impl NativeTerminal {
    /// Whether an animation frame drawn with cells ends in a status query. Graphics frames bring
    /// their own.
    pub(crate) fn asks_after_cell_frames(&mut self) -> bool {
        if !self.paces_motion || !self.vt_controls_allowed {
            return false;
        }
        self.status_queries.expire(self.runtime_now_ms());
        !self.status_queries.silent
    }

    pub(crate) fn note_cell_status_query(&mut self) {
        let (generation, now) = (self.probe_generation(), self.runtime_now_ms());
        self.status_queries.sent(StatusQueryOwner::Cells, generation, now);
    }

    /// When animation frames wait because the terminal is behind with its answers. Only a slow
    /// link holds them, and only once the terminal has answered at least one query. The hold ends
    /// by itself after the give-up time, so a lost answer costs a pause and not the animation.
    pub(crate) fn motion_hold(&self) -> Option<MotionHold> {
        if self.paces_motion { self.status_queries.hold() } else { None }
    }

    /// Lets answers still on the way arrive before the shell could read them as typed text.
    pub(super) fn await_status_answers_before_release(&mut self) {
        if !self.paces_motion {
            return;
        }
        let Some(wait) = self.status_queries.exit_wait(self.runtime_now_ms()) else {
            return;
        };
        if let super::NativeTerminalBackend::Physical { session, .. } = &mut self.backend {
            session.expect_replies_within(wait);
        }
    }

    /// Ends a suspend with a question of its own, so no owed answer is typed into the shell. A
    /// terminal that never answered one is not asked.
    pub(super) fn ask_closing_question_before_release(&mut self) {
        if !self.vt_controls_allowed || self.status_queries.silent {
            return;
        }
        let earlier = self.status_queries.open.len();
        if let super::NativeTerminalBackend::Physical { session, .. } = &mut self.backend {
            session.ask_closing_question(earlier);
        }
    }
}
