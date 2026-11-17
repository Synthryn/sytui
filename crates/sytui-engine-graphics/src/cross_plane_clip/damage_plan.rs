use super::damage::{CrossPlaneDamage, merge_cross_plane_damage};
use super::damage_nodes::validate_damage_rect;
use super::damage_planner::DamageAccumulators;
use super::geometry::union_paint;
use super::{ClipRect, CrossPlaneClipError, PaintRect};

/// The output plane affected by a retained paint change.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CrossPlaneDamageKind {
    /// Native cell or text output.
    Cell,
    /// Raster content or an immutable raster resource.
    Raster,
    /// Pixels outside the source bounds produced by an effect such as a
    /// shadow, clip, transform, or opacity group.
    EffectOutset,
    /// A placement changed while its immutable resource stayed unchanged.
    Placement,
    /// Pixels that must be cleared because old output disappeared.
    Cleanup,
}

/// Damage for the retained cell, raster, effect, placement, and cleanup
/// planes.
///
/// Each category is independently bounded to the old and new regions. The
/// aggregate `all` result is the conservative set a renderer can repaint when
/// it does not need to distinguish the output plane.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneDamagePlan {
    pub(super) all: CrossPlaneDamage,
    pub(super) cell: CrossPlaneDamage,
    pub(super) raster: CrossPlaneDamage,
    pub(super) effect_outset: CrossPlaneDamage,
    pub(super) placement: CrossPlaneDamage,
    pub(super) cleanup: CrossPlaneDamage,
    pub(super) resources_changed: bool,
    pub(super) explicit_viewport: Option<PaintRect>,
}

