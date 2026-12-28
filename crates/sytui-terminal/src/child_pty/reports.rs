//! Answers to the terminal questions a child asks (cursor position, device attributes, ...).
//!
//! The answers are written to the child's own PTY; they never go to the parent terminal.

use unicode_segmentation::UnicodeSegmentation;

use super::lifecycle::ChildPty;
use crate::{ChildVtFeed, ChildVtModel, ChildVtModelError, ChildVtOperation, ChildVtReport};

impl ChildPty {
    /// Applies `feed` to the model in order, answering each report with the screen as it is then.
    pub(super) fn apply_feed_answering(
        &mut self,
        feed: &ChildVtFeed,
    ) -> Result<(), ChildVtModelError> {
        let mut start = 0;
        for (index, operation) in feed.operations.iter().enumerate() {
            let ChildVtOperation::Report(report) = operation else { continue };
            apply_in_parts(&mut self.model, &feed.operations[start..index])?;
            start = index + 1;
            let reply = self.reply_to(*report);
            // Best effort: a child that stops reading its input loses the answer, not the session.
            if self.write_input(reply.as_bytes()).is_err() {
                break;
            }
        }
        apply_in_parts(&mut self.model, &feed.operations[start..])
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

/// Applies `operations`, in halves when their estimated size is over the byte limit.
///
/// The model costs every row a batch scrolls at the widest row it holds, so one row of long
/// clusters can put a batch over the limit that fits easily. Smaller parts are costed again from
/// what is really retained; a part that cannot be divided reports the limit.
fn apply_in_parts(
    model: &mut ChildVtModel,
    operations: &[ChildVtOperation],
) -> Result<(), ChildVtModelError> {
    let error = match model.apply_operations(operations) {
        Err(error @ ChildVtModelError::ByteLimitExceeded { .. }) => error,
        result => return result,
    };
    if let [ChildVtOperation::Text(text)] = operations {
        let clusters = text.graphemes(true).count();
        let Some((middle, _)) = text.grapheme_indices(true).nth(clusters / 2) else {
            return Err(error);
        };
        if middle == 0 {
            return Err(error);
        }
        let (first, second) = text.split_at(middle);
        apply_in_parts(model, &[ChildVtOperation::Text(first.into())])?;
        return apply_in_parts(model, &[ChildVtOperation::Text(second.into())]);
    }
    if operations.len() < 2 {
        return Err(error);
    }
    let (first, second) = operations.split_at(operations.len() / 2);
    apply_in_parts(model, first)?;
    apply_in_parts(model, second)
}
