//! Answers to the terminal questions a child asks (cursor position, device attributes, ...).
//!
//! The answers are written to the child's own PTY; they never go to the parent terminal.

use super::lifecycle::ChildPty;
use crate::{ChildVtFeed, ChildVtModelError, ChildVtOperation, ChildVtReport};

impl ChildPty {
    /// Applies `feed` to the model in order, answering each report with the screen as it is then.
    pub(super) fn apply_feed_answering(
        &mut self,
        feed: &ChildVtFeed,
    ) -> Result<(), ChildVtModelError> {
        let mut start = 0;
        for (index, operation) in feed.operations.iter().enumerate() {
            let ChildVtOperation::Report(report) = operation else { continue };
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

    fn reply_to(&self, report: ChildVtReport) -> String {
        match report {
            ChildVtReport::Status => String::from("\x1b[0n"),
            ChildVtReport::CursorPosition => {
                let cursor = self.model.cursor();
                format!("\x1b[{};{}R", cursor.row + 1, cursor.column + 1)
            }
            ChildVtReport::DeviceAttributes => String::from("\x1b[?62;22c"),
            // Always dark: the child is shown on a surface the host paints, not queried for one.
            ChildVtReport::ColorScheme => String::from("\x1b[?997;1n"),
        }
    }
}
