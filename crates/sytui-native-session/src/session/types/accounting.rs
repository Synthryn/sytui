use super::super::*;
use super::*;
use sytui_engine::BTREE_NODE_ALLOCATION_FLOOR;

pub(crate) fn add_resident_bytes(total: &mut usize, additional: usize) -> BindingResult<()> {
    *total = total.checked_add(additional).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    Ok(())
}

pub(crate) fn add_capacity<T>(total: &mut usize, capacity: usize) -> BindingResult<()> {
    let bytes = capacity.checked_mul(size_of::<T>()).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    add_resident_bytes(total, bytes)
}

pub(crate) fn add_string_capacity(total: &mut usize, value: &String) -> BindingResult<()> {
    add_resident_bytes(total, value.capacity())
}

pub(crate) fn add_optional_string_capacity(
    total: &mut usize,
    value: Option<&String>,
) -> BindingResult<()> {
    if let Some(value) = value {
        add_string_capacity(total, value)?;
    }
    Ok(())
}

pub(crate) fn add_btree_string_map_resident_bytes<T>(
    total: &mut usize,
    values: &BTreeMap<String, T>,
) -> BindingResult<()> {
    let node_overhead =
        BTREE_NODE_ALLOCATION_FLOOR.checked_add(size_of::<(String, T)>()).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
    add_resident_bytes(
        total,
        values.len().checked_mul(node_overhead).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?,
    )?;
    for key in values.keys() {
        add_string_capacity(total, key)?;
    }
    Ok(())
}

pub(crate) fn add_btree_string_string_map_resident_bytes(
    total: &mut usize,
    values: &BTreeMap<String, String>,
) -> BindingResult<()> {
    add_btree_string_map_resident_bytes(total, values)?;
    for value in values.values() {
        add_string_capacity(total, value)?;
    }
    Ok(())
}

pub(crate) fn add_btree_set_resident_bytes<T>(
    total: &mut usize,
    values: &BTreeSet<T>,
) -> BindingResult<()> {
    let node_overhead =
        BTREE_NODE_ALLOCATION_FLOOR.checked_add(size_of::<T>()).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
    add_resident_bytes(
        total,
        values.len().checked_mul(node_overhead).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?,
    )
}

pub(crate) fn commit_context_allocated_bytes(context: &CommitContext) -> BindingResult<usize> {
    let mut total = 0;
    add_optional_string_capacity(&mut total, context.frame.as_ref())?;
    add_capacity::<TargetBinding>(&mut total, context.target_bindings.capacity())?;
    add_capacity::<LayoutOverlay>(&mut total, context.overlays.capacity())?;
    add_btree_set_resident_bytes(&mut total, &context.overlay_backdrops)?;
    if let Some(profile) = context.profile.as_ref() {
        add_optional_string_capacity(&mut total, profile.name.as_ref())?;
    }
    if let Some(snapshot) = context.capability_snapshot.as_ref() {
        add_btree_string_map_resident_bytes(&mut total, &snapshot.features)?;
        add_optional_string_capacity(&mut total, snapshot.route.as_ref())?;
        add_string_capacity(&mut total, &snapshot.route_generation)?;
    }
    add_capacity::<(StyleCacheNodeIdentity, StyleLocalVariantContext)>(
        &mut total,
        context.style_states.capacity(),
    )?;
    for (_, style) in &context.style_states {
        add_btree_string_string_map_resident_bytes(&mut total, style.data_states())?;
    }
    Ok(total)
}

#[cfg(feature = "napi")]
pub(crate) fn mutation_batch_allocated_bytes(batch: &MutationBatch) -> BindingResult<usize> {
    let mut total = 0;
    add_capacity::<Mutation>(&mut total, batch.operations().len())?;
    // Encoding includes every bounded text/byte payload, including nested
    // custom-paint and style-parameter values whose storage is private to the
    // protocol crate. It is a conservative payload accounting proxy.
    let encoded = batch.encode().map_err(|error| {
        BindingError::internal(format!(
            "native pending mutation batch resident-byte accounting failed: {error}"
        ))
    })?;
    add_resident_bytes(&mut total, encoded.len())?;
    Ok(total)
}

