//! A question ahead of the first write after a resize, in Kitty.
//!
//! A write says nothing about the size it is read at there, and one that looks for the footer goes up over
//! the rows that size has wrapped it to. By then Kitty can have another width than the app was just told,
//! with fewer such rows, and the write would take printed lines for the others. So that first write waits
//! for the answer and is made for the size it tells.

use std::sync::Arc;

use super::super::{NativeTerminal, Reflow, SplitFooter};
use super::{Answers, Doubt};
use crate::BindingResult;

impl SplitFooter {
    /// The app was told a new size. One told while an answer is still to come does not make for a second
    /// question: over a slow link a window that is dragged would keep every write waiting.
    pub(in super::super) fn note_told(&mut self) {
        let waits = self.reflow == Reflow::Kitty && self.check.waits();
        self.check.note_resize();
        if waits {
            self.check.doubt = Doubt::Moved;
        }
    }

    fn wants_size(&self) -> bool {
        self.reflow == Reflow::Kitty
            && self.check.doubt == Doubt::Resized
            && !self.check.is_asked()
            && self.placed.is_some()
            && self.rest.is_none()
            && !matches!(self.check.answers, Answers::Never | Answers::Ended { .. })
    }
}

impl NativeTerminal {
    /// Whether the terminal is to be asked for its size before anything else is written on the footer.
    pub(crate) fn wants_footer_size(&self) -> bool {
        self.split_footer.as_ref().is_some_and(SplitFooter::wants_size)
    }

    /// Ask for it. What is written next waits for the answer as after any question.
    pub(crate) fn ask_footer_size_first(&mut self) {
        // Once for each resize: a terminal that refuses it is not to be asked again and again.
        if let Some(footer) = &mut self.split_footer {
            footer.check.doubt = Doubt::Moved;
        }
        if let Err(error) = self.ask_footer_size() {
            tracing::debug!(event = "sytui.terminal.size-not-asked", reason = error.message());
        }
    }

    /// Ask for the terminal's size and write nothing else.
    pub(super) fn ask_footer_size(&mut self) -> BindingResult<()> {
        let (told, now) = (self.told_dimensions(), self.runtime_now_ms());
        let cancel = Arc::clone(&self.cancel);
        self.follow_footer_write(|terminal| {
            let Some(footer) = &mut terminal.split_footer else { return Ok(()) };
            let bytes = footer.check.ask(footer.reflow.size_question(), b"", told, now);
            terminal.write_split_bytes(bytes, &cancel)
        })
    }
}
