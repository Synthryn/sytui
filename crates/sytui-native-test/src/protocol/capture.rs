//! Capture requests: canonical captures of output, input and pointer state.

use super::{
    CapturedState, InputDrain, MAX_CAPTURE_BYTES, MAX_RESPONSE_PAYLOAD_BYTES, NativeEvent,
    ReadinessProbe, Request, RequestError, Serialize, Server, TargetKey, Value, base64_encoded_len,
    diagnostics_counts, encode_base64, event_values, event_witnesses, event_witnesses_match,
    input_drain_json, json, map_binding, parse_hit_test_capture_request, preflight_response,
    require_current_scope, same_input_drain, serialize_json_capped, serialized_len_capped, sha256,
    sync_retained_targets, target_json,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CanonicalCapture<'a> {
    schema: &'static str,
    harness_revision: &'static str,
    commits: &'a [Value],
    input_events: &'a [Value],
    input_admissions: &'a [Value],
    output_base64: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapturePreview<'a> {
    schema: &'static str,
    harness_revision: &'static str,
    commits: &'a [Value],
    input_events: &'a [Value],
    input_admissions: &'a [Value],
    output_base64: &'a str,
    canonical_json: &'a str,
    sha256: &'a str,
    output_text: &'a str,
}

pub(crate) struct CaptureParts {
    output_base64: String,
    canonical: String,
    digest: String,
    output_text: String,
}

pub(crate) fn capture(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    require_current_scope(server, request)?;
    preflight_capture_response(&request.id, &server.captured)?;
    flush(server, &request.id)?;
    capture_result(&request.id, &server.captured)
}

pub(crate) fn capture_result(id: &str, captured: &CapturedState) -> Result<Value, RequestError> {
    let parts = capture_parts(captured)?;
    let result = json!({
        "schema": "sytui.native-test-capture:0.1",
        "harnessRevision": "0.1",
        "commits": &captured.commits,
        "inputEvents": &captured.input_events,
        "inputAdmissions": &captured.input_admissions,
        "outputBase64": parts.output_base64,
        "canonicalJson": parts.canonical,
        "sha256": parts.digest,
        "outputText": parts.output_text,
    });
    preflight_response(id, &result)?;
    Ok(result)
}

pub(crate) fn preflight_capture_response(
    id: &str,
    captured: &CapturedState,
) -> Result<(), RequestError> {
    let _ = capture_result(id, captured)?;
    Ok(())
}

pub(crate) fn capture_parts(captured: &CapturedState) -> Result<CaptureParts, RequestError> {
    let encoded_length = base64_encoded_len(captured.output.len())?;
    if encoded_length > MAX_CAPTURE_BYTES {
        return Err(RequestError::state("capture base64 output exceeds its byte limit"));
    }
    let output_base64 = encode_base64(&captured.output);
    let canonical_capture = CanonicalCapture {
        schema: "sytui.native-test-capture:0.1",
        harness_revision: "0.1",
        commits: &captured.commits,
        input_events: &captured.input_events,
        input_admissions: &captured.input_admissions,
        output_base64: &output_base64,
    };
    let canonical =
        String::from_utf8(serialize_json_capped(&canonical_capture, MAX_CAPTURE_BYTES, "capture")?)
            .map_err(|error| {
                RequestError::internal(format!("capture JSON is not UTF-8: {error}"))
            })?;
    let digest = sha256(canonical.as_bytes());
    let maximum_lossy_bytes = captured
        .output
        .len()
        .checked_mul(3)
        .ok_or_else(|| RequestError::state("capture text size overflowed"))?;
    if maximum_lossy_bytes > MAX_CAPTURE_BYTES {
        return Err(RequestError::state("capture text exceeds its byte limit"));
    }
    let output_text = String::from_utf8_lossy(&captured.output).into_owned();
    let preview = CapturePreview {
        schema: canonical_capture.schema,
        harness_revision: canonical_capture.harness_revision,
        commits: canonical_capture.commits,
        input_events: canonical_capture.input_events,
        input_admissions: canonical_capture.input_admissions,
        output_base64: canonical_capture.output_base64,
        canonical_json: &canonical,
        sha256: &digest,
        output_text: &output_text,
    };
    serialized_len_capped(&preview, MAX_RESPONSE_PAYLOAD_BYTES, "capture response")?;
    Ok(CaptureParts { output_base64, canonical, digest, output_text })
}

pub(crate) fn capture_pointer(
    server: &mut Server,
    request: &Request,
) -> Result<Value, RequestError> {
    require_current_scope(server, request)?;
    let capture = parse_hit_test_capture_request(&request.value)?;
    let result = json!({ "accepted": true, "pointerId": capture.pointer_id, "target": target_json(&capture.target) });
    preflight_response(&request.id, &result)?;
    server.session_ref()?.capture_pointer_handle(&capture).map_err(map_binding)?;
    server.retained_targets.insert(TargetKey::from_target(&capture.target));
    Ok(result)
}

