//! The hit regions the engine retains, moved to match a geometry that follows the previous one.

use sytui_engine::{HitTestIndex, LayoutResult, LayoutVisibleChildAnchor};

use super::super::{
    BindingError, BindingResult, Engine, HitRegion, NativeGeometryHitRegion,
    NativeInteractionGeometry,
};
use super::validation::{
    ExactAreas, HitNodeFacts, hit_slop_areas, hit_slop_node, hit_slop_pixels, native_hit_region,
    native_interaction_rect, native_parts,
};
use crate::types::BindingEdit;

/// The geometry of `layout` patched from `base`, the presented geometry, with the engine's
/// retained hit regions moved to match; `None` when the layout is not a patch of `base` or the
/// retained regions do not pair with its regions, leaving the engine untouched.
pub(in crate::session) fn patch_hit_geometry(
    engine: &mut Engine,
    base: &NativeInteractionGeometry,
    bindings: &BindingEdit<'_>,
    layout: &LayoutResult,
    scroll_anchors: &[LayoutVisibleChildAnchor],
    witness: &crate::NativeGeometryWitness,
) -> Option<BindingResult<NativeInteractionGeometry>> {
    let retained = engine.hit_test_snapshot();
    let half_rows = engine.half_rows(layout);
    let drawn = (layout, half_rows.as_ref());
    let moved = (bindings.is_same() && retained.region_count() == base.hit_regions.len())
        .then(|| base.patched(drawn, scroll_anchors, witness.clone()))
        .flatten();
    let patch = match moved {
        Some(patch) => patch,
        None => base.following(
            drawn,
            scroll_anchors,
            witness.clone(),
            bindings,
            &engine.placement_paint_levels(layout),
            |node| engine.placement_index(node),
        )?,
    };
    // No overlay is shown over a patched geometry.
    let areas = ExactAreas::of(layout, &[], half_rows.as_ref());
    let edited = match &patch.origins {
        Some(origins) => {
            let targets = patch.moved_regions.iter().filter(|at| origins[**at].is_none());
            let targets =
                targets.map(|at| patch.geometry.hit_regions[*at].target.native_node.get());
            let mut facts = HitNodeFacts::around(engine, targets);
            EditedRegions::following(&retained, base, &patch.geometry, origins, &mut facts)?
        }
        None => Ok(EditedRegions::of(&retained)),
    };
    let (mut edited, mut slops) = match edited {
        Ok(regions) => regions,
        Err(error) => return Some(Err(error)),
    };
    edited.updates.reserve_exact(patch.moved_regions.partition_point(|at| *at < edited.kept));
    for index in &patch.moved_regions {
        let mut region = edited.get(*index)?.clone();
        follow(&mut region, patch.geometry.hit_regions.get(*index)?);
        region.exact = areas.as_ref().and_then(|areas| areas.of_region(&region));
        edited.set(*index, region);
    }
    // A box can move by less than a cell where its cells stay the same, and has no area of its own
    // once it is drawn on its cells again.
    if areas.is_some() || retained.has_exact() {
        for index in 0..edited.len() {
            let held = edited.get(index)?;
            let exact = areas.as_ref().and_then(|areas| areas.of_region(held));
            if exact != held.exact {
                let region = HitRegion { exact, ..held.clone() };
                edited.set(index, region);
            }
        }
    }
    if !patch.moved_regions.is_empty()
        && let Err(error) = edited.regrow_hit_slop(engine, &mut slops)
    {
        return Some(Err(error));
    }
    let EditedRegions { kept, updates, tail, .. } = edited;
    let tail = patch.origins.is_some().then_some((kept, tail));
    drop(retained);
    Some(engine.edit_hit_regions(updates, tail).map(|()| patch.geometry).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry patch failed: {error}"))
    }))
}

/// Takes over what the geometry says of a region whose target and owner stay.
fn follow(region: &mut HitRegion, moved: &NativeGeometryHitRegion) {
    region.rect = native_interaction_rect(&moved.rect);
    region.clip_rect = moved.clip_rect.as_ref().map(native_interaction_rect);
    region.owner_span = moved.owner_span.as_ref().map(native_interaction_rect);
    region.parts = moved.parts.as_deref().map(native_parts);
    region.visible = moved.visible;
    region.paint_order = u64::from(moved.paint_order);
}

