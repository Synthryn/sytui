use super::{
    CommitAck, Digest, MAX_CAPTURE_BYTES, MAX_DRAIN, MAX_READINESS_RECEIPTS,
    MAX_READINESS_RESIDENT_BYTES, NativeAppliedCommit, NativeEvent, NativeFrameSnapshot,
    NativeGeometryMask, NativeGeometryRect, NativeGeometryTarget, NativeOutputChunkData,
    NativeSession, NativeWorkerCompletionReceipt, READINESS_RECEIPT_RESIDENT_BYTES,
    READINESS_RECEIPT_SCHEMA, ReadinessAckEvidencePlan, ReadinessAckIdentity, ReadinessAckProgress,
    ReadinessAckRequest, ReadinessAppliedWitness, ReadinessClock, ReadinessEventWitness,
    ReadinessOutputWitness, ReadinessProbe, ReadinessProbeReceipt, Request, RequestError, Server,
    Sha256, Value, diagnostics_counts, drain_limit, json, map_binding, preflight_response,
    serialize_json_capped, sha256, sync_retained_targets,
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

pub(crate) fn apply_readiness_ack_progress(
    server: &mut Server,
    progress: &mut ReadinessAckProgress,
) -> Result<Option<Value>, RequestError> {
    loop {
        while progress.next_event_batch < progress.event_batches.len() {
            let witnesses = &progress.event_batches[progress.next_event_batch];
            let count = u32::try_from(witnesses.len())
                .map_err(|_| RequestError::internal("readiness event count exceeds uint32"))?;
            let preview =
                server.session_ref()?.preview_events_handle(count).map_err(map_binding)?;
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
        if pending_events == 0 && pending_output == 0 {
            break;
        }
        return Err(RequestError::state(
            "readiness acknowledgement observed unplanned native evidence",
        ));
    }
    server.readiness_probe = progress.candidate.clone();
    Ok(Some(progress.response.clone()))
}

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

impl ReadinessProbe {
    pub(crate) fn enable(&mut self, session: &NativeSession) -> Result<(), RequestError> {
        if !self.enabled {
            self.enabled = true;
            let clock = session.enable_ready_publication_probe_handle().map_err(map_binding)?;
            self.clock = Some(ReadinessClock::new(clock));
        }
        Ok(())
    }

    pub(crate) fn enabled(&self) -> bool {
        self.enabled
    }

    pub(crate) fn now_micros(&self) -> u64 {
        self.clock.as_ref().map_or(0, ReadinessClock::now_micros)
    }

    pub(crate) fn preflight_admit(&self) -> Result<(), RequestError> {
        if !self.enabled {
            return Ok(());
        }
        if self.receipts.len() >= MAX_READINESS_RECEIPTS {
            return Err(RequestError::state("readiness receipt count exceeds its bound"));
        }
        let next = self
            .resident_bytes
            .checked_add(READINESS_RECEIPT_RESIDENT_BYTES)
            .ok_or_else(|| RequestError::state("readiness receipt resident size overflowed"))?;
        if next > MAX_READINESS_RESIDENT_BYTES {
            return Err(RequestError::state("readiness receipt resident bytes exceed their limit"));
        }
        Ok(())
    }

    pub(crate) fn admit(
        &mut self,
        transaction: &str,
        ready_baseline: usize,
        submitted_at_micros: u64,
    ) {
        if self.clock.is_none() {
            return;
        }
        self.receipts.push(ReadinessProbeReceipt {
            transaction: transaction.to_owned(),
            submitted_at_micros,
            ready_baseline,
            readiness_read_count: 0,
            first_ready_edge_micros: None,
            worker_ready_publication_micros: None,
            worker_completion: None,
            drain_batch_count: 0,
            drain_event_count: 0,
            drain_decode_count: 0,
        });
        self.resident_bytes = self.resident_bytes.saturating_add(READINESS_RECEIPT_RESIDENT_BYTES);
    }

    pub(crate) fn observe_ready(
        &mut self,
        session: &NativeSession,
        ready_events: usize,
    ) -> Result<(), RequestError> {
        if !self.enabled() {
            return Ok(());
        }
        let Some(clock) = self.clock.as_ref() else { return Ok(()) };
        for receipt in &mut self.receipts {
            if receipt.worker_ready_publication_micros.is_some() {
                continue;
            }
            receipt.readiness_read_count = receipt.readiness_read_count.saturating_add(1);
            if ready_events <= receipt.ready_baseline {
                continue;
            }
            let Some(publication_micros) = session
                .ready_publication_timestamp_handle(&receipt.transaction)
                .map_err(map_binding)?
            else {
                continue;
            };
            let Some(worker_completion) = session
                .worker_completion_receipt_handle(&receipt.transaction)
                .map_err(map_binding)?
            else {
                continue;
            };
            if let Some(elapsed) =
                clock.interval_micros(receipt.submitted_at_micros, publication_micros)
            {
                receipt.worker_ready_publication_micros = Some(elapsed);
                receipt.worker_completion = Some(worker_completion);
                if receipt.first_ready_edge_micros.is_none() {
                    receipt.first_ready_edge_micros =
                        clock.interval_micros(receipt.submitted_at_micros, clock.now_micros());
                }
            }
        }
        Ok(())
    }

    pub(crate) fn publication_timestamps(
        session: &NativeSession,
        events: &[NativeEvent],
    ) -> Result<Vec<(String, u64)>, RequestError> {
        events.iter().try_fold(Vec::new(), |mut timestamps, event| {
            if let Some(timestamp) = session
                .ready_publication_timestamp_handle(&event.transaction)
                .map_err(map_binding)?
            {
                timestamps.push((event.transaction.clone(), timestamp));
            }
            Ok(timestamps)
        })
    }

    pub(crate) fn completion_receipts(
        session: &NativeSession,
        events: &[NativeEvent],
    ) -> Result<Vec<(String, NativeWorkerCompletionReceipt)>, RequestError> {
        events.iter().try_fold(Vec::new(), |mut receipts, event| {
            if let Some(receipt) =
                session.worker_completion_receipt_handle(&event.transaction).map_err(map_binding)?
            {
                receipts.push((event.transaction.clone(), receipt));
            }
            Ok(receipts)
        })
    }

    pub(crate) fn record_drain(
        &mut self,
        events: &[NativeEvent],
        decoded_events: usize,
        publication_micros: &[(String, u64)],
        worker_completions: &[(String, NativeWorkerCompletionReceipt)],
    ) {
        if !self.enabled() {
            return;
        }
        let decoded_events = u64::try_from(decoded_events).unwrap_or(u64::MAX);
        let Some(clock) = self.clock.as_ref() else { return };
        for event in events {
            let Some(receipt) =
                self.receipts.iter_mut().find(|receipt| receipt.transaction == event.transaction)
            else {
                continue;
            };
            receipt.drain_batch_count = receipt.drain_batch_count.saturating_add(1);
            receipt.drain_event_count = receipt.drain_event_count.saturating_add(1);
            receipt.drain_decode_count =
                receipt.drain_decode_count.saturating_add(u64::from(decoded_events > 0));
            if receipt.worker_ready_publication_micros.is_none() {
                if let Some((_, publication_micros)) = publication_micros
                    .iter()
                    .find(|(transaction, _)| transaction == &event.transaction)
                {
                    receipt.worker_ready_publication_micros =
                        clock.interval_micros(receipt.submitted_at_micros, *publication_micros);
                }
            }
            if receipt.worker_completion.is_none() {
                receipt.worker_completion = worker_completions
                    .iter()
                    .find(|(transaction, _)| transaction == &event.transaction)
                    .map(|(_, completion)| *completion);
            }
            if receipt.first_ready_edge_micros.is_none() {
                receipt.first_ready_edge_micros =
                    clock.interval_micros(receipt.submitted_at_micros, clock.now_micros());
            }
        }
    }

    pub(crate) fn retire_prefix(
        &mut self,
        count: usize,
    ) -> Result<Vec<ReadinessProbeReceipt>, RequestError> {
        if count == 0 || count > self.receipts.len() {
            return Err(RequestError::invalid("readiness acknowledgement range is invalid"));
        }
        let resident = count
            .checked_mul(READINESS_RECEIPT_RESIDENT_BYTES)
            .ok_or_else(|| RequestError::state("readiness receipt resident size overflowed"))?;
        self.resident_bytes = self
            .resident_bytes
            .checked_sub(resident)
            .ok_or_else(|| RequestError::state("readiness receipt resident size underflowed"))?;
        Ok(self.receipts.drain(..count).collect())
    }
}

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
        ("accepted-mutation", receipt.accepted_mutation_micros),
        ("style-layout", receipt.style_layout_micros),
        ("composition-damage-output", receipt.composition_damage_output_micros),
        ("queue-publication", receipt.queue_publication_micros),
        ("ready-signaling", receipt.ready_signaling_micros),
    ];
    let dominant = candidates
        .into_iter()
        .reduce(|current, candidate| if candidate.1 > current.1 { candidate } else { current })
        .unwrap_or(("accepted-mutation", 0));
    json!({
        "acceptedMutationMicros": receipt.accepted_mutation_micros,
        "styleLayoutMicros": receipt.style_layout_micros,
        "compositionDamageOutputMicros": receipt.composition_damage_output_micros,
        "queuePublicationMicros": receipt.queue_publication_micros,
        "readySignalingMicros": receipt.ready_signaling_micros,
        "totalMicros": receipt.total_micros(),
        "dominantSubphase": dominant.0,
        "dominantMicros": dominant.1,
    })
}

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

