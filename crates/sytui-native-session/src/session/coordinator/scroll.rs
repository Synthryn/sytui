//! Run the engine's scroll feel inside a commit: gestures, then the steps of every glide.
//!
//! The host forwards gestures; the engine chooses the containers and rows
//! (`sytui_engine::ScrollFeel`) and this module only turns its answers into offset mutations and
//! solves again. A commit that neither carries a gesture nor has a glide in flight does nothing
//! here.

use sytui_engine::{Engine, LayoutResult, RichStyleBudget, ScrollRowRequest, ScrollThumbEdit};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
    TransactionId,
};

use super::super::{BindingError, BindingResult, PendingCommit};
use super::reveal::solve_layout;

use super::reveal::{OFFSET_COLUMN, OFFSET_ROW, set_offset};

/// New offsets of one scroll container; an absent axis stays where it is.
#[derive(Clone, Copy, Debug)]
pub(super) struct OffsetEdit {
    pub(super) container: u64,
    pub(super) generation: u64,
    pub(super) rows: Option<u32>,
    pub(super) columns: Option<u32>,
}

impl From<ScrollRowRequest> for OffsetEdit {
    fn from(request: ScrollRowRequest) -> Self {
        Self {
            container: request.container,
            generation: request.generation,
            rows: Some(request.rows),
            columns: None,
        }
    }
}

/// Sets the offsets and solves again, so the commit shows them.
pub(super) fn apply_offsets(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    edits: &[OffsetEdit],
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    let batch = offset_batch(candidate, edits, transaction)?;
    candidate.apply_batch_in_place_with_rich_budget(&batch, rich_budget).map_err(|error| {
        BindingError::invalid_input(format!("native scroll offset was rejected: {error}"))
    })?;
    solve_layout(candidate, pending.viewport, &pending.context)
}

/// Hands the commit's gestures to the engine and applies the rows it chose.
pub(super) fn run_gestures(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: LayoutResult,
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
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

/// One step of every glide the engine has in flight.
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

fn apply_requests(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: LayoutResult,
    requests: &[ScrollRowRequest],
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    if requests.is_empty() {
        return Ok(layout);
    }
    let edits: Vec<OffsetEdit> = requests.iter().copied().map(OffsetEdit::from).collect();
    apply_offsets(candidate, pending, transaction, &edits, rich_budget)
}

fn offset_batch(
    candidate: &Engine,
    edits: &[OffsetEdit],
    transaction: u64,
) -> BindingResult<MutationBatch> {
    let session = candidate
        .session()
        .ok_or_else(|| BindingError::invalid_state("native scroll container has no session"))?;
    let mut operations = Vec::with_capacity(edits.len() * 2 + 1);
    for edit in edits {
        let node = NodeId::new(edit.container).map_err(|cause| {
            BindingError::internal("scroll container identity is invalid").with_source(&cause)
        })?;
        let generation = NodeGeneration::new(edit.generation).map_err(|cause| {
            BindingError::internal("scroll container generation is invalid").with_source(&cause)
        })?;
        let handle = HostHandle::new(session, node, generation);
        if let Some(rows) = edit.rows {
            operations.push(set_offset(handle, OFFSET_ROW, rows)?);
        }
        if let Some(columns) = edit.columns {
            operations.push(set_offset(handle, OFFSET_COLUMN, columns)?);
        }
    }
    let transaction = TransactionId::new(transaction).map_err(|cause| {
        BindingError::internal("committed transaction identity is invalid").with_source(&cause)
    })?;
    operations.push(Mutation::Commit { transaction });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).map_err(|error| {
        BindingError::internal(format!("native scroll offset batch is invalid: {error}"))
    })
}

/// Brings every scrollbar thumb to the rows its container's solved scroll state asks for, so the
/// frame that scrolls the content also moves the thumb.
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
    let transaction = TransactionId::new(transaction).map_err(|cause| {
        BindingError::internal("committed transaction identity is invalid").with_source(&cause)
    })?;
    operations.push(Mutation::Commit { transaction });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).map_err(|error| {
        BindingError::internal(format!("native scroll thumb batch is invalid: {error}"))
    })
}
