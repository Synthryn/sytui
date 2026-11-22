//! Dispatch of one request line to the session operation it names.

use super::{
    BTreeSet, BuildIdentity, CapturedState, CommitAck, MAX_BATCH_BYTES, MAX_DRAIN, MAX_MASK_BYTES,
    MAX_MASK_DEPTH, MAX_MASKS, MAX_REQUESTS, NativeAppliedCommit, NativeEvent, NativeSession,
    ReadinessProbe, Request, RequestError, Server, TargetKey, Value, append_output, applied_json,
    authority_json, bounded_response, canonical_request_number, capture, capture_pointer,
    check_dimensions, commit_ack_json, compact_event_json, decode_bytes, diagnostics_json,
    drain_events_into_capture, drain_input_into_capture, drain_limit, encode_base64,
    enforce_frame_bounds, enforce_geometry_bounds, event_json, event_witnesses,
    event_witnesses_match, feed_ack_json, hit_receipt_json, json, map_binding, observation_json,
    optional_bool_alias, output_chunk_json, parse_context, parse_hit_test_mask,
    parse_hit_test_release_request, parse_request, parse_target, preflight_capture_update,
    preflight_feed_ack, preflight_response, projected_readiness_receipt, push_bounded_value,
    readiness_receipt, readiness_receipt_json, rect_json, require_current_scope, same_output_chunk,
    same_target, string_field, target_json, trim_line, u32_field, u32_field_or,
    validate_operation_scope, validate_request_scope, worker_completion_json,
};

mod commit;
pub(crate) use commit::*;

pub(crate) fn handle_line(server: &mut Server, line: &[u8]) -> Value {
    let value = match serde_json::from_slice::<Value>(trim_line(line)) {
        Ok(value) => value,
        Err(error) => {
            return RequestError::invalid(format!("request JSON is malformed: {error}"))
                .response(None);
        }
    };
    let request = match parse_request(value, &server.identity.build_digest) {
        Ok(request) => request,
        Err(error) => return error.response(None),
    };
    if let Err(error) = validate_request_scope(server, &request) {
        return error.response(Some(&request.id));
    }
    if let Err(error) = validate_operation_scope(server, &request) {
        return error.response(Some(&request.id));
    }
    if server.seen_request_ids.contains(&request.id) {
        return RequestError::invalid("request ID is stale or duplicated")
            .response(Some(&request.id));
    }
    let numeric_request_id = canonical_request_number(&request.id);
    if let Some(number) = numeric_request_id
        && server.last_numeric_request_id.is_some_and(|previous| number <= previous)
    {
        return RequestError::invalid("request ID is stale or out of order")
            .response(Some(&request.id));
    }
    if server.seen_request_ids.len() >= MAX_REQUESTS {
        return RequestError::state("request ID budget is exhausted").response(Some(&request.id));
    }
    let id = request.id.clone();
    let response = match dispatch(server, &request) {
        Ok(result) => bounded_response(&id, result),
        Err(error) => error.response(Some(&id)),
    };
    server.last_numeric_request_id = numeric_request_id.or(server.last_numeric_request_id);
    server.seen_request_ids.insert(id);
    response
}

pub(crate) fn dispatch(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    match request.op.as_str() {
        "lifecycle.create" => lifecycle(server, request),
        "lifecycle.dispose" => dispose(server, request),
        "session.status" | "session.observation" | "session.snapshot" | "session.frame" => {
            session(server, request)
        }
        "commit.submit" => commit(server, request),
        "input.feed" | "input.drain" | "input.resize" | "input.eof" | "input.signal"
        | "input.composition" | "input.advance" => input(server, request),
        "output.drain" | "output.peek" => output(server, request),
        "evidence.snapshot"
        | "evidence.events"
        | "evidence.frame"
        | "evidence.hit"
        | "evidence.diagnostics"
        | "evidence.receipt" => evidence(server, request),
        "mask.list" | "mask.set" => mask(server, request),
        "capture" => capture(server, request),
        "capture.pointer" => capture_pointer(server, request),
        "release" | "release.target" | "release.session" | "release.pointer" => {
            release(server, request)
        }
        _ => Err(RequestError::invalid("request operation is unsupported")),
    }
}

