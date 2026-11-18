use super::{
    CommitAck, MAX_BATCH_BYTES, MAX_DRAIN, NativeEvent, NativeSession, ReadinessProbe, Request,
    RequestError, Server, Value, commit_ack_json, compact_event_json, decode_bytes, event_json,
    event_witnesses, event_witnesses_match, json, map_binding, optional_bool_alias, parse_context,
    preflight_response, projected_readiness_receipt, push_bounded_value, readiness_receipt_json,
    same_output_chunk, worker_completion_json,
};

pub(crate) fn commit(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    if server.readiness_ack.is_some() {
        return Err(RequestError::state("readiness acknowledgement is in progress"));
    }
    let session = server
        .session
        .as_ref()
        .ok_or_else(|| RequestError::state("operation requires an active session"))?;
    for (primary, alias) in
        [("awaitCompletion", "await_completion"), ("compactEvidence", "compact_evidence")]
    {
        if request.value.contains_key(primary) && request.value.contains_key(alias) {
            return Err(RequestError::invalid(format!("{primary} aliases are mutually exclusive")));
        }
    }
    let await_completion =
        optional_bool_alias(&request.value, "awaitCompletion", "await_completion")?
            .unwrap_or(false);
    let compact = optional_bool_alias(&request.value, "compactEvidence", "compact_evidence")?
        .unwrap_or(false);
    if compact && !await_completion {
        return Err(RequestError::invalid("compactEvidence requires awaitCompletion"));
    }
    let bytes = decode_bytes(
        request
            .value
            .get("bytes")
            .or_else(|| request.value.get("mutation"))
            .ok_or_else(|| RequestError::invalid("commit bytes are missing"))?,
        MAX_BATCH_BYTES as usize,
    )?;
    let context = request.value.get("context").map(parse_context).transpose()?;
    let maximum = json!({ "accepted": false, "transaction": u64::MAX.to_string(), "queued": false, "woke": false });
    preflight_response(&request.id, &maximum)?;

    if await_completion {
        server.readiness_probe.enable(session)?;
    }
    let readiness_enabled = server.readiness_probe.enabled();
    server.readiness_probe.preflight_admit()?;
    let ready_baseline = if readiness_enabled {
        Some(session.pending_ready_events_handle().map_err(map_binding)?)
    } else {
        None
    };
    let submitted_at_micros = readiness_enabled.then(|| server.readiness_probe.now_micros());
    let acknowledgement = if let Some(context) = context {
        session.commit_with_context_handle(&bytes, context).map_err(map_binding)?
    } else {
        session.commit_handle(&bytes).map_err(map_binding)?
    };
    if acknowledgement.accepted && readiness_enabled {
        server.readiness_probe.admit(
            &acknowledgement.transaction,
            ready_baseline.unwrap_or(0),
            submitted_at_micros.unwrap_or(0),
        );
    }
    if await_completion {
        return await_commit_completion(server, &request.id, &acknowledgement, compact);
    }
    Ok(commit_ack_json(&acknowledgement))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn await_commit_completion(
    server: &mut Server,
    response_id: &str,
    acknowledgement: &CommitAck,
    compact: bool,
) -> Result<Value, RequestError> {
    if !acknowledgement.accepted {
        return Err(RequestError::state("completion evidence requires an accepted commit"));
    }
    let session = server
        .session
        .as_ref()
        .ok_or_else(|| RequestError::state("operation requires an active session"))?;
    if !session
        .wait_for_commit_with_timeout_handle(
            &acknowledgement.transaction,
            std::time::Duration::from_secs(1),
        )
        .map_err(map_binding)?
    {
        return Err(RequestError::state(
            "native session did not publish bounded completion evidence",
        ));
    }
    let ready_events = session.pending_ready_events_handle().map_err(map_binding)?;
    server.readiness_probe.observe_ready(session, ready_events)?;
    let preview = session.preview_events_handle(MAX_DRAIN).map_err(map_binding)?;
    let (preceding_events, event_value) =
        completion_event_values(&preview, &acknowledgement.transaction, compact)?;
    let preview_witnesses = event_witnesses(&preview);
    let publication_micros = ReadinessProbe::publication_timestamps(session, &preview)?;
    let worker_completions = ReadinessProbe::completion_receipts(session, &preview)?;
    if !worker_completions
        .iter()
        .any(|(transaction, _)| transaction == &acknowledgement.transaction)
    {
        return Err(RequestError::state(
            "native session did not publish bounded completion evidence",
        ));
    }
    let count = u32::try_from(preview.len())
        .map_err(|_| RequestError::internal("event preview count exceeds uint32"))?;
    let receipt = server
        .readiness_probe
        .receipts
        .iter()
        .find(|receipt| receipt.transaction == acknowledgement.transaction)
        .ok_or_else(|| RequestError::internal("completion evidence receipt disappeared"))?;
    let Some(worker) = receipt.worker_completion.as_ref() else {
        return Err(RequestError::state("completion evidence worker phases were not published"));
    };
    let output_preview = preview_output_metadata(session, &acknowledgement.transaction)?;
    let projected_receipt = projected_readiness_receipt(receipt, preview.len());
    let result = json!({
        "acknowledgement": commit_ack_json(acknowledgement),
        "precedingEvents": preceding_events,
        "event": event_value,
        "readiness": readiness_receipt_json(&projected_receipt),
        "workerPhases": worker_completion_json(worker),
        "output": output_preview.as_ref().map_or(Value::Null, output_metadata_json),
    });
    preflight_response(response_id, &result)?;
    let events = session.drain_events_handle(count).map_err(map_binding)?;
    if !event_witnesses_match(&events, &preview_witnesses) {
        return Err(RequestError::internal(
            "event queue changed between completion preview and destructive drain",
        ));
    }
    let output =
        drain_output_metadata(server, &acknowledgement.transaction, output_preview.as_ref())?;
    if output != output_preview {
        return Err(RequestError::internal(
            "completion output changed between preview and destructive drain",
        ));
    }
    server.readiness_probe.record_drain(
        &events,
        preview.len(),
        &publication_micros,
        &worker_completions,
    );
    let actual_receipt = server
        .readiness_probe
        .receipts
        .iter()
        .find(|candidate| candidate.transaction == acknowledgement.transaction)
        .ok_or_else(|| RequestError::internal("completion evidence receipt disappeared"))?;
    if readiness_receipt_json(actual_receipt) != readiness_receipt_json(&projected_receipt) {
        return Err(RequestError::internal(
            "completion readiness receipt changed during destructive drain",
        ));
    }
    Ok(result)
}

fn completion_event_values(
    preview: &[NativeEvent],
    transaction: &str,
    compact: bool,
) -> Result<(Vec<Value>, Value), RequestError> {
    let Some(event_index) = preview.iter().position(|event| event.transaction == transaction)
    else {
        return Err(RequestError::state(
            "native session did not publish bounded completion evidence",
        ));
    };
    if event_index + 1 != preview.len() {
        return Err(RequestError::state(
            "completion event queue contains events after the awaited commit",
        ));
    }
    let event = &preview[event_index];
    let event_value = if compact { compact_event_json(event)? } else { event_json(event)? };
    let mut preceding_events = Vec::with_capacity(event_index);
    let mut preceding_event_bytes = 2;
    for preceding_event in &preview[..event_index] {
        let value = if compact {
            compact_event_json(preceding_event)?
        } else {
            event_json(preceding_event)?
        };
        push_bounded_value(&mut preceding_events, value, &mut preceding_event_bytes)?;
    }
    Ok((preceding_events, event_value))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OutputMetadata {
    bytes: u32,
    chunks: u32,
    frame: String,
    root_epoch: String,
    total: u32,
    transaction: String,
}

pub(crate) fn output_metadata_json(metadata: &OutputMetadata) -> Value {
    json!({
        "bytes": metadata.bytes,
        "chunks": metadata.chunks,
        "frame": metadata.frame,
        "rootEpoch": metadata.root_epoch,
        "total": metadata.total,
        "transaction": metadata.transaction,
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn preview_output_metadata(
    session: &NativeSession,
    transaction: &str,
) -> Result<Option<OutputMetadata>, RequestError> {
    let Some(preview) = session.peek_output_with_provenance_handle().map_err(map_binding)? else {
        return Ok(None);
    };
    if preview.transaction != transaction {
        return Err(RequestError::state(
            "completion evidence output belongs to another transaction",
        ));
    }
    let bytes = u32::try_from(preview.bytes.len())
        .map_err(|_| RequestError::internal("completion output size exceeds uint32"))?;
    if bytes == 0 {
        return Err(RequestError::internal("completion evidence output contained an empty chunk"));
    }
    Ok(Some(OutputMetadata {
        bytes,
        chunks: 1,
        frame: preview.frame,
        root_epoch: preview.root_epoch,
        total: preview.total,
        transaction: preview.transaction,
    }))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn drain_output_metadata(
    server: &mut Server,
    transaction: &str,
    expected: Option<&OutputMetadata>,
) -> Result<Option<OutputMetadata>, RequestError> {
    let Some(preview) =
        server.session_ref()?.peek_output_with_provenance_handle().map_err(map_binding)?
    else {
        if expected.is_some() {
            return Err(RequestError::internal("completion output disappeared during drain"));
        }
        return Ok(None);
    };
    if preview.transaction != transaction {
        return Err(RequestError::state(
            "completion evidence output belongs to another transaction",
        ));
    }
    let maximum = u32::try_from(preview.bytes.len())
        .map_err(|_| RequestError::internal("completion output size exceeds uint32"))?;
    let drained = server
        .session_ref()?
        .drain_output_with_provenance_handle(maximum)
        .map_err(map_binding)?
        .ok_or_else(|| RequestError::internal("completion output disappeared during drain"))?;
    if !same_output_chunk(&preview, &drained) {
        return Err(RequestError::internal("completion output changed between preview and drain"));
    }
    let actual = OutputMetadata {
        bytes: u32::try_from(preview.bytes.len())
            .map_err(|_| RequestError::internal("completion output size exceeds uint32"))?,
        chunks: 1,
        frame: preview.frame,
        root_epoch: preview.root_epoch,
        total: preview.total,
        transaction: preview.transaction,
    };
    if expected.is_none_or(|expected| expected != &actual) {
        return Err(RequestError::internal("completion output changed during drain"));
    }
    Ok(Some(actual))
}
