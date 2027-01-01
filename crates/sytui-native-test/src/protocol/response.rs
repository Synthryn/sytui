//! Response framing: success and error responses, bounded payloads and JSON forms of observations.

use super::{
    BindingError, BindingErrorKind, ErrorCode, InputDrain, MAX_FRAME_CELLS, MAX_FRAME_DIMENSION,
    MAX_FRAME_TEXT_BYTES, MAX_MASK_BYTES, MAX_MASK_DEPTH, MAX_MASKS, MAX_RESPONSE_BYTES,
    NativeAppliedCommit, NativeAuthoritySnapshot, NativeEvent, NativeFrameSnapshot,
    NativeGeometryMask, NativeGeometryRect, NativeGeometryTarget, NativeInputAdmission,
    NativeInputEvent, NativeInputObservation, NativeOutputChunkData, NativeSession,
    NativeTerminalObservation, ReadinessProbe, RequestError, Serialize, Server, Value,
    base64_encoded_len, capture_values_resident_bytes, encode_base64, event_witnesses,
    event_witnesses_match, json, preflight_capture_update, serialized_len_capped,
    sync_retained_targets,
};

pub(crate) fn diagnostics_json(session: &NativeSession) -> Result<Value, RequestError> {
    Ok(json!({
        "disposed": session.is_disposed_handle().map_err(map_binding)?,
        "pendingEvents": session.pending_events_handle().map_err(map_binding)?,
        "pendingInputEvents": session.pending_input_events_handle().map_err(map_binding)?,
        "pendingOutputBytes": session.pending_output_handle().map_err(map_binding)?,
        "wakeCount": session.wake_count_handle(),
        "lastFrameRevision": session.last_frame_revision_handle().map_err(map_binding)?.map(|value| value.to_string()),
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SuccessResponse<'a> {
    pub(crate) request_id: &'a str,
    pub(crate) ok: bool,
    pub(crate) result: &'a Value,
}

pub(crate) fn preflight_response(id: &str, result: &Value) -> Result<(), RequestError> {
    let envelope = SuccessResponse { request_id: id, ok: true, result };
    let _ = serialized_len_capped(&envelope, MAX_RESPONSE_BYTES, "response")?;
    Ok(())
}

pub(crate) fn preflight_feed_ack(id: &str) -> Result<(), RequestError> {
    let maximum = json!({ "count": u32::MAX, "admissionId": u64::MAX.to_string() });
    preflight_response(id, &maximum)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "The response takes ownership of the JSON result for its envelope."
)]
pub(crate) fn response(id: &str, result: Value) -> Value {
    json!({ "requestId": id, "ok": true, "result": result })
}

pub(crate) fn bounded_response(id: &str, result: Value) -> Value {
    let response = response(id, result);
    match serialized_len_capped(&response, MAX_RESPONSE_BYTES, "response") {
        Ok(_) => response,
        Err(error) => error.response(Some(id)),
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Binding errors are converted at the Result boundary and retained as owned messages."
)]
pub(crate) fn map_binding(error: BindingError) -> RequestError {
    let (code, expected, received) = match error.kind() {
        BindingErrorKind::InvalidInput => (ErrorCode::InvalidInput, None, None),
        BindingErrorKind::InvalidState
        | BindingErrorKind::StaleGeneration
        | BindingErrorKind::OutputRecovering => (ErrorCode::InvalidState, None, None),
        BindingErrorKind::NodeLimitExceeded { limit, count } => (
            ErrorCode::InvalidInput,
            Some(format!("at most {limit} retained nodes")),
            Some(count.to_string()),
        ),
        BindingErrorKind::Unsupported => (ErrorCode::Unsupported, None, None),
        BindingErrorKind::Internal | _ => (ErrorCode::Internal, None, None),
    };
    RequestError { code, message: error.message().to_owned(), expected, received, remedy: None }
}

pub(crate) fn feed_ack_json(ack: &sytui_native_session::InputFeedAck) -> Value {
    json!({ "count": ack.count, "admissionId": ack.admission_id })
}

pub(crate) fn observation_json(value: &NativeTerminalObservation) -> Value {
    json!({ "route": value.route, "columns": value.columns, "rows": value.rows, "colorDepth": value.color_depth, "inputIsTerminal": value.input_is_terminal, "outputIsTerminal": value.output_is_terminal, "headless": value.headless })
}
pub(crate) fn admission_json(value: &NativeInputAdmission) -> Value {
    json!({ "sequence": value.sequence, "admissionId": value.admission_id, "transaction": value.transaction, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch })
}
pub(crate) fn output_chunk_json(value: &NativeOutputChunkData) -> Result<Value, RequestError> {
    let encoded = base64_encoded_len(value.bytes.len())?;
    if encoded > MAX_RESPONSE_BYTES.saturating_sub(512) {
        return Err(RequestError::state("output response exceeds its byte limit"));
    }
    Ok(
        json!({ "bytes": encode_base64(&value.bytes), "transaction": value.transaction, "frame": value.frame, "rootEpoch": value.root_epoch, "offset": value.offset, "total": value.total }),
    )
}

pub(crate) fn same_output_chunk(
    left: &NativeOutputChunkData,
    right: &NativeOutputChunkData,
) -> bool {
    left.bytes == right.bytes
        && left.transaction == right.transaction
        && left.frame == right.frame
        && left.root_epoch == right.root_epoch
        && left.offset == right.offset
        && left.total == right.total
}

pub(crate) fn input_drain_json(
    value: &InputDrain,
) -> Result<(Value, Vec<Value>, Vec<Value>), RequestError> {
    let encoded = base64_encoded_len(value.bytes.len())?;
    let mut used = encoded
        .checked_add(1_024)
        .ok_or_else(|| RequestError::state("input response size overflowed"))?;
    if used > MAX_RESPONSE_BYTES {
        return Err(RequestError::state("input response exceeds its byte limit"));
    }
    let mut admissions = Vec::with_capacity(value.admissions.len());
    for admission in &value.admissions {
        push_bounded_value(&mut admissions, admission_json(admission), &mut used)?;
    }
    let mut events = Vec::with_capacity(value.events.len());
    for event in &value.events {
        push_bounded_value(&mut events, input_event_json(event), &mut used)?;
    }
    let result = json!({
        "bytes": encode_base64(&value.bytes),
        "admissions": &admissions,
        "events": &events,
    });
    serialized_len_capped(&result, MAX_RESPONSE_BYTES.saturating_sub(256), "input response")?;
    Ok((result, admissions, events))
}

pub(crate) fn same_input_drain(left: &InputDrain, right: &InputDrain) -> bool {
    left.bytes == right.bytes
        && left.admissions.len() == right.admissions.len()
        && left.events.len() == right.events.len()
        && left.admissions.iter().zip(&right.admissions).all(|(left, right)| {
            left.sequence == right.sequence
                && left.admission_id == right.admission_id
                && left.transaction == right.transaction
                && left.scene_revision == right.scene_revision
                && left.root_epoch == right.root_epoch
        })
        && left.events.iter().zip(&right.events).all(|(left, right)| {
            left.sequence == right.sequence
                && left.route_generation == right.route_generation
                && left.kind == right.kind
        })
}

pub(crate) fn event_json(value: &NativeEvent) -> Result<Value, RequestError> {
    Ok(
        json!({ "kind": value.kind, "transaction": value.transaction, "nodeCount": value.node_count, "applied": value.applied.as_ref().map(applied_json).transpose()? }),
    )
}

pub(crate) fn compact_event_json(value: &NativeEvent) -> Result<Value, RequestError> {
    Ok(json!({
        "kind": value.kind,
        "transaction": value.transaction,
        "nodeCount": value.node_count,
        "applied": value
            .applied
            .as_ref()
            .map(compact_applied_json)
            .transpose()?,
    }))
}

pub(crate) fn event_values(events: &[NativeEvent]) -> Result<Vec<Value>, RequestError> {
    let mut values = Vec::with_capacity(events.len());
    let mut used = 2_usize;
    for event in events {
        push_bounded_value(&mut values, event_json(event)?, &mut used)?;
    }
    Ok(values)
}

pub(crate) fn drain_events_into_capture(
    server: &mut Server,
    maximum: u32,
    response_id: &str,
) -> Result<Value, RequestError> {
    let preview = server.session_ref()?.preview_events_handle(maximum).map_err(map_binding)?;
    let values = event_values(&preview)?;
    let result = Value::Array(values.clone());
    preflight_response(response_id, &result)?;
    let charge = capture_values_resident_bytes(&values)?;
    preflight_capture_update(server, &values, &[], &[], &[])?;
    let preview_witnesses = event_witnesses(&preview);
    let count = u32::try_from(preview.len())
        .map_err(|_| RequestError::internal("event preview count exceeds uint32"))?;
    let publication_micros =
        ReadinessProbe::publication_timestamps(server.session_ref()?, &preview)?;
    let worker_completions = ReadinessProbe::completion_receipts(server.session_ref()?, &preview)?;
    let events = server.session_ref()?.drain_events_handle(count).map_err(map_binding)?;
    if !event_witnesses_match(&events, &preview_witnesses) {
        return Err(RequestError::internal(
            "event queue changed between preview and destructive drain",
        ));
    }
    server.readiness_probe.record_drain(
        &events,
        values.len(),
        &publication_micros,
        &worker_completions,
    );
    for event in &events {
        if let Some(applied) = event.applied.as_ref() {
            sync_retained_targets(server, applied);
        }
    }
    server.captured.reserve(charge)?;
    server.captured.commits.extend(values.iter().cloned());
    Ok(result)
}

pub(crate) fn push_bounded_value(
    values: &mut Vec<Value>,
    value: Value,
    used: &mut usize,
) -> Result<(), RequestError> {
    let separator = usize::from(!values.is_empty());
    let remaining =
        MAX_RESPONSE_BYTES.saturating_sub(256).saturating_sub(*used).saturating_sub(separator);
    let serialized = serialized_len_capped(&value, remaining, "response")?;
    *used = used
        .checked_add(separator)
        .and_then(|bytes| bytes.checked_add(serialized))
        .ok_or_else(|| RequestError::state("response size overflowed"))?;
    values.push(value);
    Ok(())
}

pub(crate) fn applied_json(value: &NativeAppliedCommit) -> Result<Value, RequestError> {
    enforce_frame_bounds(&value.native_frame)?;
    enforce_geometry_bounds(&value.geometry)?;
    enforce_applied_response_budget(value)?;
    Ok(
        json!({ "transaction": value.transaction, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "columns": value.columns, "rows": value.rows, "contentRows": value.content_rows, "frame": value.frame, "geometry": geometry_json(&value.geometry), "nativeFrame": frame_json(&value.native_frame), "ansiSpans": value.ansi_spans.iter().map(|span| json!({ "row": span.row, "column": span.column, "width": span.width, "start": span.start, "end": span.end })).collect::<Vec<_>>() }),
    )
}

pub(crate) fn compact_applied_json(value: &NativeAppliedCommit) -> Result<Value, RequestError> {
    let cells_scanned = value.geometry.placements.iter().try_fold(0_u64, |total, placement| {
        let area = u64::from(placement.rect.width)
            .checked_mul(u64::from(placement.rect.height))
            .ok_or_else(|| RequestError::state("native geometry area overflowed"))?;
        total
            .checked_add(area)
            .ok_or_else(|| RequestError::state("native geometry area overflowed"))
    })?;
    let visible_placements =
        value.geometry.placements.iter().filter(|placement| placement.visible).count();
    Ok(json!({
        "transaction": value.transaction,
        "sessionGeneration": value.session_generation,
        "sceneRevision": value.scene_revision,
        "rootEpoch": value.root_epoch,
        "columns": value.columns,
        "rows": value.rows,
        "frame": value.frame,
        "geometry": {
            "geometryHash": value.geometry.geometry_hash,
            "placementCount": value.geometry.placements.len(),
            "hitRegionCount": value.geometry.hit_regions.len(),
            "visiblePlacementCount": visible_placements,
            "cellsScanned": cells_scanned,
        },
        "nativeFrameHash": value.native_frame.frame_hash,
    }))
}

pub(crate) fn geometry_json(value: &sytui_native_session::NativeInteractionGeometry) -> Value {
    json!({ "geometryHash": value.geometry_hash, "witness": { "transaction": value.witness.transaction, "sessionGeneration": value.witness.session_generation, "sceneRevision": value.witness.scene_revision, "rootEpoch": value.witness.root_epoch, "columns": value.witness.columns, "rows": value.witness.rows }, "activeConditions": value.active_conditions, "placements": value.placements.iter().map(placement_json).collect::<Vec<_>>(), "hitRegions": value.hit_regions.iter().map(hit_region_json).collect::<Vec<_>>() })
}

pub(crate) fn placement_json(value: &sytui_native_session::NativeGeometryPlacement) -> Value {
    json!({ "node": value.node.to_string(), "generation": value.generation.to_string(), "owner": value.owner.map(|owner| owner.to_string()), "nativeNode": value.native_node.to_string(), "nativeOwner": value.native_owner.map(|owner| owner.to_string()), "rect": rect_json(&value.rect), "contentRect": rect_json(&value.content_rect), "clippedRect": value.clipped_rect.as_ref().map(rect_json), "scrollExtent": { "width": value.scroll_extent.width, "height": value.scroll_extent.height }, "scrollOffset": { "columns": value.scroll_offset.columns, "rows": value.scroll_offset.rows }, "visible": value.visible, "isOverlay": value.is_overlay, "zIndex": value.z_index, "sourceOrder": value.source_order, "backdrop": value.backdrop, "modalScope": value.modal_scope.as_ref().map(target_json), "visibleChildAnchor": value.visible_child_anchor.as_ref().map(|anchor| json!({ "child": target_json(&anchor.child), "intraChildRow": anchor.intra_child_row, "viewportRow": anchor.viewport_row })) })
}

pub(crate) fn hit_region_json(value: &sytui_native_session::NativeGeometryHitRegion) -> Value {
    json!({ "target": target_json(&value.target), "owner": target_json(&value.owner), "rect": rect_json(&value.rect), "clipRect": value.clip_rect.as_ref().map(rect_json), "ownerSpan": value.owner_span.as_ref().map(rect_json), "parts": value.parts.as_ref().map(|parts| parts.iter().map(rect_json).collect::<Vec<_>>()), "scrollOffset": { "columns": value.scroll_offset.columns, "rows": value.scroll_offset.rows }, "visible": value.visible, "paintOrder": value.paint_order, "backdrop": value.backdrop, "modalScope": value.modal_scope.as_ref().map(target_json), "pointerEvents": value.pointer_events.as_str(), "disabled": value.disabled, "roundedMask": value.rounded_mask.as_ref().map(mask_json) })
}
pub(crate) fn mask_json(value: &NativeGeometryMask) -> Value {
    json!({ "bounds": rect_json(&value.bounds), "depth": value.depth, "shapeGeneration": value.shape_generation, "data": encode_base64(&value.data) })
}
pub(crate) fn target_json(value: &NativeGeometryTarget) -> Value {
    json!({ "node": value.node.to_string(), "generation": value.generation.to_string(), "nativeNode": value.native_node.to_string() })
}
pub(crate) fn rect_json(value: &NativeGeometryRect) -> Value {
    json!({ "column": value.column, "row": value.row, "width": value.width, "height": value.height })
}
pub(crate) fn hit_receipt_json(value: &sytui_native_session::NativeHitTestReceipt) -> Value {
    json!({ "sequence": value.sequence, "admissionId": value.admission_id, "transaction": value.transaction, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "pointerId": value.pointer_id, "target": { "session": value.target.session, "node": value.target.node, "generation": value.target.generation }, "owner": { "session": value.owner.session, "node": value.owner.node, "generation": value.owner.generation }, "column": value.column, "row": value.row, "visibleRect": rect_json(&value.visible_rect), "layer": value.layer, "paintOrder": value.paint_order, "captured": value.captured, "selectionStartAllowed": value.selection_start_allowed })
}

pub(crate) fn authority_json(value: &NativeAuthoritySnapshot) -> Value {
    json!({ "scene": { "rootId": value.scene.root_id, "nodes": value.scene.nodes.iter().map(|node| json!({ "id": node.id, "kind": node.kind, "children": node.children, "text": node.text })).collect::<Vec<_>>() }, "style": { "classes": value.style.classes }, "focus": { "focusedNodeId": value.focus.focused_node_id, "order": value.focus.order, "scope": value.focus.scope }, "semanticSnapshot": semantic_json(&value.semantic_snapshot), "input": value.input.as_ref().map(input_observation_json), "events": value.events.iter().map(event_observation_json).collect::<Vec<_>>() })
}

pub(crate) fn semantic_json(value: &sytui_native_session::NativeSemanticSnapshot) -> Value {
    json!({ "specContractId": value.spec_contract_id, "specRevision": value.spec_revision, "sessionGeneration": value.session_generation, "revision": value.revision, "focusedNodeId": value.focused_node_id, "nodes": value.nodes.iter().map(|node| json!({ "actions": node.actions, "bounds": node.bounds.as_ref().map(rect_json), "description": node.description, "id": node.id, "name": node.name, "parentId": node.parent_id, "redacted": node.redacted, "relationships": node.relationships, "role": node.role, "state": { "checked": node.state.checked, "disabled": node.state.disabled, "expanded": node.state.expanded, "selected": node.state.selected }, "textRange": node.text_range.as_ref().map(|range| json!({ "start": range.start, "end": range.end })), "value": node.value })).collect::<Vec<_>>(), "textualProjection": value.textual_projection.iter().map(|item| json!({ "nodeId": item.node_id, "order": item.order, "text": item.text })).collect::<Vec<_>>(), "liveUpdates": value.live_updates.iter().map(|item| json!({ "nodeId": item.node_id, "politeness": item.politeness, "text": item.text })).collect::<Vec<_>>(), "fullResync": value.full_resync })
}

pub(crate) fn input_observation_json(value: &NativeInputObservation) -> Value {
    json!({ "callbackToken": value.callback_token, "commandId": value.command_id, "key": value.key, "modifiers": value.modifiers, "outcome": value.outcome, "registration": value.registration, "route": value.route, "sequence": value.sequence, "targetId": value.target_id, "targetGeneration": value.target_generation, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "routeGeneration": value.route_generation })
}
pub(crate) fn event_observation_json(
    value: &sytui_native_session::NativeEventObservation,
) -> Value {
    json!({ "callbackToken": value.callback_token, "kind": value.kind, "key": value.key, "modifiers": value.modifiers, "sequence": value.sequence, "targetId": value.target_id, "actionId": value.action_id, "commandId": value.command_id, "inputRoute": value.input_route, "outcome": value.outcome, "registration": value.registration, "targetGeneration": value.target_generation, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "routeGeneration": value.route_generation })
}

pub(crate) fn input_event_json(value: &NativeInputEvent) -> Value {
    json!({ "sequence": value.sequence, "routeGeneration": value.route_generation, "kind": value.kind, "target": value.target.as_ref().map(|target| json!({ "session": target.session, "node": target.node, "generation": target.generation })), "hitTestPresent": value.hit_test_present, "hitTest": value.hit_test.as_ref().map(hit_receipt_json), "pointerId": value.pointer_id, "key": value.key, "modifiers": value.modifiers, "eventType": value.event_type, "shiftedKey": value.shifted_key, "baseLayoutKey": value.base_layout_key, "text": value.text, "action": value.action, "button": value.button, "column": value.column, "row": value.row, "delta": value.delta, "deltaColumn": value.delta_column, "focused": value.focused, "replyKind": value.reply_kind, "command": value.command, "payload": value.payload, "controlKind": value.control_kind, "recognized": value.recognized, "columns": value.columns, "rows": value.rows, "signal": value.signal, "composition": value.composition, "preedit": value.preedit, "compositionCursor": value.composition_cursor, "errorCode": value.error_code, "errorClass": value.error_class, "terminalOutcome": value.terminal_outcome, "retryability": value.retryability, "expected": value.expected, "received": value.received, "remedy": value.remedy })
}

pub(crate) fn frame_json(value: &NativeFrameSnapshot) -> Value {
    json!({ "frameHash": value.frame_hash, "unicodeProfile": value.unicode_profile, "columns": value.columns, "rows": value.rows, "spans": value.spans.iter().map(|span| json!({ "id": span.id, "row": span.row, "column": span.column, "width": span.width, "text": span.text, "styleId": span.style_id, "sourceStart": span.source_start, "sourceEnd": span.source_end, "sourceNode": span.source_node, "selectable": span.selectable, "selected": span.selected, "rendererSelected": span.renderer_selected })).collect::<Vec<_>>(), "cells": value.cells.iter().map(|cell| json!({ "kind": cell.kind, "spanId": cell.span_id, "headOffset": cell.head_offset, "styleId": cell.style_id, "selectable": cell.selectable, "selected": cell.selected, "rendererSelected": cell.renderer_selected })).collect::<Vec<_>>(), "cursor": value.cursor.as_ref().map(|cursor| json!({ "column": cursor.column, "row": cursor.row, "visible": cursor.visible, "shape": cursor.shape })) })
}

pub(crate) fn enforce_frame_bounds(value: &NativeFrameSnapshot) -> Result<(), RequestError> {
    if value.columns == 0
        || value.rows == 0
        || value.columns > MAX_FRAME_DIMENSION
        || value.rows > MAX_FRAME_DIMENSION
    {
        return Err(RequestError::invalid("native frame dimensions exceed their bound"));
    }
    let cells = usize::try_from(value.columns)
        .ok()
        .and_then(|columns| {
            usize::try_from(value.rows).ok().and_then(|rows| columns.checked_mul(rows))
        })
        .ok_or_else(|| RequestError::invalid("native frame cell count overflowed"))?;
    if cells > MAX_FRAME_CELLS || value.cells.len() != cells {
        return Err(RequestError::invalid("native frame cell count is invalid"));
    }
    if value.spans.len() > MAX_FRAME_CELLS {
        return Err(RequestError::invalid("native frame span count exceeds its bound"));
    }
    let text_bytes = value
        .spans
        .iter()
        .try_fold(0_usize, |total, span| total.checked_add(span.text.len()))
        .ok_or_else(|| RequestError::invalid("native frame text size overflowed"))?;
    if text_bytes > MAX_FRAME_TEXT_BYTES {
        return Err(RequestError::invalid("native frame text exceeds its bound"));
    }
    Ok(())
}

pub(crate) fn enforce_geometry_bounds(
    value: &sytui_native_session::NativeInteractionGeometry,
) -> Result<(), RequestError> {
    if value.hit_regions.len() > MAX_MASKS {
        return Err(RequestError::invalid("native hit region count exceeds its bound"));
    }
    for region in &value.hit_regions {
        if let Some(mask) = region.rounded_mask.as_ref()
            && (mask.data.len() > MAX_MASK_BYTES || mask.depth > MAX_MASK_DEPTH)
        {
            return Err(RequestError::invalid("native hit mask exceeds its bound"));
        }
    }
    Ok(())
}

pub(crate) fn enforce_applied_response_budget(
    value: &NativeAppliedCommit,
) -> Result<(), RequestError> {
    let text_bytes = value
        .native_frame
        .spans
        .iter()
        .try_fold(0usize, |total, span| total.checked_add(span.text.len()))
        .ok_or_else(|| RequestError::state("native evidence size overflowed"))?;
    let estimated = text_bytes
        .checked_add(value.native_frame.cells.len().saturating_mul(96))
        .and_then(|size| size.checked_add(value.native_frame.spans.len().saturating_mul(192)))
        .and_then(|size| size.checked_add(value.geometry.placements.len().saturating_mul(320)))
        .and_then(|size| size.checked_add(value.geometry.hit_regions.len().saturating_mul(320)))
        .and_then(|size| size.checked_add(value.ansi_spans.len().saturating_mul(64)))
        .ok_or_else(|| RequestError::state("native evidence size overflowed"))?;
    if estimated > MAX_RESPONSE_BYTES {
        return Err(RequestError::state("native evidence exceeds response limit"));
    }
    Ok(())
}
