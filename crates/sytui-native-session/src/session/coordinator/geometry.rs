//! The interaction geometry and hit regions of a commit: shared with the previous commit,
//! patched from it, or assembled from the solved layout.

use std::sync::Arc;

use sytui_engine::{LayoutVisibleChildAnchor, uncounted};

use super::super::{
    AuthoritySnapshot, BindingError, BindingResult, CommitContext, Engine, HitRegion, HostHandle,
    LayoutResult, NativeInputDispatcher, NativeInteractionGeometry, PendingCommit,
};
use super::hit_patch::patch_hit_geometry;
use super::validation::{native_hit_regions, topmost_modal_scope};
use crate::types::BindingEdit;

/// What the receipt of the commit before this candidate already derived.
#[derive(Clone, Copy)]
pub(in crate::session) struct PreviousReceipt<'a> {
    /// Observables of the engine the candidate was cloned from.
    pub(in crate::session) authority: Option<&'a AuthoritySnapshot>,
    /// The presented input dispatcher, when it belongs to that same engine.
    pub(in crate::session) dispatcher: Option<&'a NativeInputDispatcher>,
    /// The geometry the presented engine's last commit delivered and the context it was built
    /// under; `None` when the base engine is not the presented one.
    pub(in crate::session) geometry:
        Option<(&'a CommitContext, &'a Arc<NativeInteractionGeometry>)>,
}

impl PreviousReceipt<'_> {
    /// The previous geometry and what the candidate binds otherwise, when it was assembled from
    /// the same inputs as the candidate's, bar that and the layout, and carries no rounded hit
    /// mask layered onto it after the commit.
    pub(super) fn comparable_geometry<'c>(
        &self,
        context: &'c CommitContext,
    ) -> Option<Base<'_, 'c>> {
        let (previous, geometry) = self.geometry?;
        (geometry.packed.is_none()
            && previous.session_generation == context.session_generation
            && previous.columns == context.columns
            && previous.rows == context.rows
            && previous.overlays == context.overlays
            && previous.overlay_backdrops == context.overlay_backdrops
            && geometry.hit_regions.iter().all(|region| region.rounded_mask.is_none()))
        .then(|| BindingEdit::between(&previous.target_bindings, &context.target_bindings))
        .flatten()
        .map(|bindings| Base { geometry, bindings })
    }
}

/// The geometry a commit can follow, and what it binds otherwise.
pub(super) struct Base<'g, 'c> {
    geometry: &'g Arc<NativeInteractionGeometry>,
    bindings: BindingEdit<'c>,
}

/// The geometry of one commit. `shared` is the previous commit's when it is still exact; the
/// `geometry` beside it is then a header without entries that carries this commit's witness.
pub(super) struct CommitGeometry {
    pub(super) geometry: NativeInteractionGeometry,
    pub(super) shared: Option<Arc<NativeInteractionGeometry>>,
}

/// `base` is the previous geometry when the commit left the hit state and stacking of every node
/// that was there alone, so only a move, a node that came or went and a binding can make it
/// differ. `solved_nothing` says nothing moved, came or went.
pub(super) fn commit_geometry(
    candidate: &mut Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: &LayoutResult,
    base: Option<Base<'_, '_>>,
    solved_nothing: bool,
) -> BindingResult<CommitGeometry> {
    let witness = pending.context.geometry_witness(transaction, layout.viewport.rows);
    if let Some(Base { geometry: shared, .. }) =
        base.as_ref().filter(|base| solved_nothing && base.bindings.is_same())
    {
        // The retained hit map and modal scope of the forked engine are still current.
        debug_assert_eq!(stale_part(candidate, pending, transaction, layout, shared), None);
        let geometry = shared.without_entries(witness);
        return Ok(CommitGeometry { geometry, shared: Some(Arc::clone(shared)) });
    }
    let overlays = &pending.context.overlays;
    let backdrops = &pending.context.overlay_backdrops;
    let base = base.filter(|_| overlays.is_empty() && backdrops.is_empty());
    let anchors = scroll_anchors(candidate, layout)?.to_vec();
    if let Some(patched) = base.and_then(|Base { geometry, bindings }| {
        patch_hit_geometry(candidate, geometry, &bindings, layout, &anchors, &witness)
    }) {
        let geometry = patched?;
        debug_assert_eq!(stale_part(candidate, pending, transaction, layout, &geometry), None);
        return Ok(CommitGeometry { geometry, shared: None });
    }
    let fresh = assemble(candidate, pending, transaction, layout, &anchors)?;
    candidate.set_modal_scope(fresh.modal_scope).map_err(|error| {
        BindingError::invalid_input(format!("native modal scope assembly failed: {error}"))
    })?;
    candidate.replace_hit_regions_owned(fresh.hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    Ok(CommitGeometry { geometry: fresh.geometry, shared: None })
}

struct FreshGeometry {
    geometry: NativeInteractionGeometry,
    modal_scope: Option<HostHandle>,
    hit_regions: Vec<HitRegion>,
}

fn scroll_anchors<'a>(
    engine: &'a Engine,
    layout: &LayoutResult,
) -> BindingResult<&'a [LayoutVisibleChildAnchor]> {
    engine.visible_scroll_anchors(layout).ok_or_else(|| {
        BindingError::internal("native layout anchors do not match the committed geometry")
    })
}

fn assemble(
    engine: &Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: &LayoutResult,
    anchors: &[LayoutVisibleChildAnchor],
) -> BindingResult<FreshGeometry> {
    let half_rows = engine.half_rows(layout);
    let geometry = NativeInteractionGeometry::from_layout(
        (layout, half_rows.as_ref()),
        anchors,
        transaction,
        pending.context.session_generation,
        pending.context.scene_revision,
        pending.context.root_epoch,
        (&pending.context.overlay_backdrops, &pending.context.overlays),
    )?;
    let modal_scope = topmost_modal_scope(engine, &geometry)?;
    let geometry = geometry
        .bind_targets(&pending.context.target_bindings, &engine.placement_paint_levels(layout))?
        .with_parts(&layout.placements);
    let hit_regions = native_hit_regions(
        engine,
        &geometry,
        (layout, &pending.context.overlays, half_rows.as_ref()),
        modal_scope.is_some(),
    )?;
    Ok(FreshGeometry { geometry, modal_scope, hit_regions })
}

/// What a full assembly would change in `reused` or in the retained hit map, for debug builds.
fn stale_part(
    engine: &Engine,
    pending: &PendingCommit,
    transaction: u64,
    layout: &LayoutResult,
    reused: &NativeInteractionGeometry,
) -> Option<&'static str> {
    uncounted(|| {
        let anchors = scroll_anchors(engine, layout).ok()?;
        let fresh = assemble(engine, pending, transaction, layout, anchors).ok()?;
        let retained = engine.hit_test_snapshot();
        let regions = fresh.hit_regions.iter().enumerate();
        if reused.geometry_hash != fresh.geometry.geometry_hash {
            Some("geometry hash")
        } else if reused.active_conditions != fresh.geometry.active_conditions {
            Some("active conditions")
        } else if reused.placements != fresh.geometry.placements {
            Some("placements")
        } else if reused.hit_regions != fresh.geometry.hit_regions {
            Some("hit regions")
        } else if engine.active_modal_scope() != fresh.modal_scope {
            Some("modal scope")
        } else if retained.region_count() != fresh.hit_regions.len()
            || regions.into_iter().any(|(index, region)| retained.region(index) != Some(region))
        {
            Some("retained hit regions")
        } else {
            None
        }
    })
}
