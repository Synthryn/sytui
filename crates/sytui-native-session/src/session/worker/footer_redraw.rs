//! A kept footer is left whole: what erased it may be followed by the end of the session before
//! the next frame.

use std::sync::{Arc, Mutex, atomic::AtomicBool};

use sytui_engine::{EngineResult, RichStyleBudget};

use super::super::types::SessionState;
use super::deferred_uploads::compose_committed_scene;
use super::runtime::WorkerRuntime;

/// A disposed session takes no more charges, and this scene is drawn once and dropped.
struct Uncharged;

impl RichStyleBudget for Uncharged {
    fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
        Ok(())
    }
}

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
    let Ok(mut candidate) = runtime.engine.try_fork_rich_for_commit(&mut Uncharged) else {
        return;
    };
    let frame =
        compose_committed_scene(&mut candidate, runtime, &context, viewport, &mut Uncharged);
    if let Some(frame) = frame
        && let Err(error) =
            runtime.terminal.redraw_split_footer(frame.ansi().bytes(), &AtomicBool::new(false))
    {
        tracing::debug!(event = "sytui.terminal.footer-not-redrawn", reason = error.message());
    }
    runtime.engine.reclaim_layout(candidate);
}
