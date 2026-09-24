use super::super::input::{native_input_event, native_input_unavailable_event};
use super::super::*;
use super::*;

#[derive(Debug)]
pub(crate) enum PendingWork {
    Commit(PendingCommit),
    Input(PendingInput),
    Resize {
        pending: PendingInput,
        columns: u16,
        rows: u16,
    },
    HostRouteBinding {
        witness: Option<NativeHostRouteWitness>,
        generation: ProbeGeneration,
        pixel_authority_epoch: u64,
        resident_bytes: usize,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct CommitFailure {
    pub(crate) error: BindingError,
    pub(crate) transaction: Option<u64>,
    pub(crate) recovery_required: bool,
}

#[cfg(feature = "standalone")]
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

#[derive(Debug)]
pub struct InputDrain {
    pub bytes: Vec<u8>,
    pub admissions: Vec<NativeInputAdmission>,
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

#[derive(Debug)]
pub struct InputFeedAck {
    pub count: u32,
    pub admission_id: Option<String>,
}
