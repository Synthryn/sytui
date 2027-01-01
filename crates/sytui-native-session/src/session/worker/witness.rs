use std::collections::VecDeque;
use std::sync::Arc;

use super::super::types::{CommitContext, CompletedInput, PendingInput, PendingWork, SessionState};
use super::input::{refresh_input_target, resolve_hit_test};
use crate::BindingResult;
use sytui_engine::Engine;
use sytui_protocol::HostHandle;

pub(crate) fn refresh_pending_input_witness(
    state: &mut SessionState,
    engine: &Engine,
    transaction: u64,
    context: &Arc<CommitContext>,
    context_allocated_bytes: usize,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let work = std::mem::take(&mut state.work);
    let mut retained = VecDeque::with_capacity(work.len());
    let mut first_error = None;
    for work in work {
        match work {
            work @ (PendingWork::Commit(_)
            | PendingWork::HostRouteBinding { .. }
            | PendingWork::TerminalControl { .. }) => retained.push_back(work),
            PendingWork::Input(mut pending) => {
                pending.transaction = transaction;
                bind_pending_input_context(&mut pending, context, context_allocated_bytes);
                match refresh_target_and_hit(engine, &mut pending, focused_node) {
                    Ok(()) => retained.push_back(PendingWork::Input(pending)),
                    Err(error) => {
                        state.release_pending_work(pending.resident_bytes)?;
                        first_error.get_or_insert(error);
                    }
                }
            }
            PendingWork::Resize { mut pending, columns, rows, unchanged } => {
                pending.transaction = transaction;
                bind_pending_input_context(&mut pending, context, context_allocated_bytes);
                match refresh_target(engine, &mut pending, focused_node) {
                    Ok(()) => retained.push_back(PendingWork::Resize {
                        pending,
                        columns,
                        rows,
                        unchanged,
                    }),
                    Err(error) => {
                        state.release_pending_work(pending.resident_bytes)?;
                        first_error.get_or_insert(error);
                    }
                }
            }
        }
    }
    state.work = retained;
    first_error.map_or(Ok(()), Err)
}

/// Points a queued input at the newest commit context. The shared context is charged once by
/// the session state, so the input's own bytes do not change.
fn bind_pending_input_context(
    pending: &mut PendingInput,
    context: &Arc<CommitContext>,
    context_allocated_bytes: usize,
) {
    pending.context = Arc::clone(context);
    pending.context_bytes = context_allocated_bytes;
}

fn refresh_target(
    engine: &Engine,
    pending: &mut PendingInput,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let offset = pending.cell_offset();
    if !pending.off_view
        && let Some(event) = pending.protocol_event.as_mut()
    {
        pending.target = refresh_input_target(
            engine,
            event,
            offset,
            &pending.context.target_bindings,
            focused_node,
        )?;
    }
    Ok(())
}

fn refresh_target_and_hit(
    engine: &Engine,
    pending: &mut PendingInput,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    refresh_target(engine, pending, focused_node)?;
    let offset = pending.cell_offset();
    if !pending.off_view
        && let Some(event) = pending.protocol_event.as_ref()
    {
        pending.hit_test = resolve_hit_test(engine, event, offset)?;
    }
    Ok(())
}

pub(crate) fn commit_order(transaction: u64, context: &CommitContext) -> (u64, u64, u64, u64) {
    (context.session_generation, context.root_epoch, context.scene_revision, transaction)
}

pub(crate) fn refresh_completed_input_witness(
    state: &mut SessionState,
    engine: &Engine,
    transaction: u64,
    context: &Arc<CommitContext>,
    context_allocated_bytes: usize,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let completed = std::mem::take(&mut state.completed_input);
    let mut retained = VecDeque::with_capacity(completed.len());
    let mut first_error = None;
    for completed in completed {
        let CompletedInput::Event(mut pending) = completed else {
            retained.push_back(completed);
            continue;
        };
        pending.transaction = transaction;
        bind_pending_input_context(&mut pending, context, context_allocated_bytes);
        match refresh_target_and_hit(engine, &mut pending, focused_node) {
            Ok(()) => retained.push_back(CompletedInput::Event(pending)),
            Err(error) => {
                state.release_pending_work(pending.resident_bytes)?;
                first_error.get_or_insert(error);
            }
        }
    }
    state.completed_input = retained;
    first_error.map_or(Ok(()), Err)
}
