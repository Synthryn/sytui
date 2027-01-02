//! Work the session queues for its worker: pending commits and inputs, and in-flight identities.

use super::super::{
    Arc, AuthoritySnapshot, BindingError, BindingResult, CompactNativeAppliedCommit, HitTestIndex,
    HitTestResult, InputEvent, MutationBatch, ProtocolSemanticEvent, TerminalInputEvent,
};
use super::{CommitContext, ViewportSnapshot, pending_input_resident_bytes};
use sytui_engine::CompositeFrame;

#[derive(Debug)]
pub(crate) struct PendingCommit {
    pub(crate) batch: MutationBatch,
    pub(crate) context: CommitContext,
    pub(crate) viewport: ViewportSnapshot,
    pub(crate) transaction: u64,
    pub(crate) recovery_for: Option<u64>,
    pub(crate) resident_bytes: usize,
    pub(crate) rich_resident_bytes: usize,
}

/// A read of the engine, which the worker owns, that a blocked caller waits for.
#[derive(Debug)]
pub(crate) enum EngineRead {
    /// Paint one detached subtree.
    DetachedPaint {
        handle: sytui_protocol::HostHandle,
        columns: u16,
        reply: std::sync::mpsc::SyncSender<BindingResult<Vec<String>>>,
    },
    /// Read the computed style values of one node.
    ComputedStyle {
        handle: sytui_protocol::HostHandle,
        reply: std::sync::mpsc::SyncSender<BindingResult<Vec<crate::NativeComputedStyleProperty>>>,
    },
}

#[derive(Debug, Clone)]
pub(crate) struct PendingInput {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    /// When the record reached the session, for judging a terminal reply by the time it was sent.
    pub(crate) arrived_at_ms: Option<u64>,
    pub(crate) input_offset: Option<u64>,
    pub(crate) sequence: u64,
    pub(crate) target: Option<InputTarget>,
    pub(crate) hit_test: Option<HitTestResult>,
    /// The pointer is on a screen row the app does not draw: whatever row it reports, it is on
    /// nothing.
    pub(crate) off_view: bool,
    /// The host has it already, from a wait for a stopped terminal: only the terminal half is left.
    pub(crate) handed_on: bool,
    pub(crate) admission_id: u64,
    pub(crate) transaction: u64,
    pub(crate) context: Arc<CommitContext>,
    /// Bytes `context` holds. The queue charges one shared context once, not once per input.
    pub(crate) context_bytes: usize,
    /// Bytes of this input alone, without `context`.
    pub(crate) resident_bytes: usize,
}

impl PendingInput {
    /// Whether the terminal may take its graphics answer back with this input. What a user types,
    /// points at or pastes says nothing about it.
    pub(crate) fn may_answer(&self) -> bool {
        !matches!(
            self.record.event,
            InputEvent::Text(_)
                | InputEvent::Key(_)
                | InputEvent::Paste(_)
                | InputEvent::Mouse(_)
                | InputEvent::Focus(_)
                | InputEvent::Composition { .. }
        )
    }

    /// Where in its cell a pointer record points, in 256ths across and down.
    pub(crate) fn cell_offset(&self) -> (u8, u8) {
        match &self.record.event {
            InputEvent::Mouse(mouse) => (mouse.offset_column, mouse.offset_row),
            _ => (0, 0),
        }
    }
}

#[derive(Debug)]
pub(crate) enum InFlightWork {
    // `published` changes under the session lock in the same section as the
    // completion is queued, so panic recovery never duplicates a settled item.
    Commit {
        transaction: u64,
        resident_bytes: usize,
        published: bool,
    },
    Input {
        identity: InFlightInputIdentity,
        /// What the host is told, should a stopped terminal hold the worker up over this input.
        waiting: Option<Box<PendingInput>>,
        published: bool,
        retain_pending: bool,
    },
    HostRouteBinding {
        resident_bytes: usize,
    },
    TerminalControl {
        completion: std::sync::mpsc::SyncSender<crate::BindingResult<()>>,
        resident_bytes: usize,
    },
}

#[derive(Debug)]
pub(crate) struct InFlightInputIdentity {
    session_generation: u64,
    route_generation: String,
    sequence: u64,
    admission_id: u64,
    transaction: u64,
    pub(crate) context: Arc<CommitContext>,
    pub(crate) context_bytes: usize,
    resident_bytes: usize,
}

impl InFlightInputIdentity {
    pub(crate) fn from_pending(pending: &PendingInput) -> Self {
        Self {
            session_generation: pending.record.session_generation,
            route_generation: pending.record.route_generation.clone(),
            sequence: pending.sequence,
            admission_id: pending.admission_id,
            transaction: pending.transaction,
            context: Arc::clone(&pending.context),
            context_bytes: pending.context_bytes,
            resident_bytes: pending.resident_bytes,
        }
    }