impl CrossPlaneDamagePlan {
    /// Return an unchanged plan.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            all: CrossPlaneDamage::empty(),
            cell: CrossPlaneDamage::empty(),
            raster: CrossPlaneDamage::empty(),
            effect_outset: CrossPlaneDamage::empty(),
            placement: CrossPlaneDamage::empty(),
            cleanup: CrossPlaneDamage::empty(),
            resources_changed: false,
            explicit_viewport: None,
        }
    }

    /// Construct the categorized damage for one custom raster placement.
    ///
    /// Custom raster admission has two independent pieces of state: an
    /// immutable resource identity and its placement. Keeping both categories
    /// means a replacement can clear the old pixels even when a renderer only
    /// consumes one aggregate damage list.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new region union cannot be represented in
    /// the bounded paint rectangle type.
    pub fn custom_surface(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        resources_changed: bool,
    ) -> Result<Self, CrossPlaneClipError> {
        Self::custom_surface_with_placement(previous, current, previous, current, resources_changed)
    }

    /// Construct custom-surface damage with separate content and placement
    /// rectangles.
    ///
    /// Content damage is categorized as raster work while placement damage is
    /// categorized independently. The aggregate retains the union of both so
    /// one bounded renderer-facing list cannot lose an old placement.
    ///
    /// # Errors
    ///
    /// Returns an error when an old/new region union cannot be represented in
    /// the bounded paint rectangle type.
    pub fn custom_surface_with_placement(
        previous_damage: Option<PaintRect>,
        current_damage: Option<PaintRect>,
        previous_placement: Option<PaintRect>,
        current_placement: Option<PaintRect>,
        resources_changed: bool,
    ) -> Result<Self, CrossPlaneClipError> {
        let mut accumulators = DamageAccumulators::default();
        if resources_changed {
            accumulators.pair(previous_damage, current_damage, CrossPlaneDamageKind::Raster);
        } else {
            accumulators.all.pair(previous_damage, current_damage);
        }
        accumulators.pair(previous_placement, current_placement, CrossPlaneDamageKind::Placement);
        if previous_placement.is_some() {
            accumulators.pair(previous_placement, None, CrossPlaneDamageKind::Cleanup);
        }
        accumulators.finish(resources_changed)
    }

    /// Merge categorized damage without discarding an earlier plan.
    ///
    /// Category regions are unioned independently while the aggregate keeps a
    /// conservative old/new result. This is used when a custom surface is
    /// admitted into a frame that already carries scene damage.
    ///
    /// # Errors
    ///
    /// Returns an error when one of the category unions overflows.
    pub fn merge(self, other: Self) -> Result<Self, CrossPlaneClipError> {
        let explicit_viewport = match (self.explicit_viewport, other.explicit_viewport) {
            (Some(left), Some(right)) => Some(union_paint(left, right)?),
            (Some(viewport), None) | (None, Some(viewport)) => Some(viewport),
            (None, None) => None,
        };
        Ok(Self {
            all: merge_cross_plane_damage(self.all, other.all)?,
            cell: merge_cross_plane_damage(self.cell, other.cell)?,
            raster: merge_cross_plane_damage(self.raster, other.raster)?,
            effect_outset: merge_cross_plane_damage(self.effect_outset, other.effect_outset)?,
            placement: merge_cross_plane_damage(self.placement, other.placement)?,
            cleanup: merge_cross_plane_damage(self.cleanup, other.cleanup)?,
            resources_changed: self.resources_changed || other.resources_changed,
            explicit_viewport,
        })
    }

    /// Construct an explicit full-viewport invalidation.
    ///
    /// A viewport repaint is never inferred by [`crate::CrossPlaneDamagePlanner`].
    /// Callers use this constructor only when a protocol, renderer, or
    /// terminal rule explicitly invalidates the current viewport.
    ///
    /// # Errors
    ///
    /// Returns an error when `viewport` is empty or outside the paint domain.
    pub fn full_viewport(viewport: PaintRect) -> Result<Self, CrossPlaneClipError> {
        validate_damage_rect(viewport)?;
        let damage = CrossPlaneDamage::new_with_changed(None, Some(viewport), Some(viewport), true);
        Ok(Self {
            all: damage,
            cell: damage,
            raster: damage,
            effect_outset: damage,
            placement: damage,
            cleanup: damage,
            resources_changed: false,
            explicit_viewport: Some(viewport),
        })
    }

    /// Return the aggregate damage across every output plane.
    #[must_use]
    pub const fn all(self) -> CrossPlaneDamage {
        self.all
    }

    /// Return the aggregate damage across every output plane.
    #[must_use]
    pub const fn damage(self) -> CrossPlaneDamage {
        self.all()
    }

    /// Return native cell/text damage.
    #[must_use]
    pub const fn cell(self) -> CrossPlaneDamage {
        self.cell
    }

    /// Return raster content damage.
    #[must_use]
    pub const fn raster(self) -> CrossPlaneDamage {
        self.raster
    }

    /// Return effect-outset damage.
    #[must_use]
    pub const fn effect_outset(self) -> CrossPlaneDamage {
        self.effect_outset
    }

    /// Return effect-outset damage using the shorter effect spelling.
    #[must_use]
    pub const fn effect(self) -> CrossPlaneDamage {
        self.effect_outset()
    }

    /// Return placement damage.
    #[must_use]
    pub const fn placement(self) -> CrossPlaneDamage {
        self.placement
    }

    /// Return cleanup damage for stale old pixels.
    #[must_use]
    pub const fn cleanup(self) -> CrossPlaneDamage {
        self.cleanup
    }

    /// Return a category by its stable kind.
    #[must_use]
    pub const fn category(self, kind: CrossPlaneDamageKind) -> CrossPlaneDamage {
        match kind {
            CrossPlaneDamageKind::Cell => self.cell,
            CrossPlaneDamageKind::Raster => self.raster,
            CrossPlaneDamageKind::EffectOutset => self.effect_outset,
            CrossPlaneDamageKind::Placement => self.placement,
            CrossPlaneDamageKind::Cleanup => self.cleanup,
        }
    }

    /// Return bounded aggregate repaint regions in deterministic order.
    #[must_use]
    pub fn regions(&self) -> &[PaintRect] {
        self.all.regions()
    }

    /// Return bounded aggregate regions as terminal-neutral values.
    pub fn wire_regions(&self) -> impl Iterator<Item = ClipRect> + '_ {
        self.all.wire_regions()
    }

    /// Return whether this plan requests an explicit viewport invalidation.
    #[must_use]
    pub const fn is_full_viewport(self) -> bool {
        self.explicit_viewport.is_some()
    }

    /// Return the explicitly invalidated viewport, if any.
    #[must_use]
    pub const fn viewport(self) -> Option<PaintRect> {
        self.explicit_viewport
    }

    /// Return whether any output plane changed.
    #[must_use]
    pub const fn is_noop(self) -> bool {
        self.all.is_noop()
    }

    /// Return whether no repaint or cleanup region is required.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.all.is_empty()
    }

    /// Return whether an immutable resource identity or generation changed.
    #[must_use]
    pub const fn resources_changed(self) -> bool {
        self.resources_changed
    }

    /// Return whether the change can reuse the immutable raster resource.
    #[must_use]
    pub const fn immutable_bitmap_unchanged(self) -> bool {
        !self.resources_changed
    }

    /// Return whether raster resource contents must be regenerated.
    #[must_use]
    pub const fn bitmap_dirty(self) -> bool {
        self.resources_changed || !self.raster.is_noop()
    }
}

impl Default for CrossPlaneDamagePlan {
    fn default() -> Self {
        Self::empty()
    }
}
