use super::geometry::{damage_from_visible, union_paint};
use super::{
    ClipRect, CrossPlaneClipError, CrossPlaneClipResult, CrossPlaneLogicalVisibility,
    MAX_CROSS_PLANE_DAMAGE_REGIONS, PaintRect,
};

/// Damage resulting from replacing one resolved visible rectangle with another.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneDamage {
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
    bounds: Option<PaintRect>,
    regions: [PaintRect; MAX_CROSS_PLANE_DAMAGE_REGIONS],
    region_count: u8,
    changed: bool,
}

impl CrossPlaneDamage {
    /// Return an unchanged damage result.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            previous: None,
            current: None,
            bounds: None,
            regions: [PaintRect::new(0, 0, 0, 0); MAX_CROSS_PLANE_DAMAGE_REGIONS],
            region_count: 0,
            changed: false,
        }
    }

    /// Compute damage between two resolved visibility results.
    ///
    /// # Errors
    ///
    /// Returns an error when the union cannot be represented safely.
    pub fn between(
        previous: CrossPlaneClipResult,
        current: CrossPlaneClipResult,
    ) -> Result<Self, CrossPlaneClipError> {
        let bounds = damage_from_visible(previous.visible, current.visible)?.or_else(|| {
            if previous.shape_generation == current.shape_generation {
                None
            } else {
                previous.visible.or(current.visible)
            }
        });
        Ok(Self::new_with_changed(
            previous.visible,
            current.visible,
            bounds,
            previous.visible != current.visible
                || previous.shape_generation != current.shape_generation,
        ))
    }

    /// Compute damage between two typed logical visibility results.
    ///
    /// # Errors
    ///
    /// Returns an error when the logical region union cannot be represented in
    /// the renderer-neutral rectangle type.
    pub fn between_logical(
        previous: CrossPlaneLogicalVisibility,
        current: CrossPlaneLogicalVisibility,
    ) -> Result<Self, CrossPlaneClipError> {
        let shape_changed = previous.shape_generation != current.shape_generation;
        let previous =
            previous.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let current =
            current.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let changed = previous != current || shape_changed;
        let bounds = damage_from_visible(previous, current)?
            .or_else(|| if shape_changed { previous.or(current) } else { None });
        Ok(Self::new_with_changed(previous, current, bounds, changed))
    }

    pub(super) fn new(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
    ) -> Self {
        Self::new_with_changed(previous, current, bounds, previous != current)
    }

    pub(super) fn new_with_changed(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
        changed: bool,
    ) -> Self {
        let mut regions = [PaintRect::default(); MAX_CROSS_PLANE_DAMAGE_REGIONS];
        let mut region_count = 0_u8;
        if changed {
            if let Some(previous) = previous {
                regions[usize::from(region_count)] = previous;
                region_count = region_count.saturating_add(1);
            }
            if let Some(current) = current {
                regions[usize::from(region_count)] = current;
                region_count = region_count.saturating_add(1);
            }
        }
        Self { previous, current, bounds, regions, region_count, changed }
    }

    /// Return the previous visible bounds.
    #[must_use]
    pub const fn previous(self) -> Option<PaintRect> {
        self.previous
    }

    /// Return the current visible bounds.
    #[must_use]
    pub const fn current(self) -> Option<PaintRect> {
        self.current
    }

    /// Return the union that must be repainted or cleared.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        self.bounds
    }

    /// Return the bounded old/new repaint regions in deterministic order.
    #[must_use]
    pub fn regions(&self) -> &[PaintRect] {
        &self.regions[..usize::from(self.region_count)]
    }

    /// Return the bounded old/new regions as terminal-neutral wire values.
    pub fn wire_regions(&self) -> impl Iterator<Item = ClipRect> + '_ {
        self.regions()
            .iter()
            .copied()
            .map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return the number of bounded old/new repaint regions.
    #[must_use]
    pub const fn region_count(self) -> usize {
        self.region_count as usize
    }

    /// Return whether the replacement produces no damage.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.bounds.is_none()
    }

    /// Return whether the replacement is a no-op.
    #[must_use]
    pub const fn is_noop(self) -> bool {
        !self.changed
    }

    /// Return whether old pixels must be cleared because visibility shrank or
    /// moved away.
    #[must_use]
    pub fn clears_stale_pixels(self) -> bool {
        self.previous.is_some() && self.changed
    }
}

pub(super) fn merge_cross_plane_damage(
    left: CrossPlaneDamage,
    right: CrossPlaneDamage,
) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
    let previous = union_optional_damage(left.previous, right.previous)?;
    let current = union_optional_damage(left.current, right.current)?;
    let changed = left.changed || right.changed;
    let bounds = damage_from_visible(previous, current)?
        .or_else(|| if changed { previous.or(current) } else { None });
    Ok(CrossPlaneDamage::new_with_changed(previous, current, bounds, changed))
}

pub(super) fn union_optional_damage(
    left: Option<PaintRect>,
    right: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    match (left, right) {
        (Some(left), Some(right)) => union_paint(left, right).map(Some),
        (Some(rect), None) | (None, Some(rect)) => Ok(Some(rect)),
        (None, None) => Ok(None),
    }
}

impl Default for CrossPlaneDamage {
    fn default() -> Self {
        Self::empty()
    }
}
