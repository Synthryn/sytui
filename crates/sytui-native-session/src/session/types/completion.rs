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
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
    /// Acquire or release native mouse reporting.
    MouseModeLease(NativeMouseModeLeaseCommand),
    /// Write one complete control sequence for this terminal generation.
    SequenceWrite { generation: ProbeGeneration, payload: Vec<u8> },
    /// Change a split footer: its height, the rows above it, or the scrollback.
    SplitFooter { generation: ProbeGeneration, operation: SplitFooterOp },
    /// Release the terminal for job-control suspend, or take it back on continue.
    Suspend { generation: ProbeGeneration, suspended: bool },
}

/// One split-footer operation, run on the worker in order with frames.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SplitFooterOp {
    /// Set the footer height in rows.
    SetRows(u16),
    /// Append rows above the footer.
    WriteAbove(Vec<String>),
    /// Clear the screen and scrollback.
    ClearScrollback,
}

impl SplitFooterOp {
    /// Bytes this operation queues, never zero.
    pub(crate) fn len(&self) -> usize {
        match self {
            Self::SetRows(_) | Self::ClearScrollback => 1,
            Self::WriteAbove(rows) => rows.iter().map(|row| row.len() + 2).sum(),
        }
    }
}

impl NativeTerminalControl {
    pub(crate) fn generation(&self) -> &ProbeGeneration {
        match self {
            Self::MouseModeLease(command) => command.generation(),
            Self::SequenceWrite { generation, .. }
            | Self::SplitFooter { generation, .. }
            | Self::Suspend { generation, .. } => generation,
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
                "native mouse mode command did not complete before the deadline",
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

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn disconnected_error(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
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
    /// A generation-fenced control write on the frame worker.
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
    /// An admission that could not be routed after a terminal recovery
    /// failure. Keep its sequence and admission witness so the host can
    /// settle the originating input operation instead of losing it.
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