pub(crate) fn fingerprint_bytes(hasher: &mut Sha256, value: &[u8]) {
    hasher.update((value.len() as u64).to_be_bytes());
    hasher.update(value);
}

pub(crate) fn fingerprint_string(hasher: &mut Sha256, value: &str) {
    fingerprint_bytes(hasher, value.as_bytes());
}

pub(crate) fn fingerprint_u32(hasher: &mut Sha256, value: u32) {
    hasher.update(value.to_be_bytes());
}

pub(crate) fn fingerprint_i32(hasher: &mut Sha256, value: i32) {
    hasher.update(value.to_be_bytes());
}

pub(crate) fn fingerprint_bool(hasher: &mut Sha256, value: bool) {
    hasher.update([u8::from(value)]);
}

pub(crate) fn fingerprint_len(hasher: &mut Sha256, value: usize) {
    hasher.update((value as u64).to_be_bytes());
}

pub(crate) fn fingerprint_optional_string(hasher: &mut Sha256, value: Option<&String>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_string(hasher, value);
        }
        None => hasher.update([0]),
    }
}

pub(crate) fn fingerprint_optional_u32(hasher: &mut Sha256, value: Option<u32>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_u32(hasher, value);
        }
        None => hasher.update([0]),
    }
}

pub(crate) fn fingerprint_rect(hasher: &mut Sha256, value: &NativeGeometryRect) {
    fingerprint_i32(hasher, value.column);
    fingerprint_i32(hasher, value.row);
    fingerprint_u32(hasher, value.width);
    fingerprint_u32(hasher, value.height);
}

