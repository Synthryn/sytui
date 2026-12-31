//! How a child's output reaches the model: in pieces, for as long as the caller has time.
//!
//! Three bytes can move a whole screen, so a limit in bytes says little about the time they take.
//! What a poll has no time for waits here, and the bounded channel behind it stalls the child.

use super::MAX_CHILD_PTY_QUEUED_REPLY_BYTES;
use super::lifecycle::ChildPty;
use super::validation::{ChildPtyError, ChildPtyPoll};
use crate::{ChildVtFeed, ChildVtModelError, ChildVtOperation, ChildVtReport};

/// No answer is longer: a cursor position of two five-digit numbers.
const MAX_REPLY_BYTES: usize = 16;
/// Output parsed at once. In insert mode every byte moves a row, and one text is not interrupted.
const PIECE_BYTES: usize = 1024;

/// Output that has left the channel and is not all in the model yet.
pub(super) struct PendingOutput {
    bytes: Vec<u8>,
    parsed: usize,
    feed: ChildVtFeed,
    /// Operations of `feed` that are in the model.
    applied: usize,
}

impl PendingOutput {
    pub(super) fn new(bytes: Vec<u8>) -> Self {
        Self { bytes, parsed: 0, feed: ChildVtFeed::default(), applied: 0 }
    }
}

/// How much of `bytes` to parse next. A piece ends before an ASCII byte where there is one, because
/// no character that spans several code points is cut there.
fn piece_length(bytes: &[u8]) -> usize {
    if bytes.len() <= PIECE_BYTES {
        return bytes.len();
    }
    let cut = bytes[1..=PIECE_BYTES].iter().rposition(u8::is_ascii);
    cut.map_or(PIECE_BYTES, |before| before + 1)
}

impl ChildPty {
    /// Brings the waiting output into the model until `in_time` answers no; `false` when it did.
    /// Some of the output is always taken, so a caller without time still gets on.
    pub(super) fn apply_output(
        &mut self,
        progress: &mut ChildPtyPoll,
        in_time: &mut impl FnMut() -> bool,
    ) -> Result<bool, ChildPtyError> {
        while let Some(mut output) = self.output.take() {
            if output.applied == output.feed.operations.len() {
                let rest = &output.bytes[output.parsed..];
                if rest.is_empty() {
                    return Ok(true);
                }
                let length = piece_length(rest);
                output.feed = self.parser.feed(&rest[..length]);
                output.parsed += length;
                output.applied = 0;
                self.record_feed(&output.feed, progress);
            }
            match self.apply_next(&output.feed.operations[output.applied..], in_time) {
                Ok(applied) => {
                    output.applied += applied;
                    progress.operations = progress.operations.saturating_add(applied);
                }
                Err(error) => return Err(self.fail(ChildPtyError::Model(error))),
            }
            self.output = Some(output);
            if !in_time() {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Answers the question `operations` start with, or applies those before the next one, so each
    /// is answered with the screen as it is then. Returns how many operations are done.
    fn apply_next(
        &mut self,
        operations: &[ChildVtOperation],
        in_time: &mut impl FnMut() -> bool,
    ) -> Result<usize, ChildVtModelError> {
        if let Some(ChildVtOperation::Report(report)) = operations.first() {
            self.answer(*report);
            return Ok(1);
        }
        let is_report =
            |operation: &ChildVtOperation| matches!(operation, ChildVtOperation::Report(_));
        let end = operations.iter().position(is_report).unwrap_or(operations.len());
        self.model.apply_while(&operations[..end], in_time)
    }

    /// Answers on the child's own PTY, never on the parent terminal, as far as this poll's replies
    /// go: a child that asks faster than it reads goes without some answers.
    fn answer(&mut self, report: ChildVtReport) {
        if self.replies_left == 0
            || self.input_pending.len() + MAX_REPLY_BYTES > MAX_CHILD_PTY_QUEUED_REPLY_BYTES
        {
            return;
        }
        self.replies_left -= 1;
        let reply = self.reply_to(report);
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a child that stops reading its input loses the answer, not the session"
        )]
        let _ = self.write_input(reply.as_bytes());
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