pub(crate) fn lifecycle(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    if let Some(session) = server.session.as_ref() {
        let result = lifecycle_json(session, server.session_generation)?;
        preflight_response(&request.id, &result)?;
        return Ok(result);
    }
    let generation = server
        .session_generation
        .checked_add(1)
        .ok_or_else(|| RequestError::state("session generation is exhausted"))?;
    let maximum = json!({
        "state": "active",
        "sessionId": u64::MAX.to_string(),
        "sessionGeneration": u64::MAX.to_string(),
        "headless": true,
        "terminal": {
            "route": "x".repeat(128),
            "columns": u32::MAX,
            "rows": u32::MAX,
            "colorDepth": "x".repeat(128),
            "inputIsTerminal": false,
            "outputIsTerminal": false,
            "headless": true,
        },
    });
    preflight_response(&request.id, &maximum)?;
    let session = NativeSession::new_headless_handle();
    let result = lifecycle_json(&session, generation)?;
    preflight_response(&request.id, &result)?;
    server.session_generation = generation;
    server.session = Some(session);
    Ok(result)
}

pub(crate) fn lifecycle_json(
    session: &NativeSession,
    generation: u64,
) -> Result<Value, RequestError> {
    let observation = session
        .terminal_observation_handle()
        .map_err(map_binding)?
        .map(|value| observation_json(&value));
    Ok(
        json!({ "state": "active", "sessionId": generation.to_string(), "sessionGeneration": generation.to_string(), "headless": true, "terminal": observation }),
    )
}

pub(crate) fn dispose(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    require_current_scope(server, request)?;
    let result = json!({ "disposed": true });
    preflight_response(&request.id, &result)?;
    server.session_ref()?.dispose_handle().map_err(map_binding)?;
    let _ = server.session.take();
    server.captured = CapturedState::default();
    server.readiness_probe = ReadinessProbe::default();
    server.readiness_ack = None;
    server.retained_targets.clear();
    server.retained_transaction = None;
    Ok(result)
}

pub(crate) fn release(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let supplied_kind =
        match (string_field(&request.value, "kind"), string_field(&request.value, "targetKind")) {
            (Some(_), Some(_)) => {
                return Err(RequestError::invalid("release kind aliases are mutually exclusive"));
            }
            (kind, target_kind) => kind.or(target_kind),
        };
    let kind = match request.op.as_str() {
        "release.session" => "session",
        "release.pointer" => "pointer",
        "release.target" => "target",
        "release" => {
            supplied_kind.ok_or_else(|| RequestError::invalid("release kind is required"))?
        }
        _ => return Err(RequestError::invalid("release operation is unsupported")),
    };
    if supplied_kind.is_some_and(|supplied| supplied != kind) {
        return Err(RequestError::invalid("release kind conflicts with the requested operation"));
    }
    match kind {
        "session" => return dispose(server, request),
        "pointer" => {
            require_current_scope(server, request)?;
            let release = parse_hit_test_release_request(&request.value)?;
            let result = json!({ "released": false, "pointerId": release.pointer_id });
            preflight_response(&request.id, &result)?;
            let released = server
                .session_ref()?
                .release_pointer_capture_handle(&release)
                .map_err(map_binding)?;
            return Ok(json!({ "released": released, "pointerId": release.pointer_id }));
        }
        "target" => {}
        _ => return Err(RequestError::invalid("release kind is unsupported")),
    }
    require_current_scope(server, request)?;
    let target = parse_target(
        request
            .value
            .get("target")
            .or_else(|| request.value.get("placement"))
            .ok_or_else(|| RequestError::invalid("release target is missing"))?,
    )?;
    let applied = server
        .session_ref()?
        .last_applied_commit_handle()
        .map_err(map_binding)?
        .ok_or_else(|| RequestError::state("target release requires an applied commit"))?;
    if !applied
        .geometry
        .hit_regions
        .iter()
        .any(|region| same_target(&region.target, &target) || same_target(&region.owner, &target))
    {
        return Err(RequestError::invalid("target release target is stale or foreign"));
    }
    let target_key = TargetKey::from_target(&target);
    let retained = if server.retained_transaction.as_deref() == Some(applied.transaction.as_str()) {
        server.retained_targets.contains(&target_key)
    } else {
        applied.geometry.placements.iter().any(|placement| {
            placement.node == target.node
                && placement.generation == target.generation
                && placement.native_node == target.native_node
        }) || applied.geometry.hit_regions.iter().any(|region| {
            same_target(&region.target, &target) || same_target(&region.owner, &target)
        })
    };
    if !retained {
        return Err(RequestError::invalid("release target is stale or belongs to another session"));
    }
    let result = json!({ "released": true, "target": target_json(&target) });
    preflight_response(&request.id, &result)?;
    server.session_ref()?.release_target_handle(&target).map_err(map_binding)?;
    sync_retained_targets(server, &applied);
    server.retained_targets.remove(&target_key);
    Ok(result)
}