/// The pixels the nodes of new regions ask for, by the position of the region.
type NewSlops = Vec<(usize, u32)>;

/// The retained regions with a few of them changed.
struct EditedRegions<'a> {
    retained: &'a HitTestIndex,
    /// The regions before this position stand where they did.
    kept: usize,
    /// The changed ones among those, and where each stands in `updates`.
    updates: Vec<(usize, HitRegion)>,
    updated: Vec<Option<usize>>,
    /// All from there on.
    tail: Vec<HitRegion>,
}

impl<'a> EditedRegions<'a> {
    fn of(retained: &'a HitTestIndex) -> (Self, NewSlops) {
        let kept = retained.region_count();
        (Self::keeping(retained, kept, Vec::new()), Vec::new())
    }

    fn keeping(retained: &'a HitTestIndex, kept: usize, tail: Vec<HitRegion>) -> Self {
        Self { retained, kept, updates: Vec::new(), updated: vec![None; kept], tail }
    }

    /// The regions of `geometry`, each that stood in `base` as it is retained. `None` when one of
    /// those is not: the engine drops the regions of a node with the node, and no others.
    fn following(
        retained: &'a HitTestIndex,
        base: &NativeInteractionGeometry,
        geometry: &NativeInteractionGeometry,
        origins: &[Option<usize>],
        facts: &mut HitNodeFacts,
    ) -> Option<BindingResult<(Self, NewSlops)>> {
        let mut next = 0;
        let positions = base
            .hit_regions
            .iter()
            .map(|region| {
                let held = retained.region(next)?;
                let is_held = held.target.node().get() == region.target.native_node.get();
                next += usize::from(is_held);
                is_held.then(|| next - 1)
            })
            .collect::<Vec<_>>();
        if next != retained.region_count() {
            return None;
        }
        let position = |index: usize| origins[index].and_then(|origin| positions[origin]);
        let kept = (0..origins.len())
            .position(|index| position(index) != Some(index))
            .unwrap_or(origins.len());
        let mut slops = Vec::new();
        let mut tail = Vec::with_capacity(origins.len() - kept);
        for index in kept..origins.len() {
            if origins[index].is_some() {
                tail.push(retained.region(position(index)?)?.clone());
                continue;
            }
            match native_hit_region(facts, &geometry.hit_regions[index], false) {
                Ok((region, pixels)) => {
                    slops.extend(pixels.map(|pixels| (index, pixels)));
                    tail.push(region);
                }
                Err(error) => return Some(Err(error)),
            }
        }
        Some(Ok((Self::keeping(retained, kept, tail), slops)))
    }

    const fn len(&self) -> usize {
        self.kept + self.tail.len()
    }

    fn get(&self, index: usize) -> Option<&HitRegion> {
        match index.checked_sub(self.kept) {
            Some(index) => self.tail.get(index),
            None => match self.updated[index] {
                Some(at) => self.updates.get(at).map(|(_, region)| region),
                None => self.retained.region(index),
            },
        }
    }

    fn set(&mut self, index: usize, region: HitRegion) {
        if let Some(index) = index.checked_sub(self.kept) {
            self.tail[index] = region;
        } else if let Some(at) = self.updated[index] {
            self.updates[at].1 = region;
        } else {
            self.updated[index] = Some(self.updates.len());
            self.updates.push((index, region));
        }
    }

    /// Grows the regions again that have a hit slop, `slops` among them: such an area follows its
    /// parent's bounds, so a move of one region can change that of another.
    fn regrow_hit_slop(&mut self, engine: &Engine, slops: &mut NewSlops) -> BindingResult<()> {
        for index in 0..self.len() {
            if let Some(region) = self.get(index).filter(|region| region.slop.is_some())
                && let Some(pixels) = hit_slop_pixels(&hit_slop_node(engine, region)?)
            {
                slops.push((index, pixels));
            }
        }
        for (index, area) in hit_slop_areas(engine, slops, self.len(), |index| self.get(index))? {
            let slop = Some(area);
            if let Some(held) = self.get(index).filter(|held| held.slop != slop) {
                let region = HitRegion { slop, ..held.clone() };
                self.set(index, region);
            }
        }
        Ok(())
    }
}
