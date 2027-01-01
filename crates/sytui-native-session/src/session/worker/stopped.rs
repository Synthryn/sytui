//! Input while a write waits for a terminal that has stopped reading.
//!
//! The worker that writes also takes the input in, so without this nobody would hear a key until
//! the terminal reads again, not even one that is to end the app. What was read is handed on to
//! the host from the wait instead, in order and resolved against the last applied frame, which is
//! the one the host knows. The terminal half of a report (an answer, a new size, the pointer's
//! shape) needs the terminal the write has, so a marked copy keeps the place in the queue for it.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex};

use sytui_protocol::SemanticEvent as ProtocolSemanticEvent;
use sytui_terminal::InputEvent;

use super::super::types::{
    AppliedCommit, CompletedInput, InFlightWork, PendingInput, PendingWork, SessionState,
    WorkerOperationKind,
};
use super::dispatch::WakeNotifier;
use super::input::{localize_pointer, point_at, press_selectability};
use crate::BindingResult;
use crate::terminal::OutputWatch;

/// What the terminal's writer tells while it waits.
pub(super) fn output_watch(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
) -> OutputWatch {
    let (state, signal, notifier) = (Arc::clone(state), Arc::clone(signal), notifier.clone());
    Box::new(move |stopped| {
        let wakes = {
            let mut guard = crate::lock::lock(&state);
            let was_stopped = std::mem::replace(&mut guard.output_stopped, stopped);
            let stops = stopped && !was_stopped;
            // The host may hold input back for the very frame that is stuck: it is told of each stop.
            stopped && hand_on_input(&mut guard) || stops
        };
        if wakes {
            signal.notify_all();
            let _dispatch = crate::lock::lock(&notifier.dispatch);
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort wake notification after the input is already recorded"
            )]
            let _ = notifier.dispatch_worker_held(WorkerOperationKind::Input);
        }
    })
}

/// Hands every queued input on to the host. Returns whether the host has to be woken for it.
fn hand_on_input(state: &mut SessionState) -> bool {
    if state.disposed
        || state.worker_failure.is_some()
        || state.output_desynchronized
        || !has_untold_input(state)
    {
        return false;
    }
    // The host collects input beside the frame it waits for, whose event may be ready as well.
    let nothing_told = state.completed_input.is_empty();
    if let Some(InFlightWork::Input { waiting, published, retain_pending, .. }) =
        state.in_flight_work.as_mut()
        && let Some(pending) = waiting.take()
    {
        (*published, *retain_pending) = (true, true);
        hand_on(state, *pending);
    }
    let work = std::mem::take(&mut state.work);
    let mut kept = VecDeque::with_capacity(work.len());
    for work in work {
        match work {
            PendingWork::Input(pending) if !pending.handed_on => {
                if owes_terminal(&pending.record.event) {
                    if matches!(pending.record.event, InputEvent::Mouse(_)) {
                        drop_handed_on_pointer(state, &mut kept);
                    }
                    kept.push_back(PendingWork::Input(terminal_half(state, &pending)));
                }
                hand_on(state, pending);
            }
            PendingWork::Resize { pending, columns, rows, unchanged } if !pending.handed_on => {
                kept.push_back(PendingWork::Resize {
                    pending: terminal_half(state, &pending),
                    columns,
                    rows,
                    unchanged,
                });
                hand_on(state, pending);
            }
            other => kept.push_back(other),
        }
    }
    state.work = kept;
    nothing_told
}

fn has_untold_input(state: &SessionState) -> bool {
    matches!(state.in_flight_work, Some(InFlightWork::Input { waiting: Some(_), .. }))
        || state.work.iter().any(|work| match work {
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => !pending.handed_on,
            _ => false,
        })
}

/// Whether the worker has something to do for `event` besides telling the host. Typing only hurries
/// the next footer frame on, and there is none to hurry while the terminal is stopped.
const fn owes_terminal(event: &InputEvent) -> bool {
    matches!(event, InputEvent::Reply { .. } | InputEvent::Focus(_) | InputEvent::Mouse(_))
}