pub(crate) fn fingerprint_optional_rect(hasher: &mut Sha256, value: Option<&NativeGeometryRect>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_rect(hasher, value);
        }
        None => hasher.update([0]),
    }
}

pub(crate) fn fingerprint_target(hasher: &mut Sha256, value: &NativeGeometryTarget) {
    fingerprint_string(hasher, &value.node);
    fingerprint_string(hasher, &value.generation);
    fingerprint_string(hasher, &value.native_node);
}

pub(crate) fn fingerprint_optional_target(
    hasher: &mut Sha256,
    value: Option<&NativeGeometryTarget>,
) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_target(hasher, value);
        }
        None => hasher.update([0]),
    }
}

pub(crate) fn fingerprint_mask(hasher: &mut Sha256, value: &NativeGeometryMask) {
    fingerprint_rect(hasher, &value.bounds);
    fingerprint_u32(hasher, value.depth);
    fingerprint_string(hasher, &value.shape_generation);
    fingerprint_bytes(hasher, &value.data);
}

pub(crate) fn fingerprint_optional_mask(hasher: &mut Sha256, value: Option<&NativeGeometryMask>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_mask(hasher, value);
        }
        None => hasher.update([0]),
    }
}

pub(crate) fn fingerprint_geometry(
    hasher: &mut Sha256,
    value: &sytui_native_session::NativeInteractionGeometry,
) {
    fingerprint_string(hasher, &value.geometry_hash);
    fingerprint_string(hasher, &value.witness.transaction);
    fingerprint_string(hasher, &value.witness.session_generation);
    fingerprint_string(hasher, &value.witness.scene_revision);
    fingerprint_string(hasher, &value.witness.root_epoch);
    fingerprint_u32(hasher, value.witness.columns);
    fingerprint_u32(hasher, value.witness.rows);
    fingerprint_len(hasher, value.active_conditions.len());
    for condition in &value.active_conditions {
        fingerprint_string(hasher, condition);
    }
    fingerprint_len(hasher, value.placements.len());
    for placement in &value.placements {
        fingerprint_string(hasher, &placement.node);
        fingerprint_string(hasher, &placement.generation);
        fingerprint_optional_string(hasher, placement.owner.as_ref());
        fingerprint_string(hasher, &placement.native_node);
        fingerprint_optional_string(hasher, placement.native_owner.as_ref());
        fingerprint_rect(hasher, &placement.rect);
        fingerprint_rect(hasher, &placement.content_rect);
        fingerprint_optional_rect(hasher, placement.clipped_rect.as_ref());
        fingerprint_u32(hasher, placement.scroll_extent.width);
        fingerprint_u32(hasher, placement.scroll_extent.height);
        fingerprint_u32(hasher, placement.scroll_offset.columns);
        fingerprint_u32(hasher, placement.scroll_offset.rows);
        fingerprint_bool(hasher, placement.visible);
        fingerprint_bool(hasher, placement.is_overlay);
        fingerprint_i32(hasher, placement.z_index);
        fingerprint_u32(hasher, placement.source_order);
        fingerprint_bool(hasher, placement.backdrop);
        fingerprint_optional_target(hasher, placement.modal_scope.as_ref());
    }
    fingerprint_len(hasher, value.hit_regions.len());
    for region in &value.hit_regions {
        fingerprint_target(hasher, &region.target);
        fingerprint_target(hasher, &region.owner);
        fingerprint_rect(hasher, &region.rect);
        fingerprint_optional_rect(hasher, region.clip_rect.as_ref());
        fingerprint_optional_rect(hasher, region.owner_span.as_ref());
        fingerprint_u32(hasher, region.scroll_offset.columns);
        fingerprint_u32(hasher, region.scroll_offset.rows);
        fingerprint_bool(hasher, region.visible);
        fingerprint_u32(hasher, region.paint_order);
        fingerprint_bool(hasher, region.backdrop);
        fingerprint_optional_target(hasher, region.modal_scope.as_ref());
        fingerprint_string(hasher, &region.pointer_events);
        fingerprint_bool(hasher, region.disabled);
        fingerprint_optional_mask(hasher, region.rounded_mask.as_ref());
    }
}

