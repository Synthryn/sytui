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
use super::runtime::WorkerRuntime;
use super::witness::{refresh_completed_input_witness, refresh_pending_input_witness};
use crate::BindingError;

#[expect(
    clippy::too_many_lines,
    reason = "Commit execution keeps candidate rendering and bounded output publication atomic."
)]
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
    let receipts_armed = tracing::enabled!(tracing::Level::INFO)
        || runtime.ready_publication_clock.lock().is_ok_and(|clock| clock.is_some());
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
    candidate
        .set_frame_inspection(state.lock().is_ok_and(|guard| guard.frame_inspection.enabled()));
    let presented = runtime.pending_engine.is_none();
    // The presented engine's last commit is the one whose geometry a text-only commit can share.
    let prior_geometry = presented
        .then(|| {
            state.lock().ok().and_then(|guard| {
                guard.last_applied_commit.as_ref().map(|applied| {
                    (Arc::clone(&applied.context), Arc::clone(&applied.applied.geometry))
                })
            })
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
    if let Ok(guard) = state.lock() {
        candidate.set_motion_clock(guard.motion_clock.now_micros());
    }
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
        let Ok(mut guard) = state.lock() else { return };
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
    let presentation = match prepare_presentation(
        state,
        signal,
        notifier,
        &mut event,
        &pending,
        completed_event_bytes,
        applied_resident_bytes,
    ) {
        Ok(completion) => completion,
        Err(()) => return,
    };
    if let Some(PresentationDecision { discard: true, completion }) = presentation {
        // The probe was never written: the terminal still shows the presented frame.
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
    let output_frame = pending.context.frame.clone().map_or_else(
        || {
            applied_witness.as_ref().map_or_else(
                || format!("native-{transaction}"),
                |applied| applied.frame_hash().to_owned(),
            )
        },
        |frame| frame,
    );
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
            let Ok(mut guard) = state.lock() else {
                release_reserved_completed_event(state, signal, reserved_bytes);
                return;
            };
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
                }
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
        let Ok(_dispatch) = notifier.dispatch.lock() else {
            release_reserved_completed_event(state, signal, reserved_bytes);
            return;
        };
        let Ok(mut guard) = state.lock() else {
            release_reserved_completed_event(state, signal, reserved_bytes);
            return;
        };
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        if let Some(output) = output.take() {
            if !output.is_empty() {
                guard.output.push_back(OutputRecord {
                    transaction,
                    frame: output_frame,
                    root_epoch: output_root_epoch,
                    bytes: output,
                    offset: 0,
                });
            }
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
            let _ = completion.send(Ok(()));
        }
        drop(guard);
        if let Some(trace) = completion.as_mut() {
            // A timed commit dispatches the wake before the final notify so
            // the ready-signaling phase covers the whole wake path.
            if ready_edge {
                let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
            }
            let ready_publication_micros = runtime
                .ready_publication_clock
                .lock()
                .ok()
                .and_then(|clock| clock.as_ref().map(NativeReadyPublicationClock::now_micros));
            if let Ok(mut guard) = state.lock() {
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
                let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
            }
            signal.notify_all();
        } else {
            signal.notify_all();
            if ready_edge {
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
    let desired = state.lock().ok().and_then(|guard| guard.inspection.native_target());
    if candidate.style_class_capture_target() == desired {
        return;
    }
    let _ = candidate.select_style_class_capture(None);
    if desired.is_some() {
        let _ = candidate.select_style_class_capture(desired);
    }
}

fn frame_warnings(frame: &sytui_engine::CommittedFrame) -> Vec<crate::NativeFrameWarning> {
    frame
        .warnings()
        .iter()
        .map(|warning| crate::NativeFrameWarning {
            code: warning.code().to_owned(),
            source_order: warning.source_order().to_string(),
            message: warning.message().to_owned(),
        })
        .collect()
}

struct PresentationDecision {
    discard: bool,
    completion: std::sync::mpsc::Sender<crate::BindingResult<()>>,
}

fn prepare_presentation(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    event: &mut Option<CompactNativeEvent>,
    pending: &PendingCommit,
    event_bytes: usize,
    applied_bytes: usize,
) -> Result<Option<PresentationDecision>, ()> {
    let transaction = pending.transaction;
    let pending_bytes = pending.resident_bytes;
    let dispatch = notifier.dispatch.lock().map_err(|_| ())?;
    let mut guard = state.lock().map_err(|_| ())?;
    if !guard.deferred_presentation {
        return Ok(None);
    }
    if guard.disposed {
        return Err(());
    }
    let prepared = event.take().ok_or(())?;
    let ready_edge = !guard.has_ready_work();
    guard.prepared_presentation =
        Some(super::super::types::PreparedPresentation { transaction, decision: None });
    guard.completed.push_back(CompletedCommit::Event {
        event: Box::new(prepared),
        resident_bytes: event_bytes,
        applied_resident_bytes: applied_bytes,
    });
    mark_in_flight_published(&mut guard, false);
    drop(guard);
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
    }
    drop(dispatch);
    let mut guard = state.lock().map_err(|_| ())?;
    loop {
        if guard.disposed {
            return Err(());
        }
        let prepared = guard.prepared_presentation.as_mut().ok_or(())?;
        if let Some((discard, completion)) = prepared.decision.take() {
            guard.prepared_presentation = None;
            if discard {
                if let Err(error) = guard.release_completed_event(applied_bytes) {
                    guard.worker_failure = Some(error.clone());
                    let _ = completion.send(Err(error));
                    return Err(());
                }
                finish_in_flight(&mut guard, true, pending_bytes, false);
                guard.in_flight_work = None;
                signal.notify_all();
                return Ok(Some(PresentationDecision { discard, completion }));
            }
            return Ok(Some(PresentationDecision { discard, completion }));
        }
        guard = signal.wait(guard).map_err(|_| ())?;
    }
}

#[derive(Clone, Copy)]
pub(crate) struct CommitOutputContext {
    pub(crate) full_frame: bool,
    pub(crate) transaction: u64,
    pub(crate) resident_bytes: usize,
    pub(crate) cursor_requires_physical_proof: bool,
}

pub(crate) fn write_commit_output(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    frame: &sytui_engine::CommittedFrame,
    cancel: &Arc<AtomicBool>,
    context: CommitOutputContext,
) -> Result<Vec<u8>, BindingError> {
    #[cfg(test)]
    let force_failure = runtime.should_fail_output();
    #[cfg(not(test))]
    let force_failure = false;
    let (write_result, expected_bytes) = if force_failure {
        (
            Err(CommittedFrameError::Output(BindingError::invalid_state(
                "native terminal output made partial progress",
            ))),
            None,
        )
    } else if frame.graphics().is_empty() && !runtime.terminal.has_graphics_state() {
        let envelope = KittyFrameEnvelope::new(frame.ansi().bytes().to_vec());
        let maximum_writes = envelope.len().max(1);
        (
            runtime
                .terminal
                .write_frame_envelope(&envelope, None, maximum_writes, cancel)
                .map_err(CommittedFrameError::Output),
            Some(envelope.len()),
        )
    } else {
        (
            runtime.terminal.write_committed_graphics_frame_checked(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                Some(frame.screen()),
                DEFAULT_OUTPUT_BYTES,
                cancel,
                context.cursor_requires_physical_proof,
            ),
            None,
        )
    };
    refresh_native_graphics_evidence(state, runtime);
    let receipt = match write_result {
        Ok(receipt) => receipt,
        Err(CommittedFrameError::Preparation(error)) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error: error.clone(),
                    transaction: context.transaction,
                    full_frame: context.full_frame,
                    resident_bytes: context.resident_bytes,
                },
            );
            return Err(error);
        }
        Err(CommittedFrameError::Output(error)) => {
            let _ = runtime.terminal.take_output(usize::MAX);
            publish_output_failure(
                state,
                signal,
                notifier,
                error.clone(),
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            return Err(error);
        }
    };
    if expected_bytes.is_some_and(|expected| receipt.bytes != expected) {
        let _ = runtime.terminal.take_output(usize::MAX);
        let error = BindingError::invalid_state("native terminal output made partial progress");
        publish_output_failure(
            state,
            signal,
            notifier,
            error.clone(),
            context.full_frame,
            context.transaction,
            context.resident_bytes,
        );
        return Err(error);
    }
    match runtime.terminal.take_output(usize::MAX) {
        Ok(output) => {
            if context.full_frame && runtime.terminal.needs_positioned_repaint() {
                runtime.terminal.mark_positioned_output_committed();
            }
            if expected_bytes.is_some() {
                runtime.terminal.commit_cell_bytes(frame.ansi().bytes());
            }
            Ok(output)
        }
        Err(error) => {
            publish_output_failure(
                state,
                signal,
                notifier,
                error.clone(),
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            Err(error)
        }
    }
}

/// A frame slower than this gets its own record, so slow frames can be found without reading
/// every commit: two refreshes of a 60 Hz display.
const SLOW_FRAME_MICROS: u64 = 33_000;

/// One record per timed commit with its stage breakdown, and a second one when the stages the
/// worker spent on the frame add up to a slow frame. Durations only, no application content.
fn log_frame_commit(transaction: u64, receipt: &NativeWorkerCompletionReceipt) {
    tracing::info!(
        event = "sytui.frame.commit",
        transaction,
        apply_micros = receipt.apply_micros,
        style_micros = receipt.style_micros,
        layout_micros = receipt.layout_micros,
        composition_micros = receipt.composition_micros,
        damage_micros = receipt.damage_micros,
        output_micros = receipt.output_micros,
        receipt_micros = receipt.receipt_micros,
        scheduling_micros = receipt.scheduling_micros,
    );
    let total_micros = [
        receipt.apply_micros,
        receipt.style_micros,
        receipt.layout_micros,
        receipt.composition_micros,
        receipt.damage_micros,
        receipt.output_micros,
        receipt.receipt_micros,
        receipt.scheduling_micros,
    ]
    .into_iter()
    .fold(0_u64, u64::saturating_add);
    if total_micros > SLOW_FRAME_MICROS {
        tracing::debug!(event = "sytui.frame.slow", transaction, total_micros);
    }
}

#[cfg(test)]
mod frame_log_tests {
    use super::{NativeWorkerCompletionReceipt, log_frame_commit};

    fn receipt(layout_micros: u64, output_micros: u64) -> NativeWorkerCompletionReceipt {
        NativeWorkerCompletionReceipt {
            layout_micros,
            output_micros,
            ..NativeWorkerCompletionReceipt::default()
        }
    }

    #[test]
    fn a_slow_frame_gets_its_own_record_and_a_fast_one_does_not() -> std::io::Result<()> {
        let fast = crate::test_log::records_at(tracing::Level::DEBUG, || {
            log_frame_commit(7, &receipt(9_000, 8_000))
        })?;
        assert_eq!(fast.len(), 1, "{fast:?}");
        assert!(fast[0].contains("\"event\":\"sytui.frame.commit\""), "{fast:?}");

        let slow = crate::test_log::records_at(tracing::Level::DEBUG, || {
            log_frame_commit(8, &receipt(20_000, 14_000))
        })?;
        assert_eq!(slow.len(), 2, "{slow:?}");
        assert!(slow[1].contains("\"event\":\"sytui.frame.slow\""), "{slow:?}");
        assert!(slow[1].contains("\"transaction\":8"), "{slow:?}");
        assert!(slow[1].contains("\"total_micros\":34000"), "{slow:?}");
        Ok(())
    }
}
