//! The frame of a commit, in the same commit in cells where its pictures are too many and in
//! pictures again where they are few enough.

use super::super::{BindingResult, Engine, LayoutResult, NativeTerminal, PendingCommit};
use super::commit::{commit_frame_for, take_route};
use super::output::pixel_geometry_from_trusted;
use super::reveal::solve_layout;

/// Composes the laid out candidate. Returns the frame, whether its output needs a physical cursor
/// proof, and the layout it was drawn from: another one where the page changed sides.
pub(super) fn compose(
    candidate: &mut Engine,
    terminal: &NativeTerminal,
    pending: &mut PendingCommit,
    mut layout: LayoutResult,
    rich_budget: &mut dyn sytui_engine::RichStyleBudget,
) -> BindingResult<(sytui_engine::CommittedFrame, bool, LayoutResult)> {
    if resumes_pictures(candidate, terminal, &layout) {
        layout = change_sides(candidate, terminal, pending)?;
    }
    let columns = pending.viewport.columns;
    let (frame, proof) =
        commit_frame_for(candidate, terminal, columns, &pending.context, &layout, rich_budget)?;
    let Some(reason) = terminal.composed_without_pictures() else {
        return Ok((frame, proof, layout));
    };
    // That frame was laid out for pictures. None of it is written.
    drop(frame);
    terminal.leave_pictures_for_page(reason);
    layout = change_sides(candidate, terminal, pending)?;
    // Measures the page in the layout its next frames will have.
    resumes_pictures(candidate, terminal, &layout);
    let (frame, proof) =
        commit_frame_for(candidate, terminal, columns, &pending.context, &layout, rich_budget)?;
    Ok((frame, proof, layout))
}

/// Whether a page that was over a limit asks for few enough pictures by now.
fn resumes_pictures(candidate: &Engine, terminal: &NativeTerminal, layout: &LayoutResult) -> bool {
    terminal.is_over_picture_limit()
        && terminal
            .layout_graphics_geometry()
            .and_then(|trusted| pixel_geometry_from_trusted(layout, &trusted).ok().flatten())
            .and_then(|geometry| candidate.picture_demand(layout, &geometry))
            .is_some_and(|demand| terminal.resume_pictures_for_page(demand))
}

/// Lays the page out for the side the terminal is on now. Every cell of it changes.
fn change_sides(
    candidate: &mut Engine,
    terminal: &NativeTerminal,
    pending: &mut PendingCommit,
) -> BindingResult<LayoutResult> {
    pending.context.full_frame = true;
    candidate.reset_frame_baseline();
    take_route(candidate, terminal);
    solve_layout(candidate, pending.viewport, &pending.context)
}
