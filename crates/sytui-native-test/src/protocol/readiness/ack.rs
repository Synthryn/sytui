use super::super::{
    MAX_CAPTURE_BYTES, MAX_DRAIN, MAX_READINESS_RECEIPTS, READINESS_RECEIPT_SCHEMA,
    ReadinessAckEvidencePlan, ReadinessAckIdentity, ReadinessAckProgress, ReadinessProbe,
    ReadinessProbeReceipt, Request, RequestError, Server, Value, diagnostics_counts, drain_limit,
    json, map_binding, preflight_response, sync_retained_targets,
};
use super::json::{
    parse_readiness_ack, readiness_prefix_hash, readiness_receipt_counters,
    readiness_receipt_cursor, readiness_receipt_hash, readiness_receipt_json,
};
use super::witness::{
    event_witnesses, event_witnesses_match, readiness_output_witness,
    validate_readiness_ack_evidence, validate_readiness_event_mapping,
    validate_readiness_output_plan,
};

pub(crate) fn projected_readiness_receipt(
    receipt: &ReadinessProbeReceipt,
    event_count: usize,
) -> ReadinessProbeReceipt {
    let mut projected = receipt.clone();
    projected.drain_batch_count = projected.drain_batch_count.saturating_add(1);
    projected.drain_event_count = projected.drain_event_count.saturating_add(1);
    projected.drain_decode_count =
        projected.drain_decode_count.saturating_add(u64::from(event_count > 0));
    projected
}

pub(crate) fn readiness_receipt(
    server: &mut Server,
    request: &Request,
) -> Result<Value, RequestError> {
    let ack_request = parse_readiness_ack(request.value.get("acknowledge"))?;
    if let Some(progress) = server.readiness_ack.as_ref() {
        let Some(identity) = ack_request.identity.as_ref() else {
            return Err(RequestError::state(
                "readiness acknowledgement requires its original cursor and hashes",
            ));
        };
        if &progress.identity != identity {
            return Err(RequestError::invalid("readiness acknowledgement is stale or foreign"));
        }
        let mut progress = server.readiness_ack.take().ok_or_else(|| {
            RequestError::internal("readiness acknowledgement progress disappeared")
        })?;
        let result = apply_readiness_ack_progress(server, &mut progress);
        match result {
            Ok(Some(result)) => Ok({
                server.readiness_ack = None;
                result
            }),
            Ok(None) => {
                Err(RequestError::internal("readiness acknowledgement produced no response"))
            }
            Err(error) => {
                server.readiness_ack = Some(progress);
                Err(error)
            }
        }
    } else if let Some(identity) = ack_request.identity {
        let session = server.session_ref()?;
        let ready_events = session.pending_ready_events_handle().map_err(map_binding)?;
        let mut candidate = server.readiness_probe.clone();
        candidate.enable(session)?;
        candidate.observe_ready(session, ready_events)?;
        let progress = build_readiness_ack_progress(
            server,
            &candidate,
            identity,
            ack_request.failure_after_batches,
            &request.id,
        )?;
        server.readiness_ack = Some(progress);
        let mut progress = server.readiness_ack.take().ok_or_else(|| {
            RequestError::internal("readiness acknowledgement progress disappeared")
        })?;
        let result = apply_readiness_ack_progress(server, &mut progress);
        match result {
            Ok(Some(result)) => Ok(result),
            Ok(None) => {
                Err(RequestError::internal("readiness acknowledgement produced no response"))
            }
            Err(error) => {
                server.readiness_ack = Some(progress);
                Err(error)
            }
        }
    } else {
        readiness_receipt_page_request(server, request, ack_request.drain_only)
    }
}