/// The pending output bytes, without draining them.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn preview_output(server: &Server, pending: usize) -> Result<Vec<u8>, RequestError> {
    if pending == 0 {
        return Ok(Vec::new());
    }
    let output = server
        .session_ref()?
        .preview_output_handle(
            u32::try_from(MAX_CAPTURE_BYTES)
                .map_err(|_| RequestError::internal("capture byte limit exceeds uint32"))?,
        )
        .map_err(map_binding)?;
    if output.len() != pending {
        return Err(RequestError::state("capture output exceeds its byte limit"));
    }
    Ok(output)
}

/// Drain the previewed input events and verify the queue did not change in between.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn drain_input_checked(server: &Server, preview: &InputDrain) -> Result<(), RequestError> {
    let count = u32::try_from(preview.events.len())
        .map_err(|_| RequestError::internal("input preview count exceeds uint32"))?;
    let drained = server
        .session_ref()?
        .drain_input_events_with_provenance_handle(count)
        .map_err(map_binding)?;
    if !same_input_drain(preview, &drained) {
        return Err(RequestError::internal(
            "input queue changed between preview and destructive drain",
        ));
    }
    Ok(())
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn flush(server: &mut Server, response_id: &str) -> Result<(), RequestError> {
    for _ in 0..256 {
        let pending = diagnostics_counts(server.session_ref()?)?;
        if pending.0 == 0 && pending.1 == 0 && pending.2 == 0 {
            return Ok(());
        }
        let event_preview = if pending.0 == 0 {
            Vec::new()
        } else {
            server.session_ref()?.preview_events_handle(u32::MAX).map_err(map_binding)?
        };
        let event_values = event_values(&event_preview)?;
        let input_preview = if pending.1 == 0 {
            None
        } else {
            Some(
                server
                    .session_ref()?
                    .preview_input_events_with_provenance_handle(u32::MAX)
                    .map_err(map_binding)?,
            )
        };
        let (input_admissions, input_events) = if let Some(preview) = input_preview.as_ref() {
            let (_, admissions, events) = input_drain_json(preview)?;
            (admissions, events)
        } else {
            (Vec::new(), Vec::new())
        };
        let output_preview = preview_output(server, pending.2)?;
        let candidate = preflight_capture_update(
            server,
            &event_values,
            &input_admissions,
            &input_events,
            &output_preview,
        )?;
        preflight_capture_response(response_id, &candidate)?;
        if event_preview.is_empty()
            && input_preview.as_ref().is_none_or(|preview| preview.events.is_empty())
            && output_preview.is_empty()
        {
            std::thread::yield_now();
            continue;
        }
        let publication_micros = if event_preview.is_empty() {
            Vec::new()
        } else {
            ReadinessProbe::publication_timestamps(server.session_ref()?, &event_preview)?
        };
        let worker_completions = if event_preview.is_empty() {
            Vec::new()
        } else {
            ReadinessProbe::completion_receipts(server.session_ref()?, &event_preview)?
        };
        let expected_event_witnesses = event_witnesses(&event_preview);
        let events = if event_preview.is_empty() {
            Vec::new()
        } else {
            let event_count = u32::try_from(event_preview.len())
                .map_err(|_| RequestError::internal("event preview count exceeds uint32"))?;
            server.session_ref()?.drain_events_handle(event_count).map_err(map_binding)?
        };
        if !event_witnesses_match(&events, &expected_event_witnesses) {
            return Err(RequestError::internal(
                "event queue changed between preview and destructive drain",
            ));
        }
        server.readiness_probe.record_drain(
            &events,
            event_values.len(),
            &publication_micros,
            &worker_completions,
        );
        if let Some(preview) = input_preview.as_ref().filter(|preview| !preview.events.is_empty()) {
            drain_input_checked(server, preview)?;
        }
        let output = drain_output_exact(server, output_preview.len())?;
        if output != output_preview {
            return Err(RequestError::internal(
                "output queue changed between preview and destructive drain",
            ));
        }
        retain_flushed_capture(
            server,
            &events,
            event_values,
            input_admissions,
            input_events,
            output,
        )?;
        std::thread::yield_now();
    }
    Err(RequestError::state("native session did not become ready within the bounded flush budget"))
}

