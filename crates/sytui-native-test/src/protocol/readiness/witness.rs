//! Fingerprints that bind readiness witnesses to the evidence they cover.

use super::super::{
    MAX_READINESS_RECEIPTS, NativeAppliedCommit, NativeEvent, NativeFrameSnapshot,
    NativeGeometryMask, NativeGeometryRect, NativeGeometryTarget, NativeOutputChunkData,
    ReadinessAppliedWitness, ReadinessEventWitness, ReadinessOutputWitness, ReadinessProbe,
    RequestError, Sha256,
};
use sha2::Digest;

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
    fingerprint_string(hasher, &value.node.to_string());
    fingerprint_string(hasher, &value.generation.to_string());
    fingerprint_string(hasher, &value.native_node.to_string());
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
        fingerprint_string(hasher, &placement.node.to_string());
        fingerprint_string(hasher, &placement.generation.to_string());
        fingerprint_optional_string(
            hasher,
            placement.owner.map(|owner| owner.to_string()).as_ref(),
        );
        fingerprint_string(hasher, &placement.native_node.to_string());
        fingerprint_optional_string(
            hasher,
            placement.native_owner.map(|owner| owner.to_string()).as_ref(),
        );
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
        fingerprint_optional_target(
            hasher,
            placement.visible_child_anchor.as_ref().map(|anchor| &anchor.child),
        );
        if let Some(anchor) = placement.visible_child_anchor.as_ref() {
            fingerprint_u32(hasher, anchor.intra_child_row);
            fingerprint_u32(hasher, anchor.viewport_row);
        }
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
        fingerprint_string(hasher, region.pointer_events.as_str());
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

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
