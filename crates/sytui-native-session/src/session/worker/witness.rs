use std::collections::VecDeque;
use std::sync::Arc;

use super::super::types::{
    CommitContext, CompletedInput, PendingInput, PendingWork, SessionState,
    pending_input_resident_bytes_with_context_allocated_bytes,
};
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
            PendingWork::Commit(commit) => retained.push_back(PendingWork::Commit(commit)),
            PendingWork::HostRouteBinding { witness, generation, resident_bytes } => {
                retained.push_back(PendingWork::HostRouteBinding {
                    witness,
                    generation,
                    resident_bytes,
                });
            }
            PendingWork::TerminalControl { command, completion, resident_bytes } => {
                retained.push_back(PendingWork::TerminalControl {
                    command,
                    completion,
                    resident_bytes,
                });
            }
            PendingWork::Input(mut pending) => {
                if let Err(error) = replace_pending_input_context(
                    state,
                    &mut pending,
                    context,
                    context_allocated_bytes,
                ) {
                    state.release_pending_work(pending.resident_bytes)?;
                    first_error.get_or_insert(error);
                    continue;
                }
                pending.transaction = transaction;
                match pending.protocol_event.as_mut() {
                    Some(event) => {
                        match refresh_input_target(
                            engine,
                            event,
                            &pending.context.target_bindings,
                            focused_node,
                        ) {
                            Ok(target) => {
                                pending.target = target;
                                match resolve_hit_test(engine, event) {
                                    Ok(hit_test) => {
                                        pending.hit_test = hit_test;
                                        retained.push_back(PendingWork::Input(pending));
                                    }
                                    Err(error) => {
                                        state.release_pending_work(pending.resident_bytes)?;
                                        first_error.get_or_insert(error);
                                    }
                                }
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    None => retained.push_back(PendingWork::Input(pending)),
                }
            }
            PendingWork::Resize { mut pending, columns, rows } => {
                if let Err(error) = replace_pending_input_context(
                    state,
                    &mut pending,
                    context,
                    context_allocated_bytes,
                ) {
                    state.release_pending_work(pending.resident_bytes)?;
                    first_error.get_or_insert(error);
                    continue;
                }
                pending.transaction = transaction;
                match pending.protocol_event.as_mut() {
                    Some(event) => {
                        match refresh_input_target(
                            engine,
                            event,
                            &pending.context.target_bindings,
                            focused_node,
                        ) {
                            Ok(target) => {
                                pending.target = target;
                                retained.push_back(PendingWork::Resize { pending, columns, rows });
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    None => retained.push_back(PendingWork::Resize { pending, columns, rows }),
                }
            }
        }
    }
    state.work = retained;
    first_error.map_or(Ok(()), Err)
}

pub(crate) fn replace_pending_input_context(
    state: &mut SessionState,
    pending: &mut PendingInput,
    context: &Arc<CommitContext>,
    context_allocated_bytes: usize,
) -> BindingResult<()> {
    let next_bytes = pending_input_resident_bytes_with_context_allocated_bytes(
        pending.protocol_event.as_ref(),
        &pending.record,
        context_allocated_bytes,
    )?;
    state.replace_pending_work_resident(pending.resident_bytes, next_bytes)?;
    pending.context = Arc::clone(context);
    pending.resident_bytes = next_bytes;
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
        if let Err(error) =
            replace_pending_input_context(state, &mut pending, context, context_allocated_bytes)
        {
            state.release_pending_work(pending.resident_bytes)?;
            first_error.get_or_insert(error);
            continue;
        }
        pending.transaction = transaction;
        match pending.protocol_event.as_mut() {
            Some(event) => {
                match refresh_input_target(
                    engine,
                    event,
                    &pending.context.target_bindings,
                    focused_node,
                ) {
                    Ok(target) => {
                        pending.target = target;
                        match resolve_hit_test(engine, event) {
                            Ok(hit_test) => {
                                pending.hit_test = hit_test;
                                retained.push_back(CompletedInput::Event(pending));
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    Err(error) => {
                        state.release_pending_work(pending.resident_bytes)?;
                        first_error.get_or_insert(error);
                    }
                }
            }
            None => retained.push_back(CompletedInput::Event(pending)),
        }
    }
    state.completed_input = retained;
    first_error.map_or(Ok(()), Err)
}
