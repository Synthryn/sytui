//! JSON forms of readiness receipts, acknowledgements and worker completions.

use super::super::{
    CommitAck, MAX_READINESS_RESIDENT_BYTES, NativeWorkerCompletionReceipt, ReadinessAckIdentity,
    ReadinessAckRequest, ReadinessProbe, ReadinessProbeReceipt, RequestError, Value, json,
    serialize_json_capped, sha256,
};

pub(crate) fn commit_ack_json(ack: &CommitAck) -> Value {
    json!({ "accepted": ack.accepted, "transaction": ack.transaction, "queued": ack.queued, "woke": ack.woke })
}

pub(crate) fn readiness_receipt_json(receipt: &ReadinessProbeReceipt) -> Value {
    json!({
        "transaction": receipt.transaction,
        "readinessReadCount": receipt.readiness_read_count,
        "firstReadyEdgeCount": u64::from(receipt.first_ready_edge_micros.is_some()),
        "firstReadyEdgeMicros": receipt.first_ready_edge_micros,
        "workerReadyPublicationCount": u64::from(receipt.worker_ready_publication_micros.is_some()),
        "workerReadyPublicationMicros": receipt.worker_ready_publication_micros,
        "drainBatchCount": receipt.drain_batch_count,
        "drainEventCount": receipt.drain_event_count,
        "drainDecodeCount": receipt.drain_decode_count,
        "workerPhases": receipt.worker_completion.as_ref().map(worker_completion_json),
    })
}

