//! Falling back from pixels to cells: one place logs the reason, and a fall for want of an
//! answer asks the terminal again after a pause.

use super::{GraphicsRoute, NativeTerminal};

/// Pauses before each further question after a fall for want of an answer or a refused upload.
const GRAPHICS_RETRY_PAUSES_MS: [u64; 3] = [2_000, 10_000, 30_000];
/// The longest observation field the host accepts.
const MAX_REASON_BYTES: usize = 128;

#[derive(Debug, Default)]
pub(super) struct GraphicsLoss {
    /// Why the pixel route was given up; kept until a graphics reply shows it working again.
    reason: Option<String>,
    retries: usize,
    retry_at_ms: Option<u64>,
    /// A frame was over a limit: the last pause repeats, where a silent terminal is left alone.
    over_a_limit: bool,
}

impl NativeTerminal {
    /// Record why the drawn route is now cells. Reasons name protocol operations and limits,
    /// never application content.
    pub(super) fn note_graphics_lost(&mut self, reason: &str) {
        if self.graphics_loss.reason.as_deref() == Some(reason) {
            return;
        }
        tracing::warn!(event = "sytui.terminal.graphics-dropped", reason);
        self.graphics_loss.reason = Some(reason.to_owned());
        self.log_route_change();
    }

    /// Give up on a terminal that left a graphics command unanswered, and ask it the start-up
    /// question again later. Without the probes, a key press does not restore the route.
    pub(super) fn give_up_graphics_for_now(&mut self, reason: &str) {
        // The questions asked because of a page over a limit say nothing about this terminal: it
        // gets all of its own, and no more.
        if core::mem::take(&mut self.graphics_loss.over_a_limit) {
            self.graphics_loss.retries = 0;
        }
        self.leave_pixels_until_retry(reason);
    }

    fn leave_pixels_until_retry(&mut self, reason: &str) {
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.release_static_probe();
        self.arm_graphics_retry();
        self.note_graphics_lost(reason);
    }

    /// Notes why the frame just composed had to leave out every picture, if it had to.
    pub(crate) fn note_frame_without_pictures(&self, reason: Option<&'static str>) {
        self.frame_without_pictures.set(reason);
    }

    pub(crate) fn composed_without_pictures(&self) -> bool {
        self.frame_without_pictures.get().is_some()
    }

    /// Leaves the pixel route when the frame about to be written holds none of its pictures. Its
    /// layout was made for pixels, so the host has to lay the page out again for cells.
    pub(crate) fn give_up_graphics_for_frame_without_pictures(&mut self) {
        if let Some(reason) = self.frame_without_pictures.take()
            && self.renders_kitty_graphics()
        {
            self.give_up_graphics_for_frame(reason);
        }
    }

    /// Leaves the pixel route because of what a frame holds. The terminal is not at fault and the
    /// page may shrink at any time, so the questions go on.
    pub(super) fn give_up_graphics_for_frame(&mut self, reason: &str) {
        self.positioned_output_committed = None;
        self.trusted_graphics = None;
        self.graphics_loss.over_a_limit = true;
        self.leave_pixels_until_retry(reason);
    }

    /// Schedule the next question, while there is a pause left.
    fn arm_graphics_retry(&mut self) {
        let last = GRAPHICS_RETRY_PAUSES_MS.last().filter(|_| self.graphics_loss.over_a_limit);
        self.graphics_loss.retry_at_ms = GRAPHICS_RETRY_PAUSES_MS
            .get(self.graphics_loss.retries)
            .or(last)
            .map(|pause| self.runtime_kitty_clock.now_ms().saturating_add(*pause));
    }

    /// Why the session draws cells after having drawn pixels, if it does: one short printable
    /// field, because a rejection quotes the terminal.
    pub(super) fn graphics_loss_field(&self) -> Option<String> {
        let reason = self.graphics_loss.reason.as_deref()?;
        if self.renders_kitty_graphics() {
            return None;
        }
        let mut field = String::new();
        for character in reason.chars().filter(|character| !character.is_control()) {
            if field.len() + character.len_utf8() > MAX_REASON_BYTES {
                break;
            }
            field.push(character);
        }
        Some(field)
    }

    /// Whether a terminal is there to prove pixels, none are drawn, no proof is running and a
    /// lost route is not still waiting for its first new question.
    pub(crate) fn settled_on_cells(&self) -> bool {
        let first_retry_due =
            self.graphics_loss.retries == 0 && self.graphics_loss.retry_at_ms.is_some();
        self.runs_probe_chain()
            && !(self.renders_kitty_graphics()
                || self.graphics_probe_in_flight()
                || first_retry_due)
    }

    /// What the host is told about the route; a change of it is published.
    pub(crate) fn drawn_route(&self) -> (GraphicsRoute, &'static str) {
        (self.graphics_route(), self.graphics_proof())
    }

    pub(super) fn graphics_retry_wait_ms(&self) -> Option<u64> {
        let due = self.graphics_loss.retry_at_ms?;
        Some(due.saturating_sub(self.runtime_kitty_clock.now_ms()))
    }

    /// A resize is a sign the terminal is being attended to again: a route lost after every
    /// pause ran out gets one more pair of questions.
    pub(super) fn retry_lost_graphics_after_resize(&mut self) {
        let loss = &mut self.graphics_loss;
        if loss.reason.is_none() || loss.retry_at_ms.is_some() {
            return;
        }
        // Not zero: the route stays reported as settled on cells while the question waits.
        loss.retries = 1;
        loss.retry_at_ms =
            Some(self.runtime_kitty_clock.now_ms().saturating_add(GRAPHICS_RETRY_PAUSES_MS[0]));
    }

    /// Something else is probing the terminal afresh: the pending question is moot.
    pub(super) fn cancel_graphics_retry(&mut self) {
        self.graphics_loss.retry_at_ms = None;
    }

    pub(super) fn retry_lost_graphics(&mut self) {
        if self.graphics_retry_wait_ms() != Some(0) {
            return;
        }
        if self.renders_kitty_graphics() {
            self.cancel_graphics_retry();
            return;
        }
        self.graphics_loss.retries += 1;
        tracing::info!(
            event = "sytui.terminal.graphics-retry",
            attempt = self.graphics_loss.retries
        );
        // The questions are those of the start-up. Whatever the terminal has not answered by now
        // counts as unanswered: waiting for it would hold back the new size reports.
        let asked = self.forget_asked_probes().and_then(|()| self.restart_graphics_probes());
        if let Err(error) = asked {
            self.disable_graphics_probes_after(&error);
        } else {
            // This question may go unanswered too.
            self.arm_graphics_retry();
        }
    }

    /// A graphics reply arrived while pixels are drawn: the route works, so a later fall starts
    /// its retries over.
    pub(super) fn forget_graphics_loss(&mut self) {
        if self.renders_kitty_graphics() {
            self.graphics_loss = GraphicsLoss::default();
        }
    }
}
