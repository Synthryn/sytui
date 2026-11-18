//! Bounded planner that compares old and new paint snapshots into a damage plan.

use super::damage_nodes::{
    add_added_damage, add_removed_damage, collect_damage_nodes, compare_damage_nodes,
    raster_resource_set, same_reorder_identity, same_visual_appearance, union_damage_rects,
    validate_damage_rect,
};
use super::geometry::damage_from_visible;
use super::{
    CrossPlaneClipError, CrossPlaneDamage, CrossPlaneDamageKind, CrossPlaneDamagePlan, PaintIR,
    PaintNode, PaintRect, PaintTransform,
};

/// Bounded planner for old/new `PaintIR` snapshots.
///
/// The planner compares canonical preorder nodes, preserving immutable
/// resources when only placement geometry moved. No full-viewport fallback is
/// inferred; use [`CrossPlaneDamagePlan::full_viewport`] for an explicit
/// invalidation rule.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CrossPlaneDamagePlanner {
    viewport: Option<PaintRect>,
    explicit_viewport: bool,
}

impl CrossPlaneDamagePlanner {
    /// Construct a planner without an implicit viewport invalidation.
    #[must_use]
    pub const fn new() -> Self {
        Self { viewport: None, explicit_viewport: false }
    }

    /// Bind the planner to a viewport for explicit invalidation.
    ///
    /// The viewport is metadata until [`Self::invalidate_viewport`] is used;
    /// ordinary scene changes remain localized.
    ///
    /// # Errors
    ///
    /// Returns an error when `viewport` is empty or outside the paint domain.
    pub fn with_viewport(mut self, viewport: PaintRect) -> Result<Self, CrossPlaneClipError> {
        validate_damage_rect(viewport)?;
        self.viewport = Some(viewport);
        Ok(self)
    }

    /// Request a full viewport result on the next [`Self::plan`] call.
    ///
    /// # Errors
    ///
    /// Returns an error when no valid viewport was supplied.
    pub fn invalidate_viewport(mut self) -> Result<Self, CrossPlaneClipError> {
        if self.viewport.is_none() {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane full invalidation requires a viewport",
            ));
        }
        self.explicit_viewport = true;
        Ok(self)
    }

    /// Compute bounded damage from old and new paint snapshots.
    ///
    /// `None` represents a missing scene and therefore clears the old scene
    /// without forcing a viewport repaint.
    ///
    /// # Errors
    ///
    /// Returns an error when either snapshot violates its paint invariants or
    /// an effect/outset union cannot be represented safely.
    pub fn plan(
        self,
        previous: Option<&PaintIR>,
        current: Option<&PaintIR>,
    ) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
        if self.explicit_viewport {
            return CrossPlaneDamagePlan::full_viewport(self.viewport.ok_or_else(|| {
                CrossPlaneClipError::invalid("cross-plane full invalidation requires a viewport")
            })?);
        }
        let previous = collect_damage_nodes(previous)?;
        let current = collect_damage_nodes(current)?;
        let resources_changed = raster_resource_set(&previous) != raster_resource_set(&current);
        let mut accumulators = DamageAccumulators::default();

        // Source order is a traversal detail, not resource identity. Match
        // unchanged visual nodes before falling back to traversal order so
        // sibling reordering changes placement damage without regenerating
        // bitmaps.
        let mut matched_new = vec![false; current.len()];
        for old in &previous {
            let direct = current
                .iter()
                .enumerate()
                .find(|(index, new)| !matched_new[*index] && new.source_order == old.source_order);
            let direct_visual =
                direct.filter(|(_, new)| same_visual_appearance(old.node, new.node));
            let visual = current.iter().enumerate().find(|(index, new)| {
                !matched_new[*index] && same_reorder_identity(old.node, new.node)
            });
            let Some((index, new)) = direct_visual.or(visual).or(direct) else {
                add_removed_damage(old, &mut accumulators);
                continue;
            };
            matched_new[index] = true;
            compare_damage_nodes(old, new, &mut accumulators);
        }
        for (index, new) in current.iter().enumerate() {
            if !matched_new[index] {
                add_added_damage(new, &mut accumulators);
            }
        }

        accumulators.finish(resources_changed)
    }

    /// Compute damage using the default localized policy.
    ///
    /// # Errors
    ///
    /// Returns an error when either snapshot is malformed or geometry
    /// arithmetic overflows.
    pub fn between(
        previous: Option<&PaintIR>,
        current: Option<&PaintIR>,
    ) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
        Self::new().plan(previous, current)
    }
}

