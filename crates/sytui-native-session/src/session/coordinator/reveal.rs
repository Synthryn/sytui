//! The layout of a commit, and the scrolling that brings the focused box into view.

use std::borrow::Cow;

use sytui_engine::{
    Engine, FocusGeometry, FocusScrollAdjustment, LayoutNode, LayoutPlacement, LayoutResult,
    LayoutScroll, MAX_FOCUS_DEPTH, RichStyleBudget, ScrollAxis, ScrollRevealMove,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

use super::super::types::ViewportSnapshot;
use super::super::{BindingError, BindingResult, CommitContext, PendingCommit};

pub(super) const OFFSET_COLUMN: &str = "offsetColumn";
pub(super) const OFFSET_ROW: &str = "offsetRow";

pub(in crate::session) fn solve_layout(
    engine: &mut Engine,
    viewport: ViewportSnapshot,
    context: &CommitContext,
) -> BindingResult<LayoutResult> {
    let viewport = viewport.layout();
    if context.overlays.is_empty() {
        engine.layout(viewport)
    } else {
        engine.layout_with_overlays(viewport, context.overlays.clone())
    }
    .map_err(|error| BindingError::invalid_input(format!("native layout assembly failed: {error}")))
}

/// Every scroll owner above the target moves just far enough to contain it, nearest first. An
/// outer owner can hide an inner one, so the solve repeats until nothing needs to move.
pub(super) fn reveal_focused_node(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    mut layout: LayoutResult,
    rich_budget: &mut dyn RichStyleBudget,
) -> BindingResult<LayoutResult> {
    let Some(target) = focused_node(&pending.context) else {
        return Ok(layout);
    };
    let mut moved: Vec<ScrollRevealMove> = Vec::new();
    let mut ports = Vec::new();
    let mut asked: Vec<(u64, LayoutScroll)> = Vec::new();
    let mut only_shown = false;
    for _ in 0..MAX_FOCUS_DEPTH {
        let solved = candidate.untranslated_layout(&layout);
        let placements = &solved.as_ref().unwrap_or(&layout).placements;
        let inside = overlay_scope(candidate, pending.viewport, target);
        let placements = inside.as_deref().map_or(Cow::Borrowed(&**placements), |inside| {
            Cow::Owned(unclipped(placements, inside))
        });
        let reveal = |only| {
            let mut adjustments =
                FocusGeometry::scroll_into_view(&placements, target, only).ok()?;
            if let Some(inside) = &inside {
                adjustments.retain(|adjustment| inside.contains(&adjustment.container_id));
            }
            Some(adjustments)
        };
        let Some(mut adjustments) = reveal(only_shown) else { break };
        let is_back = |adjustment: &FocusScrollAdjustment| {
            asked.contains(&(adjustment.container_id, adjustment.requested_offset))
        };
        if !adjustments.is_empty() && adjustments.iter().all(is_back) {
            if only_shown {
                break;
            }
            // Two containers, or a box around the target and the target itself, take turns.
            only_shown = true;
            asked.clear();
            let Some(shown) = reveal(true) else { break };
            adjustments = shown;
        }
        if adjustments.is_empty() {
            break;
        }
        asked.extend(adjustments.iter().map(|to| (to.container_id, to.requested_offset)));
        for adjustment in &adjustments {
            record_move(&mut moved, adjustment);
            for (axis, delta) in [
                (ScrollAxis::Rows, adjustment.delta.rows),
                (ScrollAxis::Columns, adjustment.delta.columns),
            ] {
                if delta != 0 {
                    ports.push((adjustment.container_id, axis));
                }
            }
        }
        let batch = reveal_batch(candidate, &layout, &adjustments, transaction)?;
        candidate.apply_batch_in_place_with_rich_budget(&batch, rich_budget).map_err(|error| {
            BindingError::invalid_input(format!("native focus reveal was rejected: {error}"))
        })?;
        layout = solve_layout(candidate, pending.viewport, &pending.context)?;
    }
    if !ports.is_empty() {
        let resting = candidate.rest_scrolled(&ports, &layout);
        for request in resting.iter().filter(|request| request.axis == ScrollAxis::Rows) {
            if let Some(movement) =
                moved.iter_mut().find(|movement| movement.container == request.container)
            {
                movement.to = request.offset;
            }
        }
        layout = super::scroll::apply_requests(
            candidate,
            pending,
            transaction,
            layout,
            &resting,
            rich_budget,
        )?;
    }
    // The engine glides from where the containers stood, so the first step rewinds the reveal.
    if !moved.is_empty()
        && candidate.glide_scroll_reveal(&moved, pending.context.reduced_motion == Some(true))
    {
        layout = super::scroll::step_glides(candidate, pending, transaction, layout, rich_budget)?;
    }
    Ok(layout)
}

/// Keeps the row a container first stood on and the last one the reveal sent it to.
fn record_move(moved: &mut Vec<ScrollRevealMove>, adjustment: &FocusScrollAdjustment) {
    let to = adjustment.requested_offset.rows;
    match moved.iter_mut().find(|movement| movement.container == adjustment.container_id) {
        Some(movement) => movement.to = to,
        None => moved.push(ScrollRevealMove {
            container: adjustment.container_id,
            from: adjustment.current_offset.rows,
            to,
        }),
    }
}

/// `placements` with the boxes of `inside` whole. An overlay is drawn from where it is placed, not
/// from where layout put it in the page, so the page neither hides nor clips what it holds.
fn unclipped(placements: &[LayoutPlacement], inside: &[u64]) -> Vec<LayoutPlacement> {
    let mut placements = placements.to_vec();
    for placement in &mut placements {
        if !placement.is_overlay && inside.contains(&placement.id) {
            placement.visible = placement.rect.width > 0 && placement.rect.height > 0;
            placement.clipped_rect = placement.visible.then_some(placement.rect);
        }
    }
    placements
}

/// The path from the overlay root holding `target` down to it, or `None` in the page. A popup is
/// drawn against the viewport, so scrolling above its root reveals nothing.
fn overlay_scope(engine: &Engine, viewport: ViewportSnapshot, target: u64) -> Option<Vec<u64>> {
    fn descend(node: &LayoutNode, target: u64, path: &mut Vec<(u64, bool)>) -> bool {
        path.push((node.id, node.overlay));
        if node.id == target || node.children.iter().any(|child| descend(child, target, path)) {
            return true;
        }
        path.pop();
        false
    }
    let request = engine.layout_request(viewport.layout()).ok()?;
    let mut path = Vec::new();
    if !descend(&request.root, target, &mut path) {
        return None;
    }
    let root = path.iter().rposition(|(_, overlay)| *overlay)?;
    Some(path[root..].iter().map(|(id, _)| *id).collect())
}

fn focused_node(context: &CommitContext) -> Option<u64> {
    context.style_states.focused().next().map(|(node, _)| node.get())
}

fn reveal_batch(
    candidate: &Engine,
    layout: &LayoutResult,
    adjustments: &[FocusScrollAdjustment],
    transaction: u64,
) -> BindingResult<MutationBatch> {
    let mut operations = Vec::with_capacity(adjustments.len() * 2 + 1);
    for adjustment in adjustments {
        let handle = owner_handle(candidate, layout, adjustment.container_id)?;
        if adjustment.delta.rows != 0 {
            operations.push(set_offset(handle, OFFSET_ROW, adjustment.requested_offset.rows)?);
        }
        if adjustment.delta.columns != 0 {
            operations.push(set_offset(
                handle,
                OFFSET_COLUMN,
                adjustment.requested_offset.columns,
            )?);
        }
    }
    commit_batch(operations, transaction, "focus reveal")
}

/// Seals `operations` with the commit of `transaction`.
pub(super) fn commit_batch(
    mut operations: Vec<Mutation>,
    transaction: u64,
    what: &str,
) -> BindingResult<MutationBatch> {
    let transaction = TransactionId::new(transaction).map_err(|cause| {
        BindingError::internal("committed transaction identity is invalid").with_source(&cause)
    })?;
    operations.push(Mutation::Commit { transaction });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .map_err(|error| BindingError::internal(format!("native {what} batch is invalid: {error}")))
}

fn owner_handle(
    engine: &Engine,
    layout: &LayoutResult,
    container_id: u64,
) -> BindingResult<HostHandle> {
    let generation = layout
        .placements
        .iter()
        .find(|placement| placement.id == container_id && !placement.is_overlay)
        .map(|placement| placement.generation)
        .ok_or_else(|| BindingError::internal("focus scroll owner has no retained placement"))?;
    engine
        .scene_handle(container_id, generation)
        .ok_or_else(|| BindingError::internal("focus scroll owner is not a live retained node"))
}

pub(super) fn set_offset(handle: HostHandle, name: &str, offset: u32) -> BindingResult<Mutation> {
    let name = BoundedText::try_from_str(name, MAX_TEXT_BYTES)
        .map_err(|_| BindingError::internal("scroll offset property name is invalid"))?;
    Ok(Mutation::SetProperty { handle, name, value: PropertyValue::Integer(i64::from(offset)) })
}