pub(crate) fn add_protocol_event_allocated_bytes(
    total: &mut usize,
    event: &ProtocolSemanticEvent,
) -> BindingResult<()> {
    match event {
        ProtocolSemanticEvent::Key { key, text, .. } => {
            add_resident_bytes(total, key.len())?;
            if let Some(text) = text {
                add_resident_bytes(total, text.len())?;
            }
        }
        ProtocolSemanticEvent::Command { command, .. } => {
            add_resident_bytes(total, command.len())?;
        }
        ProtocolSemanticEvent::Diagnostic { code, detail, .. } => {
            add_resident_bytes(total, code.len())?;
            add_resident_bytes(total, detail.len())?;
        }
        ProtocolSemanticEvent::Lifecycle { detail, .. } => {
            if let Some(detail) = detail {
                add_resident_bytes(total, detail.len())?;
            }
        }
        ProtocolSemanticEvent::Pointer { .. }
        | ProtocolSemanticEvent::Resize { .. }
        | ProtocolSemanticEvent::Focus { .. } => {}
    }
    Ok(())
}

pub(crate) fn add_terminal_event_allocated_bytes(
    total: &mut usize,
    event: &InputEvent,
) -> BindingResult<()> {
    match event {
        InputEvent::Text(text) | InputEvent::Paste(text) => {
            add_string_capacity(total, text)?;
        }
        InputEvent::Key(key) => {
            if let Key::Named(name) = &key.key {
                add_string_capacity(total, name)?;
            }
            add_optional_string_capacity(total, key.text.as_ref())?;
        }
        InputEvent::Reply { command, payload, .. } => {
            add_string_capacity(total, command)?;
            add_string_capacity(total, payload)?;
        }
        InputEvent::Control { command, .. } => {
            add_string_capacity(total, command)?;
        }
        InputEvent::Composition { preedit, .. } => {
            add_string_capacity(total, preedit)?;
        }
        InputEvent::Error(error) => {
            add_string_capacity(total, &error.expected)?;
            add_string_capacity(total, &error.received)?;
            add_string_capacity(total, &error.remedy)?;
        }
        InputEvent::Mouse(_)
        | InputEvent::Focus(_)
        | InputEvent::Resize(_)
        | InputEvent::Signal(_)
        | InputEvent::Eof => {}
    }
    Ok(())
}

pub(crate) fn terminal_input_event_allocated_bytes(
    record: &TerminalInputEvent,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &record.route_generation)?;
    add_terminal_event_allocated_bytes(&mut total, &record.event)?;
    Ok(total)
}

pub(crate) fn pending_input_resident_bytes_with_context_allocated_bytes(
    protocol_event: Option<&ProtocolSemanticEvent>,
    record: &TerminalInputEvent,
    context_allocated_bytes: usize,
) -> BindingResult<usize> {
    let mut total = size_of::<PendingInput>();
    if let Some(event) = protocol_event {
        add_protocol_event_allocated_bytes(&mut total, event)?;
    }
    add_resident_bytes(&mut total, terminal_input_event_allocated_bytes(record)?)?;
    add_resident_bytes(&mut total, context_allocated_bytes)?;
    Ok(total)
}

pub(crate) fn pending_input_resident_bytes_for(
    protocol_event: Option<&ProtocolSemanticEvent>,
    record: &TerminalInputEvent,
    context: &CommitContext,
) -> BindingResult<usize> {
    pending_input_resident_bytes_with_context_allocated_bytes(
        protocol_event,
        record,
        commit_context_allocated_bytes(context)?,
    )
}

pub(crate) fn pending_input_resident_bytes(pending: &PendingInput) -> BindingResult<usize> {
    pending_input_resident_bytes_for(
        pending.protocol_event.as_ref(),
        &pending.record,
        &pending.context,
    )
}

#[cfg(feature = "napi")]
pub(crate) fn pending_commit_resident_bytes(
    batch: &MutationBatch,
    context: &CommitContext,
) -> BindingResult<usize> {
    pending_commit_resident_bytes_for(mutation_batch_allocated_bytes(batch)?, context)
}