pub(crate) fn fingerprint_frame(hasher: &mut Sha256, value: &NativeFrameSnapshot) {
    fingerprint_string(hasher, &value.frame_hash);
    fingerprint_string(hasher, &value.unicode_profile);
    fingerprint_u32(hasher, value.columns);
    fingerprint_u32(hasher, value.rows);
    fingerprint_len(hasher, value.spans.len());
    for span in &value.spans {
        fingerprint_string(hasher, &span.id);
        fingerprint_u32(hasher, span.row);
        fingerprint_u32(hasher, span.column);
        fingerprint_u32(hasher, span.width);
        fingerprint_string(hasher, &span.text);
        fingerprint_string(hasher, &span.style_id);
        fingerprint_optional_u32(hasher, span.source_start);
        fingerprint_optional_u32(hasher, span.source_end);
        fingerprint_optional_string(hasher, span.source_node.as_ref());
        fingerprint_bool(hasher, span.selectable);
        fingerprint_bool(hasher, span.selected);
        fingerprint_bool(hasher, span.renderer_selected);
    }
    fingerprint_len(hasher, value.cells.len());
    for cell in &value.cells {
        fingerprint_string(hasher, &cell.kind);
        fingerprint_optional_string(hasher, cell.span_id.as_ref());
        fingerprint_optional_u32(hasher, cell.head_offset);
        fingerprint_string(hasher, &cell.style_id);
        fingerprint_bool(hasher, cell.selectable);
        fingerprint_bool(hasher, cell.selected);
        fingerprint_bool(hasher, cell.renderer_selected);
    }
    match value.cursor.as_ref() {
        Some(cursor) => {
            hasher.update([1]);
            fingerprint_u32(hasher, cursor.column);
            fingerprint_u32(hasher, cursor.row);
            fingerprint_bool(hasher, cursor.visible);
            fingerprint_string(hasher, &cursor.shape);
        }
        None => hasher.update([0]),
    }
}

pub(crate) fn applied_witness(value: &NativeAppliedCommit) -> ReadinessAppliedWitness {
    let mut hasher = Sha256::new();
    fingerprint_string(&mut hasher, &value.transaction);
    fingerprint_string(&mut hasher, &value.session_generation);
    fingerprint_string(&mut hasher, &value.scene_revision);
    fingerprint_string(&mut hasher, &value.root_epoch);
    fingerprint_u32(&mut hasher, value.columns);
    fingerprint_u32(&mut hasher, value.rows);
    fingerprint_string(&mut hasher, &value.frame);
    fingerprint_geometry(&mut hasher, &value.geometry);
    fingerprint_frame(&mut hasher, &value.native_frame);
    fingerprint_len(&mut hasher, value.ansi_spans.len());
    for span in &value.ansi_spans {
        fingerprint_u32(&mut hasher, span.row);
        fingerprint_u32(&mut hasher, span.column);
        fingerprint_u32(&mut hasher, span.width);
        fingerprint_u32(&mut hasher, span.start);
        fingerprint_u32(&mut hasher, span.end);
    }
    ReadinessAppliedWitness { fingerprint: hasher.finalize().into() }
}

