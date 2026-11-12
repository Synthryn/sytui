//! Reveal the focused node through its scroll owners during a commit.

use sytui_engine::{
    Engine, FocusGeometry, FocusScrollAdjustment, LayoutNode, LayoutResult, LayoutViewport,
    MAX_FOCUS_DEPTH, RichStyleBudget, StyleLocalStateKey,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    PropertyValue, TransactionId,
};

use super::super::types::ViewportSnapshot;
use super::super::{
    BindingError, BindingResult, CommitContext, PendingCommit, collect_scene_handles,
};

const OFFSET_COLUMN: &str = "offsetColumn";
const OFFSET_ROW: &str = "offsetRow";

/// Solve layout for the pending commit's viewport and overlays.
pub(in crate::session) fn solve_layout(
    engine: &mut Engine,
    viewport: ViewportSnapshot,
    context: &CommitContext,
) -> BindingResult<LayoutResult> {
    let viewport: LayoutViewport = viewport.layout();
    if context.overlays.is_empty() {
        engine.layout(viewport)
    } else {
        engine.layout_with_overlays(viewport, context.overlays.clone())
    }
    .map_err(|error| BindingError::invalid_input(format!("native layout assembly failed: {error}")))
}

/// Scroll the node carrying explicit focus evidence into view.
///
/// Every scroll owner on the way to the root moves just far enough to contain
/// the target, nearest owner first, as a browser does for a programmatic
/// focus. An owner that is itself hidden inside an outer owner only reveals
/// its own offset once the outer owner has moved, so the solve repeats until
/// no owner needs to move. A target the layout does not place, such as a
/// collapsed or removed node, leaves the layout unchanged.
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
    for _ in 0..MAX_FOCUS_DEPTH {
        let Ok(mut adjustments) = FocusGeometry::scroll_into_view(&layout.placements, target)
        else {
            return Ok(layout);
        };
        if let Some(inside) = overlay_scope(candidate, pending.viewport, target) {
            adjustments.retain(|adjustment| inside.contains(&adjustment.container_id));
        }
        if adjustments.is_empty() {
            break;
        }
        let batch = reveal_batch(candidate, &layout, &adjustments, transaction)?;
        candidate.apply_batch_in_place_with_rich_budget(&batch, rich_budget).map_err(|error| {
            BindingError::invalid_input(format!("native focus reveal was rejected: {error}"))
        })?;
        layout = solve_layout(candidate, pending.viewport, &pending.context)?;
    }
    Ok(layout)
}

/// The nodes from the root of the overlay that holds `target` down to it, or
/// `None` when it is in the page.
///
/// A popup is laid out under its trigger and drawn against the viewport, so
/// scrolling what lies above its root moves the page and reveals nothing. The
/// node itself says it is an overlay; its projection may only arrive with a
/// later commit, after the host has measured it.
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
    context
        .style_states
        .iter()
        .find(|(_, state)| state.state(StyleLocalStateKey::Focus) == Some(true))
        .map(|(identity, _)| identity.id)
}

fn reveal_batch(
    candidate: &Engine,
    layout: &LayoutResult,
    adjustments: &[FocusScrollAdjustment],
    transaction: u64,
) -> BindingResult<MutationBatch> {
    let handles = collect_scene_handles(candidate)?;
    let mut operations = Vec::with_capacity(adjustments.len() * 2 + 1);
    for adjustment in adjustments {
        let handle = owner_handle(&handles, layout, adjustment.container_id)?;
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
    let transaction = TransactionId::new(transaction)
        .map_err(|_| BindingError::internal("committed transaction identity is invalid"))?;
    operations.push(Mutation::Commit { transaction });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).map_err(|error| {
        BindingError::internal(format!("native focus reveal batch is invalid: {error}"))
    })
}

fn owner_handle(
    handles: &[HostHandle],
    layout: &LayoutResult,
    container_id: u64,
) -> BindingResult<HostHandle> {
    let generation = layout
        .placements
        .iter()
        .find(|placement| placement.id == container_id && !placement.is_overlay)
        .map(|placement| placement.generation)
        .ok_or_else(|| BindingError::internal("focus scroll owner has no retained placement"))?;
    handles
        .iter()
        .copied()
        .find(|handle| {
            handle.node().get() == container_id && handle.generation().get() == generation
        })
        .ok_or_else(|| BindingError::internal("focus scroll owner is not a live retained node"))
}

fn set_offset(handle: HostHandle, name: &str, offset: u32) -> BindingResult<Mutation> {
    let name = BoundedText::try_from_str(name, MAX_TEXT_BYTES)
        .map_err(|_| BindingError::internal("scroll offset property name is invalid"))?;
    Ok(Mutation::SetProperty { handle, name, value: PropertyValue::Integer(i64::from(offset)) })
}
