use sytui_engine::{
    Engine, LayoutResult, RichStyleBudget, ScrollAxis, ScrollOffsetRequest, ScrollThumbEdit,
};
use sytui_protocol::{HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId};

use super::super::{BindingError, BindingResult, PendingCommit};
use super::reveal::{OFFSET_COLUMN, OFFSET_ROW, commit_batch, set_offset, solve_layout};

/// Brings the containers the host scrolled or the layout moved to rest, then hands the commit's
/// gestures to the engine and applies the offsets it chose.
pub(super) fn run_gestures(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: LayoutResult,
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    let resting = candidate.rest_scrolled(&scrolled_ports(&pending.batch), &layout);
    let layout = apply_requests(candidate, pending, transaction, layout, &resting, rich_budget)?;
    let commands = &pending.context.scroll.commands;
    if commands.is_empty() {
        return Ok(layout);
    }
    let requests = candidate.run_scroll_commands(
        commands,
        &layout,
        pending.context.reduced_motion == Some(true),
    );
    apply_requests(candidate, pending, transaction, layout, &requests, rich_budget)
}

/// The containers `batch` scrolls by itself, and along which axis.
fn scrolled_ports(batch: &MutationBatch) -> Vec<(u64, ScrollAxis)> {
    batch
        .operations()
        .iter()
        .filter_map(|operation| {
            let Mutation::SetProperty { handle, name, .. } = operation else { return None };
            let axis = match name.as_str() {
                OFFSET_ROW => ScrollAxis::Rows,
                OFFSET_COLUMN => ScrollAxis::Columns,
                _ => return None,
            };
            Some((handle.node().get(), axis))
        })
        .collect()
}

pub(super) fn step_glides(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: LayoutResult,
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    let requests =
        candidate.step_scroll_glides(&layout, pending.context.reduced_motion == Some(true));
    apply_requests(candidate, pending, transaction, layout, &requests, rich_budget)
}

pub(super) fn apply_requests(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: LayoutResult,
    requests: &[ScrollOffsetRequest],
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    if requests.is_empty() {
        return Ok(layout);
    }
    candidate.note_scroll_origins(requests, &layout);
    let batch = offset_batch(candidate, requests, transaction)?;
    candidate.apply_batch_in_place_with_rich_budget(&batch, rich_budget).map_err(|error| {
        BindingError::invalid_input(format!("native scroll offset was rejected: {error}"))
    })?;
    solve_layout(candidate, pending.viewport, &pending.context)
}

fn offset_batch(
    candidate: &Engine,
    requests: &[ScrollOffsetRequest],
    transaction: u64,
) -> BindingResult<MutationBatch> {
    let session = candidate
        .session()
        .ok_or_else(|| BindingError::invalid_state("native scroll container has no session"))?;
    let mut operations = Vec::with_capacity(requests.len() + 1);
    for request in requests {
        let node = NodeId::new(request.container).map_err(|cause| {
            BindingError::internal("scroll container identity is invalid").with_source(&cause)
        })?;
        let generation = NodeGeneration::new(request.generation).map_err(|cause| {
            BindingError::internal("scroll container generation is invalid").with_source(&cause)
        })?;
        let handle = HostHandle::new(session, node, generation);
        let name = match request.axis {
            ScrollAxis::Rows => OFFSET_ROW,
            ScrollAxis::Columns => OFFSET_COLUMN,
        };
        operations.push(set_offset(handle, name, request.offset)?);
    }
    commit_batch(operations, transaction, "scroll offset")
}

/// Moves scrollbar thumbs to their container's solved scroll state, so the frame that scrolls
/// the content also moves the thumb.
pub(super) fn link_thumbs(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: LayoutResult,
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    let edits = candidate.scroll_thumb_edits(&layout);
    if edits.is_empty() {
        return Ok(layout);
    }
    let batch = thumb_batch(candidate, &edits, transaction)?;
    candidate.apply_batch_in_place_with_rich_budget(&batch, rich_budget).map_err(|error| {
        BindingError::invalid_input(format!("native scroll thumb was rejected: {error}"))
    })?;
    solve_layout(candidate, pending.viewport, &pending.context)
}

fn thumb_batch(
    candidate: &Engine,
    edits: &[ScrollThumbEdit],
    transaction: u64,
) -> BindingResult<MutationBatch> {
    let session = candidate
        .session()
        .ok_or_else(|| BindingError::invalid_state("native scroll thumb has no session"))?;
    let mut operations = Vec::with_capacity(edits.len() * 2 + 1);
    for edit in edits {
        let node = NodeId::new(edit.node).map_err(|cause| {
            BindingError::internal("scroll thumb identity is invalid").with_source(&cause)
        })?;
        let generation = NodeGeneration::new(edit.generation).map_err(|cause| {
            BindingError::internal("scroll thumb generation is invalid").with_source(&cause)
        })?;
        let handle = HostHandle::new(session, node, generation);
        operations.push(set_offset(handle, "thumbTop", edit.top)?);
        operations.push(set_offset(handle, "thumbSize", edit.size)?);
    }
    commit_batch(operations, transaction, "scroll thumb")
}
