use super::{Runner, RunnerError, RunnerStep};
use sytui_frontend::{DispatchOutcome, Ui};
use sytui_protocol::{
    BoundedText, CallbackToken, CommandOutcome, EventSequence, MAX_TEXT_BYTES, ProtocolError,
    SemanticEvent,
};
use sytui_terminal::{
    AssembledInput, InputEvent, TerminalInputEvent, TerminalIo, TerminalPlatform, TerminalSignal,
};

impl<IO, PLATFORM> Runner<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Borrow the frontend authoring facade for one owner-thread transaction.
    ///
    /// The borrow ends when the returned [`Ui`] is dropped, after which the
    /// runner can continue draining terminal output or dispatching callbacks.
    pub fn ui(&mut self) -> Result<Ui<'_>, RunnerError> {
        self.ensure_open()?;
        Ui::new(&mut self.runtime, self.session).map_err(RunnerError::Ui)
    }

    /// Route one already-assembled semantic event through the owner dispatcher.
    pub fn dispatch_event(&mut self, event: SemanticEvent) -> Result<DispatchOutcome, RunnerError> {
        self.ensure_open()?;
        self.observe_sequence(event.sequence())?;
        self.dispatcher.dispatch_event(event).map_err(RunnerError::Dispatch)
    }

    /// Construct and route one command for a registered callback token.
    pub fn route_command(
        &mut self,
        token: CallbackToken,
        command: impl AsRef<str>,
        outcome: CommandOutcome,
    ) -> Result<DispatchOutcome, RunnerError> {
        self.ensure_open()?;
        let command = BoundedText::try_from_str(command.as_ref(), MAX_TEXT_BYTES)
            .map_err(ProtocolError::from)
            .map_err(RunnerError::Protocol)?;
        let sequence = self.reserve_sequence()?;
        self.dispatcher
            .dispatch_event(SemanticEvent::Command {
                sequence,
                target: None,
                token,
                command,
                outcome,
            })
            .map_err(RunnerError::Dispatch)
    }

    /// Execute one bounded owner-thread turn at an injected monotonic timestamp.
    ///
    /// The caller supplies time so parser timeout behavior remains deterministic
    /// in headless and PTY tests. At most one byte read, one parser feed, the
    /// configured callback budget, and the configured output/event drains occur.
    pub fn step_at(&mut self, at_ms: u64) -> Result<RunnerStep, RunnerError> {
        self.ensure_open()?;
        let mut step = RunnerStep::default();
        let mut semantic = Vec::new();

        let advanced = self.parser.advance(at_ms);
        self.collect_records(advanced, &mut step, &mut semantic)?;
        if !self.input_closed && !self.exit_requested {
            self.read_records(at_ms, &mut step, &mut semantic)?;
        }

        self.finish_step(step, semantic, true)
    }

    pub(super) fn finish_step(
        &mut self,
        mut step: RunnerStep,
        semantic: Vec<SemanticEvent>,
        drains_output: bool,
    ) -> Result<RunnerStep, RunnerError> {
        if !semantic.is_empty() {
            let admitted = self.dispatcher.enqueue_events(semantic)?;
            step.dispatch.accepted = admitted.accepted;
            step.dispatch.ignored = admitted.ignored;
        }
        let dispatched = self.dispatcher.dispatch_with_limit(self.config.dispatch_per_step)?;
        step.dispatch.stale = dispatched.stale;
        step.dispatch.dispatched = dispatched.dispatched;
        step.dispatch.pending = dispatched.pending;
        step.dispatch.commands_accepted = dispatched.commands_accepted;
        step.dispatch.commands_rejected = dispatched.commands_rejected;
        step.dispatch.commands_cancelled = dispatched.commands_cancelled;

        if drains_output {
            let output = self.drain_output()?;
            step.output_bytes = output.bytes;
            step.output_frames = output.frames;
            step.output_pending_bytes = output.pending_bytes;
            if output.pending_bytes == 0 {
                step.events = self.drain_events(self.config.event_drain_per_step)?;
            }
        }
        step.exit_requested = self.exit_requested;
        Ok(step)
    }

    pub(super) fn collect_records(
        &mut self,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        step: &mut RunnerStep,
        semantic: &mut Vec<SemanticEvent>,
    ) -> Result<(), RunnerError> {
        for record in records {
            let assembled = self.assembler.assemble(record)?;
            match &assembled {
                AssembledInput::Protocol(events) => {
                    for event in events {
                        self.observe_sequence(event.sequence())?;
                        semantic.push(event.clone());
                    }
                }
                AssembledInput::Terminal { sequence, event } => {
                    self.observe_sequence(*sequence)?;
                    if requests_exit(event) {
                        self.exit_requested = true;
                    }
                }
            }
            step.inputs.push(assembled);
        }
        Ok(())
    }

    fn observe_sequence(&mut self, sequence: EventSequence) -> Result<(), RunnerError> {
        let next = sequence.get().checked_add(1).ok_or(RunnerError::EventSequenceExhausted)?;
        if next > self.next_sequence {
            self.next_sequence = next;
        }
        Ok(())
    }

    fn reserve_sequence(&mut self) -> Result<EventSequence, RunnerError> {
        let sequence = EventSequence::new(self.next_sequence)
            .map_err(|_| RunnerError::EventSequenceExhausted)?;
        self.next_sequence =
            self.next_sequence.checked_add(1).ok_or(RunnerError::EventSequenceExhausted)?;
        Ok(sequence)
    }

    pub(super) fn ensure_open(&self) -> Result<(), RunnerError> {
        if self.closed { Err(RunnerError::Closed) } else { Ok(()) }
    }
}

fn requests_exit(event: &InputEvent) -> bool {
    match event {
        InputEvent::Eof => true,
        InputEvent::Signal(signal) => matches!(
            signal,
            TerminalSignal::Interrupt
                | TerminalSignal::Terminate
                | TerminalSignal::Quit
                | TerminalSignal::Hangup
        ),
        _ => false,
    }
}
