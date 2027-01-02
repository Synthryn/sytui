//! Presentation completion, terminal control and input drain types of the session.

use super::super::input::{native_input_event, native_input_unavailable_event};
use super::super::{
    Arc, BindingError, BindingResult, CURRENT_PROTOCOL_REVISION, CompactNativeAppliedCommit,
    CompactNativeEvent, EventBatch, Mutex, NativeInputAdmission, NativeInputEvent,
    NativeWorkerCompletionReceipt, ProbeGeneration, ProtocolSemanticEvent,
};
use super::{
    COMPLETION_WAIT_TIMEOUT, NativeHostRouteWitness, PendingCommit, PendingInput, SessionState,
    output_recovery_error,
};
use crate::session::types::lock_state;
use std::sync::mpsc::{Receiver, RecvTimeoutError};

pub(crate) struct PreparedPresentation {
    pub(crate) transaction: u64,
    pub(crate) decision: Option<(bool, std::sync::mpsc::Sender<BindingResult<()>>)>,
}

/// Completion of a Rust-owned prepared frame presentation or discard.
#[derive(Debug)]
pub struct NativePresentationCompletion {
    pub(crate) receiver: Receiver<BindingResult<()>>,
}

impl NativePresentationCompletion {
    /// Wait for the native worker to finish presentation or discard.
    ///
    /// # Errors
    ///
    /// Returns the native output error or a worker/disposal interruption.
    pub fn wait_handle(&self) -> BindingResult<()> {
        self.receiver.recv().map_err(|_| {
            BindingError::invalid_state("native presentation interrupted by worker disposal")
        })?
    }
}

/// A generation-fenced command for native physical mouse reporting.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum NativeMouseModeLeaseCommand {
    /// Enable any-motion tracking and SGR mouse encoding for this terminal generation.
    Acquire(ProbeGeneration),
    /// Disable any-motion tracking and SGR mouse encoding for this terminal generation.
    Release(ProbeGeneration),
}

/// A terminal control write serialized with frames on the native worker.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum NativeTerminalControl {
    MouseModeLease(NativeMouseModeLeaseCommand),
    SequenceWrite { generation: ProbeGeneration, payload: Vec<u8> },
    SplitFooter { generation: ProbeGeneration, operation: SplitFooterOp },
    Suspend { generation: ProbeGeneration, suspended: bool },
    ReplayModes { generation: ProbeGeneration, resized: bool },
}

/// One split-footer operation, run on the worker in order with frames.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SplitFooterOp {
    /// Set the footer height in rows.
    SetRows(u16),
    /// Append rows above the footer.
    WriteAbove {
        /// The rows, each a line of its own.
        rows: Vec<String>,
        /// The caller's number for this write, higher than those before, to ask about it later.
        ticket: Option<u32>,
        /// Set for views held out of a frame: the frame is drawn in the same write.
        hand_over: Option<HandOver>,
    },
    /// Lay rows written above the footer out again. `replaced` are those still right above it,
    /// to be swapped for `rows[kept..]`; when either set does not fit on screen, or `replaced`
    /// is `None`, the screen and scrollback are cleared and all of `rows` written again.
    RewriteAbove {
        /// Rows from earlier writes as they are on screen now; `None` when they cannot be told.
        replaced: Option<Vec<String>>,
        /// Every retained row at the new width.
        rows: Vec<String>,
        /// How many of `rows` scrollback keeps as they are.
        kept: usize,
    },
    /// Clear the screen and scrollback.
    ClearScrollback,
}

/// Rows that were in the footer, or never on the screen, until the frame they are painted from.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HandOver {
    /// The height of the footer in the last frame.
    pub footer_rows: u16,
    /// The last transaction whose views are printed with this.
    pub transaction: u64,
}

/// The numbered writes the terminal took, as runs without a gap: few are refused.
#[derive(Debug, Default)]
pub(crate) struct WrittenTickets(Vec<std::ops::RangeInclusive<u32>>);

impl WrittenTickets {
    pub(crate) fn add(&mut self, ticket: u32) {
        match self.0.last_mut() {
            Some(run) if run.end().checked_add(1) == Some(ticket) => *run = *run.start()..=ticket,
            _ => self.0.push(ticket..=ticket),
        }
    }

    pub(crate) fn contains(&self, ticket: u32) -> bool {
        self.0.iter().rev().any(|run| run.contains(&ticket))
    }
}

