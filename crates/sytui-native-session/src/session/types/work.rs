use super::super::*;
use super::*;

#[derive(Debug, Clone)]
pub(crate) struct PendingCommit {
    pub(crate) batch: MutationBatch,
    pub(crate) context: CommitContext,
    pub(crate) viewport: ViewportSnapshot,
    pub(crate) transaction: u64,
    pub(crate) recovery_for: Option<u64>,
    pub(crate) pixel_authority_epoch: u64,
    pub(crate) resident_bytes: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct PendingInput {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    pub(crate) sequence: u64,
    pub(crate) target: Option<InputTarget>,
    pub(crate) hit_test: Option<HitTestResult>,
    pub(crate) admission_id: u64,
    pub(crate) transaction: u64,
    pub(crate) context: CommitContext,
    pub(crate) pixel_authority_epoch: u64,
    pub(crate) resident_bytes: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct AssembledInputRecord {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    pub(crate) sequence: u64,
}

pub(crate) fn pending_inputs_from_records(
    records: Vec<AssembledInputRecord>,
    admission_id: u64,
    transaction: u64,
    context: &CommitContext,
) -> BindingResult<Vec<PendingInput>> {
    let mut pending = Vec::with_capacity(records.len());
    for record in records {
        let item = PendingInput {
            protocol_event: record.protocol_event,
            record: record.record,
            sequence: record.sequence,
            target: None,
            hit_test: None,
            admission_id,
            transaction,
            context: context.clone(),
            pixel_authority_epoch: 0,
            resident_bytes: 0,
        };
        let resident_bytes = pending_input_resident_bytes(&item)?;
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
    pub(crate) context: CommitContext,
    pub(crate) hit_test: HitTestIndex,
    pub(crate) applied: Arc<CompactNativeAppliedCommit>,
    pub(crate) applied_resident_bytes: usize,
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
