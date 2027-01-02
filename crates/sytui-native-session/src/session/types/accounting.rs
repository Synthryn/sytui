//! Resident-byte accounting helpers for session state.

use super::super::{
    BTreeMap, BTreeSet, BindingError, BindingResult, InputEvent, Key, LayoutOverlay,
    NativeGeometryHitRegion, NativeGeometryPlacement, NativeInteractionGeometry,
    ProtocolSemanticEvent, TargetBinding, TerminalInputEvent, VecDeque,
};
use super::{CommitContext, InFlightWork, PendingCommit, PendingInput, PendingWork};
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
    add_capacity::<sytui_engine::ScrollCommand>(&mut total, context.scroll.commands.capacity())?;
    add_btree_set_resident_bytes(&mut total, &context.overlay_backdrops)?;
    if let Some(profile) = context.profile.as_ref() {
        add_optional_string_capacity(&mut total, profile.name.as_ref())?;
    }
    if let Some(snapshot) = context.capability_snapshot.as_ref() {
        add_btree_string_map_resident_bytes(&mut total, &snapshot.features)?;
        add_optional_string_capacity(&mut total, snapshot.route.as_ref())?;
        add_string_capacity(&mut total, &snapshot.route_generation)?;
    }
    add_resident_bytes(&mut total, context.style_states.resident_bytes())?;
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
        #[cfg(feature = "unsent-mutations")]
        ProtocolSemanticEvent::Diagnostic { code, detail, .. } => {
            add_resident_bytes(total, code.len())?;
            add_resident_bytes(total, detail.len())?;
        }
        #[cfg(feature = "unsent-mutations")]
        ProtocolSemanticEvent::Lifecycle { detail: Some(detail), .. } => {
            add_resident_bytes(total, detail.len())?;
        }
        // Pointer, resize, focus, detail-less lifecycle and future event kinds own no heap bytes.
        _ => {}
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

/// Resident bytes of one input without its commit context; the shared context is charged once.
pub(crate) fn pending_input_resident_bytes(
    protocol_event: Option<&ProtocolSemanticEvent>,
    record: &TerminalInputEvent,
) -> BindingResult<usize> {
    let mut total = size_of::<PendingInput>();
    if let Some(event) = protocol_event {
        add_protocol_event_allocated_bytes(&mut total, event)?;
    }
    add_resident_bytes(&mut total, terminal_input_event_allocated_bytes(record)?)?;
    Ok(total)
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

/// Heap bytes a hit region owns beyond its inline size: only a rounded mask holds any.
pub(crate) fn native_geometry_hit_region_resident_bytes(
    region: &NativeGeometryHitRegion,
) -> BindingResult<usize> {
    let mut total = 0;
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

/// The bytes of a commit in `work` or `in_flight` that exceeds `bound` alone, or zero.
pub(crate) fn oversized_commit_bytes(
    work: &VecDeque<PendingWork>,
    in_flight: Option<&InFlightWork>,
    bound: usize,
) -> usize {
    let queued = work.iter().filter_map(|work| match work {
        PendingWork::Commit(commit) => {
            Some(commit.resident_bytes.saturating_add(commit.rich_resident_bytes))
        }
        _ => None,
    });
    // The rich bytes of a commit in flight are charged as execution.
    let in_flight = match in_flight {
        Some(InFlightWork::Commit { resident_bytes, .. }) => Some(*resident_bytes),
        _ => None,
    };
    queued.chain(in_flight).find(|bytes| *bytes > bound).unwrap_or(0)
}
