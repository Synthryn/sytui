//! A page that asks for more pictures than a limit allows is drawn in cells until it asks for less.
//!
//! The terminal is not at fault, so its proof stays and no question goes out. Time changes nothing
//! either: each commit says how much its page asks for, and the one that brings it well under
//! everything that was too much draws pictures again.

use std::cell::{Cell, RefCell};

use sytui_engine::PictureDemand;

use super::NativeTerminal;

/// Pages remembered as too much. One measure trades against another, so one page is not enough to
/// tell; more than a few are never told apart in practice.
const MAX_REFUSED: usize = 8;

#[derive(Debug, Default)]
pub(super) struct PictureLimit {
    /// The limit the page is over; `None` while pictures may be drawn.
    reason: Cell<Option<&'static str>>,
    /// The page that went over it has not been measured yet.
    unmeasured: Cell<bool>,
    refused: RefCell<Vec<PictureDemand>>,
}

impl PictureLimit {
    pub(super) fn reason(&self) -> Option<&'static str> {
        self.reason.get()
    }

    fn refuse(&self, demand: PictureDemand) {
        let mut refused = self.refused.borrow_mut();
        // Whatever is well under this page is well under each greater one too.
        refused.retain(|greater| !demand.is_within(greater));
        if refused.len() == MAX_REFUSED {
            refused.remove(0);
        }
        refused.push(demand);
    }
}

impl NativeTerminal {
    /// Whether frames are drawn in cells because of what the page asks for.
    pub(crate) fn is_over_picture_limit(&self) -> bool {
        self.picture_limit.reason.get().is_some()
    }

    /// Draws cells from the next frame on. Reasons name limits, never application content.
    pub(crate) fn leave_pictures_for_page(&self, reason: &'static str) {
        tracing::warn!(event = "sytui.terminal.graphics-dropped", reason);
        self.picture_limit.reason.set(Some(reason));
        self.picture_limit.unmeasured.set(true);
    }

    /// Draws pictures again where the page asks for well less than all that was too much; returns
    /// whether it does. The page that went over the limit is measured here first.
    pub(crate) fn resume_pictures_for_page(&self, demand: PictureDemand) -> bool {
        let limit = &self.picture_limit;
        if limit.unmeasured.take() {
            limit.refuse(demand);
            return false;
        }
        let resumes = limit.refused.borrow().iter().all(|page| demand.is_well_under(page));
        if resumes {
            tracing::info!(event = "sytui.terminal.graphics-resumed");
            limit.reason.set(None);
        }
        resumes
    }

    /// Notes why the frame just composed had to leave out every picture, if it had to.
    pub(crate) fn note_frame_without_pictures(&self, reason: Option<&'static str>) {
        self.frame_without_pictures.set(reason);
    }

    pub(crate) fn composed_without_pictures(&self) -> Option<&'static str> {
        self.frame_without_pictures.get()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(pictures: u64, text: u64) -> PictureDemand {
        PictureDemand::new(1_000, pictures, 0, text)
    }

    fn terminal() -> NativeTerminal {
        NativeTerminal::new_injected(80, 24, 1 << 20).expect("terminal")
    }

    #[test]
    fn a_page_has_to_be_well_under_every_page_that_was_too_much() {
        let terminal = terminal();
        for (refused, tried) in [(page(1_000, 100), None), (page(100, 1_000), Some(()))] {
            if tried.is_some() {
                assert!(terminal.resume_pictures_for_page(refused), "fewer pictures are tried");
            }
            terminal.leave_pictures_for_page("a limit");
            assert!(!terminal.resume_pictures_for_page(refused), "the page itself is not tried");
        }
        assert!(!terminal.resume_pictures_for_page(page(100, 950)));
        assert!(!terminal.resume_pictures_for_page(page(950, 100)));
        assert!(!terminal.resume_pictures_for_page(page(1_000, 1_000)));
        assert!(terminal.is_over_picture_limit());
        assert!(terminal.resume_pictures_for_page(page(800, 800)));
        assert!(!terminal.is_over_picture_limit());
    }

    #[test]
    fn a_page_refused_while_it_shrinks_is_tried_once_for_each_tenth() {
        let terminal = terminal();
        terminal.leave_pictures_for_page("a limit");
        let mut tries = 0;
        for pictures in (1_000..=10_000).rev() {
            if terminal.resume_pictures_for_page(page(pictures, 0)) {
                tries += 1;
                terminal.leave_pictures_for_page("a limit");
                assert!(!terminal.resume_pictures_for_page(page(pictures, 0)));
            }
        }
        assert!((20..=22).contains(&tries), "{tries} tries");
    }
}