pub(crate) fn readiness_receipt_page_request(
    server: &mut Server,
    request: &Request,
    acknowledge: bool,
) -> Result<Value, RequestError> {
    let session = server.session_ref()?;
    let ready_events = session.pending_ready_events_handle().map_err(map_binding)?;
    let mut candidate = server.readiness_probe.clone();
    candidate.enable(session)?;
    candidate.observe_ready(session, ready_events)?;
    let maximum = drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
    if maximum == 0 {
        return Err(RequestError::invalid("readiness receipt page maximum must be positive"));
    }
    let cursor = readiness_receipt_cursor(request.value.get("cursor"))?;
    let total = candidate.receipts.len();
    if cursor > total {
        return Err(RequestError::invalid(
            "readiness receipt cursor is outside the receipt stream",
        ));
    }
    let preview = readiness_receipt_page(server, &candidate, cursor, maximum)?;
    preflight_response(&request.id, &preview)?;
    if acknowledge {
        acknowledge_readiness(server, &mut candidate)?;
    }
    let result = readiness_receipt_page(server, &candidate, cursor, maximum)?;
    preflight_response(&request.id, &result)?;
    server.readiness_probe = candidate;
    Ok(result)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn readiness_receipt_page(
    server: &Server,
    probe: &ReadinessProbe,
    cursor: usize,
    maximum: u32,
) -> Result<Value, RequestError> {
    let total = probe.receipts.len();
    if cursor > total {
        return Err(RequestError::invalid(
            "readiness receipt cursor is outside the receipt stream",
        ));
    }
    let end =
        cursor
            .checked_add(usize::try_from(maximum).map_err(|_| {
                RequestError::internal("readiness receipt page maximum exceeds usize")
            })?)
            .unwrap_or(total)
            .min(total);
    let receipts =
        probe.receipts[cursor..end].iter().map(readiness_receipt_json).collect::<Vec<_>>();
    let all_receipts = probe.receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>();
    let page_hash = readiness_receipt_hash(&receipts)?;
    let stream_hash = readiness_receipt_hash(&all_receipts)?;
    let next_cursor = (end < total).then(|| end.to_string());
    let page_counters = readiness_receipt_counters(&probe.receipts[cursor..end]);
    let counters = readiness_receipt_counters(&probe.receipts);
    Ok(json!({
        "schema": READINESS_RECEIPT_SCHEMA,
        "artifactHash": server.identity.executable_digest,
        "buildDigest": server.identity.build_digest,
        "receipts": receipts,
        "page": {
            "cursor": cursor.to_string(),
            "count": end.saturating_sub(cursor),
            "total": total,
            "hasMore": next_cursor.is_some(),
            "nextCursor": next_cursor,
            "pageHash": page_hash,
            "streamHash": stream_hash,
            "pageCounters": page_counters,
            "counters": counters,
        },
    }))
}

pub(crate) fn readiness_ack_response(
    server: &Server,
    identity: &ReadinessAckIdentity,
    receipts: &[ReadinessProbeReceipt],
) -> Result<Value, RequestError> {
    let values = receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>();
    let page_hash = readiness_receipt_hash(&values)?;
    let counters = readiness_receipt_counters(receipts);
    Ok(json!({
        "schema": READINESS_RECEIPT_SCHEMA,
        "artifactHash": server.identity.executable_digest,
        "buildDigest": server.identity.build_digest,
        "acknowledged": true,
        "acknowledgedCursor": identity.cursor.to_string(),
        "receipts": values,
        "page": {
            "cursor": "0",
            "count": receipts.len(),
            "total": receipts.len(),
            "hasMore": false,
            "nextCursor": Value::Null,
            "pageHash": page_hash,
            "streamHash": identity.stream_hash,
            "pageCounters": counters,
            "counters": counters,
        },
    }))
}

pub(crate) fn validate_readiness_ack(
    probe: &ReadinessProbe,
    identity: &ReadinessAckIdentity,
) -> Result<(), RequestError> {
    if identity.cursor == 0 || identity.cursor > MAX_DRAIN as usize {
        return Err(RequestError::invalid("readiness acknowledgement range exceeds its bound"));
    }
    if identity.cursor > probe.receipts.len() {
        return Err(RequestError::invalid("readiness acknowledgement range is invalid"));
    }
    let page_hash = readiness_prefix_hash(probe, identity.cursor)?;
    if page_hash != identity.page_hash {
        return Err(RequestError::invalid(
            "readiness acknowledgement page hash is stale or foreign",
        ));
    }
    let all = probe.receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>();
    if readiness_receipt_hash(&all)? != identity.stream_hash {
        return Err(RequestError::invalid("readiness acknowledgement stream hash is stale"));
    }
    Ok(())
}

pub(crate) fn build_readiness_ack_progress(
    server: &Server,
    probe: &ReadinessProbe,
    identity: ReadinessAckIdentity,
    failure_after_batches: Option<usize>,
    response_id: &str,
) -> Result<ReadinessAckProgress, RequestError> {
    validate_readiness_ack(probe, &identity)?;
    let plan = preflight_readiness_ack_evidence(server, probe, identity.cursor)?;
    let mut candidate = plan.candidate;
    let acknowledged = candidate.retire_prefix(identity.cursor)?;
    let response = readiness_ack_response(server, &identity, &acknowledged)?;
    preflight_response(response_id, &response)?;
    Ok(ReadinessAckProgress {
        identity,
        candidate,
        response,
        event_batches: plan.event_batches,
        next_event_batch: 0,
        output_records: plan.output_records,
        next_output_record: 0,
        failure_after_batches,
    })
}

pub(crate) fn preflight_readiness_ack_evidence(
    server: &Server,
    probe: &ReadinessProbe,
    count: usize,
) -> Result<ReadinessAckEvidencePlan, RequestError> {
    wait_for_missing_readiness_events(server, probe)?;
    let first = snapshot_readiness_ack_evidence(server, probe)?;
    std::thread::yield_now();
    let second = snapshot_readiness_ack_evidence(server, probe)?;
    if !readiness_ack_plans_match(&first, &second)
        || !readiness_event_counts_are_exact(&second.candidate)
    {
        return Err(RequestError::state(
            "readiness acknowledgement preflight changed; retry the same acknowledgement",
        ));
    }
    validate_readiness_ack_evidence(&second.candidate, count)?;
    Ok(second)
}

pub(crate) fn wait_for_missing_readiness_events(
    server: &Server,
    probe: &ReadinessProbe,
) -> Result<(), RequestError> {
    for receipt in &probe.receipts {
        if receipt.drain_event_count != 0 {
            continue;
        }
        let completed = server
            .session_ref()?
            .wait_for_commit_handle(&receipt.transaction)
            .map_err(map_binding)?;
        if !completed {
            return Err(RequestError::state(
                "readiness acknowledgement completion deadline expired; retry the same acknowledgement",
            ));
        }
    }
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn snapshot_readiness_ack_evidence(
    server: &Server,
    probe: &ReadinessProbe,
) -> Result<ReadinessAckEvidencePlan, RequestError> {
    let (pending_events, _, pending_output) = diagnostics_counts(server.session_ref()?)?;
    if pending_events > MAX_DRAIN as usize {
        return Err(RequestError::state(
            "readiness acknowledgement event queue exceeds its bounded drain",
        ));
    }
    let mut candidate = probe.clone();
    let events = if pending_events == 0 {
        Vec::new()
    } else {
        let session = server.session_ref()?;
        let events = session
            .preview_events_handle(
                u32::try_from(pending_events)
                    .map_err(|_| RequestError::internal("readiness event count exceeds uint32"))?,
            )
            .map_err(map_binding)?;
        validate_readiness_event_mapping(&candidate, &events)?;
        let publication_micros = ReadinessProbe::publication_timestamps(session, &events)?;
        let worker_completions = ReadinessProbe::completion_receipts(session, &events)?;
        candidate.record_drain(&events, events.len(), &publication_micros, &worker_completions);
        events
    };
    let event_batches = events.chunks(MAX_DRAIN as usize).map(event_witnesses).collect();
    let output_records = server
        .session_ref()?
        .preview_output_records_with_provenance_handle(
            u32::try_from(MAX_CAPTURE_BYTES)
                .map_err(|_| RequestError::internal("readiness output size exceeds uint32"))?,
        )
        .map_err(map_binding)?
        .into_iter()
        .map(readiness_output_witness)
        .collect::<Vec<_>>();
    validate_readiness_output_plan(&candidate, &output_records, pending_output)?;
    Ok(ReadinessAckEvidencePlan { candidate, event_batches, output_records })
}

pub(crate) fn readiness_ack_plans_match(
    left: &ReadinessAckEvidencePlan,
    right: &ReadinessAckEvidencePlan,
) -> bool {
    left.event_batches == right.event_batches && left.output_records == right.output_records
}

pub(crate) fn readiness_event_counts_are_exact(probe: &ReadinessProbe) -> bool {
    probe.receipts.iter().all(|receipt| {
        receipt.drain_event_count == 1
            && receipt.drain_decode_count == 1
            && receipt.first_ready_edge_micros.is_some()
            && receipt.worker_ready_publication_micros.is_some()
            && receipt.worker_completion.is_some()
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn apply_readiness_ack_progress(
    server: &mut Server,
    progress: &mut ReadinessAckProgress,
) -> Result<Option<Value>, RequestError> {
    while progress.next_event_batch < progress.event_batches.len() {
        let witnesses = &progress.event_batches[progress.next_event_batch];
        let count = u32::try_from(witnesses.len())
            .map_err(|_| RequestError::internal("readiness event count exceeds uint32"))?;
        let preview = server.session_ref()?.preview_events_handle(count).map_err(map_binding)?;
        if !event_witnesses_match(&preview, witnesses) {
            return Err(RequestError::internal(
                "event queue changed during readiness acknowledgement",
            ));
        }
        let events = server.session_ref()?.drain_events_handle(count).map_err(map_binding)?;
        if !event_witnesses_match(&events, witnesses) {
            return Err(RequestError::internal(
                "event queue changed during readiness acknowledgement",
            ));
        }
        for event in &events {
            if let Some(applied) = event.applied.as_ref() {
                sync_retained_targets(server, applied);
            }
        }
        progress.next_event_batch += 1;
        if let Some(remaining) = progress.failure_after_batches.as_mut() {
            if *remaining == 1 {
                progress.failure_after_batches = None;
                return Err(RequestError::state(
                    "injected readiness acknowledgement failure; retry the same acknowledgement",
                ));
            }
            *remaining -= 1;
        }
    }
    while progress.next_output_record < progress.output_records.len() {
        let expected = &progress.output_records[progress.next_output_record];
        let maximum = u32::try_from(expected.bytes.len())
            .map_err(|_| RequestError::internal("readiness output size exceeds uint32"))?;
        let actual = server
            .session_ref()?
            .drain_output_with_provenance_handle(maximum)
            .map_err(map_binding)?
            .ok_or_else(|| {
                RequestError::internal("output queue changed during readiness acknowledgement")
            })?;
        if readiness_output_witness(actual) != *expected {
            return Err(RequestError::internal(
                "output provenance changed during readiness acknowledgement",
            ));
        }
        progress.next_output_record += 1;
    }
    let (pending_events, _, pending_output) = diagnostics_counts(server.session_ref()?)?;
    if pending_events != 0 || pending_output != 0 {
        return Err(RequestError::state(
            "readiness acknowledgement observed unplanned native evidence",
        ));
    }
    server.readiness_probe = progress.candidate.clone();
    Ok(Some(progress.response.clone()))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn acknowledge_readiness(
    server: &mut Server,
    probe: &mut ReadinessProbe,
) -> Result<(), RequestError> {
    for _ in 0..MAX_READINESS_RECEIPTS {
        let (pending_events, _, pending_output) = diagnostics_counts(server.session_ref()?)?;
        if pending_events == 0 && pending_output == 0 {
            return Ok(());
        }
        if pending_events > 0 {
            let maximum = u32::try_from(pending_events.min(MAX_DRAIN as usize))
                .map_err(|_| RequestError::internal("readiness drain size exceeds uint32"))?;
            let session = server.session_ref()?;
            let preview = session.preview_events_handle(maximum).map_err(map_binding)?;
            let preview_witnesses = event_witnesses(&preview);
            let publication_micros = ReadinessProbe::publication_timestamps(session, &preview)?;
            let worker_completions = ReadinessProbe::completion_receipts(session, &preview)?;
            let events =
                session
                    .drain_events_handle(u32::try_from(preview.len()).map_err(|_| {
                        RequestError::internal("readiness event count exceeds uint32")
                    })?)
                    .map_err(map_binding)?;
            if !event_witnesses_match(&events, &preview_witnesses) {
                return Err(RequestError::internal(
                    "event queue changed between readiness preview and drain",
                ));
            }
            for event in &events {
                if let Some(applied) = event.applied.as_ref() {
                    sync_retained_targets(server, applied);
                }
            }
            probe.record_drain(&events, events.len(), &publication_micros, &worker_completions);
        }
        if pending_output > 0 {
            let maximum = u32::try_from(pending_output.min(MAX_CAPTURE_BYTES))
                .map_err(|_| RequestError::internal("readiness output size exceeds uint32"))?;
            let output = server.session_ref()?.drain_output_handle(maximum).map_err(map_binding)?;
            if output.is_empty() {
                return Err(RequestError::internal(
                    "output queue changed before the readiness drain completed",
                ));
            }
        }
    }
    Err(RequestError::state("readiness acknowledgement exceeded its bounded drain budget"))
}