    pub(crate) fn into_unavailable_pending(self) -> PendingInput {
        PendingInput {
            protocol_event: None,
            record: TerminalInputEvent {
                session_generation: self.session_generation,
                route_generation: self.route_generation,
                event: InputEvent::Eof,
            },
            arrived_at_ms: None,
            input_offset: None,
            sequence: self.sequence,
            target: None,
            hit_test: None,
            off_view: false,
            handed_on: false,
            admission_id: self.admission_id,
            transaction: self.transaction,
            context_bytes: 0,
            context: Arc::new(CommitContext {
                scene_revision: self.context.scene_revision,
                root_epoch: self.context.root_epoch,
                ..CommitContext::default()
            }),
            resident_bytes: self.resident_bytes,
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct AssembledInputRecord {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    pub(crate) input_offset: Option<u64>,
    pub(crate) sequence: u64,
}

pub(crate) fn pending_inputs_from_records(
    records: Vec<AssembledInputRecord>,
    admission_id: u64,
    transaction: u64,
    context: &Arc<CommitContext>,
    context_bytes: usize,
) -> BindingResult<Vec<PendingInput>> {
    let mut pending = Vec::with_capacity(records.len());
    for record in records {
        let resident_bytes =
            pending_input_resident_bytes(record.protocol_event.as_ref(), &record.record)?;
        pending.push(PendingInput {
            protocol_event: record.protocol_event,
            record: record.record,
            arrived_at_ms: crate::terminal::input_arrival_ms(),
            input_offset: record.input_offset,
            sequence: record.sequence,
            target: None,
            hit_test: None,
            off_view: false,
            handed_on: false,
            admission_id,
            transaction,
            context: Arc::clone(context),
            context_bytes,
            resident_bytes,
        });
    }
    Ok(pending)
}

pub(crate) fn pending_input_records_resident_bytes(
    records: &[AssembledInputRecord],
) -> BindingResult<usize> {
    records.iter().try_fold(0usize, |total, record| {
        let resident_bytes =
            pending_input_resident_bytes(record.protocol_event.as_ref(), &record.record)?;
        total.checked_add(resident_bytes).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })
    })
}

#[derive(Debug, Clone)]
pub(crate) struct InputTarget {
    pub(crate) session: u64,
    pub(crate) node: u64,
    pub(crate) generation: u64,
}

#[derive(Clone, Copy)]
pub(crate) struct NativeHitTestWitness {
    pub(crate) sequence: u64,
    pub(crate) admission_id: Option<u64>,
    pub(crate) transaction: u64,
    pub(crate) session_generation: u64,
    pub(crate) scene_revision: u64,
    pub(crate) root_epoch: u64,
    pub(crate) pointer_id: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct AppliedCommit {
    pub(crate) transaction: u64,
    pub(crate) context: Arc<CommitContext>,
    /// Resident bytes `context` costs one pending input; computed once per commit.
    pub(crate) context_allocated_bytes: usize,
    pub(crate) hit_test: HitTestIndex,
    /// The frame as it was composed and sent.
    pub(crate) shown: CompositeFrame,
    pub(crate) applied: Arc<CompactNativeAppliedCommit>,
    pub(crate) applied_resident_bytes: usize,
    pub(crate) observable_text_bytes: usize,
    pub(crate) observables: AuthoritySnapshot,
}

#[derive(Debug, Clone)]
pub(crate) struct OutputRecord {
    pub(crate) transaction: u64,
    pub(crate) frame: String,
    pub(crate) root_epoch: u64,
    pub(crate) bytes: Vec<u8>,
    pub(crate) offset: usize,
}

/// A bounded byte range of one commit-framed output record.
#[derive(Debug)]
pub struct NativeOutputChunkData {
    /// Output bytes of this chunk.
    pub bytes: Vec<u8>,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Logical frame identity.
    pub frame: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Offset of this chunk within the record.
    pub offset: u32,
    /// Total size of the record.
    pub total: u32,
}

pub(crate) fn output_chunk_metadata(record: &OutputRecord) -> BindingResult<NativeOutputChunkData> {
    Ok(NativeOutputChunkData {
        bytes: record.bytes[record.offset..].to_vec(),
        transaction: record.transaction.to_string(),
        frame: record.frame.clone(),
        root_epoch: record.root_epoch.to_string(),
        offset: u32::try_from(record.offset)
            .map_err(|_| BindingError::internal("native output offset exceeds Node-API range"))?,
        total: u32::try_from(record.bytes.len())
            .map_err(|_| BindingError::internal("native output size exceeds Node-API range"))?,
    })
}