fn terminal_half(state: &mut SessionState, pending: &PendingInput) -> PendingInput {
    state.pending_work_bytes = state.pending_work_bytes.saturating_add(pending.resident_bytes);
    PendingInput { handed_on: true, ..pending.clone() }
}

/// Only the last place of the pointer counts for its shape, and a moving mouse must not fill the
/// queue.
fn drop_handed_on_pointer(state: &mut SessionState, kept: &mut VecDeque<PendingWork>) {
    let earlier = kept.iter().rposition(|work| {
        matches!(work, PendingWork::Input(pending)
            if pending.handed_on && matches!(pending.record.event, InputEvent::Mouse(_)))
    });
    if let Some(PendingWork::Input(pending)) = earlier.and_then(|index| kept.remove(index)) {
        release(state, pending.resident_bytes);
    }
}

fn hand_on(state: &mut SessionState, mut pending: PendingInput) {
    let rows_above = state.pointer_rows_above;
    let completed = match resolve(state.last_applied_commit.as_ref(), rows_above, &mut pending) {
        Ok(()) => CompletedInput::Event(Box::new(pending)),
        Err(error) => {
            release(state, pending.resident_bytes);
            CompletedInput::Error(error)
        }
    };
    state.completed_input.push_back(completed);
}

fn release(state: &mut SessionState, resident_bytes: usize) {
    if let Err(error) = state.release_pending_work(resident_bytes) {
        state.worker_failure = Some(error);
    }
}

/// Finds what a pointer report is on. Keys and pastes go without a target: the host gives them to
/// what has the focus there.
fn resolve(
    applied: Option<&AppliedCommit>,
    rows_above: Option<u16>,
    pending: &mut PendingInput,
) -> BindingResult<()> {
    localize_pointer(rows_above, pending);
    let (Some(applied), false) = (applied, pending.off_view) else { return Ok(()) };
    let offset = pending.cell_offset();
    let Some(event @ ProtocolSemanticEvent::Pointer { .. }) = pending.protocol_event.as_mut()
    else {
        return Ok(());
    };
    let (target, hit) =
        point_at(event, &pending.context.target_bindings, |pointer, column, row| {
            let text_column = text_column(applied, column, row);
            let hit = applied.hit_test.resolve_pointer_hit(pointer, text_column, row, offset)?;
            Ok(hit.map(|hit| hit.shown_at(column)))
        })?;
    pending.target = target;
    pending.hit_test = hit.map(|hit| press_selectability(Some(applied), event, hit));
    Ok(())
}

fn text_column(applied: &AppliedCommit, column: i64, row: i64) -> i64 {
    let (Ok(from_left), Ok(from_top)) = (usize::try_from(column), usize::try_from(row)) else {
        return column;
    };
    i64::try_from(applied.shown.text_column(from_top, from_left)).unwrap_or(column)
}

#[cfg(test)]
mod tests {
    use sytui_protocol::Modifiers;
    use sytui_terminal::{
        InputReplyKind, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent,
    };

    use super::super::cursor_wait::tests::{commit, input};
    use super::*;

    fn text(text: &str) -> InputEvent {
        InputEvent::Text(text.to_owned())
    }

    fn moved(column: u16) -> InputEvent {
        InputEvent::Mouse(MouseEvent {
            action: MouseAction::Motion,
            button: MouseButton::None,
            column,
            row: 1,
            offset_column: 0,
            offset_row: 0,
            motion: true,
            encoding: MouseEncoding::Sgr,
            coordinate_unit: MouseCoordinateUnit::Cell,
            modifiers: Modifiers::empty(),
        })
    }

