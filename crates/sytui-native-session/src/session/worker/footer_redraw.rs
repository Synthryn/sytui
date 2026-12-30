//! A kept footer is left whole: what erased it may be followed by the end of the session before
//! the next frame.

use std::sync::{Arc, Mutex, atomic::AtomicBool};

use super::super::types::SessionState;
use super::deferred_uploads::compose_committed_scene;
use super::rich_budget::RichExecutionBudget;
use super::runtime::WorkerRuntime;

/// Draw the committed scene on an erased footer before it is left on screen. A terminal that
/// cannot be drawn on any more is left as it is.
pub(super) fn redraw_kept_footer(
    state: &Arc<Mutex<SessionState>>,
    runtime: &mut WorkerRuntime,
    suspending: bool,
) {
    if !runtime.terminal.kept_footer_is_erased(suspending)
        || crate::lock::lock(state).output_desynchronized
    {
        return;
    }
    let Some(viewport) = runtime.committed_viewport else { return };
    let Some(mut context) = runtime.detached_context.clone() else { return };
    context.full_frame = true;
    let mut rich_budget = RichExecutionBudget::new(state, 0);
    let Ok(mut candidate) = runtime.engine.try_fork_rich_for_commit(&mut rich_budget) else {
        return;
    };
    let frame =
        compose_committed_scene(&mut candidate, runtime, &context, viewport, &mut rich_budget);
    if let Some(frame) = frame
        && let Err(error) =
            runtime.terminal.redraw_split_footer(frame.ansi().bytes(), &AtomicBool::new(false))
    {
        tracing::debug!(event = "sytui.terminal.footer-not-redrawn", reason = error.message());
    }
    runtime.engine.reclaim_layout(candidate);
}
