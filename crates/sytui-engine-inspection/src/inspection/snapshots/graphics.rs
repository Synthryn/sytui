//! Bounded projection of graphics frame plans: surfaces, placements and damage counts.

use super::helpers::union_region_bounds;
use super::{CrossPlaneDamage, MAX_STYLE_INSPECTION_REGIONS, PaintRect};

/// One bounded damage category projection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DamageInspection {
    pub(in crate::inspection) changed: bool,
    pub(in crate::inspection) noop: bool,
    pub(in crate::inspection) clears_stale_pixels: bool,
    pub(in crate::inspection) previous: Option<PaintRect>,
    pub(in crate::inspection) current: Option<PaintRect>,
    pub(in crate::inspection) bounds: Option<PaintRect>,
    pub(in crate::inspection) regions: Vec<PaintRect>,
}

impl DamageInspection {
    pub(in crate::inspection) fn from_damage(damage: CrossPlaneDamage) -> Self {
        Self {
            changed: !damage.is_noop(),
            noop: damage.is_noop(),
            clears_stale_pixels: damage.clears_stale_pixels(),
            previous: damage.previous(),
            current: damage.current(),
            bounds: damage.bounds(),
            regions: damage.regions().iter().copied().take(MAX_STYLE_INSPECTION_REGIONS).collect(),
        }
    }

    pub(in crate::inspection) fn from_regions(regions: &[PaintRect]) -> Self {
        Self {
            changed: !regions.is_empty(),
            noop: regions.is_empty(),
            clears_stale_pixels: false,
            previous: None,
            current: None,
            bounds: union_region_bounds(regions),
            regions: regions.iter().copied().take(MAX_STYLE_INSPECTION_REGIONS).collect(),
        }
    }

    /// Return whether this category changed.
    #[must_use]
    pub const fn changed(&self) -> bool {
        self.changed
    }

    /// Return whether this category is a no-op.
    #[must_use]
    pub const fn is_noop(&self) -> bool {
        self.noop
    }

    /// Return whether stale old pixels must be cleared.
    #[must_use]
    pub const fn clears_stale_pixels(&self) -> bool {
        self.clears_stale_pixels
    }

    /// Return previous visible bounds.
    #[must_use]
    pub const fn previous(&self) -> Option<PaintRect> {
        self.previous
    }

    /// Return current visible bounds.
    #[must_use]
    pub const fn current(&self) -> Option<PaintRect> {
        self.current
    }

    /// Return the conservative repaint bounds.
    #[must_use]
    pub const fn bounds(&self) -> Option<PaintRect> {
        self.bounds
    }

    /// Return bounded old/new regions.
    #[must_use]
    pub fn regions(&self) -> &[PaintRect] {
        &self.regions
    }
}

/// Graphics-frame damage, promotion, and resource-count projection.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The snapshot mirrors independent immutable damage predicates."
)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsInspectionSnapshot {
    pub(in crate::inspection) revision: u64,
    pub(in crate::inspection) geometry_bound: bool,
    pub(in crate::inspection) cell: DamageInspection,
    pub(in crate::inspection) raster: DamageInspection,
    pub(in crate::inspection) effect_outset: DamageInspection,
    pub(in crate::inspection) placement: DamageInspection,
    pub(in crate::inspection) cleanup: DamageInspection,
    pub(in crate::inspection) all: DamageInspection,
    pub(in crate::inspection) resources_changed: bool,
    pub(in crate::inspection) full_viewport: bool,
    pub(in crate::inspection) viewport: Option<PaintRect>,
    pub(in crate::inspection) resource_count: usize,
    pub(in crate::inspection) surface_count: usize,
    pub(in crate::inspection) placement_count: usize,
    pub(in crate::inspection) damage_region_count: usize,
    pub(in crate::inspection) promotion_count: usize,
    pub(in crate::inspection) promotion_fallback_count: usize,
    pub(in crate::inspection) truncated: bool,
}

impl GraphicsInspectionSnapshot {
    /// Return the engine revision that produced this graphics plan.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return whether the plan has a geometry witness.
    #[must_use]
    pub const fn geometry_bound(&self) -> bool {
        self.geometry_bound
    }

    /// Return aggregate damage.
    #[must_use]
    pub const fn all(&self) -> &DamageInspection {
        &self.all
    }

    /// Return cell damage.
    #[must_use]
    pub const fn cell(&self) -> &DamageInspection {
        &self.cell
    }

    /// Return raster damage.
    #[must_use]
    pub const fn raster(&self) -> &DamageInspection {
        &self.raster
    }

    /// Return effect-outset damage.
    #[must_use]
    pub const fn effect_outset(&self) -> &DamageInspection {
        &self.effect_outset
    }

    /// Return placement damage.
    #[must_use]
    pub const fn placement(&self) -> &DamageInspection {
        &self.placement
    }

    /// Return cleanup damage.
    #[must_use]
    pub const fn cleanup(&self) -> &DamageInspection {
        &self.cleanup
    }

    /// Return whether immutable resource contents changed.
    #[must_use]
    pub const fn resources_changed(&self) -> bool {
        self.resources_changed
    }

    /// Return whether an explicit full viewport invalidation was requested.
    #[must_use]
    pub const fn is_full_viewport(&self) -> bool {
        self.full_viewport
    }

    /// Return the explicit invalidated viewport, when present.
    #[must_use]
    pub const fn viewport(&self) -> Option<PaintRect> {
        self.viewport
    }

    /// Return retained raster resource count; payload bytes are omitted.
    #[must_use]
    pub const fn resource_count(&self) -> usize {
        self.resource_count
    }

    /// Return retained surface count.
    #[must_use]
    pub const fn surface_count(&self) -> usize {
        self.surface_count
    }

    /// Return the number of placements in the plan.
    #[must_use]
    pub const fn placement_count(&self) -> usize {
        self.placement_count
    }

    /// Return aggregate damage-region count.
    #[must_use]
    pub const fn damage_region_count(&self) -> usize {
        self.damage_region_count
    }

    /// Return selected promotion-context count.
    #[must_use]
    pub const fn promotion_count(&self) -> usize {
        self.promotion_count
    }

    /// Return blocked promotion-candidate count.
    #[must_use]
    pub const fn promotion_fallback_count(&self) -> usize {
        self.promotion_fallback_count
    }

    /// Return whether any damage or collection was bounded.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}