impl SplitFooterOp {
    pub(crate) fn len(&self) -> usize {
        match self {
            Self::SetRows(_) | Self::ClearScrollback => 1,
            // No rows are work too: the ones they replace go away.
            Self::WriteAbove { rows, .. } | Self::RewriteAbove { rows, .. } => {
                rows.iter().map(|row| row.len() + 2).sum::<usize>().max(1)
            }
        }
    }
}

impl NativeTerminalControl {
    pub(crate) fn generation(&self) -> &ProbeGeneration {
        match self {
            Self::MouseModeLease(command) => command.generation(),
            Self::SequenceWrite { generation, .. }
            | Self::SplitFooter { generation, .. }
            | Self::Suspend { generation, .. }
            | Self::ReplayModes { generation, .. } => generation,
        }
    }
}

impl NativeMouseModeLeaseCommand {
    pub(crate) fn generation(&self) -> &ProbeGeneration {
        match self {
            Self::Acquire(generation) | Self::Release(generation) => generation,
        }
    }

    pub(crate) const fn enabled(&self) -> bool {
        matches!(self, Self::Acquire(_))
    }
}

/// Completion for a queued native terminal control write (mouse mode, clipboard).
///
/// Waiting completes only after the terminal worker writes and flushes the
/// command, or returns an error when the command cannot complete.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeTerminalControlCompletion {
    receiver: Receiver<BindingResult<()>>,
    state: Arc<Mutex<SessionState>>,
}

impl NativeTerminalControlCompletion {
    pub(crate) fn new(
        receiver: Receiver<BindingResult<()>>,
        state: Arc<Mutex<SessionState>>,
    ) -> Self {
        Self { receiver, state }
    }

    /// Wait for terminal output completion.
    ///
    /// # Errors
    ///
    /// Returns the terminal write error, worker/lifecycle failure, or a bounded
    /// timeout when the worker does not acknowledge before its deadline. A timeout does not
    /// cancel the command; call again to continue waiting.
    pub fn wait_handle(&self) -> BindingResult<()> {
        match self.receiver.recv_timeout(COMPLETION_WAIT_TIMEOUT) {
            Ok(result) => result,
            Err(RecvTimeoutError::Timeout) => Err(BindingError::invalid_state(
                "native terminal command did not complete before the deadline",
            )),
            Err(RecvTimeoutError::Disconnected) => self.disconnected_error(),
        }
    }

    /// Wait until the worker settles this command, treating bounded receive timeouts as
    /// intermediate waits rather than command failures.
    ///
    /// # Errors
    ///
    /// Returns the terminal write error, worker/lifecycle failure, or a poisoned session lock.
    pub fn wait_until_complete_handle(&self) -> BindingResult<()> {
        loop {
            match self.receiver.recv_timeout(COMPLETION_WAIT_TIMEOUT) {
                Ok(result) => return result,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return self.disconnected_error(),
            }
        }
    }

    fn disconnected_error(&self) -> BindingResult<()> {
        let state = lock_state(&self.state)?;
        if state.disposed {
            Err(BindingError::invalid_state("native session is already disposed"))
        } else if let Some(error) = state.worker_failure.clone() {
            Err(error)
        } else if state.output_desynchronized {
            Err(output_recovery_error())
        } else {
            Err(BindingError::internal(
                "native mouse mode command ended without an acknowledgement",
            ))
        }
    }
}

