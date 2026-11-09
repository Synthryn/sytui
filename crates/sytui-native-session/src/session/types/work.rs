use super::super::*;
use super::*;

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

#[derive(Debug, Clone)]
pub(crate) struct PendingInput {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    pub(crate) input_offset: Option<u64>,
    pub(crate) sequence: u64,
    pub(crate) target: Option<InputTarget>,
    pub(crate) hit_test: Option<HitTestResult>,
    pub(crate) admission_id: u64,
    pub(crate) transaction: u64,
    pub(crate) context: Arc<CommitContext>,
    pub(crate) resident_bytes: usize,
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
    scene_revision: u64,
    root_epoch: u64,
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
            scene_revision: pending.context.scene_revision,
            root_epoch: pending.context.root_epoch,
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
            input_offset: None,
            sequence: self.sequence,
            target: None,
            hit_test: None,
            admission_id: self.admission_id,
            transaction: self.transaction,
            context: Arc::new(CommitContext {
                scene_revision: self.scene_revision,
                root_epoch: self.root_epoch,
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
    context_allocated_bytes: usize,
) -> BindingResult<Vec<PendingInput>> {
    let mut pending = Vec::with_capacity(records.len());
    for record in records {
        let item = PendingInput {
            protocol_event: record.protocol_event,
            record: record.record,
            input_offset: record.input_offset,
            sequence: record.sequence,
            target: None,
            hit_test: None,
            admission_id,
            transaction,
            context: Arc::clone(context),
            resident_bytes: 0,
        };
        // Charge exactly what the admission reserved for the shared context; a
        // mismatch would leak queue bytes on release.
        let resident_bytes = pending_input_resident_bytes_with_context_allocated_bytes(
            item.protocol_event.as_ref(),
            &item.record,
            context_allocated_bytes,
        )?;
        pending.push(PendingInput { resident_bytes, ..item });
    }
    Ok(pending)
}

pub(crate) fn pending_input_records_resident_bytes(
    records: &[AssembledInputRecord],
    context_allocated_bytes: usize,
) -> BindingResult<usize> {
    records.iter().try_fold(0usize, |total, record| {
        let resident_bytes = pending_input_resident_bytes_with_context_allocated_bytes(
            record.protocol_event.as_ref(),
            &record.record,
            context_allocated_bytes,
        )?;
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
    pub(crate) applied: Arc<CompactNativeAppliedCommit>,
    pub(crate) applied_resident_bytes: usize,
    pub(crate) observable_text_bytes: usize,
    pub(crate) observables: NativeAuthoritySnapshot,
}

#[derive(Debug, Clone)]
pub(crate) struct OutputRecord {
    pub(crate) transaction: u64,
    pub(crate) frame: String,
    pub(crate) root_epoch: u64,
    pub(crate) bytes: Vec<u8>,
    pub(crate) offset: usize,
}

pub struct NativeOutputChunkData {
    pub bytes: Vec<u8>,
    pub transaction: String,
    pub frame: String,
    pub root_epoch: String,
    pub offset: u32,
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