pub(crate) fn session(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let session = server.session_ref()?;
    match request.op.as_str() {
        "session.status" => diagnostics_json(session),
        "session.observation" => Ok(session
            .terminal_observation_handle()
            .map_err(map_binding)?
            .map_or(Value::Null, |value| observation_json(&value))),
        "session.snapshot" => Ok(session
            .authority_snapshot_handle()
            .map_err(map_binding)?
            .map_or(Value::Null, |value| authority_json(&value))),
        "session.frame" => Ok(session
            .last_applied_commit_handle()
            .map_err(map_binding)?
            .map_or(Ok(Value::Null), |value| applied_json(&value))?),
        _ => Err(RequestError::internal("session operation was not normalized")),
    }
}

pub(crate) fn input(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("input.")
        .ok_or_else(|| RequestError::internal("input operation was not normalized"))?;
    match action {
        "feed" | "inject" => {
            let bytes = decode_bytes(
                request
                    .value
                    .get("bytes")
                    .or_else(|| request.value.get("input"))
                    .ok_or_else(|| RequestError::invalid("input bytes are missing"))?,
                262_144,
            )?;
            let maximum = json!({ "count": u32::MAX, "admissionId": u64::MAX.to_string() });
            preflight_response(&request.id, &maximum)?;
            let acknowledgement = server
                .session_ref()?
                .feed_input_with_admission_handle(&bytes)
                .map_err(map_binding)?;
            Ok(
                json!({ "count": acknowledgement.count, "admissionId": acknowledgement.admission_id }),
            )
        }
        "drain" => {
            let maximum =
                drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
            drain_input_into_capture(server, maximum, &request.id)
        }
        "resize" => {
            let columns = u32_field(&request.value, "columns")?;
            let rows = u32_field(&request.value, "rows")?;
            check_dimensions(columns, rows)?;
            let maximum = json!({ "columns": u32::MAX, "rows": u32::MAX, "sequence": u64::MAX.to_string(), "woke": false });
            preflight_response(&request.id, &maximum)?;
            let acknowledgement =
                server.session_ref()?.resize_handle(columns, rows).map_err(map_binding)?;
            Ok(
                json!({ "columns": acknowledgement.columns, "rows": acknowledgement.rows, "sequence": acknowledgement.sequence, "woke": acknowledgement.woke }),
            )
        }
        "eof" => {
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(&server.session_ref()?.eof_handle().map_err(map_binding)?))
        }
        "signal" => {
            let signal = string_field(&request.value, "signal")
                .ok_or_else(|| RequestError::invalid("input signal is missing"))?;
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(&server.session_ref()?.signal_handle(signal).map_err(map_binding)?))
        }
        "composition" => {
            let phase = string_field(&request.value, "phase")
                .ok_or_else(|| RequestError::invalid("composition phase is missing"))?;
            let preedit = string_field(&request.value, "preedit").unwrap_or("");
            let cursor = u32_field_or(&request.value, "cursor", 0)?;
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(
                &server
                    .session_ref()?
                    .composition_handle(phase, preedit.to_owned(), cursor)
                    .map_err(map_binding)?,
            ))
        }
        "advance" => {
            let generation = string_field(&request.value, "generation")
                .ok_or_else(|| RequestError::invalid("input deadline generation is missing"))?;
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(
                &server.session_ref()?.advance_input_handle(generation).map_err(map_binding)?,
            ))
        }
        _ => Err(RequestError::invalid("input action is unsupported")),
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn output(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("output.")
        .ok_or_else(|| RequestError::internal("output operation was not normalized"))?;
    match action {
        "drain" => {
            let maximum =
                drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
            let requested = usize::try_from(maximum)
                .map_err(|_| RequestError::invalid("output drain limit exceeds usize"))?;
            if requested == 0 {
                return Ok(Value::Null);
            }
            let preview = server
                .session_ref()?
                .peek_output_with_provenance_handle()
                .map_err(map_binding)?
                .map(|mut chunk| {
                    chunk.bytes.truncate(requested);
                    chunk
                });
            let Some(preview) = preview else { return Ok(Value::Null) };
            let result = output_chunk_json(&preview)?;
            preflight_response(&request.id, &result)?;
            preflight_capture_update(server, &[], &[], &[], &preview.bytes)?;
            let drained = server
                .session_ref()?
                .drain_output_with_provenance_handle(maximum)
                .map_err(map_binding)?;
            let Some(drained) = drained else {
                return Err(RequestError::internal(
                    "output queue changed between preview and destructive drain",
                ));
            };
            if !same_output_chunk(&preview, &drained) {
                return Err(RequestError::internal(
                    "output queue changed between preview and destructive drain",
                ));
            }
            append_output(server, &drained.bytes)?;
            Ok(result)
        }
        "peek" => server
            .session_ref()?
            .peek_output_with_provenance_handle()
            .map_err(map_binding)?
            .map_or(Ok(Value::Null), |chunk| output_chunk_json(&chunk)),
        _ => Err(RequestError::invalid("output action is unsupported")),
    }
}