    fn answer() -> InputEvent {
        InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: "c".to_owned(),
            payload: String::new(),
        }
    }

    fn queue(state: &mut SessionState, events: Vec<InputEvent>) {
        for event in events {
            let PendingWork::Input(mut pending) = input(event) else { unreachable!() };
            pending.resident_bytes = 10;
            state.pending_work_bytes += 10;
            state.work.push_back(PendingWork::Input(pending));
        }
    }

    fn told(state: &SessionState) -> Vec<InputEvent> {
        state
            .completed_input
            .iter()
            .map(|completed| match completed {
                CompletedInput::Event(pending) => pending.record.event.clone(),
                other => panic!("not an event: {other:?}"),
            })
            .collect()
    }

    fn left(state: &SessionState) -> Vec<Option<InputEvent>> {
        state
            .work
            .iter()
            .map(|work| match work {
                PendingWork::Input(pending) => {
                    assert!(pending.handed_on);
                    Some(pending.record.event.clone())
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn input_behind_a_frame_is_handed_on_once_and_in_order() {
        let mut state = SessionState { pointer_rows_above: Some(0), ..SessionState::default() };
        state.work.push_back(commit());
        let events = vec![text("a"), moved(1), answer(), moved(2), text("b")];
        queue(&mut state, events.clone());

        assert!(hand_on_input(&mut state), "the host is woken");
        assert_eq!(told(&state), events);
        assert_eq!(left(&state), [None, Some(answer()), Some(moved(2))]);
        assert_eq!(state.pending_work_bytes, 70, "five for the host, two for the terminal");

        assert!(!hand_on_input(&mut state), "nothing is new");
        queue(&mut state, vec![text("c")]);
        assert!(!hand_on_input(&mut state), "the host has yet to collect the others");
        assert_eq!(told(&state).len(), 6);
        assert_eq!(state.pending_work_bytes, 80);
    }

    #[test]
    fn input_the_worker_is_held_up_over_goes_first_and_once() {
        let mut state = SessionState { pointer_rows_above: Some(0), ..SessionState::default() };
        queue(&mut state, vec![moved(1), text("a")]);
        let work = state.work.pop_front().expect("queued");
        super::super::scheduling::register_in_flight(&mut state, &work);

        assert!(hand_on_input(&mut state));
        assert_eq!(told(&state), [moved(1), text("a")]);
        assert!(!hand_on_input(&mut state));
        assert_eq!(told(&state).len(), 2);

        let PendingWork::Input(pending) = work else { unreachable!() };
        let state = Arc::new(Mutex::new(state));
        super::super::outcome::publish_input_event(
            &state,
            &Arc::default(),
            &WakeNotifier { handler: Arc::default(), dispatch: Arc::default(), hook: None },
            pending,
            WorkerOperationKind::Input,
        );
        let state = crate::lock::lock(&state);
        assert_eq!(told(&state), [moved(1), text("a")], "not told again");
        assert_eq!(state.pending_work_bytes, 20, "held until the host collects them");
        assert!(state.in_flight_work.is_none());
    }

    #[test]
    fn a_full_queue_takes_input_only_while_the_terminal_is_stopped() {
        let mut state = SessionState::with_event_limit(2);
        state.work.extend([commit(), commit()]);
        assert!(state.ensure_input_room(1).is_err());
        state.output_stopped = true;
        assert_eq!(state.ensure_input_room(2).err(), None);
        assert!(state.ensure_input_room(3).is_err());
    }

    #[test]
    fn a_failed_session_reports_no_input_twice() {
        let mut state = SessionState::default();
        queue(&mut state, vec![answer()]);
        hand_on_input(&mut state);
        state.completed_input.clear();
        state.pending_work_bytes = 10;
        let error = crate::BindingError::invalid_state("failed");
        let (_, canceled) =
            super::super::outcome::take_terminal_failure_outcomes(&mut state, &error)
                .expect("accounted");
        assert!(canceled.is_empty());
        assert_eq!(state.pending_work_bytes, 0);
    }
}
