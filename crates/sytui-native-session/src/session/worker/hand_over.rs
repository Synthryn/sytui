//! Changes of the split footer's height and lines printed above it, with the footer drawn again in the
//! same write.
//!
//! By itself such a change leaves the footer blank until the host's next frame, a round trip later where
//! the terminal is asked for something first. And what moves from the footer to the lines above it would be
//! on neither side in between.

use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool};

use sytui_protocol::{Mutation, MutationBatch, PropertyValue};

use super::super::types::SessionState;
use super::deferred_uploads::{DeferredUploads, Undrawn, draw_committed_scene};
use super::dispatch::WakeNotifier;
use super::runtime::WorkerRuntime;
use crate::BindingResult;
use crate::terminal::FooterChange;

/// Whether `batch` mounts views that are held out of the frame: the host prints them after it.
pub(super) fn mounts_lines(batch: &MutationBatch) -> bool {
    batch.operations().iter().any(|operation| {
        matches!(
            operation,
            Mutation::SetProperty { name, value: PropertyValue::Bool(true), .. }
                if name.as_str() == "detached"
        )
    })
}

/// Make `change`. Its lines are those of the frames up to `transaction`, where that is given.
pub(super) fn change_footer(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &AtomicBool,
    change: FooterChange<'_>,
    transaction: Option<u64>,
) -> BindingResult<()> {
    if runtime.terminal.holds_frame_after(transaction) {
        // The frame that is not drawn has less in the footer than there is on the screen.
        runtime.terminal.note_held_rows(change.rows);
        return print(runtime, change.lines, cancel);
    }
    // Lines of the host's own leave the footer as it is.
    let draws = runtime.terminal.is_holding_frame()
        || change.rows.is_some_and(|rows| runtime.terminal.changes_footer_height(rows));
    if draws && let Some(redraw) = DeferredUploads::redraw(runtime) {
        match draw_committed_scene(state, signal, notifier, runtime, cancel, &redraw, Some(&change))
        {
            Ok(left) => {
                runtime.deferred_uploads = redraw.after(left);
                return Ok(());
            }
            Err(Undrawn::Output(error)) => return Err(error),
            Err(Undrawn::Waits | Undrawn::Later | Undrawn::Never) => {}
        }
    }
    if let Some(rows) = change.rows {
        runtime.terminal.set_footer_rows(rows, cancel)?;
    }
    print(runtime, change.lines, cancel)?;
    if draws {
        runtime.terminal.stop_holding_frames();
        // Once what the terminal was asked is answered.
        runtime.deferred_uploads = DeferredUploads::redraw(runtime);
    }
    Ok(())
}

fn print(runtime: &mut WorkerRuntime, lines: &[String], cancel: &AtomicBool) -> BindingResult<()> {
    if lines.is_empty() { Ok(()) } else { runtime.terminal.write_above(lines, cancel) }
}

/// The lines for a frame that waits have not come: draw it without them.
pub(super) fn draw_held_frame(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &AtomicBool,
) {
    let rows = runtime.terminal.give_up_on_lines();
    if rows.is_none_or(|rows| !runtime.terminal.changes_footer_height(rows)) {
        runtime.deferred_uploads = DeferredUploads::redraw(runtime);
        return;
    }
    let change = FooterChange { rows, lines: &[] };
    if let Err(error) = change_footer(state, signal, notifier, runtime, cancel, change, None) {
        tracing::debug!(event = "sytui.terminal.footer-not-drawn", reason = error.message());
    }
}
