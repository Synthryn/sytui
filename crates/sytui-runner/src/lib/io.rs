use std::mem;

use super::{OutputDrain, Runner, RunnerError, RunnerStep};
use sytui_engine::{MAX_RUNTIME_OUTPUT_BYTES, RuntimeEvent};
use sytui_protocol::SemanticEvent;
use sytui_terminal::{SessionError, TerminalIo, TerminalPlatform};

impl<IO, PLATFORM> Runner<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Drain and write complete runtime output frames through the terminal.
    ///
    /// A frame is removed from the runtime only while it is resident in the
    /// runner's pending slot. A write error therefore remains explicit rather
    /// than silently dropping the frame.
    pub fn drain_output(&mut self) -> Result<OutputDrain, RunnerError> {
        self.ensure_open()?;
        let mut drain = OutputDrain::default();
        for _ in 0..self.config.output_frames_per_step {
            let chunk = match self.pending_output.take() {
                Some(chunk) => chunk,
                None => match self
                    .runtime
                    .drain_output_with_provenance(self.session, MAX_RUNTIME_OUTPUT_BYTES)?
                {
                    Some(chunk) => chunk,
                    None => break,
                },
            };
            let bytes = chunk.bytes().to_vec();
            match self.terminal.write_frame(&bytes) {
                Ok(()) => {
                    drain.frames = drain.frames.saturating_add(1);
                    drain.bytes = drain.bytes.saturating_add(bytes.len());
                }
                Err(error) => {
                    self.pending_output = Some(chunk);
                    return Err(RunnerError::Terminal(error));
                }
            }
        }
        drain.pending_bytes = self.pending_output_bytes()?;
        Ok(drain)
    }

    /// Drain at most `maximum` completed runtime events after output has been written.
    pub fn drain_events(&mut self, maximum: usize) -> Result<Vec<RuntimeEvent>, RunnerError> {
        self.ensure_open()?;
        self.runtime.drain_events(self.session, maximum).map_err(RunnerError::Runtime)
    }

    pub(super) fn read_records(
        &mut self,
        at_ms: u64,
        step: &mut RunnerStep,
        semantic: &mut Vec<SemanticEvent>,
    ) -> Result<(), RunnerError> {
        let bytes = if self.input_remainder.is_empty() {
            let mut buffer = vec![0; self.config.input_buffer_bytes];
            match self.terminal.read(&mut buffer) {
                Ok(count) => buffer[..count].to_vec(),
                Err(SessionError::Io(sytui_terminal::TerminalIoError::WouldBlock)) => return Ok(()),
                Err(SessionError::Io(sytui_terminal::TerminalIoError::Closed)) => {
                    self.input_closed = true;
                    let records = self.parser.eof(at_ms);
                    self.collect_records(records, step, semantic)?;
                    return Ok(());
                }
                Err(error) => return Err(RunnerError::Terminal(error)),
            }
        } else {
            mem::take(&mut self.input_remainder)
        };
        if bytes.is_empty() {
            return Ok(());
        }
        let feed = self.parser.feed(&bytes, at_ms);
        if feed.remainder.len() > self.parser.limits().max_input_bytes {
            return Err(RunnerError::InputRemainderTooLarge {
                bytes: feed.remainder.len(),
                maximum: self.parser.limits().max_input_bytes,
            });
        }
        self.input_remainder = feed.remainder;
        self.collect_records(feed.events, step, semantic)
    }

    fn pending_output_bytes(&self) -> Result<usize, RunnerError> {
        let pending = self.pending_output.as_ref().map_or(0, |chunk| chunk.bytes().len());
        self.runtime
            .pending_output(self.session)
            .map(|bytes| bytes.saturating_add(pending))
            .map_err(RunnerError::Runtime)
    }
}
