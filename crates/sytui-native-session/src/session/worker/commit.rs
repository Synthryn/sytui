//! Worker-side execution of a commit: apply the batch, render the frame and write its output.

use super::rich_budget::RichExecutionBudget;
use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool};
use sytui_engine::{Engine, FramePhase, FramePhaseTrace};

use super::super::apply_pending_commit;
use super::super::inspection::InspectionWitness;
use super::super::types::WorkerCompletionReceiptState;
#[cfg(test)]
use super::super::types::WorkerPanicPoint;
use super::super::types::commit_context_allocated_bytes;
use super::super::types::{
    AppliedCommit, CompletedCommit, CompletedInput, OutputRecord, PendingCommit, SessionState,
    WorkerOperationKind,
};
use super::super::{
    CellDimensions, CommittedFrameError, CompactNativeEvent, DEFAULT_OUTPUT_BYTES,
    KittyFrameEnvelope, PreviousReceipt, ProbeGeneration, compact_native_applied_resident_bytes,
    compact_native_event_resident_bytes,
};
use super::clocks::{NativeReadyPublicationClock, NativeWorkerCompletionReceipt};
use super::deferred_uploads::DeferredUploads;
use super::dispatch::WakeNotifier;
use super::input::refresh_native_graphics_evidence;
use super::outcome::{
    WorkerOutcome, commit_is_stale, finish_in_flight, mark_in_flight_published,
    publish_output_failure, publish_worker_outcome, release_reserved_completed_event,
};
use super::presentation::{
    PresentationDecision, await_presentation_decision, presentation_abandoned,
    publish_prepared_presentation,
};
use super::runtime::WorkerRuntime;
use super::witness::{refresh_completed_input_witness, refresh_pending_input_witness};
use crate::BindingError;

mod output;
use output::{CommitOutputContext, frame_warnings, log_frame_commit, write_commit_output};