pub(crate) fn event_witness(event: &NativeEvent) -> ReadinessEventWitness {
    ReadinessEventWitness {
        kind: event.kind.clone(),
        transaction: event.transaction.clone(),
        node_count: event.node_count,
        applied: event.applied.as_ref().map(applied_witness),
    }
}

pub(crate) fn event_witnesses(events: &[NativeEvent]) -> Vec<ReadinessEventWitness> {
    events.iter().map(event_witness).collect()
}

pub(crate) fn readiness_output_witness(value: NativeOutputChunkData) -> ReadinessOutputWitness {
    ReadinessOutputWitness {
        bytes: value.bytes,
        transaction: value.transaction,
        frame: value.frame,
        root_epoch: value.root_epoch,
        offset: value.offset,
        total: value.total,
    }
}

pub(crate) fn validate_readiness_event_mapping(
    probe: &ReadinessProbe,
    events: &[NativeEvent],
) -> Result<(), RequestError> {
    let mut previous_index = None;
    for event in events {
        let Some(index) =
            probe.receipts.iter().position(|receipt| receipt.transaction == event.transaction)
        else {
            return Err(RequestError::state(
                "readiness acknowledgement found an event without a receipt",
            ));
        };
        if previous_index.is_some_and(|previous| index <= previous) {
            return Err(RequestError::state(
                "readiness acknowledgement event order is stale or duplicated",
            ));
        }
        previous_index = Some(index);
    }
    Ok(())
}

pub(crate) fn validate_readiness_output_plan(
    probe: &ReadinessProbe,
    records: &[ReadinessOutputWitness],
    pending_output: usize,
) -> Result<(), RequestError> {
    if records.len() > MAX_READINESS_RECEIPTS {
        return Err(RequestError::state(
            "readiness acknowledgement output record count exceeds its bound",
        ));
    }
    let total = records.iter().try_fold(0_usize, |used, record| {
        if record.bytes.is_empty() || record.offset > record.total {
            return Err(RequestError::state("readiness output provenance is invalid"));
        }
        let remaining = usize::try_from(record.total - record.offset)
            .map_err(|_| RequestError::internal("readiness output size exceeds usize"))?;
        if record.bytes.len() != remaining {
            return Err(RequestError::state("readiness output provenance is truncated"));
        }
        used.checked_add(record.bytes.len())
            .ok_or_else(|| RequestError::state("readiness output resident size overflowed"))
    })?;
    if total != pending_output {
        return Err(RequestError::state(
            "readiness output preview does not cover the pending queue",
        ));
    }
    let mut previous_index = None;
    for record in records {
        let Some(index) =
            probe.receipts.iter().position(|receipt| receipt.transaction == record.transaction)
        else {
            return Err(RequestError::state(
                "readiness acknowledgement found output without a receipt",
            ));
        };
        if previous_index.is_some_and(|previous| index <= previous) {
            return Err(RequestError::state("readiness output provenance is stale or duplicated"));
        }
        previous_index = Some(index);
    }
    Ok(())
}

pub(crate) fn validate_readiness_ack_evidence(
    probe: &ReadinessProbe,
    count: usize,
) -> Result<(), RequestError> {
    for receipt in &probe.receipts[..count] {
        if receipt.first_ready_edge_micros.is_none()
            || receipt.worker_ready_publication_micros.is_none()
            || receipt.worker_completion.is_none()
            || receipt.drain_event_count != 1
            || receipt.drain_decode_count != 1
        {
            return Err(RequestError::state(
                "readiness acknowledgement range does not have exact event evidence",
            ));
        }
    }
    Ok(())
}

pub(crate) fn event_witnesses_match(
    events: &[NativeEvent],
    witnesses: &[ReadinessEventWitness],
) -> bool {
    if events.len() != witnesses.len() {
        return false;
    }
    for (event, witness) in events.iter().zip(witnesses) {
        if event_witness(event) != *witness {
            return false;
        }
    }
    true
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
        object.get("acceptedMutationMicros"),
        object.get("styleLayoutMicros"),
        object.get("compositionDamageOutputMicros"),
        object.get("queuePublicationMicros"),
        object.get("readySignalingMicros"),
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