pub(crate) fn evidence(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("evidence.")
        .ok_or_else(|| RequestError::internal("evidence operation was not normalized"))?;
    match action {
        "snapshot" | "authority" => Ok(server
            .session_ref()?
            .authority_snapshot_handle()
            .map_err(map_binding)?
            .map_or(Value::Null, |value| authority_json(&value))),
        "frame" | "lastApplied" => Ok(server
            .session_ref()?
            .last_applied_commit_handle()
            .map_err(map_binding)?
            .map_or(Ok(Value::Null), |value| applied_json(&value))?),
        "events" | "commits" => {
            let maximum =
                drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
            drain_events_into_capture(server, maximum, &request.id)
        }
        "hit" | "hitTest" => {
            let column = u32_field(&request.value, "column")?;
            let row = u32_field(&request.value, "row")?;
            let pointer = request.value.get("pointerId").and_then(Value::as_str);
            let applied = server
                .session_ref()?
                .last_applied_commit_handle()
                .map_err(map_binding)?
                .ok_or_else(|| RequestError::state("hit-test requires an applied commit"))?;
            if column >= applied.columns || row >= applied.rows {
                return Err(RequestError::invalid(
                    "hit-test coordinates are outside the applied frame",
                ));
            }
            Ok(server
                .session_ref()?
                .hit_test_handle(column, row, pointer)
                .map_err(map_binding)?
                .map_or(Value::Null, |value| hit_receipt_json(&value)))
        }
        "diagnostics" => diagnostics_json(server.session_ref()?),
        "receipt" => readiness_receipt(server, request),
        _ => Err(RequestError::invalid("evidence action is unsupported")),
    }
}