#[expect(
    clippy::too_many_lines,
    reason = "Commit execution keeps candidate rendering and bounded output publication atomic."
)]
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn execute_commit(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingCommit,
    cancel: &Arc<AtomicBool>,
) {
    let mut rich_budget = RichExecutionBudget::new(state, pending.rich_resident_bytes);
    let mut pending = pending;
    runtime.deferred_uploads = None;
    if runtime.terminal.needs_positioned_repaint() {
        pending.context.full_frame = true;
    }
    let full_frame = pending.context.full_frame;
    let recovery_for = pending.recovery_for;
    let transaction = pending.transaction;
    let pending_resident_bytes = pending.resident_bytes;
    let receipts_armed = tracing::enabled!(tracing::Level::INFO) || {
        let clock = crate::lock::lock(&runtime.ready_publication_clock);
        clock.is_some()
    };
    if commit_is_stale(state, transaction, &pending.context) {
        publish_worker_outcome(
            state,
            signal,
            notifier,
            WorkerOutcome::StaleCommit {
                transaction,
                recovery: recovery_for.is_some(),
                resident_bytes: pending_resident_bytes,
            },
        );
        return;
    }

    #[cfg(test)]
    runtime.wait_for_render_release();

    let mut completion = receipts_armed.then(|| FramePhaseTrace::start(FramePhase::Apply));
    let mut candidate = match runtime
        .pending_engine
        .as_ref()
        .unwrap_or(&runtime.engine)
        .try_clone_rich(&mut rich_budget)
    {
        Ok(candidate) => candidate,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error: BindingError::invalid_input(format!(
                        "native rich engine admission failed: {error}"
                    )),
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    if full_frame {
        candidate.reset_frame_baseline();
    }
    apply_inspection_selection(state, &mut candidate);
    candidate.set_frame_inspection({
        let guard = crate::lock::lock(state);
        guard.frame_inspection.enabled()
    });
    let presented = runtime.pending_engine.is_none();
    // The presented engine's last commit is the one whose geometry a text-only commit can share.
    let prior_geometry = presented
        .then(|| {
            let guard = crate::lock::lock(state);
            {
                guard.last_applied_commit.as_ref().map(|applied| {
                    (Arc::clone(&applied.context), Arc::clone(&applied.applied.geometry))
                })
            }
        })
        .flatten();
    let previous = PreviousReceipt {
        authority: if presented {
            runtime.authority.as_ref()
        } else {
            runtime.pending_authority.as_ref()
        },
        dispatcher: presented.then_some(&runtime.input_dispatcher),
        geometry: prior_geometry.as_ref().map(|(context, geometry)| (context.as_ref(), geometry)),
    };
    {
        let guard = crate::lock::lock(state);
        candidate.set_motion_clock(guard.motion_clock.now_micros());
    };
    let applied = apply_pending_commit(
        &mut candidate,
        &pending,
        &runtime.terminal,
        runtime.focused_node,
        previous,
        &mut rich_budget,
        &mut completion,
    );
    let (
        event,
        frame,
        observables,
        input_dispatcher,
        hit_test,
        focused_node,
        cursor_requires_physical_proof,
        shared_geometry,
    ) = match applied {
        Ok(applied) => applied,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let candidate_charge = match state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))
        .and_then(|guard| rich_budget.prepare_candidate(&guard, &candidate))
    {
        Ok(charge) => charge,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let observable_text_bytes = observables.text_bytes();
    let authority = observables.clone();
    let event = match CompactNativeEvent::from_native(event, Some(frame.screen())) {
        Ok(mut event) => {
            if let Some(shared) = shared_geometry {
                event.share_geometry(shared);
            }
            event
        }
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let applied_witness = event.applied.clone();
    let applied_resident_bytes = event
        .applied
        .as_ref()
        .map(|applied| compact_native_applied_resident_bytes(applied))
        .transpose()
        .map(|bytes| bytes.unwrap_or(0));
    let applied_resident_bytes = match applied_resident_bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let completed_event_bytes = match compact_native_event_resident_bytes(&event) {
        Ok(bytes) => bytes,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    // Queue room and the host's presentation decision are waits on another thread, not receipt
    // work: charging them to the receipt hid where a frame's time went.
    if let Some(trace) = completion.as_mut() {
        trace.enter(FramePhase::Scheduling);
    }
    loop {
        let mut guard = crate::lock::lock(state);
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        if completed_event_bytes > guard.maximum_completed_event_bytes {
            let error = BindingError::invalid_state(format!(
                "native completed frame payload exceeds resident byte limit ({} > {})",
                completed_event_bytes, guard.maximum_completed_event_bytes
            ));
            drop(guard);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
        if completed_event_bytes
            <= guard.maximum_completed_event_bytes.saturating_sub(guard.completed_event_bytes)
        {
            if let Err(error) = guard.reserve_completed_event(completed_event_bytes) {
                drop(guard);
                publish_worker_outcome(
                    state,
                    signal,
                    notifier,
                    WorkerOutcome::Commit {
                        error,
                        transaction,
                        full_frame,
                        resident_bytes: pending_resident_bytes,
                    },
                );
                return;
            }
            break;
        }
        if guard.completed.is_empty() {
            let error = guard
                .completed_event_bytes
                .checked_add(completed_event_bytes)
                .map_or_else(
                    || {
                        BindingError::internal(
                            "native completed event resident-byte accounting overflowed",
                        )
                    },
                    |required| {
                        BindingError::invalid_state(format!(
                            "native completed frame payload plus retained applied frame exceeds resident byte limit ({} > {})",
                            required, guard.maximum_completed_event_bytes
                        ))
                    },
                );
            drop(guard);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
        let Ok(guard) = signal.wait(guard) else {
            return;
        };
        drop(guard);
    }
    let mut event = Some(event);
    let Ok(deferred) = publish_prepared_presentation(
        state,
        signal,
        notifier,
        &mut event,
        transaction,
        completed_event_bytes,
        applied_resident_bytes,
    ) else {
        return;
    };
    let presentation = if deferred {
        // The host takes about a frame's worth of work to decide, so the part of the write that
        // needs no decision is done in that wait instead of after it. A frame already decided
        // has no wait to fill, and one that will not be written is dropped within a stride.
        if presentation_abandoned(state).is_none() {
            if let Some(trace) = completion.as_mut() {
                trace.enter(FramePhase::Output);
            }
            runtime.terminal.prepare_graphics_uploads(frame.graphics(), &mut || {
                presentation_abandoned(state) == Some(true)
            });
        }
        if let Some(trace) = completion.as_mut() {
            trace.enter(FramePhase::Scheduling);
        }
        let Ok(decision) = await_presentation_decision(
            state,
            signal,
            pending_resident_bytes,
            applied_resident_bytes,
        ) else {
            return;
        };
        Some(decision)
    } else {
        None
    };
    if let Some(PresentationDecision { discard: true, completion }) = presentation {
        // The probe was never written: the terminal still shows the presented frame.
        runtime.terminal.discard_prepared_uploads();
        candidate.restore_frame_baseline(
            runtime.pending_engine.as_ref().unwrap_or(&runtime.engine).frame_baseline(),
        );
        let result = match state.lock() {
            Ok(mut guard) if !guard.disposed => {
                rich_budget.retain_candidate(
                    &mut guard,
                    runtime,
                    candidate,
                    candidate_charge,
                    true,
                );
                runtime.pending_authority = Some(authority);
                Ok(())
            }
            Ok(_) => Err(BindingError::invalid_state("native session is already disposed")),
            Err(_) => Err(BindingError::internal("native session state lock is poisoned")),
        };
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the receiver may already be gone; its side owns the outcome"
        )]
        let _ = completion.send(result);
        return;
    }
    let reserved_bytes =
        if presentation.is_some() { applied_resident_bytes } else { completed_event_bytes };
    if let Some(trace) = completion.as_mut() {
        trace.enter(FramePhase::Output);
    }
    // The verdict the frame was composed under, read before the write records its uploads.
    let deferred_cells = runtime.terminal.deferred_upload_count(frame.graphics());
    let output_result = write_commit_output(
        state,
        signal,
        notifier,
        runtime,
        &frame,
        cancel,
        CommitOutputContext {
            full_frame,
            transaction,
            resident_bytes: pending_resident_bytes,
            cursor_requires_physical_proof,
        },
    );
    let output = match output_result {
        Ok(output) => output,
        Err(error) => {
            release_reserved_completed_event(state, signal, reserved_bytes);
            // The commit failure is already published; tell the waiting
            // presentation too so it reports it rather than a disposal.
            if let Some(PresentationDecision { completion, .. }) = presentation {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the receiver may already be gone; its side owns the outcome"
                )]
                let _ = completion.send(Err(error));
            }
            return;
        }
    };
    if let Some(trace) = completion.as_mut() {
        trace.enter(FramePhase::Scheduling);
    }
    let revision = frame.revision();
    let warnings = frame_warnings(&frame);
    let pixel_mouse_geometry = runtime.terminal.trusted_graphics_geometry();

    let output_len = output.len();
    let output_frame = pending.context.frame.clone().unwrap_or_else(|| {
        applied_witness.as_ref().map_or_else(
            || format!("native-{transaction}"),
            |applied| applied.frame_hash().to_owned(),
        )
    });
    let output_root_epoch = pending.context.root_epoch;
    let deferred_uploads = DeferredUploads::after_commit(
        deferred_cells,
        &pending,
        &output_frame,
        cursor_requires_physical_proof,
    );
    let mut applied_context = pending.context;
    applied_context.shrink_to_fit();
    let applied_context = Arc::new(applied_context);
    let recovery_context = recovery_for.map(|_| Arc::clone(&applied_context));
    let context_allocated_bytes = match commit_context_allocated_bytes(&applied_context) {
        Ok(bytes) => bytes,
        Err(error) => {
            release_reserved_completed_event(state, signal, reserved_bytes);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let mut output = Some(output);
    loop {
        let output_available = {
            let mut guard = crate::lock::lock(state);
            if guard.disposed {
                finish_in_flight(&mut guard, true, pending_resident_bytes, false);
                signal.notify_all();
                return;
            }
            if output_len > guard.maximum_output.saturating_sub(guard.pending_output_bytes())
                || (output_len > 0 && guard.output.len() >= guard.maximum_output_records)
            {
                #[cfg(test)]
                let Ok(mut guard) = signal.wait({
                    guard.output_capacity_waiting = true;
                    guard
                }) else {
                    release_reserved_completed_event(state, signal, reserved_bytes);
                    return;
                };
                #[cfg(not(test))]
                let Ok(guard) = signal.wait(guard) else {
                    release_reserved_completed_event(state, signal, reserved_bytes);
                    return;
                };
                #[cfg(test)]
                {
                    guard.output_capacity_waiting = false;
                };
                drop(guard);
                false
            } else {
                true
            }
        };
        if !output_available {
            continue;
        }

        // Serialize publication of the ready edge with handler replacement.
        // The capacity check above may release the state lock while waiting;
        // reacquiring both locks in this order prevents a replacement from
        // rearming the same completion just before its worker wake.
        #[cfg(test)]
        notifier.panic_worker_at(WorkerOperationKind::Commit, WorkerPanicPoint::BeforePublication);
        let _dispatch = crate::lock::lock(&notifier.dispatch);
        let mut guard = crate::lock::lock(state);
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        if let Some(output) = output.take()
            && !output.is_empty()
        {
            guard.output.push_back(OutputRecord {
                transaction,
                frame: output_frame,
                root_epoch: output_root_epoch,
                bytes: output,
                offset: 0,
            });
        }
        if let Some(trace) = completion.as_ref() {
            guard.record_completion_receipt(
                transaction,
                WorkerCompletionReceiptState {
                    receipt: NativeWorkerCompletionReceipt::from_nanos(trace.finish()),
                    ready_signaled: false,
                    ready_publication_micros: None,
                },
            );
        }
        if let Some(event) = event.take() {
            guard.completed.push_back(CompletedCommit::Event {
                event: Box::new(event),
                resident_bytes: completed_event_bytes,
                applied_resident_bytes,
            });
        }
        mark_in_flight_published(&mut guard, false);
        guard.last_frame_revision = Some(revision);
        guard.last_frame_warnings = warnings;
        if let Some(applied) = applied_witness {
            let next = AppliedCommit {
                transaction,
                context: Arc::clone(&applied_context),
                context_allocated_bytes,
                hit_test,
                applied,
                applied_resident_bytes,
                observable_text_bytes,
                observables,
            };
            if let Err(error) = guard.replace_last_applied_commit(next) {
                guard.worker_failure = Some(error);
                finish_in_flight(&mut guard, true, pending_resident_bytes, false);
                guard.in_flight_work = None;
                signal.notify_all();
                return;
            }
            guard.install_style_inspection(
                &candidate,
                InspectionWitness {
                    transaction,
                    session_generation: applied_context.session_generation,
                    scene_revision: applied_context.scene_revision,
                    root_epoch: applied_context.root_epoch,
                },
            );
            guard.install_frame_inspection(
                &candidate,
                InspectionWitness {
                    transaction,
                    session_generation: applied_context.session_generation,
                    scene_revision: applied_context.scene_revision,
                    root_epoch: applied_context.root_epoch,
                },
            );
            guard.last_input_observation = None;
            guard.last_event_observations.clear();
            #[cfg(test)]
            {
                guard.last_graphics = Some(frame.graphics().clone());
            }
        }
        if let Some(assembler) = guard.assembler.as_mut() {
            if let Some(geometry) = pixel_mouse_geometry.as_ref() {
                if let Ok(generation) = ProbeGeneration::new(
                    geometry.session_generation,
                    geometry.route_generation.clone(),
                ) {
                    assembler.set_mouse_geometry(
                        generation,
                        CellDimensions::new(geometry.cell_width, geometry.cell_height),
                    );
                } else {
                    assembler.clear_mouse_geometry();
                }
            } else {
                assembler.clear_mouse_geometry();
            }
        }
        if recovery_for.is_some() {
            guard.output_desynchronized = false;
            guard.full_frame_pending = false;
            guard.recovery_transaction = None;
            if let Some(context) = recovery_context.as_ref() {
                // Recovery retags input admitted while the output edge was uncertain,
                // including completions that were already published to native state.
                if let Err(error) = refresh_pending_input_witness(
                    &mut guard,
                    &candidate,
                    transaction,
                    context,
                    context_allocated_bytes,
                    focused_node,
                ) {
                    guard.completed_input.push_back(CompletedInput::Error(error));
                }
                if let Err(error) = refresh_completed_input_witness(
                    &mut guard,
                    &candidate,
                    transaction,
                    context,
                    context_allocated_bytes,
                    focused_node,
                ) {
                    guard.completed_input.push_back(CompletedInput::Error(error));
                }
            }
        } else if let Err(error) = refresh_pending_input_witness(
            &mut guard,
            &candidate,
            transaction,
            &applied_context,
            context_allocated_bytes,
            focused_node,
        ) {
            guard.completed_input.push_back(CompletedInput::Error(error));
        }
        rich_budget.retain_candidate(&mut guard, runtime, candidate, candidate_charge, false);
        runtime.deferred_uploads = deferred_uploads;
        if let Some(input_dispatcher) = input_dispatcher {
            runtime.input_dispatcher = input_dispatcher;
        }
        runtime.authority = Some(authority);
        runtime.pending_authority = None;
        runtime.focused_node = focused_node;
        finish_in_flight(&mut guard, true, pending_resident_bytes, false);
        guard.in_flight_work = None;
        if let Some(PresentationDecision { completion, .. }) = presentation {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the receiver may already be gone; its side owns the outcome"
            )]
            let _ = completion.send(Ok(()));
        }
        drop(guard);
        if let Some(trace) = completion.as_mut() {
            // A timed commit dispatches the wake before the final notify so
            // the ready-signaling phase covers the whole wake path.
            if ready_edge {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort wake notification after the outcome is already recorded"
                )]
                let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
            }
            let ready_publication_micros = {
                let clock = crate::lock::lock(&runtime.ready_publication_clock);
                clock.as_ref().map(NativeReadyPublicationClock::now_micros)
            };
            {
                let mut guard = crate::lock::lock(state);
                let receipt = NativeWorkerCompletionReceipt::from_nanos(trace.finish());
                log_frame_commit(transaction, &receipt);
                if let Some(state) = guard.worker_completion_receipts.get_mut(&transaction) {
                    state.receipt = receipt;
                    state.ready_signaled = true;
                    state.ready_publication_micros = ready_publication_micros;
                }
            }
            signal.notify_all();
        } else if cfg!(feature = "standalone") {
            if ready_edge {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort wake notification after the outcome is already recorded"
                )]
                let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
            }
            signal.notify_all();
        } else {
            signal.notify_all();
            if ready_edge {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "best-effort wake notification after the outcome is already recorded"
                )]
                let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
            }
        }
        #[cfg(test)]
        notifier.panic_worker_at(WorkerOperationKind::Commit, WorkerPanicPoint::AfterPublication);
        return;
    }
}
/// Mirror the session's selection onto the candidate before its batch applies.
/// A selection the engine refuses (for example a node that is not committed
/// yet) leaves capture disabled for this commit; it never fails the commit.
fn apply_inspection_selection(state: &Arc<Mutex<SessionState>>, candidate: &mut Engine) {
    let desired = {
        let guard = crate::lock::lock(state);
        guard.inspection.native_target()
    };
    if candidate.style_class_capture_target() == desired {
        return;
    }
    #[expect(
        clippy::let_underscore_must_use,
        reason = "a rejected or redundant update leaves the owner state unchanged by contract"
    )]
    let _ = candidate.select_style_class_capture(None);
    if desired.is_some() {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = candidate.select_style_class_capture(desired);
    }
}

#[cfg(test)]
mod frame_log_tests;
