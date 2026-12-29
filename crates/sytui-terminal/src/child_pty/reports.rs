//! Answers to the terminal questions a child asks (cursor position, device attributes, ...).
//!
//! The answers are written to the child's own PTY; they never go to the parent terminal.

use super::MAX_CHILD_PTY_QUEUED_REPLY_BYTES;
use super::lifecycle::ChildPty;
use crate::{ChildVtFeed, ChildVtModelError, ChildVtOperation, ChildVtReport};

/// No answer is longer: a cursor position of two five-digit numbers.
const MAX_REPLY_BYTES: usize = 16;

impl ChildPty {
    /// Applies `feed` to the model in order, answering each report with the screen as it is then,
    /// as far as this poll's replies go.
    pub(super) fn apply_feed_answering(
        &mut self,
        feed: &ChildVtFeed,
    ) -> Result<(), ChildVtModelError> {
        let mut start = 0;
        for (index, operation) in feed.operations.iter().enumerate() {
            let ChildVtOperation::Report(report) = operation else { continue };
            // A child that asks faster than it reads goes without some answers.
            if self.replies_left == 0
                || self.input_pending.len() + MAX_REPLY_BYTES > MAX_CHILD_PTY_QUEUED_REPLY_BYTES
            {
                break;
            }
            self.replies_left -= 1;
            self.model.apply_operations(&feed.operations[start..index])?;
            start = index + 1;
            let reply = self.reply_to(*report);
            // Best effort: a child that stops reading its input loses the answer, not the session.
            if self.write_input(reply.as_bytes()).is_err() {
                break;
            }
        }
        self.model.apply_operations(&feed.operations[start..])
    }

    /// Sets the colour scheme the child is told when it asks; dark until this is called.
    pub fn set_light_scheme(&mut self, light: bool) {
        self.light_scheme = light;
    }

    fn reply_to(&self, report: ChildVtReport) -> String {
        match report {
            ChildVtReport::Status => String::from("\x1b[0n"),
            ChildVtReport::CursorPosition => {
                let (row, column) = self.model.reported_cursor();
                format!("\x1b[{row};{column}R")
            }
            ChildVtReport::DeviceAttributes => String::from("\x1b[?62;22c"),
            ChildVtReport::ColorScheme => {
                String::from(if self.light_scheme { "\x1b[?997;2n" } else { "\x1b[?997;1n" })
            }
        }
    }
}