pub(crate) fn worker_completion_json(receipt: &NativeWorkerCompletionReceipt) -> Value {
    let candidates = [
        ("apply", receipt.apply_micros),
        ("style", receipt.style_micros),
        ("layout", receipt.layout_micros),
        ("composition", receipt.composition_micros),
        ("damage", receipt.damage_micros),
        ("output", receipt.output_micros),
        ("receipt", receipt.receipt_micros),
        ("scheduling", receipt.scheduling_micros),
    ];
    let dominant = candidates
        .into_iter()
        .reduce(|current, candidate| if candidate.1 > current.1 { candidate } else { current })
        .unwrap_or(("apply", 0));
    json!({
        "applyMicros": receipt.apply_micros,
        "styleMicros": receipt.style_micros,
        "layoutMicros": receipt.layout_micros,
        "compositionMicros": receipt.composition_micros,
        "damageMicros": receipt.damage_micros,
        "outputMicros": receipt.output_micros,
        "receiptMicros": receipt.receipt_micros,
        "schedulingMicros": receipt.scheduling_micros,
        "totalMicros": receipt.total_micros(),
        "dominantSubphase": dominant.0,
        "dominantMicros": dominant.1,
    })
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn readiness_receipt_cursor(value: Option<&Value>) -> Result<usize, RequestError> {
    let Some(value) = value else { return Ok(0) };
    let number = match value {
        Value::String(value) => value
            .parse::<u64>()
            .map_err(|_| RequestError::invalid("readiness receipt cursor must be a uint64"))?,
        Value::Number(value) => value
            .as_u64()
            .ok_or_else(|| RequestError::invalid("readiness receipt cursor must be a uint64"))?,
        _ => return Err(RequestError::invalid("readiness receipt cursor must be a uint64")),
    };
    usize::try_from(number)
        .map_err(|_| RequestError::invalid("readiness receipt cursor exceeds the host bound"))
}

pub(crate) fn parse_readiness_ack(
    value: Option<&Value>,
) -> Result<ReadinessAckRequest, RequestError> {
    let Some(value) = value else {
        return Ok(ReadinessAckRequest {
            identity: None,
            failure_after_batches: None,
            drain_only: false,
        });
    };
    let Value::Object(object) = value else {
        if value.as_bool() == Some(true) {
            return Ok(ReadinessAckRequest {
                identity: None,
                failure_after_batches: None,
                drain_only: true,
            });
        }
        return Err(RequestError::invalid("readiness acknowledgement must be an object"));
    };
    for key in object.keys() {
        if !matches!(key.as_str(), "cursor" | "pageHash" | "streamHash" | "failAfterBatches") {
            return Err(RequestError::invalid("readiness acknowledgement field is unsupported"));
        }
    }
    let cursor = readiness_receipt_cursor(object.get("cursor"))?;
    let page_hash = object
        .get("pageHash")
        .and_then(Value::as_str)
        .ok_or_else(|| RequestError::invalid("readiness acknowledgement page hash is missing"))?;
    let stream_hash = object
        .get("streamHash")
        .and_then(Value::as_str)
        .ok_or_else(|| RequestError::invalid("readiness acknowledgement stream hash is missing"))?;
    if !is_sha256_hex(page_hash) || !is_sha256_hex(stream_hash) {
        return Err(RequestError::invalid("readiness acknowledgement hash is invalid"));
    }
    let failure_after_batches = object
        .get("failAfterBatches")
        .map(|value| {
            value
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .filter(|value| *value > 0)
                .ok_or_else(|| {
                    RequestError::invalid("readiness acknowledgement failure point is invalid")
                })
        })
        .transpose()?;
    Ok(ReadinessAckRequest {
        identity: Some(ReadinessAckIdentity {
            cursor,
            page_hash: page_hash.to_owned(),
            stream_hash: stream_hash.to_owned(),
        }),
        failure_after_batches,
        drain_only: false,
    })
}

pub(crate) fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn readiness_receipt_hash(receipts: &[Value]) -> Result<String, RequestError> {
    // Polling counts and edge latency remain per-receipt evidence, not stream identity.
    let structural = receipts.iter().map(readiness_receipt_structural_json).collect::<Vec<_>>();
    let bytes = serialize_json_capped(
        &Value::Array(structural),
        MAX_READINESS_RESIDENT_BYTES,
        "readiness receipt stream",
    )?;
    Ok(sha256(&bytes))
}

pub(crate) fn readiness_prefix_hash(
    probe: &ReadinessProbe,
    count: usize,
) -> Result<String, RequestError> {
    let values = probe.receipts[..count].iter().map(readiness_receipt_json).collect::<Vec<_>>();
    readiness_receipt_hash(&values)
}

pub(crate) fn readiness_receipt_structural_json(receipt: &Value) -> Value {
    json!([
        receipt["transaction"],
        receipt["drainBatchCount"],
        receipt["drainEventCount"],
        receipt["drainDecodeCount"],
        readiness_worker_phase_structural_json(&receipt["workerPhases"]),
    ])
}

pub(crate) fn readiness_worker_phase_structural_json(value: &Value) -> Value {
    let Some(object) = value.as_object() else { return Value::Null };
    json!([
        object.get("applyMicros"),
        object.get("styleMicros"),
        object.get("layoutMicros"),
        object.get("compositionMicros"),
        object.get("damageMicros"),
        object.get("outputMicros"),
        object.get("receiptMicros"),
        object.get("schedulingMicros"),
        object.get("totalMicros"),
        object.get("dominantSubphase"),
        object.get("dominantMicros"),
    ])
}

pub(crate) fn readiness_receipt_counters(receipts: &[ReadinessProbeReceipt]) -> Value {
    let mut readiness_read_count = 0_u64;
    let mut first_ready_edge_count = 0_u64;
    let mut worker_ready_publication_count = 0_u64;
    let mut drain_batch_count = 0_u64;
    let mut drain_event_count = 0_u64;
    let mut drain_decode_count = 0_u64;
    for receipt in receipts {
        readiness_read_count = readiness_read_count.saturating_add(receipt.readiness_read_count);
        first_ready_edge_count = first_ready_edge_count
            .saturating_add(u64::from(receipt.first_ready_edge_micros.is_some()));
        worker_ready_publication_count = worker_ready_publication_count
            .saturating_add(u64::from(receipt.worker_ready_publication_micros.is_some()));
        drain_batch_count = drain_batch_count.saturating_add(receipt.drain_batch_count);
        drain_event_count = drain_event_count.saturating_add(receipt.drain_event_count);
        drain_decode_count = drain_decode_count.saturating_add(receipt.drain_decode_count);
    }
    json!({
        "readinessReadCount": readiness_read_count,
        "firstReadyEdgeCount": first_ready_edge_count,
        "workerReadyPublicationCount": worker_ready_publication_count,
        "drainBatchCount": drain_batch_count,
        "drainEventCount": drain_event_count,
        "drainDecodeCount": drain_decode_count,
    })
}