#[derive(Debug)]
pub(crate) enum PendingWork {
    Commit(PendingCommit),
    Input(PendingInput),
    Resize {
        pending: PendingInput,
        columns: u16,
        rows: u16,
        /// The terminal already has this size, so no probe in flight is stale.
        unchanged: bool,
    },
    HostRouteBinding {
        witness: Option<NativeHostRouteWitness>,
        generation: ProbeGeneration,
        resident_bytes: usize,
    },
    TerminalControl {
        command: NativeTerminalControl,
        completion: std::sync::mpsc::SyncSender<BindingResult<()>>,
        resident_bytes: usize,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct CommitFailure {
    pub(crate) error: BindingError,
    pub(crate) transaction: Option<u64>,
    pub(crate) recovery_required: bool,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct WorkerCompletionReceiptState {
    pub(crate) receipt: NativeWorkerCompletionReceipt,
    pub(crate) ready_signaled: bool,
    pub(crate) ready_publication_micros: Option<u64>,
}

#[derive(Debug)]
pub(crate) enum CompletedCommit {
    Event { event: Box<CompactNativeEvent>, resident_bytes: usize, applied_resident_bytes: usize },
    Error(CommitFailure),
}

impl CompletedCommit {
    pub(crate) fn resident_bytes(&self) -> usize {
        match self {
            Self::Event { resident_bytes, .. } => *resident_bytes,
            Self::Error(_) => 0,
        }
    }

    pub(crate) fn applied(&self) -> Option<&Arc<CompactNativeAppliedCommit>> {
        match self {
            Self::Event { event, .. } => event.applied.as_ref(),
            Self::Error(_) => None,
        }
    }
}

#[derive(Debug)]
pub(crate) enum CompletedInput {
    Event(Box<PendingInput>),
    Error(BindingError),
    /// Could not be routed after a failed terminal recovery; kept so the host can still settle it.
    Unavailable(Box<PendingInput>),
}

#[derive(Debug, Clone)]
pub(crate) enum InputDrainEntry {
    Event(PendingInput),
    Unavailable(PendingInput),
}

impl InputDrainEntry {
    pub(crate) fn pending(&self) -> &PendingInput {
        match self {
            Self::Event(pending) | Self::Unavailable(pending) => pending,
        }
    }

    pub(crate) fn protocol_event(&self) -> Option<ProtocolSemanticEvent> {
        match self {
            Self::Event(pending) => pending.protocol_event.clone(),
            Self::Unavailable(_) => None,
        }
    }

    pub(crate) fn native_event(&self) -> BindingResult<NativeInputEvent> {
        match self {
            Self::Event(pending) => native_input_event(pending),
            Self::Unavailable(pending) => native_input_unavailable_event(pending),
        }
    }
}

/// Bytes and events drained from the input queue.
#[derive(Debug)]
pub struct InputDrain {
    /// Terminal bytes drained.
    pub bytes: Vec<u8>,
    /// Admission watermarks, one per event.
    pub admissions: Vec<NativeInputAdmission>,
    /// Events drained.
    pub events: Vec<NativeInputEvent>,
}

pub(crate) fn input_drain_snapshot(
    state: &SessionState,
    maximum: usize,
) -> BindingResult<InputDrain> {
    state.ensure_input_drain_available()?;
    let count = maximum.min(state.completed_input.len());
    if let Some(CompletedInput::Error(error)) = state.completed_input.front().filter(|_| count > 0)
    {
        return Err(error.clone());
    }
    let selected = state
        .completed_input
        .iter()
        .take(count)
        .map_while(|result| match result {
            CompletedInput::Event(pending) => Some(InputDrainEntry::Event((**pending).clone())),
            CompletedInput::Unavailable(pending) => {
                Some(InputDrainEntry::Unavailable((**pending).clone()))
            }
            CompletedInput::Error(_) => None,
        })
        .collect::<Vec<_>>();
    let batch = EventBatch::new(
        CURRENT_PROTOCOL_REVISION,
        selected.iter().filter_map(InputDrainEntry::protocol_event).collect(),
    )
    .map_err(|error| {
        BindingError::internal(format!("native input event batch failed validation: {error}"))
    })?;
    let bytes = batch.encode().map_err(|error| {
        BindingError::internal(format!("native input event batch failed encoding: {error}"))
    })?;
    let admissions = selected
        .iter()
        .map(|entry| {
            let pending = entry.pending();
            NativeInputAdmission {
                sequence: pending.sequence.to_string(),
                admission_id: Some(pending.admission_id.to_string()),
                transaction: pending.transaction.to_string(),
                scene_revision: pending.context.scene_revision.to_string(),
                root_epoch: pending.context.root_epoch.to_string(),
            }
        })
        .collect();
    let events =
        selected.iter().map(InputDrainEntry::native_event).collect::<BindingResult<Vec<_>>>()?;
    Ok(InputDrain { bytes, admissions, events })
}

/// Acknowledgement of one physical input admission.
#[derive(Debug)]
pub struct InputFeedAck {
    /// Number of events the feed produced.
    pub count: u32,
    /// Admission identifier assigned to the feed, when events were admitted.
    pub admission_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::WrittenTickets;

    #[test]
    fn a_refused_write_is_told_from_the_ones_around_it() {
        let mut written = WrittenTickets::default();
        for ticket in [1, 2, 4, 5] {
            written.add(ticket);
        }
        assert_eq!(
            (1..=6).filter(|&ticket| written.contains(ticket)).collect::<Vec<_>>(),
            [1, 2, 4, 5]
        );
    }
}