pub(crate) fn pending_commit_resident_bytes_for(
    batch_bytes: usize,
    context: &CommitContext,
) -> BindingResult<usize> {
    let mut total = size_of::<PendingCommit>();
    add_resident_bytes(&mut total, batch_bytes)?;
    add_resident_bytes(&mut total, commit_context_allocated_bytes(context)?)?;
    Ok(total)
}

pub(crate) fn native_geometry_target_resident_bytes(
    target: &NativeGeometryTarget,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &target.node)?;
    add_string_capacity(&mut total, &target.generation)?;
    add_string_capacity(&mut total, &target.native_node)?;
    Ok(total)
}

pub(crate) fn native_geometry_placement_resident_bytes(
    placement: &NativeGeometryPlacement,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &placement.node)?;
    add_string_capacity(&mut total, &placement.generation)?;
    add_optional_string_capacity(&mut total, placement.owner.as_ref())?;
    add_string_capacity(&mut total, &placement.native_node)?;
    add_optional_string_capacity(&mut total, placement.native_owner.as_ref())?;
    if let Some(modal_scope) = placement.modal_scope.as_ref() {
        add_resident_bytes(&mut total, native_geometry_target_resident_bytes(modal_scope)?)?;
    }
    if let Some(anchor) = placement.visible_child_anchor.as_ref() {
        add_resident_bytes(&mut total, native_geometry_target_resident_bytes(&anchor.child)?)?;
    }
    Ok(total)
}

pub(crate) fn native_geometry_hit_region_resident_bytes(
    region: &NativeGeometryHitRegion,
) -> BindingResult<usize> {
    let mut total = 0;
    add_resident_bytes(&mut total, native_geometry_target_resident_bytes(&region.target)?)?;
    add_resident_bytes(&mut total, native_geometry_target_resident_bytes(&region.owner)?)?;
    if let Some(modal_scope) = region.modal_scope.as_ref() {
        add_resident_bytes(&mut total, native_geometry_target_resident_bytes(modal_scope)?)?;
    }
    add_resident_bytes(&mut total, region.pointer_events.capacity())?;
    if let Some(mask) = region.rounded_mask.as_ref() {
        add_resident_bytes(&mut total, mask.data.capacity())?;
        add_string_capacity(&mut total, &mask.shape_generation)?;
    }
    Ok(total)
}

pub(crate) fn native_interaction_geometry_resident_bytes(
    geometry: &NativeInteractionGeometry,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &geometry.geometry_hash)?;
    add_string_capacity(&mut total, &geometry.witness.transaction)?;
    add_string_capacity(&mut total, &geometry.witness.session_generation)?;
    add_string_capacity(&mut total, &geometry.witness.scene_revision)?;
    add_string_capacity(&mut total, &geometry.witness.root_epoch)?;
    add_capacity::<String>(&mut total, geometry.active_conditions.capacity())?;
    for condition in &geometry.active_conditions {
        add_string_capacity(&mut total, condition)?;
    }
    add_capacity::<NativeGeometryPlacement>(&mut total, geometry.placements.capacity())?;
    for placement in &geometry.placements {
        add_resident_bytes(&mut total, native_geometry_placement_resident_bytes(placement)?)?;
    }
    add_capacity::<NativeGeometryHitRegion>(&mut total, geometry.hit_regions.capacity())?;
    for region in &geometry.hit_regions {
        add_resident_bytes(&mut total, native_geometry_hit_region_resident_bytes(region)?)?;
    }
    Ok(total)
}

pub(crate) fn queued_rich_bytes(work: &VecDeque<PendingWork>) -> BindingResult<usize> {
    work.iter().try_fold(0_usize, |total, work| {
        let bytes = match work {
            PendingWork::Commit(pending) => pending.rich_resident_bytes,
            PendingWork::Input(_)
            | PendingWork::Resize { .. }
            | PendingWork::HostRouteBinding { .. }
            | PendingWork::TerminalControl { .. } => 0,
        };
        total
            .checked_add(bytes)
            .ok_or_else(|| BindingError::internal("native queued rich-byte accounting overflowed"))
    })
}