/// Compute localized cross-plane damage between old and new `PaintIR`.
///
/// # Errors
///
/// Returns an error when either snapshot is malformed or damage arithmetic
/// overflows.
pub fn plan_cross_plane_damage(
    previous: Option<&PaintIR>,
    current: Option<&PaintIR>,
) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
    CrossPlaneDamagePlanner::between(previous, current)
}

#[derive(Clone, Copy)]
pub(super) struct DamageNode<'a> {
    pub(super) source_order: usize,
    pub(super) node: &'a PaintNode,
    pub(super) bounds: Option<PaintRect>,
    pub(super) effect_bounds: Option<PaintRect>,
    pub(super) damage_bounds: Option<PaintRect>,
    pub(super) resource: Option<crate::PaintResourceRef>,
    pub(super) cell: bool,
    pub(super) raster: bool,
    pub(super) effect: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct CustomDamageContext {
    pub(super) transform: PaintTransform,
    pub(super) clip: Option<PaintRect>,
    pub(super) empty: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct CustomDamageSnapshot {
    pub(super) bounds: Option<PaintRect>,
    pub(super) effect_bounds: Option<PaintRect>,
    pub(super) damage_bounds: Option<PaintRect>,
}

#[derive(Default)]
pub(super) struct DamageAccumulators {
    pub(super) all: DamageAccumulator,
    pub(super) cell: DamageAccumulator,
    pub(super) raster: DamageAccumulator,
    pub(super) effect_outset: DamageAccumulator,
    pub(super) placement: DamageAccumulator,
    pub(super) cleanup: DamageAccumulator,
}

impl DamageAccumulators {
    pub(super) fn finish(
        self,
        resources_changed: bool,
    ) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
        let all = self.all.finish()?;
        Ok(CrossPlaneDamagePlan {
            all,
            cell: self.cell.finish()?,
            raster: self.raster.finish()?,
            effect_outset: self.effect_outset.finish()?,
            placement: self.placement.finish()?,
            cleanup: self.cleanup.finish()?,
            resources_changed,
            explicit_viewport: None,
        })
    }

    pub(super) fn pair(
        &mut self,
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        kind: CrossPlaneDamageKind,
    ) {
        self.all.pair(previous, current);
        match kind {
            CrossPlaneDamageKind::Cell => self.cell.pair(previous, current),
            CrossPlaneDamageKind::Raster => self.raster.pair(previous, current),
            CrossPlaneDamageKind::EffectOutset => self.effect_outset.pair(previous, current),
            CrossPlaneDamageKind::Placement => self.placement.pair(previous, current),
            CrossPlaneDamageKind::Cleanup => self.cleanup.pair(previous, current),
        }
    }
}

#[derive(Default)]
pub(super) struct DamageAccumulator {
    previous: Vec<PaintRect>,
    current: Vec<PaintRect>,
    changed: bool,
}

impl DamageAccumulator {
    pub(super) fn pair(&mut self, previous: Option<PaintRect>, current: Option<PaintRect>) {
        if previous.is_none() && current.is_none() {
            return;
        }
        self.changed = true;
        if let Some(previous) = previous {
            self.previous.push(previous);
        }
        if let Some(current) = current {
            self.current.push(current);
        }
    }

    fn finish(self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        let previous = union_damage_rects(&self.previous)?;
        let current = union_damage_rects(&self.current)?;
        let bounds = damage_from_visible(previous, current)?
            .or_else(|| if self.changed { previous.or(current) } else { None });
        Ok(CrossPlaneDamage::new_with_changed(previous, current, bounds, self.changed))
    }
}
