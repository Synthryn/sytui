//! The interaction geometry and hit regions of a commit: shared with the commit before it where
//! nothing moved, and else put together from the solved layout.

use std::sync::Arc;

use sytui_engine::{DrawnHit, uncounted};

use super::super::{
    AuthoritySnapshot, BindingError, BindingResult, CommitContext, Engine, HitRegion, HostHandle,
    LayoutResult, NativeInputDispatcher, PendingCommit,
};
use super::validation::{native_geometry_handle, shown_hit_regions};
use crate::types::{KeptGeometry, Names};

/// What the receipt of the commit before this candidate already derived.
#[derive(Clone, Copy)]
pub(in crate::session) struct PreviousReceipt<'a> {
    /// Observables of the engine the candidate was cloned from.
    pub(in crate::session) authority: Option<&'a AuthoritySnapshot>,
    /// The presented input dispatcher, when it belongs to that same engine.
    pub(in crate::session) dispatcher: Option<&'a NativeInputDispatcher>,
    /// The geometry the presented engine's last commit delivered and the context it was built
    /// under; `None` when the base engine is not the presented one.
    pub(in crate::session) geometry: Option<(&'a CommitContext, &'a Arc<KeptGeometry>)>,
}

impl<'a> PreviousReceipt<'a> {
    /// The previous geometry, when its boxes go by the names the candidate gives them as long as
    /// both place the same nodes, and no rounded hit mask was put on it after the commit.
    pub(super) fn comparable_geometry(
        &self,
        context: &CommitContext,
    ) -> Option<&'a Arc<KeptGeometry>> {
        let (previous, geometry) = self.geometry?;
        (previous.session_generation == context.session_generation
            && previous.overlay_backdrops == context.overlay_backdrops
            && previous.target_bindings.are_those_of(&context.target_bindings)
            && !geometry.has_masks())
        .then_some(geometry)
    }
}

/// The layout with its boxes where `translate` has them, and where a pointer finds those that a
/// transform moves.
type Shown<'a> = (&'a LayoutResult, &'a [DrawnHit]);

/// `base` is the previous geometry when the commit left the hit state and stacking of every node
/// that was there alone, so that it still names the boxes when they are of the same nodes. The
/// geometry is that very one when nothing moved either.
pub(super) fn commit_geometry(
    candidate: &mut Engine,
    pending: &PendingCommit,
    shown: Shown<'_>,
    base: Option<&Arc<KeptGeometry>>,
) -> BindingResult<Arc<KeptGeometry>> {
    let (layout, hits) = shown;
    let followed = base.and_then(|base| Some((base, base.names_for(&layout.placements)?)));
    let Some((base, names)) = followed else {
        let fresh = assemble(candidate, pending, shown)?;
        candidate.set_modal_scope(fresh.modal_scope).map_err(|error| {
            BindingError::invalid_input(format!("native modal scope assembly failed: {error}"))
        })?;
        candidate
            .replace_hit_regions_owned(fresh.hit_regions)
            .map_err(|error| hit_regions_refused(&error))?;
        return Ok(Arc::new(fresh.geometry));
    };
    let half_rows = candidate.half_rows(layout);
    let generation = pending.context.session_generation;
    let moved = KeptGeometry::of(layout, half_rows.as_ref(), names, generation).with_hits(hits);
    // The hit map and modal scope the engine retained are still those of the base.
    let geometry = if moved.is_the_same_as(base) {
        Arc::clone(base)
    } else {
        let regions = shown_hit_regions(candidate, &moved, layout, half_rows.as_ref())?;
        drop(half_rows);
        candidate.move_hit_regions(regions).map_err(|error| hit_regions_refused(&error))?;
        Arc::new(moved)
    };
    debug_assert_eq!(stale_part(candidate, pending, shown, &geometry), None);
    Ok(geometry)
}

fn hit_regions_refused(error: &sytui_engine::EngineError) -> BindingError {
    BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
}

struct FreshGeometry {
    geometry: KeptGeometry,
    modal_scope: Option<HostHandle>,
    hit_regions: Vec<HitRegion>,
}

fn assemble(
    engine: &Engine,
    pending: &PendingCommit,
    (layout, hits): Shown<'_>,
) -> BindingResult<FreshGeometry> {
    let context = &pending.context;
    let half_rows = engine.half_rows(layout);
    let names = Names::of(
        &layout.placements,
        &context.target_bindings,
        &context.overlay_backdrops,
        &engine.placement_paint_levels(layout),
    )?;
    let geometry =
        KeptGeometry::of(layout, half_rows.as_ref(), Arc::new(names), context.session_generation)
            .with_hits(hits);
    let modal_scope = geometry
        .top_scope()
        .map(|scope| native_geometry_handle(&scope, "native modal scope"))
        .transpose()?;
    let hit_regions = shown_hit_regions(engine, &geometry, layout, half_rows.as_ref())?;
    Ok(FreshGeometry { geometry, modal_scope, hit_regions })
}

/// What a full assembly would change in `reused` or in the retained hit map, for debug builds.
fn stale_part(
    engine: &Engine,
    pending: &PendingCommit,
    shown: Shown<'_>,
    reused: &KeptGeometry,
) -> Option<&'static str> {
    uncounted(|| {
        let fresh = assemble(engine, pending, shown).ok()?;
        let retained = engine.hit_test_snapshot();
        let mut fresh_index = retained.clone();
        fresh_index.replace_owned(fresh.hit_regions).ok()?;
        if let Some(part) = reused.stale_part(&fresh.geometry) {
            Some(part)
        } else if engine.active_modal_scope() != fresh.modal_scope {
            Some("modal scope")
        } else if !engine.has_cell_fallbacks()
            && (retained.region_count() != fresh_index.region_count()
                || (0..retained.region_count())
                    .any(|index| retained.region(index) != fresh_index.region(index)))
        {
            Some("retained hit regions")
        } else {
            None
        }
    })
}