pub(crate) fn retain_flushed_capture(
    server: &mut Server,
    events: &[NativeEvent],
    event_values: Vec<Value>,
    input_admissions: Vec<Value>,
    input_events: Vec<Value>,
    output: Vec<u8>,
) -> Result<(), RequestError> {
    for event in events {
        if let Some(applied) = event.applied.as_ref() {
            sync_retained_targets(server, applied);
        }
    }
    let charge = capture_values_resident_bytes(&event_values)?
        .checked_add(capture_values_resident_bytes(&input_admissions)?)
        .and_then(|bytes| bytes.checked_add(capture_values_resident_bytes(&input_events).ok()?))
        .and_then(|bytes| bytes.checked_add(output.len()))
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
    server.captured.reserve(charge)?;
    server.captured.commits.extend(event_values);
    server.captured.input_admissions.extend(input_admissions);
    server.captured.input_events.extend(input_events);
    server.captured.output.extend(output);
    Ok(())
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn drain_output_exact(server: &Server, length: usize) -> Result<Vec<u8>, RequestError> {
    let mut output = Vec::with_capacity(length);
    while output.len() < length {
        let remaining = length.saturating_sub(output.len());
        let maximum = u32::try_from(remaining)
            .map_err(|_| RequestError::internal("output drain size exceeds uint32"))?;
        let chunk = server.session_ref()?.drain_output_handle(maximum).map_err(map_binding)?;
        if chunk.is_empty() {
            return Err(RequestError::internal(
                "output queue changed before the preflighted drain completed",
            ));
        }
        output.extend(chunk);
    }
    Ok(output)
}

impl CapturedState {
    pub(crate) fn ensure_capacity(&self, additional: usize) -> Result<usize, RequestError> {
        let next = self
            .resident_bytes
            .checked_add(additional)
            .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
        if next > MAX_CAPTURE_BYTES {
            return Err(RequestError::state("capture resident bytes exceed their limit"));
        }
        Ok(next)
    }

    pub(crate) fn reserve(&mut self, additional: usize) -> Result<(), RequestError> {
        self.resident_bytes = self.ensure_capacity(additional)?;
        Ok(())
    }
}

pub(crate) fn preflight_capture_update(
    server: &Server,
    commits: &[Value],
    admissions: &[Value],
    events: &[Value],
    output: &[u8],
) -> Result<CapturedState, RequestError> {
    let charge = capture_values_resident_bytes(commits)?
        .checked_add(capture_values_resident_bytes(admissions)?)
        .and_then(|bytes| bytes.checked_add(capture_values_resident_bytes(events).ok()?))
        .and_then(|bytes| bytes.checked_add(output.len()))
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
    server.captured.ensure_capacity(charge)?;
    let mut candidate = server.captured.clone();
    candidate.reserve(charge)?;
    candidate.commits.extend_from_slice(commits);
    candidate.input_admissions.extend_from_slice(admissions);
    candidate.input_events.extend_from_slice(events);
    candidate.output.extend_from_slice(output);
    let _ = capture_parts(&candidate)?;
    Ok(candidate)
}

pub(crate) fn capture_values_resident_bytes(values: &[Value]) -> Result<usize, RequestError> {
    values.iter().try_fold(0_usize, |total, value| {
        total
            .checked_add(value_resident_bytes(value)?)
            .ok_or_else(|| RequestError::state("capture resident size overflowed"))
    })
}

pub(crate) fn value_resident_bytes(value: &Value) -> Result<usize, RequestError> {
    let dynamic = match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => 0,
        Value::String(value) => value.capacity(),
        Value::Array(values) => {
            let allocation = values
                .capacity()
                .checked_mul(std::mem::size_of::<Value>())
                .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
            values.iter().try_fold(allocation, |total, value| {
                total
                    .checked_add(value_resident_bytes(value)?)
                    .ok_or_else(|| RequestError::state("capture resident size overflowed"))
            })?
        }
        Value::Object(values) => values.iter().try_fold(0_usize, |total, (key, value)| {
            let entry = std::mem::size_of::<String>()
                .checked_add(std::mem::size_of::<Value>())
                .and_then(|bytes| bytes.checked_add(key.capacity()))
                .and_then(|bytes| bytes.checked_add(3 * std::mem::size_of::<usize>()))
                .and_then(|bytes| bytes.checked_add(value_resident_bytes(value).ok()?))
                .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
            total
                .checked_add(entry)
                .ok_or_else(|| RequestError::state("capture resident size overflowed"))
        })?,
    };
    std::mem::size_of::<Value>()
        .checked_add(dynamic)
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))
}

pub(crate) fn append_output(server: &mut Server, bytes: &[u8]) -> Result<(), RequestError> {
    server.captured.reserve(bytes.len())?;
    server.captured.output.extend_from_slice(bytes);
    Ok(())
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn drain_input_into_capture(
    server: &mut Server,
    maximum: u32,
    response_id: &str,
) -> Result<Value, RequestError> {
    let preview = server
        .session_ref()?
        .preview_input_events_with_provenance_handle(maximum)
        .map_err(map_binding)?;
    let (result, admissions, events) = input_drain_json(&preview)?;
    preflight_response(response_id, &result)?;
    let charge = capture_values_resident_bytes(&admissions)?
        .checked_add(capture_values_resident_bytes(&events)?)
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
    preflight_capture_update(server, &[], &admissions, &events, &[])?;
    let count = u32::try_from(preview.events.len())
        .map_err(|_| RequestError::internal("input preview count exceeds uint32"))?;
    let drain = server
        .session_ref()?
        .drain_input_events_with_provenance_handle(count)
        .map_err(map_binding)?;
    if !same_input_drain(&preview, &drain) {
        return Err(RequestError::internal(
            "input queue changed between preview and destructive drain",
        ));
    }
    server.captured.reserve(charge)?;
    server.captured.input_admissions.extend(admissions);
    server.captured.input_events.extend(events);
    Ok(result)
}