pub(crate) fn mask(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("mask.")
        .ok_or_else(|| RequestError::internal("mask operation was not normalized"))?;
    let applied = server.session_ref()?.last_applied_commit_handle().map_err(map_binding)?;
    let Some(applied) = applied else {
        if action == "set" {
            return Err(RequestError::state("mask replacement requires an applied commit"));
        }
        return Ok(Value::Array(Vec::new()));
    };
    enforce_frame_bounds(&applied.native_frame)?;
    enforce_geometry_bounds(&applied.geometry)?;
    match action {
        "list" | "get" => {
            if applied.geometry.hit_regions.len() > MAX_MASKS {
                return Err(RequestError::internal("native mask count exceeds response limit"));
            }
            let masks = applied.geometry.hit_regions.iter().enumerate().filter_map(|(index, region)| region.rounded_mask.as_ref().map(|mask| (index, mask))).map(|(index, mask)| {
                if mask.data.len() > MAX_MASK_BYTES { return Err(RequestError::internal("native mask exceeds response limit")); }
                if mask.depth > MAX_MASK_DEPTH { return Err(RequestError::internal("native mask depth exceeds response limit")); }
                Ok(json!({ "index": index, "bounds": rect_json(&mask.bounds), "depth": mask.depth, "shapeGeneration": mask.shape_generation, "data": encode_base64(&mask.data) }))
            }).collect::<Result<Vec<_>, RequestError>>()?;
            Ok(Value::Array(masks))
        }
        "set" => {
            let values = match request.value.get("masks") {
                Some(Value::Array(values)) => Some(values.as_slice()),
                Some(_) => return Err(RequestError::invalid("masks must be an array")),
                None => None,
            };
            let count = values.map_or(1, <[Value]>::len);
            if count > MAX_MASKS {
                return Err(RequestError::invalid("mask request exceeds its count limit"));
            }
            let mut parsed = Vec::with_capacity(count);
            if let Some(values) = values {
                for value in values {
                    let Value::Object(object) = value else {
                        return Err(RequestError::invalid("mask entry must be an object"));
                    };
                    parsed.push(parse_hit_test_mask(object)?);
                }
            } else {
                parsed.push(parse_hit_test_mask(&request.value)?);
            }
            let result = json!({ "accepted": true, "count": parsed.len() });
            preflight_response(&request.id, &result)?;
            server.session_ref()?.set_hit_test_masks_handle(&parsed).map_err(map_binding)?;
            Ok(result)
        }
        _ => Err(RequestError::invalid("mask action is unsupported")),
    }
}

pub(crate) fn diagnostics_counts(
    session: &NativeSession,
) -> Result<(usize, usize, usize), RequestError> {
    Ok((
        session.pending_events_handle().map_err(map_binding)?,
        session.pending_input_events_handle().map_err(map_binding)?,
        session.pending_output_handle().map_err(map_binding)?,
    ))
}

impl Server {
    pub(crate) fn new(identity: BuildIdentity) -> Self {
        Self {
            identity,
            session: None,
            session_generation: 0,
            last_numeric_request_id: None,
            seen_request_ids: BTreeSet::new(),
            captured: CapturedState::default(),
            readiness_probe: ReadinessProbe::default(),
            readiness_ack: None,
            retained_targets: BTreeSet::new(),
            retained_transaction: None,
        }
    }

    pub(crate) fn session_ref(&self) -> Result<&NativeSession, RequestError> {
        self.session
            .as_ref()
            .ok_or_else(|| RequestError::state("operation requires an active session"))
    }
}

pub(crate) fn sync_retained_targets(server: &mut Server, applied: &NativeAppliedCommit) {
    if server.retained_transaction.as_deref() == Some(applied.transaction.as_str()) {
        return;
    }
    server.retained_targets.clear();
    for placement in &applied.geometry.placements {
        server.retained_targets.insert(TargetKey {
            node: placement.node.to_string(),
            generation: placement.generation.to_string(),
            native_node: placement.native_node.to_string(),
        });
    }
    for region in &applied.geometry.hit_regions {
        server.retained_targets.insert(TargetKey::from_target(&region.target));
        server.retained_targets.insert(TargetKey::from_target(&region.owner));
    }
    server.retained_transaction = Some(applied.transaction.clone());
}
